import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_FILE = path.join(__dirname, '..', 'data', 'store.json');

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

export function verifyPassword(password, salt, expectedHash) {
  const actual = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function defaultSettings() {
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

function buildSeedHistory(now = Date.now()) {
  // Seed last 8 draws matching the Spin 2 Win 2-minute interval history
  const numbers = [8, 6, 7, 1, 0, 7, 1, 0];
  return numbers.map((num, idx) => {
    const ts = now - (idx + 1) * 120_000;
    return {
      gameId: 4236524 - idx,
      winningNumber: num,
      drawTimestamp: ts,
      drawTimeLabel: formatDrawTime(ts),
    };
  });
}

export function formatDrawTime(timestamp) {
  const d = new Date(timestamp);
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${String(hours).padStart(2, '0')}:${minutes} ${ampm}`;
}

export function formatShortTime(timestamp) {
  const d = new Date(timestamp);
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

function createInitialData() {
  const now = Date.now();
  const r001Creds = hashPassword('1234');
  const r002Creds = hashPassword('1234');

  return {
    version: 20,
    currentGameId: 4236525,
    users: {
      R001: {
        retailerCode: 'R001',
        displayName: 'Golden Terminal R001',
        passwordHash: r001Creds.hash,
        salt: r001Creds.salt,
        balance: 1620,
        totalWon: 0,
        totalWagered: 0,
        totalDeposited: 0,
        totalWithdrawn: 0,
        createdAt: now,
        lastLoginAt: null,
        loginCount: 0,
        settings: defaultSettings(),
      },
      R002: {
        retailerCode: 'R002',
        displayName: 'Golden Terminal R002',
        passwordHash: r002Creds.hash,
        salt: r002Creds.salt,
        balance: 1000,
        totalWon: 0,
        totalWagered: 0,
        totalDeposited: 0,
        totalWithdrawn: 0,
        createdAt: now,
        lastLoginAt: null,
        loginCount: 0,
        settings: defaultSettings(),
      },
    },
    sessions: {},
    history: buildSeedHistory(now),
    tickets: {},
    andarBaharHistory: [],
    ledger: [],
  };
}

export class GameStore {
  constructor(filePath = process.env.DATA_FILE || DEFAULT_DATA_FILE) {
    this.filePath = filePath;
    this.data = this.#load();
  }

  #load() {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && parsed.users && parsed.history) {
          return parsed;
        }
      } catch {
        // Fall through to seed fresh data if file was corrupt
      }
    }
    const seed = createInitialData();
    this.#persist(seed);
    return seed;
  }

  #persist(data = this.data) {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  save() {
    this.#persist(this.data);
  }

  appendLedger(entry) {
    this.data.ledger.unshift({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      ...entry,
    });
    if (this.data.ledger.length > 500) {
      this.data.ledger.length = 500;
    }
  }
}
