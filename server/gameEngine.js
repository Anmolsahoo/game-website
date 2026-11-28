import crypto from 'node:crypto';
import { formatDrawTime, defaultSettings } from './db.js';

export const WHEEL_ORDER = [7, 9, 2, 5, 4, 8, 0, 6, 3, 1];
export const DIGIT_COLORS = {
  0: '#d4e92b',
  1: '#ffe033',
  2: '#39e639',
  3: '#ff3b30',
  4: '#8a4fff',
  5: '#ff7f1f',
  6: '#e622b8',
  7: '#1de2ff',
  8: '#f5b82e',
  9: '#2255ff',
};
export const PAYOUT_MULTIPLIER = 9; // 9x straight payout on 0-9

const CARD_RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const CARD_SUITS = ['♠', '♥', '♦', '♣'];

export class Spin2WinEngine {
  constructor(store, options = {}) {
    this.store = store;
    this.drawIntervalMs = Number(options.drawIntervalMs ?? process.env.DRAW_INTERVAL_MS ?? 120_000);
    this.lockSeconds = Number(options.lockSeconds ?? process.env.BET_LOCK_SECONDS ?? 5);
    this.spinDurationMs = Number(options.spinDurationMs ?? process.env.SPIN_DURATION_MS ?? 6500);
    this.phase = 'BETTING'; // 'BETTING' | 'SPINNING'
    this.roundStartedAt = Date.now();
    this.drawAt = this.roundStartedAt + this.drawIntervalMs;
    this.spinEndsAt = null;
    this.lastResult = this.store.data.history[0] || null;
    this.listeners = new Set();
    this.timer = null;
    this.autoStart = options.autoStart !== false;

    if (this.autoStart) {
      this.start();
    }
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 250);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  #emit(event, payload) {
    for (const fn of this.listeners) {
      try {
        fn(event, payload);
      } catch {
        // Ignore broken SSE client listeners
      }
    }
  }

  getState(retailerCode = null) {
    const now = Date.now();
    const remainingMs = this.phase === 'BETTING' ? Math.max(0, this.drawAt - now) : 0;
    const remainingSeconds = Math.ceil(remainingMs / 1000);
    const betsLocked = this.phase !== 'BETTING' || remainingSeconds <= this.lockSeconds;

    let currentRoundPlay = 0;
    let lastWin = 0;
    if (retailerCode) {
      const userTickets = Object.values(this.store.data.tickets).filter(
        (t) => t.retailerCode === retailerCode && t.gameId === this.store.data.currentGameId && t.status !== 'CANCELLED'
      );
      currentRoundPlay = userTickets.reduce((acc, t) => acc + t.totalStake, 0);
      if (this.lastResult) {
        const lastTickets = Object.values(this.store.data.tickets).filter(
          (t) => t.retailerCode === retailerCode && t.gameId === this.lastResult.gameId && t.payout > 0
        );
        lastWin = lastTickets.reduce((acc, t) => acc + t.payout, 0);
      }
    }

    return {
      serverVersion: this.store.data.version,
      phase: this.phase,
      currentGameId: this.store.data.currentGameId,
      drawIntervalSeconds: Math.round(this.drawIntervalMs / 1000),
      remainingSeconds,
      remainingMs,
      betsLocked,
      drawAt: this.drawAt,
      drawTimeLabel: formatDrawTime(this.drawAt),
      lastResult: this.lastResult,
      history: this.store.data.history.slice(0, 8),
      currentRoundPlay,
      lastWin,
      payoutMultiplier: PAYOUT_MULTIPLIER,
      wheelOrder: WHEEL_ORDER,
    };
  }

  getUpcomingDraws(count = 20) {
    const limit = Math.min(Math.max(1, Number(count) || 20), 50);
    const baseId = this.phase === 'BETTING' && !this.isCurrentDrawLocked()
      ? this.store.data.currentGameId
      : this.store.data.currentGameId + 1;
    const baseTime = this.phase === 'BETTING' && !this.isCurrentDrawLocked()
      ? this.drawAt
      : this.drawAt + this.drawIntervalMs + this.spinDurationMs;

    const draws = [];
    for (let i = 0; i < limit; i++) {
      const ts = baseTime + i * (this.drawIntervalMs + this.spinDurationMs);
      draws.push({
        index: i + 1,
        gameId: baseId + i,
        drawTimestamp: ts,
        drawTimeLabel: formatDrawTime(ts),
      });
    }
    return draws;
  }

  isCurrentDrawLocked() {
    if (this.phase !== 'BETTING') return true;
    const remainingSeconds = Math.ceil(Math.max(0, this.drawAt - Date.now()) / 1000);
    return remainingSeconds <= this.lockSeconds;
  }

  tick(now = Date.now()) {
    if (this.phase === 'BETTING' && now >= this.drawAt) {
      this.executeDraw(now);
    } else if (this.phase === 'SPINNING' && now >= this.spinEndsAt) {
      this.startNextRound(now);
    }
  }

  executeDraw(now = Date.now(), forcedWinningNumber = null) {
    const gameId = this.store.data.currentGameId;
    const winningNumber = forcedWinningNumber !== null
      ? Number(forcedWinningNumber)
      : crypto.randomInt(0, 10);

    const resultRecord = {
      gameId,
      winningNumber,
      drawTimestamp: now,
      drawTimeLabel: formatDrawTime(now),
    };

    const settledUsers = new Set();
    const settledTickets = [];

    for (const ticket of Object.values(this.store.data.tickets)) {
      if (ticket.gameId !== gameId || ticket.status !== 'PENDING') continue;

      const winningStake = Number(ticket.bets[String(winningNumber)] || 0);
      const payout = winningStake * PAYOUT_MULTIPLIER;

      ticket.winningNumber = winningNumber;
      ticket.payout = payout;
      ticket.settledAt = now;

      const user = this.store.data.users[ticket.retailerCode];
      if (payout > 0) {
        const autoClaim = user?.settings?.autoClaim ?? true;
        if (autoClaim && user) {
          ticket.status = 'CLAIMED';
          ticket.claimedAt = now;
          user.balance += payout;
          user.totalWon = (user.totalWon || 0) + payout;
          this.store.appendLedger({
            retailerCode: user.retailerCode,
            type: 'AUTO_CLAIM',
            amount: payout,
            balanceAfter: user.balance,
            ticketNo: ticket.ticketNo,
            gameId,
            note: `Auto-claimed win on #${winningNumber} (${winningStake} x ${PAYOUT_MULTIPLIER})`,
          });
        } else {
          ticket.status = 'WON';
        }
      } else {
        ticket.status = 'LOST';
      }

      if (user) settledUsers.add(user.retailerCode);
      settledTickets.push(ticket);
    }

    this.store.data.history.unshift(resultRecord);
    if (this.store.data.history.length > 50) {
      this.store.data.history.length = 50;
    }

    this.lastResult = resultRecord;
    this.phase = 'SPINNING';
    this.spinEndsAt = now + this.spinDurationMs;
    this.store.data.currentGameId = gameId + 1;
    this.store.save();

    this.#emit('draw_result', {
      result: resultRecord,
      nextGameId: this.store.data.currentGameId,
      spinDurationMs: this.spinDurationMs,
      affectedRetailers: Array.from(settledUsers),
    });

    return { result: resultRecord, settledTickets };
  }

  startNextRound(now = Date.now()) {
    this.phase = 'BETTING';
    this.roundStartedAt = now;
    this.drawAt = now + this.drawIntervalMs;
    this.spinEndsAt = null;

    this.#emit('round_started', this.getState());
  }

  placeBet(store, retailerCode, { bets, advanceDraws = 1 }) {
    const user = store.data.users[retailerCode];
    if (!user) {
      const err = new Error('User not found.');
      err.statusCode = 404;
      throw err;
    }

    const drawsCount = Number(advanceDraws);
    if (!Number.isInteger(drawsCount) || drawsCount < 1 || drawsCount > 20) {
      const err = new Error('Advance draws must be an integer between 1 and 20.');
      err.statusCode = 400;
      throw err;
    }

    if (drawsCount === 1 && this.isCurrentDrawLocked()) {
      const err = new Error('Betting is closed for the current draw. Wait for the next round or use Advance Draw.');
      err.statusCode = 409;
      throw err;
    }

    const normalizedBets = {};
    let roundStake = 0;

    if (!bets || typeof bets !== 'object') {
      const err = new Error('Bets object is required.');
      err.statusCode = 400;
      throw err;
    }

    for (let d = 0; d <= 9; d++) {
      const val = Number(bets[String(d)] || 0);
      if (!Number.isFinite(val) || val < 0 || !Number.isInteger(val)) {
        const err = new Error(`Invalid chip amount on digit ${d}.`);
        err.statusCode = 400;
        throw err;
      }
      if (val > 0) {
        normalizedBets[String(d)] = val;
        roundStake += val;
      }
    }

    if (roundStake <= 0) {
      const err = new Error('Please place at least 1 chip on a number (0-9).');
      err.statusCode = 400;
      throw err;
    }

    const totalCost = roundStake * drawsCount;
    if (user.balance < totalCost) {
      const err = new Error(`Insufficient balance. Need ${totalCost} chips, available ${user.balance}.`);
      err.statusCode = 400;
      throw err;
    }

    const upcoming = this.getUpcomingDraws(drawsCount);
    const now = Date.now();
    const advanceGroupId = drawsCount > 1 ? `ADV-${now}-${crypto.randomInt(100, 999)}` : null;

    user.balance -= totalCost;
    user.totalWagered = (user.totalWagered || 0) + totalCost;

    const createdTickets = [];
    for (let i = 0; i < upcoming.length; i++) {
      const draw = upcoming[i];
      let ticketNo;
      do {
        ticketNo = `PGC-${draw.gameId}-${crypto.randomInt(1000, 9999)}`;
      } while (store.data.tickets[ticketNo]);

      const ticket = {
        ticketNo,
        retailerCode,
        gameId: draw.gameId,
        drawTimeLabel: draw.drawTimeLabel,
        bets: { ...normalizedBets },
        totalStake: roundStake,
        status: 'PENDING',
        winningNumber: null,
        payout: 0,
        createdAt: now,
        settledAt: null,
        claimedAt: null,
        advanceGroupId,
        advanceIndex: i + 1,
        advanceTotal: drawsCount,
      };
      store.data.tickets[ticketNo] = ticket;
      createdTickets.push(ticket);
    }

    store.appendLedger({
      retailerCode,
      type: 'BET_PLACED',
      amount: -totalCost,
      balanceAfter: user.balance,
      ticketNo: createdTickets[0].ticketNo,
      gameId: createdTickets[0].gameId,
      note: drawsCount > 1
        ? `Advance bet (${drawsCount} draws x ${roundStake} = ${totalCost})`
        : `Bet placed on draw #${createdTickets[0].gameId} (${roundStake} chips)`,
    });

    store.save();

    return {
      tickets: createdTickets,
      totalCost,
      balance: user.balance,
    };
  }

  claimTicket(store, retailerCode, rawTicketNo) {
    const ticketNo = String(rawTicketNo || '').trim().toUpperCase();
    if (!ticketNo) {
      const err = new Error('Please enter a Ticket No to claim.');
      err.statusCode = 400;
      throw err;
    }

    const ticket = store.data.tickets[ticketNo];
    if (!ticket) {
      const err = new Error(`Ticket "${ticketNo}" not found.`);
      err.statusCode = 404;
      throw err;
    }
    if (ticket.retailerCode !== retailerCode) {
      const err = new Error('This ticket belongs to a different retailer terminal.');
      err.statusCode = 403;
      throw err;
    }
    if (ticket.status === 'PENDING') {
      const err = new Error(`Draw #${ticket.gameId} has not finished yet.`);
      err.statusCode = 409;
      throw err;
    }
    if (ticket.status === 'CANCELLED') {
      const err = new Error('This ticket was cancelled and refunded.');
      err.statusCode = 409;
      throw err;
    }
    if (ticket.status === 'CLAIMED') {
      const err = new Error(`Ticket "${ticketNo}" was already claimed (${ticket.payout} chips).`);
      err.statusCode = 409;
      throw err;
    }
    if (ticket.status === 'LOST' || ticket.payout <= 0) {
      const err = new Error(`Ticket "${ticketNo}" did not win (Draw #${ticket.gameId} result: ${ticket.winningNumber}).`);
      err.statusCode = 400;
      throw err;
    }

    const user = store.data.users[retailerCode];
    const now = Date.now();
    ticket.status = 'CLAIMED';
    ticket.claimedAt = now;
    user.balance += ticket.payout;
    user.totalWon = (user.totalWon || 0) + ticket.payout;

    store.appendLedger({
      retailerCode,
      type: 'TICKET_CLAIMED',
      amount: ticket.payout,
      balanceAfter: user.balance,
      ticketNo: ticket.ticketNo,
      gameId: ticket.gameId,
      note: `Manual ticket claim on #${ticket.winningNumber}`,
    });

    store.save();

    return {
      ticket,
      payout: ticket.payout,
      balance: user.balance,
    };
  }

  cancelTicket(store, retailerCode, rawTicketNo) {
    const ticketNo = String(rawTicketNo || '').trim().toUpperCase();
    const ticket = store.data.tickets[ticketNo];
    if (!ticket) {
      const err = new Error(`Ticket "${ticketNo}" not found.`);
      err.statusCode = 404;
      throw err;
    }
    if (ticket.retailerCode !== retailerCode) {
      const err = new Error('This ticket belongs to a different retailer terminal.');
      err.statusCode = 403;
      throw err;
    }
    if (ticket.status !== 'PENDING') {
      const err = new Error(`Only pending tickets can be cancelled (current status: ${ticket.status}).`);
      err.statusCode = 409;
      throw err;
    }
    if (ticket.gameId === this.store.data.currentGameId && this.isCurrentDrawLocked()) {
      const err = new Error('Cannot cancel ticket after betting has locked for this draw.');
      err.statusCode = 409;
      throw err;
    }

    const user = store.data.users[retailerCode];
    ticket.status = 'CANCELLED';
    user.balance += ticket.totalStake;
    user.totalWagered = Math.max(0, (user.totalWagered || 0) - ticket.totalStake);

    store.appendLedger({
      retailerCode,
      type: 'TICKET_CANCELLED',
      amount: ticket.totalStake,
      balanceAfter: user.balance,
      ticketNo: ticket.ticketNo,
      gameId: ticket.gameId,
      note: `Cancelled ticket ${ticket.ticketNo}`,
    });

    store.save();
    return { ticket, refunded: ticket.totalStake, balance: user.balance };
  }

  updateSettings(store, retailerCode, updates) {
    const user = store.data.users[retailerCode];
    if (!user) {
      const err = new Error('User not found.');
      err.statusCode = 404;
      throw err;
    }
    const base = { ...defaultSettings(), ...(user.settings || {}) };
    const allowedPrinters = ['Bluetooth Printer', 'USB Printer', 'Thermal PDF'];
    user.settings = {
      autoBet: updates.autoBet !== undefined ? Boolean(updates.autoBet) : base.autoBet,
      autoClaim: updates.autoClaim !== undefined ? Boolean(updates.autoClaim) : base.autoClaim,
      printTicket: updates.printTicket !== undefined ? Boolean(updates.printTicket) : base.printTicket,
      printClaim: updates.printClaim !== undefined ? Boolean(updates.printClaim) : base.printClaim,
      printCancel: updates.printCancel !== undefined ? Boolean(updates.printCancel) : base.printCancel,
      printerType: allowedPrinters.includes(updates.printerType) ? updates.printerType : base.printerType,
      soundEnabled: updates.soundEnabled !== undefined ? Boolean(updates.soundEnabled) : base.soundEnabled,
      voiceEnabled: updates.voiceEnabled !== undefined ? Boolean(updates.voiceEnabled) : base.voiceEnabled,
    };
    store.save();
    return user.settings;
  }

  playAndarBahar(store, retailerCode, { side, stake }) {
    const user = store.data.users[retailerCode];
    if (!user) {
      const err = new Error('User not found.');
      err.statusCode = 404;
      throw err;
    }
    const chosenSide = String(side || '').toUpperCase();
    if (chosenSide !== 'ANDAR' && chosenSide !== 'BAHAR') {
      const err = new Error('Side must be ANDAR or BAHAR.');
      err.statusCode = 400;
      throw err;
    }
    const amount = Number(stake);
    if (!Number.isInteger(amount) || amount <= 0) {
      const err = new Error('Stake must be a positive integer.');
      err.statusCode = 400;
      throw err;
    }
    if (user.balance < amount) {
      const err = new Error(`Insufficient balance. Need ${amount}, available ${user.balance}.`);
      err.statusCode = 400;
      throw err;
    }

    // Build and shuffle 52-card deck via CSPRNG Fisher-Yates
    const deck = [];
    for (const suit of CARD_SUITS) {
      for (const rank of CARD_RANKS) {
        deck.push({ rank, suit, label: `${rank}${suit}`, isRed: suit === '♥' || suit === '♦' });
      }
    }
    for (let i = deck.length - 1; i > 0; i--) {
      const j = crypto.randomInt(0, i + 1);
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }

    const joker = deck[0];
    const andarCards = [];
    const baharCards = [];
    let winner = null;
    let firstMatchOnAndar = false;

    for (let idx = 1; idx < deck.length; idx++) {
      const card = deck[idx];
      const isAndarTurn = idx % 2 === 1;
      if (isAndarTurn) {
        andarCards.push(card);
        if (card.rank === joker.rank) {
          winner = 'ANDAR';
          if (idx === 1) firstMatchOnAndar = true;
          break;
        }
      } else {
        baharCards.push(card);
        if (card.rank === joker.rank) {
          winner = 'BAHAR';
          break;
        }
      }
    }

    user.balance -= amount;
    user.totalWagered = (user.totalWagered || 0) + amount;

    let payout = 0;
    if (winner === chosenSide) {
      // Classic Andar Bahar amusement odds: 1.9x (or 2.0x on immediate Andar match)
      const mult = firstMatchOnAndar ? 2 : 1.9;
      payout = Math.round(amount * mult);
      user.balance += payout;
      user.totalWon = (user.totalWon || 0) + payout;
    }

    const round = {
      roundId: `AB-${Date.now()}-${crypto.randomInt(100, 999)}`,
      retailerCode,
      joker,
      andarCards,
      baharCards,
      winner,
      betSide: chosenSide,
      stake: amount,
      payout,
      timestamp: Date.now(),
    };

    store.data.andarBaharHistory.unshift({
      roundId: round.roundId,
      joker: joker.label,
      winner,
      betSide: chosenSide,
      stake: amount,
      payout,
      timestamp: round.timestamp,
    });
    if (store.data.andarBaharHistory.length > 30) {
      store.data.andarBaharHistory.length = 30;
    }

    store.appendLedger({
      retailerCode,
      type: payout > 0 ? 'ANDAR_BAHAR_WIN' : 'ANDAR_BAHAR_BET',
      amount: payout - amount,
      balanceAfter: user.balance,
      note: `Andar Bahar (${chosenSide} ${amount}) — Joker ${joker.label}, Winner ${winner}`,
    });

    store.save();

    return {
      round,
      balance: user.balance,
    };
  }

  getWalletSummary(store, retailerCode) {
    const user = store.data.users[retailerCode];
    if (!user) {
      const err = new Error('User not found.');
      err.statusCode = 404;
      throw err;
    }
    const transactions = store.data.ledger
      .filter(
        (l) =>
          l.retailerCode === retailerCode &&
          ['DEMO_DEPOSIT', 'DEMO_WITHDRAWAL', 'LOGIN_BONUS', 'REGISTER_WELCOME'].includes(l.type)
      )
      .slice(0, 40);

    return {
      balance: user.balance,
      totalDeposited: user.totalDeposited || 0,
      totalWithdrawn: user.totalWithdrawn || 0,
      totalWon: user.totalWon || 0,
      totalWagered: user.totalWagered || 0,
      transactions,
    };
  }

  depositDemoChips(store, retailerCode, { amount, method = 'Demo UPI', note = '' }) {
    const user = store.data.users[retailerCode];
    if (!user) {
      const err = new Error('User not found.');
      err.statusCode = 404;
      throw err;
    }
    const amt = Number(amount);
    if (!Number.isInteger(amt) || amt < 1 || amt > 100_000) {
      const err = new Error('Demo deposit amount must be a whole number between 1 and 100,000 chips.');
      err.statusCode = 400;
      throw err;
    }

    const allowedMethods = ['Demo UPI', 'Demo Card', 'Demo NetBanking', 'Free Bonus Top-up'];
    const cleanMethod = allowedMethods.includes(method) ? method : 'Demo UPI';
    const refId = `DP-${Date.now().toString().slice(-6)}-${crypto.randomInt(100, 999)}`;

    user.balance += amt;
    user.totalDeposited = (user.totalDeposited || 0) + amt;

    const cleanNote = String(note || '').trim().slice(0, 60);
    const tx = {
      retailerCode,
      type: 'DEMO_DEPOSIT',
      refId,
      method: cleanMethod,
      amount: amt,
      balanceAfter: user.balance,
      note: cleanNote ? `${cleanMethod} (${refId}) — ${cleanNote}` : `${cleanMethod} (${refId})`,
    };
    store.appendLedger(tx);
    store.save();

    return {
      refId,
      method: cleanMethod,
      amount: amt,
      balance: user.balance,
      totalDeposited: user.totalDeposited,
      wallet: this.getWalletSummary(store, retailerCode),
    };
  }

  withdrawDemoChips(store, retailerCode, { amount, method = 'Demo UPI', destination = '' }) {
    const user = store.data.users[retailerCode];
    if (!user) {
      const err = new Error('User not found.');
      err.statusCode = 404;
      throw err;
    }
    const amt = Number(amount);
    if (!Number.isInteger(amt) || amt < 1 || amt > 100_000) {
      const err = new Error('Demo withdrawal amount must be a whole number between 1 and 100,000 chips.');
      err.statusCode = 400;
      throw err;
    }
    if (user.balance < amt) {
      const err = new Error(`Insufficient balance for withdrawal. Available: ${user.balance} chips.`);
      err.statusCode = 400;
      throw err;
    }

    const allowedMethods = ['Demo UPI', 'Demo Bank Account'];
    const cleanMethod = allowedMethods.includes(method) ? method : 'Demo UPI';
    const dest = String(destination || '').trim().slice(0, 48) || (cleanMethod === 'Demo UPI' ? 'demo@upi' : 'DEMO-AC-0001');
    const refId = `WD-${Date.now().toString().slice(-6)}-${crypto.randomInt(100, 999)}`;

    user.balance -= amt;
    user.totalWithdrawn = (user.totalWithdrawn || 0) + amt;

    store.appendLedger({
      retailerCode,
      type: 'DEMO_WITHDRAWAL',
      refId,
      method: cleanMethod,
      amount: -amt,
      balanceAfter: user.balance,
      note: `${cleanMethod} to ${dest} (${refId})`,
    });
    store.save();

    return {
      refId,
      method: cleanMethod,
      destination: dest,
      amount: amt,
      balance: user.balance,
      totalWithdrawn: user.totalWithdrawn,
      wallet: this.getWalletSummary(store, retailerCode),
    };
  }
}
