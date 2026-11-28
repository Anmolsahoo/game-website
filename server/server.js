import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GameStore } from './db.js';
import {
  authenticateToken,
  loginRetailer,
  logoutToken,
  registerRetailer,
  sanitizeUser,
} from './auth.js';
import { Spin2WinEngine } from './gameEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) {
        reject(Object.assign(new Error('Request payload too large'), { statusCode: 413 }));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!data.trim()) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function getBearerToken(req, urlObj) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return urlObj.searchParams.get('token') || null;
}

export function createAppServer(options = {}) {
  const store = options.store || new GameStore(options.dataFile);
  const engine = options.engine || new Spin2WinEngine(store, options.engineOptions);
  const sseClients = new Set();

  const unsubscribe = engine.subscribe((event, payload) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(msg);
      } catch {
        sseClients.delete(res);
      }
    }
  });

  // Periodic lightweight sync tick every 1s so countdown never drifts across tabs
  const heartbeat = setInterval(() => {
    if (sseClients.size === 0) return;
    const state = engine.getState();
    const msg = `event: tick\ndata: ${JSON.stringify({
      phase: state.phase,
      currentGameId: state.currentGameId,
      remainingSeconds: state.remainingSeconds,
      betsLocked: state.betsLocked,
      drawTimeLabel: state.drawTimeLabel,
    })}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(msg);
      } catch {
        sseClients.delete(res);
      }
    }
  }, 1000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    try {
      // --- API Routes ---
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, version: store.data.version, currentGameId: store.data.currentGameId });
      }

      if (pathname === '/api/auth/register' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = registerRetailer(store, body);
        return sendJson(res, 201, result);
      }

      if (pathname === '/api/auth/login' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = loginRetailer(store, body);
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/auth/logout' && req.method === 'POST') {
        const token = getBearerToken(req, urlObj);
        logoutToken(store, token);
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/auth/me' && req.method === 'GET') {
        const token = getBearerToken(req, urlObj);
        const auth = authenticateToken(store, token);
        if (!auth) return sendJson(res, 401, { error: 'Unauthorized or expired session.' });
        return sendJson(res, 200, { user: sanitizeUser(auth.user) });
      }

      if (pathname === '/api/stream' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        const token = getBearerToken(req, urlObj);
        const auth = authenticateToken(store, token);
        const initial = engine.getState(auth?.user?.retailerCode || null);
        res.write(`event: init\ndata: ${JSON.stringify(initial)}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      if (pathname === '/api/game/state' && req.method === 'GET') {
        const token = getBearerToken(req, urlObj);
        const auth = authenticateToken(store, token);
        return sendJson(res, 200, engine.getState(auth?.user?.retailerCode || null));
      }

      if (pathname === '/api/game/upcoming' && req.method === 'GET') {
        const count = Number(urlObj.searchParams.get('count') || 20);
        return sendJson(res, 200, { draws: engine.getUpcomingDraws(count) });
      }

      // All endpoints below require authenticated session
      if (pathname.startsWith('/api/')) {
        const token = getBearerToken(req, urlObj);
        const auth = authenticateToken(store, token);
        if (!auth) {
          return sendJson(res, 401, { error: 'Authentication required. Please log in.' });
        }
        const retailerCode = auth.user.retailerCode;

        if (pathname === '/api/game/bet' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const result = engine.placeBet(store, retailerCode, body);
          return sendJson(res, 201, result);
        }

        if (pathname === '/api/tickets/claim' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const result = engine.claimTicket(store, retailerCode, body.ticketNo);
          return sendJson(res, 200, result);
        }

        if (pathname === '/api/tickets/cancel' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const result = engine.cancelTicket(store, retailerCode, body.ticketNo);
          return sendJson(res, 200, result);
        }

        if (pathname === '/api/tickets' && req.method === 'GET') {
          const limit = Math.min(Number(urlObj.searchParams.get('limit') || 50), 200);
          const tickets = Object.values(store.data.tickets)
            .filter((t) => t.retailerCode === retailerCode)
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, limit);
          const ledger = store.data.ledger
            .filter((l) => l.retailerCode === retailerCode)
            .slice(0, 50);
          return sendJson(res, 200, { tickets, ledger });
        }

        if (pathname === '/api/settings' && req.method === 'PUT') {
          const body = await readJsonBody(req);
          const settings = engine.updateSettings(store, retailerCode, body);
          return sendJson(res, 200, { settings });
        }

        if (pathname === '/api/andar-bahar/play' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const result = engine.playAndarBahar(store, retailerCode, body);
          return sendJson(res, 200, result);
        }

        if (pathname === '/api/andar-bahar/history' && req.method === 'GET') {
          const items = store.data.andarBaharHistory
            .filter((h) => !h.retailerCode || h.retailerCode === retailerCode)
            .slice(0, 15);
          return sendJson(res, 200, { history: items });
        }

        if (pathname === '/api/wallet' && req.method === 'GET') {
          return sendJson(res, 200, engine.getWalletSummary(store, retailerCode));
        }

        if (pathname === '/api/wallet/deposit' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const result = engine.depositDemoChips(store, retailerCode, body);
          return sendJson(res, 200, result);
        }

        if (pathname === '/api/wallet/withdraw' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const result = engine.withdrawDemoChips(store, retailerCode, body);
          return sendJson(res, 200, result);
        }

        return sendJson(res, 404, { error: 'API endpoint not found.' });
      }

      // --- Static File Serving ---
      const reqPath = pathname === '/' ? '/index.html' : pathname;
      const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
      const filePath = path.join(PUBLIC_DIR, safePath);

      if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        const fallback = path.join(PUBLIC_DIR, 'index.html');
        const html = fs.readFileSync(fallback);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }

      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      const status = err.statusCode || 500;
      sendJson(res, status, { error: err.message || 'Internal server error' });
    }
  });

  server.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
    engine.stop();
  });

  return { server, store, engine };
}

// Start directly when executed as main entrypoint
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const { server } = createAppServer();
  server.listen(port, () => {
    console.log(`Play Golden Casino (Spin 2 Win Timer) running at http://localhost:${port}`);
    console.log('Demo Retailer Login: R001 / 1234  (or R002 / 1234, or register a new account)');
  });
}
