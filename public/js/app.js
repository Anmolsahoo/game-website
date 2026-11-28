import { casinoAudio } from './audio.js';
import { DIGIT_COLORS, SpinWheelCanvas } from './wheel.js';
import { localBackend } from './localBackend.js';

const BOARD_DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0];

const state = {
  token: null,
  user: null,
  authMode: 'login',
  selectedChip: 1,
  boardBets: createEmptyBets(),
  previousBets: null,
  gameState: null,
  advanceCount: 2,
  abStake: 10,
  sse: null,
  tickets: [],
  ledger: [],
  useLocalFallback: false,
};

function createEmptyBets() {
  const b = {};
  for (const d of BOARD_DIGITS) b[String(d)] = 0;
  return b;
}

// DOM References
const el = {
  loginScreen: document.getElementById('login-screen'),
  gameScreen: document.getElementById('game-screen'),
  loginForm: document.getElementById('login-form'),
  authCode: document.getElementById('auth-code'),
  authDisplayName: document.getElementById('auth-display-name'),
  displayNameGroup: document.getElementById('display-name-group'),
  authPassword: document.getElementById('auth-password'),
  authRemember: document.getElementById('auth-remember'),
  authSubmitBtn: document.getElementById('auth-submit-btn'),
  authStatusMsg: document.getElementById('auth-status-msg'),
  demoFillBtn: document.getElementById('demo-fill-btn'),

  hudRetailer: document.getElementById('hud-retailer'),
  hudGameId: document.getElementById('hud-game-id'),
  hudBalance: document.getElementById('hud-balance'),
  hudPlayAmt: document.getElementById('hud-play-amt'),
  hudWinAmt: document.getElementById('hud-win-amt'),
  hudTimer: document.getElementById('hud-timer'),
  hudTimerBar: document.getElementById('hud-timer-bar'),
  hudDrawTime: document.getElementById('hud-draw-time'),
  historyGrid: document.getElementById('history-grid'),
  statusBanner: document.getElementById('status-banner'),
  betBoard: document.getElementById('bet-board'),
  claimInput: document.getElementById('claim-ticket-input'),
  claimBtn: document.getElementById('claim-ticket-btn'),
  miniTicketsList: document.getElementById('mini-tickets-list'),
};

const wheel = new SpinWheelCanvas(
  document.getElementById('spin-wheel-canvas'),
  document.getElementById('wheel-center-num')
);

async function detectBackendMode() {
  if (window.location.protocol === 'file:') {
    state.useLocalFallback = true;
    return;
  }
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    if (!res.ok) {
      state.useLocalFallback = true;
      return;
    }
    const data = await res.json().catch(() => null);
    state.useLocalFallback = !(data && data.ok === true);
  } catch {
    state.useLocalFallback = true;
  }
}

