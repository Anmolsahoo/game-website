import { WHEEL_ORDER } from './wheel.js';

const STORAGE_KEY = 'pgc_static_store_v1';
const PAYOUT_MULTIPLIER = 9;
const LOGIN_FREE_CHIPS = 100;
const CARD_RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const CARD_SUITS = ['♠', '♥', '♦', '♣'];

function defaultSettings() {
  return {
    autoBet: false,
    autoClaim: true,
    printTicket: true,
    printClaim: true,
    printCancel: true,
    printerType: 'Bluetooth Printer',
    soundEnabled: true,
    voiceEnabled: true,
  };
}

function formatDrawTime(ts) {
  const d = new Date(ts);
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${String(hours).padStart(2, '0')}:${minutes} ${ampm}`;
}

function randomInt(maxExclusive) {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return arr[0] % maxExclusive;
}

function randomHex(bytes = 16) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256(text) {
  if (crypto?.subtle) {
    const data = new TextEncoder().encode(text);
    const hashBuf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuf), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return text;
}

function createSeedStore() {
  const now = Date.now();
  const seedNums = [8, 6, 7, 1, 0, 7, 1, 0];
  return {
    version: 20,
    currentGameId: 4236525,
    users: {
      R001: {
        retailerCode: 'R001',
        displayName: 'Golden Terminal R001',
        passwordPlainOrHash: '1234',
        balance: 1620,
        totalWon: 0,
        totalWagered: 0,
        createdAt: now,
        settings: defaultSettings(),
      },
      R002: {
        retailerCode: 'R002',
        displayName: 'Golden Terminal R002',
        passwordPlainOrHash: '1234',
        balance: 1000,
        totalWon: 0,
        totalWagered: 0,
        createdAt: now,
        settings: defaultSettings(),
      },
    },
    sessions: {},
    history: seedNums.map((num, idx) => {
      const ts = now - (idx + 1) * 120_000;
      return {
        gameId: 4236524 - idx,
        winningNumber: num,
        drawTimestamp: ts,
        drawTimeLabel: formatDrawTime(ts),
      };
    }),
    tickets: {},
    andarBaharHistory: [],
    ledger: [],
  };
}

class LocalGameBackend {
  constructor() {
    this.data = this.#load();
    this.drawIntervalMs = 120_000;
    this.lockSeconds = 5;
    this.spinDurationMs = 6500;
    this.phase = 'BETTING';
    this.roundStartedAt = Date.now();
    this.drawAt = this.roundStartedAt + this.drawIntervalMs;
    this.spinEndsAt = null;
    this.lastResult = this.data.history[0] || null;
    this.listeners = new Set();
    this.ticker = null;
  }

  #load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.users && parsed.history) return parsed;
      }
    } catch {
      // ignore corrupt storage
    }
    const seed = createSeedStore();
    this.#save(seed);
    return seed;
  }

  #save(data = this.data) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // ignore quota errors
    }
  }

  #appendLedger(entry) {
    this.data.ledger.unshift({
      id: randomHex(8),
      timestamp: Date.now(),
      ...entry,
    });
    if (this.data.ledger.length > 300) this.data.ledger.length = 300;
  }

  #sanitizeUser(user) {
    const { passwordPlainOrHash, passwordHash, ...safe } = user;
    return { ...safe, settings: { ...defaultSettings(), ...(user.settings || {}) } };
  }

  ensureTimerStarted() {
    if (this.ticker) return;
    this.ticker = setInterval(() => {
      const now = Date.now();
      if (this.phase === 'BETTING' && now >= this.drawAt) {
        this.#executeDraw(now);
      } else if (this.phase === 'SPINNING' && now >= this.spinEndsAt) {
        this.phase = 'BETTING';
        this.roundStartedAt = now;
        this.drawAt = now + this.drawIntervalMs;
        this.spinEndsAt = null;
        this.#emit('round_started', this.getState(this.activeRetailer));
      } else {
        const st = this.getState(this.activeRetailer);
        this.#emit('tick', {
          phase: st.phase,
          currentGameId: st.currentGameId,
          remainingSeconds: st.remainingSeconds,
          betsLocked: st.betsLocked,
          drawTimeLabel: st.drawTimeLabel,
        });
      }
    }, 1000);
  }

  subscribe(retailerCode, fn) {
    this.activeRetailer = retailerCode;
    this.ensureTimerStarted();
    this.listeners.add(fn);
    fn('init', this.getState(retailerCode));
    return () => this.listeners.delete(fn);
  }

  #emit(event, payload) {
    for (const fn of this.listeners) {
      try {
        fn(event, payload);
      } catch {
        // ignore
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
      const userTickets = Object.values(this.data.tickets).filter(
        (t) => t.retailerCode === retailerCode && t.gameId === this.data.currentGameId && t.status !== 'CANCELLED'
      );
      currentRoundPlay = userTickets.reduce((a, t) => a + t.totalStake, 0);
      if (this.lastResult) {
        lastWin = Object.values(this.data.tickets)
          .filter((t) => t.retailerCode === retailerCode && t.gameId === this.lastResult.gameId && t.payout > 0)
          .reduce((a, t) => a + t.payout, 0);
      }
    }

    return {
      serverVersion: this.data.version,
      phase: this.phase,
      currentGameId: this.data.currentGameId,
      drawIntervalSeconds: Math.round(this.drawIntervalMs / 1000),
      remainingSeconds,
      remainingMs,
      betsLocked,
      drawAt: this.drawAt,
      drawTimeLabel: formatDrawTime(this.drawAt),
      lastResult: this.lastResult,
      history: this.data.history.slice(0, 8),
      currentRoundPlay,
      lastWin,
      payoutMultiplier: PAYOUT_MULTIPLIER,
      wheelOrder: WHEEL_ORDER,
    };
  }

  #executeDraw(now = Date.now()) {
    const gameId = this.data.currentGameId;
    const winningNumber = randomInt(10);
    const resultRecord = {
      gameId,
      winningNumber,
      drawTimestamp: now,
      drawTimeLabel: formatDrawTime(now),
    };

    for (const ticket of Object.values(this.data.tickets)) {
      if (ticket.gameId !== gameId || ticket.status !== 'PENDING') continue;
      const winStake = Number(ticket.bets[String(winningNumber)] || 0);
      const payout = winStake * PAYOUT_MULTIPLIER;
      ticket.winningNumber = winningNumber;
      ticket.payout = payout;
      ticket.settledAt = now;

      const user = this.data.users[ticket.retailerCode];
      if (payout > 0) {
        const autoClaim = user?.settings?.autoClaim ?? true;
        if (autoClaim && user) {
          ticket.status = 'CLAIMED';
          ticket.claimedAt = now;
          user.balance += payout;
          user.totalWon = (user.totalWon || 0) + payout;
          this.#appendLedger({
            retailerCode: user.retailerCode,
            type: 'AUTO_CLAIM',
            amount: payout,
            balanceAfter: user.balance,
            ticketNo: ticket.ticketNo,
            gameId,
            note: `Auto-claimed win on #${winningNumber} (${winStake} x ${PAYOUT_MULTIPLIER})`,
          });
        } else {
          ticket.status = 'WON';
        }
      } else {
        ticket.status = 'LOST';
      }
    }

    this.data.history.unshift(resultRecord);
    if (this.data.history.length > 50) this.data.history.length = 50;
    this.lastResult = resultRecord;
    this.phase = 'SPINNING';
    this.spinEndsAt = now + this.spinDurationMs;
    this.data.currentGameId = gameId + 1;
    this.#save();

    this.#emit('draw_result', {
      result: resultRecord,
      nextGameId: this.data.currentGameId,
      spinDurationMs: this.spinDurationMs,
    });
  }

  #getUpcomingDraws(count = 20) {
    const limit = Math.min(Math.max(1, Number(count) || 20), 50);
    const remainingSeconds = Math.ceil(Math.max(0, this.drawAt - Date.now()) / 1000);
    const locked = this.phase !== 'BETTING' || remainingSeconds <= this.lockSeconds;
    const baseId = locked ? this.data.currentGameId + 1 : this.data.currentGameId;
    const baseTime = locked ? this.drawAt + this.drawIntervalMs + this.spinDurationMs : this.drawAt;

    const draws = [];
    for (let i = 0; i < limit; i++) {
      const ts = baseTime + i * (this.drawIntervalMs + this.spinDurationMs);
      draws.push({ index: i + 1, gameId: baseId + i, drawTimestamp: ts, drawTimeLabel: formatDrawTime(ts) });
    }
    return draws;
  }

  #authUser(token) {
    const s = this.data.sessions[token];
    if (!s || s.expiresAt < Date.now()) return null;
    return this.data.users[s.retailerCode] || null;
  }

  async handleRequest(url, options = {}, token = null) {
    const u = new URL(url, 'http://localhost');
    const path = u.pathname;
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : {};

    if (path === '/api/health') return { ok: true, mode: 'browser-local' };

    if (path === '/api/auth/register' && method === 'POST') {
      const code = String(body.retailerCode || '').trim().toUpperCase();
      const pass = String(body.password || '');
      const name = String(body.displayName || '').trim() || `Player ${code}`;
      if (!/^[A-Z0-9_-]{3,20}$/.test(code)) throw this.#err('Retailer code must be 3-20 alphanumeric characters.', 400);
      if (pass.length < 4) throw this.#err('Password must be at least 4 characters.', 400);
      if (this.data.users[code]) throw this.#err(`Account "${code}" already exists. Please log in.`, 409);

      const passHash = await sha256(`${code}:${pass}`);
      const user = {
        retailerCode: code,
        displayName: name,
        passwordHash: passHash,
        balance: 200,
        totalWon: 0,
        totalWagered: 0,
        createdAt: Date.now(),
        settings: defaultSettings(),
      };
      this.data.users[code] = user;
      this.#appendLedger({
        retailerCode: code,
        type: 'REGISTER_WELCOME',
        amount: 200,
        balanceAfter: 200,
        note: 'Account created + 100 free login chips',
      });
      const newToken = randomHex(24);
      this.data.sessions[newToken] = { retailerCode: code, expiresAt: Date.now() + 30 * 86400_000 };
      this.#save();
      return { token: newToken, bonusAwarded: LOGIN_FREE_CHIPS, user: this.#sanitizeUser(user) };
    }

    if (path === '/api/auth/login' && method === 'POST') {
      const code = String(body.retailerCode || '').trim().toUpperCase();
      const pass = String(body.password || '');
      const user = this.data.users[code];
      if (!user) throw this.#err('Invalid retailer code or password.', 401);
      const passHash = await sha256(`${code}:${pass}`);
      const valid = user.passwordPlainOrHash ? user.passwordPlainOrHash === pass : user.passwordHash === passHash;
      if (!valid) throw this.#err('Invalid retailer code or password.', 401);

      user.balance += LOGIN_FREE_CHIPS;
      this.#appendLedger({
        retailerCode: code,
        type: 'LOGIN_BONUS',
        amount: LOGIN_FREE_CHIPS,
        balanceAfter: user.balance,
        note: 'Get 100 FREE CHIPS on every login',
      });
      const newToken = randomHex(24);
      this.data.sessions[newToken] = {
        retailerCode: code,
        expiresAt: Date.now() + (body.rememberMe ? 30 : 1) * 86400_000,
      };
      this.#save();
      return { token: newToken, bonusAwarded: LOGIN_FREE_CHIPS, user: this.#sanitizeUser(user) };
    }

    if (path === '/api/auth/logout' && method === 'POST') {
      if (token) delete this.data.sessions[token];
      this.#save();
      return { ok: true };
    }

    const user = this.#authUser(token);
    if (path === '/api/game/state') return this.getState(user?.retailerCode || null);
    if (path === '/api/game/upcoming') return { draws: this.#getUpcomingDraws(u.searchParams.get('count') || 20) };

    if (!user) throw this.#err('Authentication required. Please log in.', 401);

    if (path === '/api/auth/me') return { user: this.#sanitizeUser(user) };

    if (path === '/api/game/bet' && method === 'POST') {
      const drawsCount = Number(body.advanceDraws || 1);
      const remainingSeconds = Math.ceil(Math.max(0, this.drawAt - Date.now()) / 1000);
      if (drawsCount === 1 && (this.phase !== 'BETTING' || remainingSeconds <= this.lockSeconds)) {
        throw this.#err('Betting is closed for current draw. Wait for next round or use Advance Draw.', 409);
      }
      const normalized = {};
      let roundStake = 0;
      for (let d = 0; d <= 9; d++) {
        const val = Number(body.bets?.[String(d)] || 0);
        if (val > 0) {
          normalized[String(d)] = val;
          roundStake += val;
        }
      }
      if (roundStake <= 0) throw this.#err('Please place at least 1 chip on a number (0-9).', 400);
      const totalCost = roundStake * drawsCount;
      if (user.balance < totalCost) throw this.#err(`Insufficient balance. Need ${totalCost} chips.`, 400);

      user.balance -= totalCost;
      user.totalWagered = (user.totalWagered || 0) + totalCost;
      const upcoming = this.#getUpcomingDraws(drawsCount);
      const now = Date.now();
      const tickets = upcoming.map((draw, i) => {
        const ticketNo = `PGC-${draw.gameId}-${1000 + randomInt(9000)}`;
        const t = {
          ticketNo,
          retailerCode: user.retailerCode,
          gameId: draw.gameId,
          drawTimeLabel: draw.drawTimeLabel,
          bets: { ...normalized },
          totalStake: roundStake,
          status: 'PENDING',
          winningNumber: null,
          payout: 0,
          createdAt: now,
          advanceIndex: i + 1,
          advanceTotal: drawsCount,
        };
        this.data.tickets[ticketNo] = t;
        return t;
      });
      this.#appendLedger({
        retailerCode: user.retailerCode,
        type: 'BET_PLACED',
        amount: -totalCost,
        balanceAfter: user.balance,
        ticketNo: tickets[0].ticketNo,
        gameId: tickets[0].gameId,
        note: drawsCount > 1
          ? `Advance bet (${drawsCount} draws x ${roundStake} = ${totalCost})`
          : `Bet placed on draw #${tickets[0].gameId} (${roundStake} chips)`,
      });
      this.#save();
      return { tickets, totalCost, balance: user.balance };
    }

    if (path === '/api/tickets/claim' && method === 'POST') {
      const tNo = String(body.ticketNo || '').trim().toUpperCase();
      const t = this.data.tickets[tNo];
      if (!t) throw this.#err(`Ticket "${tNo}" not found.`, 404);
      if (t.status === 'PENDING') throw this.#err(`Draw #${t.gameId} has not finished yet.`, 409);
      if (t.status === 'CLAIMED') throw this.#err(`Ticket "${tNo}" was already claimed.`, 409);
      if (t.status !== 'WON' || t.payout <= 0) throw this.#err(`Ticket "${tNo}" did not win.`, 400);
      t.status = 'CLAIMED';
      t.claimedAt = Date.now();
      user.balance += t.payout;
      user.totalWon = (user.totalWon || 0) + t.payout;
      this.#appendLedger({
        retailerCode: user.retailerCode,
        type: 'TICKET_CLAIMED',
        amount: t.payout,
        balanceAfter: user.balance,
        ticketNo: t.ticketNo,
        gameId: t.gameId,
        note: `Manual ticket claim on #${t.winningNumber}`,
      });
      this.#save();
      return { ticket: t, payout: t.payout, balance: user.balance };
    }

    if (path === '/api/tickets/cancel' && method === 'POST') {
      const tNo = String(body.ticketNo || '').trim().toUpperCase();
      const t = this.data.tickets[tNo];
      if (!t) throw this.#err(`Ticket "${tNo}" not found.`, 404);
      if (t.status !== 'PENDING') throw this.#err('Only pending tickets can be cancelled.', 409);
      t.status = 'CANCELLED';
      user.balance += t.totalStake;
      user.totalWagered = Math.max(0, (user.totalWagered || 0) - t.totalStake);
      this.#appendLedger({
        retailerCode: user.retailerCode,
        type: 'TICKET_CANCELLED',
        amount: t.totalStake,
        balanceAfter: user.balance,
        ticketNo: t.ticketNo,
        gameId: t.gameId,
        note: `Cancelled ticket ${t.ticketNo}`,
      });
      this.#save();
      return { ticket: t, refunded: t.totalStake, balance: user.balance };
    }

    if (path === '/api/tickets') {
      const tickets = Object.values(this.data.tickets)
        .filter((t) => t.retailerCode === user.retailerCode)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 60);
      const ledger = this.data.ledger.filter((l) => l.retailerCode === user.retailerCode).slice(0, 50);
      return { tickets, ledger };
    }

    if (path === '/api/settings' && method === 'PUT') {
      user.settings = { ...defaultSettings(), ...(user.settings || {}), ...body };
      this.#save();
      return { settings: user.settings };
    }

    if (path === '/api/andar-bahar/play' && method === 'POST') {
      const side = String(body.side || '').toUpperCase();
      const stake = Number(body.stake);
      if (!['ANDAR', 'BAHAR'].includes(side)) throw this.#err('Side must be ANDAR or BAHAR.', 400);
      if (!Number.isInteger(stake) || stake <= 0) throw this.#err('Invalid stake.', 400);
      if (user.balance < stake) throw this.#err('Insufficient balance.', 400);

      const deck = [];
      for (const suit of CARD_SUITS) {
        for (const rank of CARD_RANKS) {
          deck.push({ rank, suit, label: `${rank}${suit}`, isRed: suit === '♥' || suit === '♦' });
        }
      }
      for (let i = deck.length - 1; i > 0; i--) {
        const j = randomInt(i + 1);
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }

      const joker = deck[0];
      const andarCards = [];
      const baharCards = [];
      let winner = null;
      let firstAndar = false;

      for (let i = 1; i < deck.length; i++) {
        const card = deck[i];
        if (i % 2 === 1) {
          andarCards.push(card);
          if (card.rank === joker.rank) {
            winner = 'ANDAR';
            if (i === 1) firstAndar = true;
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

      user.balance -= stake;
      user.totalWagered = (user.totalWagered || 0) + stake;
      let payout = 0;
      if (winner === side) {
        payout = Math.round(stake * (firstAndar ? 2 : 1.9));
        user.balance += payout;
        user.totalWon = (user.totalWon || 0) + payout;
      }
      const round = {
        roundId: `AB-${Date.now()}`,
        joker,
        andarCards,
        baharCards,
        winner,
        betSide: side,
        stake,
        payout,
        timestamp: Date.now(),
      };
      this.data.andarBaharHistory.unshift({
        roundId: round.roundId,
        joker: joker.label,
        winner,
        betSide: side,
        stake,
        payout,
        timestamp: round.timestamp,
      });
      this.#appendLedger({
        retailerCode: user.retailerCode,
        type: payout > 0 ? 'ANDAR_BAHAR_WIN' : 'ANDAR_BAHAR_BET',
        amount: payout - stake,
        balanceAfter: user.balance,
        note: `Andar Bahar (${side} ${stake}) — Joker ${joker.label}, Winner ${winner}`,
      });
      this.#save();
      return { round, balance: user.balance };
    }

    if (path === '/api/andar-bahar/history') {
      return { history: this.data.andarBaharHistory.slice(0, 15) };
    }

    if (path === '/api/wallet' && method === 'GET') {
      return this.#walletSummary(user);
    }

    if (path === '/api/wallet/deposit' && method === 'POST') {
      const amt = Number(body.amount);
      if (!Number.isInteger(amt) || amt < 1 || amt > 100_000) {
        throw this.#err('Demo deposit amount must be a whole number between 1 and 100,000 chips.', 400);
      }
      const cleanMethod = ['Demo UPI', 'Demo Card', 'Demo NetBanking', 'Free Bonus Top-up'].includes(body.method)
        ? body.method
        : 'Demo UPI';
      const refId = `DP-${Date.now().toString().slice(-6)}-${100 + randomInt(900)}`;
      user.balance += amt;
      user.totalDeposited = (user.totalDeposited || 0) + amt;
      const cleanNote = String(body.note || '').trim().slice(0, 60);
      this.#appendLedger({
        retailerCode: user.retailerCode,
        type: 'DEMO_DEPOSIT',
        refId,
        method: cleanMethod,
        amount: amt,
        balanceAfter: user.balance,
        note: cleanNote ? `${cleanMethod} (${refId}) — ${cleanNote}` : `${cleanMethod} (${refId})`,
      });
      this.#save();
      return {
        refId,
        method: cleanMethod,
        amount: amt,
        balance: user.balance,
        totalDeposited: user.totalDeposited,
        wallet: this.#walletSummary(user),
      };
    }

    if (path === '/api/wallet/withdraw' && method === 'POST') {
      const amt = Number(body.amount);
      if (!Number.isInteger(amt) || amt < 1 || amt > 100_000) {
        throw this.#err('Demo withdrawal amount must be a whole number between 1 and 100,000 chips.', 400);
      }
      if (user.balance < amt) {
        throw this.#err(`Insufficient balance for withdrawal. Available: ${user.balance} chips.`, 400);
      }
      const cleanMethod = ['Demo UPI', 'Demo Bank Account'].includes(body.method) ? body.method : 'Demo UPI';
      const dest = String(body.destination || '').trim().slice(0, 48) || (cleanMethod === 'Demo UPI' ? 'demo@upi' : 'DEMO-AC-0001');
      const refId = `WD-${Date.now().toString().slice(-6)}-${100 + randomInt(900)}`;
      user.balance -= amt;
      user.totalWithdrawn = (user.totalWithdrawn || 0) + amt;
      this.#appendLedger({
        retailerCode: user.retailerCode,
        type: 'DEMO_WITHDRAWAL',
        refId,
        method: cleanMethod,
        amount: -amt,
        balanceAfter: user.balance,
        note: `${cleanMethod} to ${dest} (${refId})`,
      });
      this.#save();
      return {
        refId,
        method: cleanMethod,
        destination: dest,
        amount: amt,
        balance: user.balance,
        totalWithdrawn: user.totalWithdrawn,
        wallet: this.#walletSummary(user),
      };
    }

    throw this.#err('Endpoint not found.', 404);
  }

  #walletSummary(user) {
    const transactions = this.data.ledger
      .filter(
        (l) =>
          l.retailerCode === user.retailerCode &&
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

  #err(msg, status) {
    const e = new Error(msg);
    e.status = status;
    return e;
  }
}

export const localBackend = new LocalGameBackend();
