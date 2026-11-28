import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { GameStore } from '../server/db.js';
import { registerRetailer, loginRetailer, authenticateToken, logoutToken } from '../server/auth.js';
import { Spin2WinEngine, PAYOUT_MULTIPLIER } from '../server/gameEngine.js';
import { createAppServer } from '../server/server.js';

function createTempStore() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgc-test-'));
  const filePath = path.join(tmpDir, 'store.json');
  const store = new GameStore(filePath);
  return {
    store,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

test('Auth: seeded demo user login grants 100 free chips and rejects bad passwords', () => {
  const { store, cleanup } = createTempStore();
  try {
    assert.throws(
      () => loginRetailer(store, { retailerCode: 'R001', password: 'wrong' }),
      /Invalid retailer code or password/
    );

    const loginRes = loginRetailer(store, { retailerCode: 'R001', password: '1234', rememberMe: true });
    assert.equal(loginRes.user.retailerCode, 'R001');
    assert.equal(loginRes.bonusAwarded, 100);
    assert.equal(loginRes.user.balance, 1720);
    assert.ok(loginRes.token);

    const verified = authenticateToken(store, loginRes.token);
    assert.equal(verified.user.retailerCode, 'R001');

    logoutToken(store, loginRes.token);
    assert.equal(authenticateToken(store, loginRes.token), null);
  } finally {
    cleanup();
  }
});

test('Auth: register new retailer prevents duplicates and hashes password', () => {
  const { store, cleanup } = createTempStore();
  try {
    const reg = registerRetailer(store, { retailerCode: 'R099', password: 'secret', displayName: 'Test Terminal' });
    assert.equal(reg.user.retailerCode, 'R099');
    assert.equal(reg.user.balance, 200); // 100 welcome + 100 login bonus
    assert.equal(store.data.users.R099.passwordHash === 'secret', false);

    assert.throws(
      () => registerRetailer(store, { retailerCode: 'R099', password: 'secret' }),
      /already exists/
    );
  } finally {
    cleanup();
  }
});

test('Spin2Win Engine: manual claim workflow, double-claim prevention, and 9x payout', () => {
  const { store, cleanup } = createTempStore();
  const engine = new Spin2WinEngine(store, { autoStart: false, drawIntervalMs: 120_000, lockSeconds: 5 });
  try {
    loginRetailer(store, { retailerCode: 'R001', password: '1234' }); // balance = 1720
    engine.updateSettings(store, 'R001', { autoClaim: false });

    const betRes = engine.placeBet(store, 'R001', {
      bets: { '0': 10, '7': 25 },
      advanceDraws: 1,
    });
    assert.equal(betRes.totalCost, 35);
    assert.equal(betRes.balance, 1685);
    assert.equal(betRes.tickets.length, 1);

    const ticketNo = betRes.tickets[0].ticketNo;
    // Cannot claim pending ticket
    assert.throws(() => engine.claimTicket(store, 'R001', ticketNo), /not finished yet/);

    // Execute draw landing on 7
    const { result } = engine.executeDraw(Date.now(), 7);
    assert.equal(result.winningNumber, 7);
    assert.equal(store.data.tickets[ticketNo].status, 'WON');
    assert.equal(store.data.tickets[ticketNo].payout, 25 * PAYOUT_MULTIPLIER);

    // Claim winning ticket
    const claimRes = engine.claimTicket(store, 'R001', ticketNo);
    assert.equal(claimRes.payout, 225);
    assert.equal(claimRes.balance, 1685 + 225);
    assert.equal(claimRes.ticket.status, 'CLAIMED');

    // Second claim attempt fails
    assert.throws(() => engine.claimTicket(store, 'R001', ticketNo), /already claimed/);
  } finally {
    engine.stop();
    cleanup();
  }
});

test('Spin2Win Engine: advance draws settle sequentially and auto-claim credits balance', () => {
  const { store, cleanup } = createTempStore();
  const engine = new Spin2WinEngine(store, { autoStart: false });
  try {
    loginRetailer(store, { retailerCode: 'R002', password: '1234' }); // balance = 1100
    engine.updateSettings(store, 'R002', { autoClaim: true });

    const adv = engine.placeBet(store, 'R002', {
      bets: { '5': 10 },
      advanceDraws: 3,
    });
    assert.equal(adv.tickets.length, 3);
    assert.equal(adv.totalCost, 30);
    assert.equal(store.data.users.R002.balance, 1070);

    // Draw 1 misses (result 2)
    engine.executeDraw(Date.now(), 2);
    engine.startNextRound(Date.now());
    assert.equal(store.data.tickets[adv.tickets[0].ticketNo].status, 'LOST');
    assert.equal(store.data.users.R002.balance, 1070);

    // Draw 2 hits (result 5 -> +90 auto-claimed)
    engine.executeDraw(Date.now(), 5);
    engine.startNextRound(Date.now());
    assert.equal(store.data.tickets[adv.tickets[1].ticketNo].status, 'CLAIMED');
    assert.equal(store.data.users.R002.balance, 1160);

    // Draw 3 still pending, cancel it for refund (+10)
    const cancelRes = engine.cancelTicket(store, 'R002', adv.tickets[2].ticketNo);
    assert.equal(cancelRes.refunded, 10);
    assert.equal(cancelRes.balance, 1170);
  } finally {
    engine.stop();
    cleanup();
  }
});

test('HTTP Integration: login, game state, bet placement, settings update, and Andar Bahar', async () => {
  const { store, cleanup } = createTempStore();
  const { server } = createAppServer({
    store,
    engineOptions: { autoStart: false, drawIntervalMs: 120_000, lockSeconds: 5 },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Health check
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);

    // Unauthorized access blocked
    const unauth = await fetch(`${baseUrl}/api/tickets`);
    assert.equal(unauth.status, 401);

    // Login R001
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ retailerCode: 'R001', password: '1234', rememberMe: true }),
    });
    assert.equal(loginRes.status, 200);
    const loginData = await loginRes.json();
    const token = loginData.token;
    assert.equal(loginData.user.balance, 1720);

    // Place bet via HTTP
    const betRes = await fetch(`${baseUrl}/api/game/bet`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ bets: { '3': 20 }, advanceDraws: 1 }),
    });
    assert.equal(betRes.status, 201);
    const betData = await betRes.json();
    assert.equal(betData.balance, 1700);
    assert.equal(betData.tickets.length, 1);

    // Update settings
    const setRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ autoClaim: false, printerType: 'USB Printer' }),
    });
    assert.equal(setRes.status, 200);
    const setData = await setRes.json();
    assert.equal(setData.settings.autoClaim, false);
    assert.equal(setData.settings.printerType, 'USB Printer');

    // Play Andar Bahar
    const abRes = await fetch(`${baseUrl}/api/andar-bahar/play`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ side: 'ANDAR', stake: 50 }),
    });
    assert.equal(abRes.status, 200);
    const abData = await abRes.json();
    assert.ok(['ANDAR', 'BAHAR'].includes(abData.round.winner));
    assert.ok(abData.round.joker.label);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanup();
  }
});