async function api(url, options = {}) {
  if (state.useLocalFallback) {
    return localBackend.handleRequest(url, options, state.token);
  }

  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }

  let res;
  try {
    res = await fetch(url, { ...options, headers });
  } catch {
    state.useLocalFallback = true;
    return localBackend.handleRequest(url, options, state.token);
  }

  const contentType = res.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');
  if (!isJson && (res.status === 404 || res.status === 405)) {
    state.useLocalFallback = true;
    return localBackend.handleRequest(url, options, state.token);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function setBanner(text, type = 'normal') {
  el.statusBanner.textContent = text;
  el.statusBanner.classList.remove('warn', 'error');
  if (type === 'warn') el.statusBanner.classList.add('warn');
  if (type === 'error') el.statusBanner.classList.add('error');
}

function formatClock(totalSeconds) {
  const sec = Math.max(0, Number(totalSeconds) || 0);
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function formatShortTime(ts) {
  const d = new Date(ts);
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

function getBoardTotal() {
  return Object.values(state.boardBets).reduce((a, b) => a + b, 0);
}

function renderBetBoard(highlightDigit = null) {
  el.betBoard.innerHTML = '';
  for (const d of BOARD_DIGITS) {
    const amt = state.boardBets[String(d)] || 0;
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'digit-card';
    if (amt > 0) card.classList.add('has-bet');
    if (highlightDigit !== null && Number(highlightDigit) === d) {
      card.classList.add('winner-glow');
    }
    card.dataset.digit = String(d);
    card.innerHTML = `
      <div class="digit-face">${d}</div>
      <div class="digit-stake">${amt > 0 ? amt : ''}</div>
    `;
    card.addEventListener('click', () => addChipToDigit(d));
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      removeChipFromDigit(d);
    });
    el.betBoard.appendChild(card);
  }
  updatePlayReadout();
}

function updatePlayReadout() {
  const draftTotal = getBoardTotal();
  const submitted = state.gameState?.currentRoundPlay || 0;
  el.hudPlayAmt.textContent = String(draftTotal > 0 ? draftTotal : submitted);
}

function addChipToDigit(digit) {
  if (state.gameState?.betsLocked) {
    setBanner('Bets locked for current draw!', 'warn');
    casinoAudio.playError();
    return;
  }
  const key = String(digit);
  const currentTotal = getBoardTotal();
  const nextTotal = currentTotal + state.selectedChip;
  if (state.user && nextTotal > state.user.balance) {
    setBanner('Insufficient balance for this chip!', 'error');
    casinoAudio.playError();
    return;
  }
  state.boardBets[key] = (state.boardBets[key] || 0) + state.selectedChip;
  casinoAudio.playChip();
  renderBetBoard();
  setBanner(`Added ${state.selectedChip} on #${digit} (Total: ${nextTotal})`);
}

function removeChipFromDigit(digit) {
  const key = String(digit);
  if ((state.boardBets[key] || 0) <= 0) return;
  state.boardBets[key] = Math.max(0, state.boardBets[key] - state.selectedChip);
  casinoAudio.playChip();
  renderBetBoard();
}

function renderHistory(history = []) {
  el.historyGrid.innerHTML = '';
  history.slice(0, 8).forEach((item, idx) => {
    const cell = document.createElement('div');
    cell.className = 'hist-cell';
    const timeStr = item.drawTimestamp ? formatShortTime(item.drawTimestamp) : '--:--';
    const color = DIGIT_COLORS[item.winningNumber] || '#cbd5e1';
    cell.innerHTML = `
      <span class="hist-time ${idx === 0 ? 'latest' : ''}">${timeStr}</span>
      <span class="hist-num" style="background:${color}">${item.winningNumber}</span>
    `;
    el.historyGrid.appendChild(cell);
  });
}

function renderTimerAndHud(gs) {
  if (!gs) return;
  state.gameState = gs;
  el.hudGameId.textContent = String(gs.currentGameId);
  el.hudDrawTime.textContent = gs.drawTimeLabel || '--:--';
  el.hudTimer.textContent = formatClock(gs.remainingSeconds);
  el.hudTimer.classList.toggle('locked', Boolean(gs.betsLocked));

  const pct = gs.drawIntervalSeconds > 0
    ? Math.max(0, Math.min(100, (gs.remainingSeconds / gs.drawIntervalSeconds) * 100))
    : 0;
  el.hudTimerBar.style.width = `${pct}%`;

  const betBtn = document.getElementById('btn-bet');
  if (betBtn) {
    betBtn.disabled = Boolean(gs.betsLocked);
  }
  updatePlayReadout();
}

async function refreshUserAndTickets() {
  if (!state.token) return;
  try {
    const [meRes, ticketsRes] = await Promise.all([
      api('/api/auth/me'),
      api('/api/tickets?limit=60'),
    ]);
    state.user = meRes.user;
    state.tickets = ticketsRes.tickets || [];
    state.ledger = ticketsRes.ledger || [];
    applyUserToUI();
    renderMiniTickets();
    renderHubTables();
  } catch (err) {
    if (err.status === 401) {
      handleLogoutLocal();
    }
  }
}

function applyUserToUI() {
  if (!state.user) return;
  el.hudRetailer.textContent = state.user.retailerCode;
  el.hudBalance.textContent = String(state.user.balance);
  const s = state.user.settings || {};
  casinoAudio.enabled = s.soundEnabled !== false;
  casinoAudio.voiceEnabled = Boolean(s.voiceEnabled);
  document.getElementById('btn-sound-quick').textContent = casinoAudio.enabled ? '🔊' : '🔇';

  document.getElementById('set-auto-bet').checked = Boolean(s.autoBet);
  document.getElementById('set-auto-claim').checked = s.autoClaim !== false;
  document.getElementById('set-print-ticket').checked = s.printTicket !== false;
  document.getElementById('set-print-claim').checked = s.printClaim !== false;
  document.getElementById('set-print-cancel').checked = s.printCancel !== false;
  document.getElementById('set-sound').checked = s.soundEnabled !== false;
  document.getElementById('set-voice').checked = Boolean(s.voiceEnabled);
  document.getElementById('set-printer-type').value = s.printerType || 'Bluetooth Printer';
}

function renderMiniTickets() {
  const list = el.miniTicketsList;
  const active = state.tickets.slice(0, 6);
  if (active.length === 0) {
    list.innerHTML = '<div class="empty-note">Place chips and click BET</div>';
    return;
  }
  list.innerHTML = '';
  for (const t of active) {
    const row = document.createElement('div');
    row.className = 'mini-ticket-row';
    const picks = Object.entries(t.bets).map(([k, v]) => `#${k}:${v}`).join(' ');
    row.innerHTML = `
      <span><strong>${t.ticketNo}</strong> (${picks})</span>
      <span class="badge-status st-${t.status}">${t.status}${t.payout > 0 ? ` +${t.payout}` : ''}</span>
    `;
    row.title = 'Click to fill Ticket No or view receipt';
    row.addEventListener('click', () => {
      el.claimInput.value = t.ticketNo;
      showReceiptModal(t, 'TICKET COPY');
    });
    list.appendChild(row);
  }
}

function renderHubTables() {
  if (!state.user) return;
  document.getElementById('hub-code').textContent = state.user.retailerCode;
  document.getElementById('hub-balance').textContent = String(state.user.balance);
  document.getElementById('hub-wagered').textContent = String(state.user.totalWagered || 0);
  document.getElementById('hub-won').textContent = String(state.user.totalWon || 0);

  const tbody = document.getElementById('tickets-table-body');
  tbody.innerHTML = '';
  for (const t of state.tickets) {
    const tr = document.createElement('tr');
    const picks = Object.entries(t.bets).map(([k, v]) => `${k}(${v})`).join(', ');
    let actions = `<button type="button" class="tbl-btn view" data-act="view">Receipt</button>`;
    if (t.status === 'WON') {
      actions += `<button type="button" class="tbl-btn claim" data-act="claim">Claim</button>`;
    }
    if (t.status === 'PENDING') {
      actions += `<button type="button" class="tbl-btn cancel" data-act="cancel">Cancel</button>`;
    }
    tr.innerHTML = `
      <td><strong>${t.ticketNo}</strong></td>
      <td>${t.gameId}</td>
      <td>${picks}</td>
      <td>${t.totalStake}</td>
      <td>${t.winningNumber !== null ? t.winningNumber : '-'}</td>
      <td>${t.payout || 0}</td>
      <td><span class="badge-status st-${t.status}">${t.status}</span></td>
      <td>${actions}</td>
    `;
    tr.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.dataset.act;
        if (act === 'view') showReceiptModal(t, 'TICKET RECEIPT');
        if (act === 'claim') await claimTicketByNo(t.ticketNo);
        if (act === 'cancel') await cancelTicketByNo(t.ticketNo);
      });
    });
    tbody.appendChild(tr);
  }

  const lbody = document.getElementById('ledger-table-body');
  lbody.innerHTML = '';
  for (const l of state.ledger) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${formatShortTime(l.timestamp)}</td>
      <td>${l.type}</td>
      <td style="color:${l.amount >= 0 ? '#54ff6b' : '#ff8a8a'};font-weight:800;">${l.amount >= 0 ? `+${l.amount}` : l.amount}</td>
      <td>${l.balanceAfter}</td>
      <td>${l.note || ''}</td>
    `;
    lbody.appendChild(tr);
  }
}

function showReceiptModal(ticket, title = 'TICKET RECEIPT') {
  const picksRows = Object.entries(ticket.bets)
    .map(([k, v]) => `<div class="receipt-row"><span>Digit #${k}</span><span>${v} chips</span></div>`)
    .join('');
  document.getElementById('receipt-content').innerHTML = `
    <h4>PLAY GOLDEN CASINO<br/>${title}</h4>
    <div class="receipt-row"><span>Retailer:</span><strong>${ticket.retailerCode}</strong></div>
    <div class="receipt-row"><span>Ticket No:</span><strong>${ticket.ticketNo}</strong></div>
    <div class="receipt-row"><span>Game ID:</span><strong>${ticket.gameId}</strong></div>
    <div class="receipt-row"><span>Draw Time:</span><span>${ticket.drawTimeLabel || '-'}</span></div>
    ${ticket.advanceTotal > 1 ? `<div class="receipt-row"><span>Advance:</span><span>${ticket.advanceIndex} of ${ticket.advanceTotal}</span></div>` : ''}
    <hr style="margin:6px 0;border:none;border-top:1px dashed #64748b;" />
    ${picksRows}
    <hr style="margin:6px 0;border:none;border-top:1px dashed #64748b;" />
    <div class="receipt-row"><span>Total Stake:</span><strong>${ticket.totalStake}</strong></div>
    <div class="receipt-row"><span>Status:</span><strong>${ticket.status}</strong></div>
    ${ticket.winningNumber !== null ? `<div class="receipt-row"><span>Draw Result:</span><strong>#${ticket.winningNumber}</strong></div>` : ''}
    ${ticket.payout > 0 ? `<div class="receipt-row"><span>Winning Payout:</span><strong>${ticket.payout} chips</strong></div>` : ''}
    <div style="text-align:center;margin-top:8px;font-size:11px;">For Amusement Only • Printer: ${state.user?.settings?.printerType || 'Bluetooth'}</div>
  `;
  openModal('modal-receipt');
}

let lastCountdownBeep = -1;

function connectSSE() {
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
  if (!state.token) return;

  const onInit = (gs) => {
    renderTimerAndHud(gs);
    renderHistory(gs.history);
    if (gs.lastResult) {
      wheel.snapToDigit(gs.lastResult.winningNumber);
    }
    el.hudWinAmt.textContent = String(gs.lastWin || 0);
  };

  const onTick = (t) => {
    if (!state.gameState) state.gameState = {};
    Object.assign(state.gameState, t);
    renderTimerAndHud(state.gameState);
    if (t.phase === 'BETTING' && t.remainingSeconds <= 5 && t.remainingSeconds >= 1 && t.remainingSeconds !== lastCountdownBeep) {
      lastCountdownBeep = t.remainingSeconds;
      casinoAudio.playCountdownBeep();
    } else if (t.remainingSeconds > 5) {
      lastCountdownBeep = -1;
    }
  };

  const onDrawResult = async (payload) => {
    const winNum = payload.result.winningNumber;
    setBanner(`No more bets! Spinning for Draw #${payload.result.gameId}...`, 'warn');
    casinoAudio.speak('No more bets');

    await wheel.spinToDigit(winNum, Math.max(3500, (payload.spinDurationMs || 6500) - 600));
    renderBetBoard(winNum);

    const freshGs = await api('/api/game/state');
    renderTimerAndHud(freshGs);
    renderHistory(freshGs.history);
    await refreshUserAndTickets();

    el.hudWinAmt.textContent = String(freshGs.lastWin || 0);
    if (freshGs.lastWin > 0) {
      casinoAudio.playWin();
      setBanner(`Result #${winNum}! YOU WON ${freshGs.lastWin} CHIPS!`);
    } else {
      casinoAudio.playChime();
      setBanner(`Draw #${payload.result.gameId} Result: ${winNum}`);
    }
  };

  const onRoundStarted = async (gs) => {
    renderTimerAndHud(gs);
    renderBetBoard();
    setBanner('Place your chips');
    casinoAudio.speak('Place your chips');

    if (state.user?.settings?.autoBet && state.previousBets) {
      const hasAny = Object.values(state.previousBets).some((v) => v > 0);
      if (hasAny) {
        state.boardBets = { ...state.previousBets };
        renderBetBoard();
        await submitBet(1, true);
      }
    }
  };

  if (state.useLocalFallback) {
    const unsub = localBackend.subscribe(state.user?.retailerCode || null, (event, payload) => {
      if (event === 'init') onInit(payload);
      if (event === 'tick') onTick(payload);
      if (event === 'draw_result') onDrawResult(payload);
      if (event === 'round_started') onRoundStarted(payload);
    });
    state.sse = { close: unsub };
    return;
  }

  const es = new EventSource(`/api/stream?token=${encodeURIComponent(state.token)}`);
  state.sse = es;

  es.addEventListener('init', (ev) => onInit(JSON.parse(ev.data)));
  es.addEventListener('tick', (ev) => onTick(JSON.parse(ev.data)));
  es.addEventListener('draw_result', (ev) => onDrawResult(JSON.parse(ev.data)));
  es.addEventListener('round_started', (ev) => onRoundStarted(JSON.parse(ev.data)));
}

