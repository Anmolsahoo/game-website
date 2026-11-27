import crypto from 'node:crypto';
import { defaultSettings, hashPassword, verifyPassword } from './db.js';

const LOGIN_FREE_CHIPS = 100;
const SESSION_TTL_SHORT_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function sanitizeUser(user) {
  if (!user) return null;
  const { passwordHash, salt, ...safe } = user;
  return {
    ...safe,
    settings: { ...defaultSettings(), ...(user.settings || {}) },
  };
}

export function registerRetailer(store, { retailerCode, password, displayName }) {
  const code = String(retailerCode || '').trim().toUpperCase();
  const pass = String(password || '');
  const name = String(displayName || '').trim() || `Player ${code}`;

  if (!/^[A-Z0-9_-]{3,20}$/.test(code)) {
    const err = new Error('Retailer / Player code must be 3-20 alphanumeric characters (A-Z, 0-9, _, -).');
    err.statusCode = 400;
    throw err;
  }
  if (pass.length < 4 || pass.length > 64) {
    const err = new Error('Password must be between 4 and 64 characters.');
    err.statusCode = 400;
    throw err;
  }
  if (store.data.users[code]) {
    const err = new Error(`Account "${code}" already exists. Please log in.`);
    err.statusCode = 409;
    throw err;
  }

  const creds = hashPassword(pass);
  const now = Date.now();
  const user = {
    retailerCode: code,
    displayName: name,
    passwordHash: creds.hash,
    salt: creds.salt,
    balance: 100, // Initial welcome bank before login bonus
    totalWon: 0,
    totalWagered: 0,
    createdAt: now,
    lastLoginAt: now,
    loginCount: 1,
    settings: defaultSettings(),
  };
  // Award +100 free chips on first login
  user.balance += LOGIN_FREE_CHIPS;

  store.data.users[code] = user;
  store.appendLedger({
    retailerCode: code,
    type: 'REGISTER_WELCOME',
    amount: user.balance,
    balanceAfter: user.balance,
    note: 'Account created + 100 free login chips',
  });

  const session = issueSession(store, code, true);
  store.save();

  return {
    token: session.token,
    expiresAt: session.expiresAt,
    bonusAwarded: LOGIN_FREE_CHIPS,
    user: sanitizeUser(user),
  };
}

export function loginRetailer(store, { retailerCode, password, rememberMe = false }) {
  const code = String(retailerCode || '').trim().toUpperCase();
  const pass = String(password || '');

  if (!code || !pass) {
    const err = new Error('Retailer code and password are required.');
    err.statusCode = 400;
    throw err;
  }

  const user = store.data.users[code];
  if (!user || !verifyPassword(pass, user.salt, user.passwordHash)) {
    const err = new Error('Invalid retailer code or password.');
    err.statusCode = 401;
    throw err;
  }

  const now = Date.now();
  user.balance += LOGIN_FREE_CHIPS;
  user.lastLoginAt = now;
  user.loginCount = (user.loginCount || 0) + 1;

  store.appendLedger({
    retailerCode: code,
    type: 'LOGIN_BONUS',
    amount: LOGIN_FREE_CHIPS,
    balanceAfter: user.balance,
    note: 'Get 100 FREE CHIPS on every login',
  });

  const session = issueSession(store, code, Boolean(rememberMe));
  store.save();

  return {
    token: session.token,
    expiresAt: session.expiresAt,
    bonusAwarded: LOGIN_FREE_CHIPS,
    user: sanitizeUser(user),
  };
}

export function issueSession(store, retailerCode, rememberMe = false) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const now = Date.now();
  const expiresAt = now + (rememberMe ? SESSION_TTL_REMEMBER_MS : SESSION_TTL_SHORT_MS);

  // Prune expired sessions opportunistically
  for (const [k, s] of Object.entries(store.data.sessions)) {
    if (s.expiresAt < now) {
      delete store.data.sessions[k];
    }
  }

  store.data.sessions[tokenHash] = {
    tokenHash,
    retailerCode,
    rememberMe,
    createdAt: now,
    expiresAt,
  };

  return { token, expiresAt };
}

export function authenticateToken(store, token) {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const session = store.data.sessions[tokenHash];
  if (!session) return null;
  if (session.expiresAt < Date.now()) {
    delete store.data.sessions[tokenHash];
    store.save();
    return null;
  }
  const user = store.data.users[session.retailerCode];
  if (!user) return null;
  return { session, user };
}

export function logoutToken(store, token) {
  if (!token) return;
  const tokenHash = hashToken(token);
  if (store.data.sessions[tokenHash]) {
    delete store.data.sessions[tokenHash];
    store.save();
  }
}