test('Demo Wallet: deposit, withdrawal, insufficient-balance guard, and HTTP endpoints', async () => {
  const { store, cleanup } = createTempStore();
  const { server } = createAppServer({
    store,
    engineOptions: { autoStart: false },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ retailerCode: 'R002', password: '1234' }),
    });
    const { token, user } = await loginRes.json();
    assert.equal(user.balance, 1100);

    // Demo Deposit +500
    const depRes = await fetch(`${baseUrl}/api/wallet/deposit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ amount: 500, method: 'Demo UPI', note: 'Test deposit' }),
    });
    assert.equal(depRes.status, 200);
    const depData = await depRes.json();
    assert.equal(depData.balance, 1600);
    assert.equal(depData.totalDeposited, 500);
    assert.match(depData.refId, /^DP-/);

    // Demo Withdraw -300
    const wdRes = await fetch(`${baseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ amount: 300, method: 'Demo UPI', destination: 'test@upi' }),
    });
    assert.equal(wdRes.status, 200);
    const wdData = await wdRes.json();
    assert.equal(wdData.balance, 1300);
    assert.equal(wdData.totalWithdrawn, 300);
    assert.match(wdData.refId, /^WD-/);

    // Over-withdrawal blocked
    const badWd = await fetch(`${baseUrl}/api/wallet/withdraw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ amount: 5000, method: 'Demo UPI' }),
    });
    assert.equal(badWd.status, 400);

    // Wallet summary reflects both transactions
    const sumRes = await fetch(`${baseUrl}/api/wallet`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(sumRes.status, 200);
    const sumData = await sumRes.json();
    assert.equal(sumData.balance, 1300);
    assert.ok(sumData.transactions.some((t) => t.type === 'DEMO_DEPOSIT' && t.amount === 500));
    assert.ok(sumData.transactions.some((t) => t.type === 'DEMO_WITHDRAWAL' && t.amount === -300));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanup();
  }
});