async function submitBet(advanceDraws = 1, isAutoBet = false) {
  const total = getBoardTotal();
  if (total <= 0) {
    setBanner('Select a chip and click numbers 1-0 first!', 'warn');
    casinoAudio.playError();
    return false;
  }
  try {
    const res = await api('/api/game/bet', {
      method: 'POST',
      body: JSON.stringify({ bets: state.boardBets, advanceDraws }),
    });
    state.previousBets = { ...state.boardBets };
    state.boardBets = createEmptyBets();
    renderBetBoard();
    await refreshUserAndTickets();
    const freshGs = await api('/api/game/state');
    renderTimerAndHud(freshGs);

    casinoAudio.playChime();
    const firstTicket = res.tickets[0];
    el.claimInput.value = firstTicket.ticketNo;
    setBanner(
      advanceDraws > 1
        ? `Advance Bet OK! ${advanceDraws} tickets (${res.totalCost} chips)`
        : `${isAutoBet ? 'Auto ' : ''}Bet Placed! Ticket: ${firstTicket.ticketNo}`
    );

    if (!isAutoBet && state.user?.settings?.printTicket) {
      showReceiptModal(firstTicket, advanceDraws > 1 ? `ADVANCE TICKET (1/${advanceDraws})` : 'BET TICKET');
    }
    return true;
  } catch (err) {
    setBanner(err.message, 'error');
    casinoAudio.playError();
    return false;
  }
}

async function claimTicketByNo(ticketNo) {
  try {
    const res = await api('/api/tickets/claim', {
      method: 'POST',
      body: JSON.stringify({ ticketNo }),
    });
    casinoAudio.playWin();
    setBanner(`CLAIMED ${res.payout} CHIPS! (${res.ticket.ticketNo})`);
    el.hudWinAmt.textContent = String(res.payout);
    await refreshUserAndTickets();
    if (state.user?.settings?.printClaim) {
      showReceiptModal(res.ticket, 'WIN CLAIM RECEIPT');
    }
  } catch (err) {
    setBanner(err.message, 'error');
    casinoAudio.playError();
  }
}

async function cancelTicketByNo(ticketNo) {
  try {
    const res = await api('/api/tickets/cancel', {
      method: 'POST',
      body: JSON.stringify({ ticketNo }),
    });
    casinoAudio.playChime();
    setBanner(`Ticket ${res.ticket.ticketNo} cancelled (+${res.refunded} refunded)`);
    await refreshUserAndTickets();
    if (state.user?.settings?.printCancel) {
      showReceiptModal(res.ticket, 'CANCELLED TICKET RECEIPT');
    }
  } catch (err) {
    setBanner(err.message, 'error');
    casinoAudio.playError();
  }
}

// ==================== ADVANCE DRAW MODAL ====================
async function openAdvanceModal() {
  if (getBoardTotal() <= 0) {
    setBanner('Place chips on 1-0 before opening Advance Draw!', 'warn');
    casinoAudio.playError();
    return;
  }
  await refreshAdvanceDrawsPreview();
  openModal('modal-advance');
}

async function refreshAdvanceDrawsPreview() {
  const count = state.advanceCount;
  const data = await api(`/api/game/upcoming?count=${count}`);
  const list = document.getElementById('advance-draw-list');
  list.innerHTML = '';
  for (const d of data.draws) {
    const row = document.createElement('div');
    row.className = 'adv-draw-item';
    row.innerHTML = `<span>#${d.index} • Game ID ${d.gameId}</span><span>${d.drawTimeLabel}</span>`;
    list.appendChild(row);
  }
  const boardTotal = getBoardTotal();
  document.getElementById('advance-summary').textContent =
    `Board Stake: ${boardTotal} × ${count} draws = ${boardTotal * count} chips`;
}

// ==================== ANDAR BAHAR ====================
async function playAndarBahar(side) {
  try {
    const res = await api('/api/andar-bahar/play', {
      method: 'POST',
      body: JSON.stringify({ side, stake: state.abStake }),
    });
    const r = res.round;
    const jokerEl = document.getElementById('ab-joker-card');
    jokerEl.textContent = r.joker.label;
    jokerEl.className = `playing-card ${r.joker.isRed ? 'red' : ''}`;

    const renderCards = (containerId, cards) => {
      const box = document.getElementById(containerId);
      box.innerHTML = '';
      for (const c of cards) {
        const div = document.createElement('div');
        div.className = `playing-card ${c.isRed ? 'red' : ''}`;
        div.textContent = c.label;
        box.appendChild(div);
      }
    };
    renderCards('ab-andar-cards', r.andarCards);
    renderCards('ab-bahar-cards', r.baharCards);

    document.getElementById('ab-lane-andar').classList.toggle('winner', r.winner === 'ANDAR');
    document.getElementById('ab-lane-bahar').classList.toggle('winner', r.winner === 'BAHAR');

    const banner = document.getElementById('ab-result-banner');
    if (r.payout > 0) {
      casinoAudio.playWin();
      banner.textContent = `Joker ${r.joker.label} matched on ${r.winner}! YOU WON ${r.payout} CHIPS!`;
      banner.className = 'status-banner';
    } else {
      casinoAudio.playChime();
      banner.textContent = `Joker ${r.joker.label} matched on ${r.winner}. Better luck next hand!`;
      banner.className = 'status-banner warn';
    }

    await refreshUserAndTickets();
    await loadAndarBaharHistory();
  } catch (err) {
    casinoAudio.playError();
    const banner = document.getElementById('ab-result-banner');
    banner.textContent = err.message;
    banner.className = 'status-banner error';
  }
}

async function loadAndarBaharHistory() {
  try {
    const data = await api('/api/andar-bahar/history');
    const list = document.getElementById('ab-history-list');
    list.innerHTML = '';
    for (const h of data.history || []) {
      const pill = document.createElement('div');
      pill.className = 'ab-hist-pill';
      pill.textContent = `Joker ${h.joker} → ${h.winner} (${h.payout > 0 ? `+${h.payout}` : `-${h.stake}`})`;
      list.appendChild(pill);
    }
  } catch {
    // Ignore
  }
}

// ==================== VIEW & MODAL HELPERS ====================
function switchView(viewName) {
  document.querySelectorAll('.game-view').forEach((v) => v.classList.remove('active'));
  document.getElementById(`view-${viewName}`).classList.add('active');
  document.querySelectorAll('.switcher-card').forEach((c) => {
    c.classList.toggle('active', c.dataset.view === viewName);
  });
  if (viewName === 'andarbahar') loadAndarBaharHistory();
  if (viewName === 'casino') refreshUserAndTickets();
}

function openModal(id) {
  document.getElementById(id).classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

function enterGameScreen(user, bonusAwarded = 0, options = {}) {
  state.user = user;
  el.loginScreen.classList.add('hidden');
  el.gameScreen.classList.remove('hidden');
  applyUserToUI();
  renderBetBoard();
  connectSSE();
  refreshUserAndTickets();
  casinoAudio.unlock();
  casinoAudio.playLoginFanfare();
  setTimeout(() => casinoAudio.speak('Place your chips'), 520);
  if (bonusAwarded > 0) {
    setBanner(`Welcome ${user.retailerCode}! +${bonusAwarded} Free Login Chips added!`);
  } else {
    setBanner('Place your chips');
  }
  if (options.isFreshLogin && localStorage.getItem('pgc_skip_tutorial') !== '1') {
    requestAnimationFrame(() => startTutorial(0));
  }
}

function handleLogoutLocal() {
  state.token = null;
  state.user = null;
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
  localStorage.removeItem('pgc_token');
  sessionStorage.removeItem('pgc_token');
  el.gameScreen.classList.add('hidden');
  el.loginScreen.classList.remove('hidden');
}

// ==================== EVENT WIRING ====================
function wireEvents() {
  // Auth mode tabs
  document.querySelectorAll('.auth-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.authMode = tab.dataset.authMode;
      document.querySelectorAll('.auth-tab').forEach((t) => t.classList.toggle('active', t === tab));
      const isReg = state.authMode === 'register';
      el.displayNameGroup.style.display = isReg ? 'block' : 'none';
      el.authSubmitBtn.textContent = isReg ? 'REGISTER & PLAY' : 'LOGIN';
      el.authStatusMsg.textContent = '';
    });
  });

  el.demoFillBtn.addEventListener('click', () => {
    el.authCode.value = 'R001';
    el.authPassword.value = '1234';
    el.authStatusMsg.textContent = 'Demo credentials filled (R001 / 1234). Click LOGIN!';
    el.authStatusMsg.classList.remove('error');
  });

  el.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    casinoAudio.unlock();
    const retailerCode = el.authCode.value.trim();
    const password = el.authPassword.value;
    const displayName = el.authDisplayName.value.trim();
    const rememberMe = el.authRemember.checked;

    el.authStatusMsg.textContent = 'Connecting to server...';
    el.authStatusMsg.classList.remove('error');

    try {
      const endpoint = state.authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const data = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify({ retailerCode, password, displayName, rememberMe }),
      });
      state.token = data.token;
      if (rememberMe) {
        localStorage.setItem('pgc_remembered_code', data.user.retailerCode);
      } else {
        localStorage.removeItem('pgc_remembered_code');
      }
      enterGameScreen(data.user, data.bonusAwarded || 0, { isFreshLogin: true });
    } catch (err) {
      el.authStatusMsg.textContent = err.message;
      el.authStatusMsg.classList.add('error');
      casinoAudio.playError();
    }
  });

  // Chips selection
  document.getElementById('chips-rack').addEventListener('click', (e) => {
    const btn = e.target.closest('.chip');
    if (!btn) return;
    state.selectedChip = Number(btn.dataset.chip);
    document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === btn));
    casinoAudio.playChip();
  });

  // Action buttons
  document.getElementById('btn-clear').addEventListener('click', () => {
    state.boardBets = createEmptyBets();
    renderBetBoard();
    casinoAudio.playChime();
    setBanner('Cleared.');
  });

  document.getElementById('btn-double').addEventListener('click', () => {
    const total = getBoardTotal();
    if (total <= 0) {
      setBanner('Place chips first to double!', 'warn');
      return;
    }
    if (state.user && total * 2 > state.user.balance) {
      setBanner('Insufficient balance to double!', 'error');
      casinoAudio.playError();
      return;
    }
    for (const d of BOARD_DIGITS) {
      state.boardBets[String(d)] *= 2;
    }
    renderBetBoard();
    casinoAudio.playChime();
    setBanner('Multiplied.');
  });

  document.getElementById('btn-repeat').addEventListener('click', () => {
    if (!state.previousBets) {
      setBanner('No previous bet to repeat yet.', 'warn');
      return;
    }
    const prevTotal = Object.values(state.previousBets).reduce((a, b) => a + b, 0);
    if (state.user && prevTotal > state.user.balance) {
      setBanner('Insufficient balance to repeat previous bet!', 'error');
      casinoAudio.playError();
      return;
    }
    state.boardBets = { ...state.previousBets };
    renderBetBoard();
    casinoAudio.playChime();
    setBanner(`Repeated previous bet (${prevTotal} chips).`);
  });

  document.getElementById('btn-bet').addEventListener('click', () => submitBet(1));
  document.getElementById('btn-advance').addEventListener('click', openAdvanceModal);
  document.getElementById('btn-info').addEventListener('click', () => {
    casinoAudio.playChime();
    openModal('modal-info');
  });
  document.getElementById('btn-guide').addEventListener('click', () => startTutorial(0));
  document.getElementById('btn-wallet').addEventListener('click', () => openWalletModal('deposit'));
  document.getElementById('btn-hub-wallet').addEventListener('click', () => openWalletModal('deposit'));
  document.getElementById('btn-settings').addEventListener('click', () => {
    casinoAudio.playChime();
    openModal('modal-settings');
  });
  document.getElementById('btn-open-ledger').addEventListener('click', () => switchView('casino'));

  el.claimBtn.addEventListener('click', () => {
    const tNo = el.claimInput.value.trim();
    if (!tNo) {
      setBanner('Enter a Ticket No to claim.', 'warn');
      return;
    }
    claimTicketByNo(tNo);
  });

  document.getElementById('btn-sound-quick').addEventListener('click', async () => {
    const nextSound = !casinoAudio.enabled;
    casinoAudio.enabled = nextSound;
    document.getElementById('set-sound').checked = nextSound;
    document.getElementById('btn-sound-quick').textContent = nextSound ? '🔊' : '🔇';
    if (state.token) {
      await api('/api/settings', { method: 'PUT', body: JSON.stringify({ soundEnabled: nextSound }) }).catch(() => {});
    }
  });

  const toggleFs = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  };
  document.getElementById('btn-fullscreen').addEventListener('click', toggleFs);
  document.getElementById('login-fullscreen-btn').addEventListener('click', toggleFs);
  document.getElementById('login-reset-btn').addEventListener('click', () => el.loginForm.reset());

  document.getElementById('btn-logout').addEventListener('click', async () => {
    if (state.token) {
      await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    }
    handleLogoutLocal();
  });

  // Switcher views
  document.querySelectorAll('.switcher-card').forEach((c) => {
    c.addEventListener('click', () => switchView(c.dataset.view));
  });
  document.querySelectorAll('[data-switch-view]').forEach((b) => {
    b.addEventListener('click', () => switchView(b.dataset.switchView));
  });

  // Modal closes (close button + backdrop click)
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop.id);
    });
  });

  // Advance Modal controls
  document.getElementById('advance-count-row').addEventListener('click', async (e) => {
    const btn = e.target.closest('.adv-num-btn');
    if (!btn) return;
    document.querySelectorAll('.adv-num-btn').forEach((b) => b.classList.toggle('active', b === btn));
    const val = btn.dataset.adv;
    const customWrap = document.getElementById('advance-custom-wrap');
    if (val === 'custom') {
      customWrap.classList.remove('hidden');
      state.advanceCount = Math.min(20, Math.max(1, Number(document.getElementById('advance-custom-input').value) || 3));
    } else {
      customWrap.classList.add('hidden');
      state.advanceCount = Number(val);
    }
    await refreshAdvanceDrawsPreview();
  });

  document.getElementById('advance-custom-input').addEventListener('input', async (e) => {
    state.advanceCount = Math.min(20, Math.max(1, Number(e.target.value) || 1));
    await refreshAdvanceDrawsPreview();
  });

  document.getElementById('btn-adv-current').addEventListener('click', async () => {
    closeModal('modal-advance');
    await submitBet(1);
  });

  document.getElementById('btn-adv-confirm').addEventListener('click', async () => {
    const ok = await submitBet(state.advanceCount);
    if (ok) closeModal('modal-advance');
  });

  // Settings Save
  document.getElementById('btn-save-settings').addEventListener('click', async () => {
    const payload = {
      autoBet: document.getElementById('set-auto-bet').checked,
      autoClaim: document.getElementById('set-auto-claim').checked,
      printTicket: document.getElementById('set-print-ticket').checked,
      printClaim: document.getElementById('set-print-claim').checked,
      printCancel: document.getElementById('set-print-cancel').checked,
      soundEnabled: document.getElementById('set-sound').checked,
      voiceEnabled: document.getElementById('set-voice').checked,
      printerType: document.getElementById('set-printer-type').value,
    };
    const res = await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    state.user.settings = res.settings;
    applyUserToUI();
    document.getElementById('settings-msg').textContent = 'Settings saved successfully!';
    setTimeout(() => {
      document.getElementById('settings-msg').textContent = '';
      closeModal('modal-settings');
    }, 600);
  });

  // Demo Wallet tabs, presets & forms
  document.querySelectorAll('[data-wallet-tab]').forEach((tab) => {
    tab.addEventListener('click', () => {
      casinoAudio.playChip();
      switchWalletTab(tab.dataset.walletTab);
    });
  });

  document.querySelectorAll('[data-deposit-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      casinoAudio.playChip();
      document.getElementById('wallet-deposit-amt').value = btn.dataset.depositPreset;
    });
  });

  document.querySelectorAll('[data-withdraw-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      casinoAudio.playChip();
      const val = btn.dataset.withdrawPreset === 'max'
        ? Math.max(1, state.user?.balance || 0)
        : btn.dataset.withdrawPreset;
      document.getElementById('wallet-withdraw-amt').value = String(val);
    });
  });

  document.getElementById('wallet-deposit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = Number(document.getElementById('wallet-deposit-amt').value);
    const method = document.getElementById('wallet-deposit-method').value;
    const note = document.getElementById('wallet-deposit-note').value;
    const statusEl = document.getElementById('wallet-status-msg');
    try {
      const res = await api('/api/wallet/deposit', {
        method: 'POST',
        body: JSON.stringify({ amount, method, note }),
      });
      casinoAudio.playCoin(false);
      statusEl.textContent = `Demo Deposit OK! +${res.amount} chips (${res.refId})`;
      statusEl.classList.remove('error');
      document.getElementById('wallet-deposit-note').value = '';
      renderWalletData(res.wallet);
      await refreshUserAndTickets();
      setBanner(`Demo Deposit +${res.amount} chips added!`);
    } catch (err) {
      casinoAudio.playError();
      statusEl.textContent = err.message;
      statusEl.classList.add('error');
    }
  });

  document.getElementById('wallet-withdraw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = Number(document.getElementById('wallet-withdraw-amt').value);
    const method = document.getElementById('wallet-withdraw-method').value;
    const destination = document.getElementById('wallet-withdraw-dest').value;
    const statusEl = document.getElementById('wallet-status-msg');
    try {
      const res = await api('/api/wallet/withdraw', {
        method: 'POST',
        body: JSON.stringify({ amount, method, destination }),
      });
      casinoAudio.playCoin(true);
      statusEl.textContent = `Demo Withdrawal OK! -${res.amount} chips to ${res.destination} (${res.refId})`;
      statusEl.classList.remove('error');
      renderWalletData(res.wallet);
      await refreshUserAndTickets();
      setBanner(`Demo Withdrawal -${res.amount} chips processed!`);
    } catch (err) {
      casinoAudio.playError();
      statusEl.textContent = err.message;
      statusEl.classList.add('error');
    }
  });

  // Print receipt
  document.getElementById('btn-print-receipt').addEventListener('click', () => window.print());

  // Andar Bahar
  document.querySelectorAll('.ab-stake-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.abStake = Number(btn.dataset.abStake);
      document.querySelectorAll('.ab-stake-btn').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
  document.getElementById('ab-bet-andar').addEventListener('click', () => playAndarBahar('ANDAR'));
  document.getElementById('ab-bet-bahar').addEventListener('click', () => playAndarBahar('BAHAR'));

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const tutOverlay = document.getElementById('tutorial-overlay');
    if (tutOverlay && !tutOverlay.classList.contains('hidden')) {
      if (e.key === 'Escape') closeTutorial();
      if (e.key === 'ArrowRight') nextTutorialStep();
      if (e.key === 'ArrowLeft') prevTutorialStep();
      return;
    }
    if (e.key === 'Escape') {
      const openModalEl = document.querySelector('.modal-backdrop:not(.hidden)');
      if (openModalEl) {
        closeModal(openModalEl.id);
        return;
      }
    }
    if (el.gameScreen.classList.contains('hidden')) return;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (/^[0-9]$/.test(e.key)) {
      addChipToDigit(Number(e.key));
    } else if (e.key.toLowerCase() === 'd') {
      document.getElementById('btn-double').click();
    } else if (e.key.toLowerCase() === 'r') {
      document.getElementById('btn-repeat').click();
    } else if (e.key.toLowerCase() === 'c') {
      document.getElementById('btn-clear').click();
    } else if (e.key === 'Enter') {
      document.getElementById('btn-bet').click();
    }
  });

  // Tutorial modal buttons
  document.getElementById('tut-skip-btn').addEventListener('click', closeTutorial);
  document.getElementById('tut-prev-btn').addEventListener('click', prevTutorialStep);
  document.getElementById('tut-next-btn').addEventListener('click', nextTutorialStep);
  document.getElementById('tutorial-overlay').addEventListener('click', (e) => {
    if (e.target.id === 'tutorial-overlay') nextTutorialStep();
  });
  window.addEventListener('resize', () => {
    if (tutorialState.active) positionTutorialStep();
  });
}

async function openWalletModal(initialTab = 'deposit') {
  casinoAudio.playChime();
  switchWalletTab(initialTab);
  document.getElementById('wallet-status-msg').textContent = '';
  openModal('modal-wallet');
  try {
    const wallet = await api('/api/wallet');
    renderWalletData(wallet);
  } catch (err) {
    const statusEl = document.getElementById('wallet-status-msg');
    statusEl.textContent = err.message;
    statusEl.classList.add('error');
  }
}

function switchWalletTab(tab) {
  document.querySelectorAll('[data-wallet-tab]').forEach((b) => {
    b.classList.toggle('active', b.dataset.walletTab === tab);
  });
  document.getElementById('wallet-deposit-form').classList.toggle('hidden', tab !== 'deposit');
  document.getElementById('wallet-withdraw-form').classList.toggle('hidden', tab !== 'withdraw');
}

function renderWalletData(wallet) {
  if (!wallet) return;
  document.getElementById('wallet-balance-val').textContent = String(wallet.balance);
  document.getElementById('wallet-deposited-val').textContent = String(wallet.totalDeposited || 0);
  document.getElementById('wallet-withdrawn-val').textContent = String(wallet.totalWithdrawn || 0);

  const tbody = document.getElementById('wallet-tx-body');
  tbody.innerHTML = '';
  if (!wallet.transactions || wallet.transactions.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-note">No demo wallet transactions yet</td></tr>';
    return;
  }
  for (const tx of wallet.transactions) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${formatShortTime(tx.timestamp)}</td>
      <td>${tx.type}</td>
      <td style="color:${tx.amount >= 0 ? '#54ff6b' : '#ff8a8a'};font-weight:800;">${tx.amount >= 0 ? `+${tx.amount}` : tx.amount}</td>
      <td>${tx.balanceAfter}</td>
      <td>${tx.note || ''}</td>
    `;
    tbody.appendChild(tr);
  }
}

// ==================== STEP-BY-STEP HAND TUTORIAL ====================
const TUTORIAL_STEPS = [
  {
    selector: '#chips-rack',
    title: 'Choose Your Chip',
    desc: 'Tap any chip (1, 2, 5, 10, 20, 50, 100, or 500) to select your stake amount per tap.',
    handAnchor: 'center',
  },
  {
    selector: '#bet-board',
    title: 'Place Chips on Numbers (1–0)',
    desc: 'Tap any number card from 1 to 0 to place chips. Right-click a card to remove chips.',
    handAnchor: 'center',
  },
  {
    selector: '.action-buttons',
    title: 'Quick Controls & Advance Draw',
    desc: 'Use DOUBLE to 2× your board, REPEAT for your last bet, CLEAR to reset, or ADVANCE to enter 2–20 upcoming draws.',
    handAnchor: 'left',
  },
  {
    selector: '#btn-bet',
    title: 'Submit & Lock Your Bet',
    desc: 'Click BET before the last 5 seconds lock window to confirm your numbers and generate your Ticket No.',
    handAnchor: 'center',
  },
  {
    selector: '.center-panel',
    title: 'Watch the Timer & Spin Wheel',
    desc: 'Every 2 minutes when the timer hits 00:00, the wheel spins to a winning digit (0–9) and pays 9× straight!',
    handAnchor: 'bottom',
  },
  {
    selector: '.claim-group',
    title: 'Claim Wins & Switch Games',
    desc: 'With Auto Claim ON, wins credit automatically. When OFF, enter your Ticket No here and click CLAIM! Switch to Andar Bahar or Golden Casino Ledger anytime.',
    handAnchor: 'center',
  },
];

const tutorialState = { active: false, index: 0 };

function startTutorial(stepIndex = 0) {
  switchView('spin2win');
  tutorialState.active = true;
  tutorialState.index = stepIndex;
  document.getElementById('tut-dont-show').checked = localStorage.getItem('pgc_skip_tutorial') === '1';
  document.getElementById('tutorial-overlay').classList.remove('hidden');
  renderTutorialDots();
  positionTutorialStep();
}

function closeTutorial() {
  tutorialState.active = false;
  if (document.getElementById('tut-dont-show').checked) {
    localStorage.setItem('pgc_skip_tutorial', '1');
  } else {
    localStorage.removeItem('pgc_skip_tutorial');
  }
  document.getElementById('tutorial-overlay').classList.add('hidden');
}

function nextTutorialStep() {
  if (tutorialState.index >= TUTORIAL_STEPS.length - 1) {
    closeTutorial();
    casinoAudio.playWin();
    setBanner('You are ready! Place your chips to play!');
    return;
  }
  tutorialState.index += 1;
  casinoAudio.playChip();
  positionTutorialStep();
}

function prevTutorialStep() {
  if (tutorialState.index <= 0) return;
  tutorialState.index -= 1;
  casinoAudio.playChip();
  positionTutorialStep();
}

function renderTutorialDots() {
  const dotsEl = document.getElementById('tut-dots');
  dotsEl.innerHTML = '';
  TUTORIAL_STEPS.forEach((_, i) => {
    const dot = document.createElement('span');
    dot.className = 'tut-dot' + (i === tutorialState.index ? ' active' : '');
    dotsEl.appendChild(dot);
  });
}

function positionTutorialStep() {
  const step = TUTORIAL_STEPS[tutorialState.index];
  const target = document.querySelector(step.selector);
  if (!target) return;

  target.scrollIntoView({ block: 'nearest', inline: 'nearest' });

  const rect = target.getBoundingClientRect();
  const pad = 6;
  const spotLeft = Math.max(4, rect.left - pad);
  const spotTop = Math.max(4, rect.top - pad);
  const spotWidth = Math.min(window.innerWidth - spotLeft - 4, rect.width + pad * 2);
  const spotHeight = Math.min(window.innerHeight - spotTop - 4, rect.height + pad * 2);

  const spotlight = document.getElementById('tutorial-spotlight');
  spotlight.style.left = `${spotLeft}px`;
  spotlight.style.top = `${spotTop}px`;
  spotlight.style.width = `${spotWidth}px`;
  spotlight.style.height = `${spotHeight}px`;

  // Position pointing hand directly on the highlighted element
  const hand = document.getElementById('tutorial-hand');
  let handX = rect.left + rect.width * 0.5;
  let handY = rect.top + rect.height * 0.55;
  if (step.handAnchor === 'left') handX = rect.left + Math.min(80, rect.width * 0.25);
  if (step.handAnchor === 'bottom') handY = rect.top + rect.height * 0.72;
  hand.style.left = `${Math.min(window.innerWidth - 36, Math.max(24, handX))}px`;
  hand.style.top = `${Math.min(window.innerHeight - 44, Math.max(24, handY))}px`;

  // Update card text
  document.getElementById('tut-step-badge').textContent = `STEP ${tutorialState.index + 1} OF ${TUTORIAL_STEPS.length}`;
  document.getElementById('tut-title').textContent = step.title;
  document.getElementById('tut-desc').textContent = step.desc;
  document.getElementById('tut-prev-btn').disabled = tutorialState.index === 0;
  document.getElementById('tut-next-btn').textContent =
    tutorialState.index === TUTORIAL_STEPS.length - 1 ? 'Start Playing!' : 'Next →';
  renderTutorialDots();

  // Position floating instruction card cleanly without overlapping the spotlight
  const card = document.getElementById('tutorial-card');
  const cardW = Math.min(370, window.innerWidth - 24);
  const cardH = card.offsetHeight || 195;
  const margin = 16;

  let cardTop;
  if (rect.bottom + margin + cardH <= window.innerHeight - 10) {
    cardTop = rect.bottom + margin;
  } else if (rect.top - margin - cardH >= 10) {
    cardTop = rect.top - margin - cardH;
  } else {
    cardTop = Math.max(12, window.innerHeight - cardH - 14);
  }

  let cardLeft = rect.left + rect.width / 2 - cardW / 2;
  cardLeft = Math.max(12, Math.min(window.innerWidth - cardW - 12, cardLeft));

  card.style.left = `${cardLeft}px`;
  card.style.top = `${cardTop}px`;
}

async function bootstrap() {
  // Always start at the Login screen whenever the link is opened
  localStorage.removeItem('pgc_token');
  sessionStorage.removeItem('pgc_token');
  el.gameScreen.classList.add('hidden');
  el.loginScreen.classList.remove('hidden');

  const rememberedCode = localStorage.getItem('pgc_remembered_code');
  if (rememberedCode) {
    el.authCode.value = rememberedCode;
  }

  wireEvents();
  await detectBackendMode();
}

bootstrap();
