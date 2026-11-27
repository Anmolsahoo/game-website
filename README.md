# Play Golden Casino — Spin 2 Win Timer

Full-stack web application recreating the **Play Golden Casino — Spin 2 Win Timer** amusement terminal experience, complete with authentic retailer/player authentication, synchronized 2-minute timed draws, 10-digit (`1–0`) wheel betting, Advance Draw scheduling, Ticket Claim & Cancellation, Thermal Receipt preview, Settings persistence, and playable Andar Bahar.

## Features
- **Authentic Authentication System** (`server/auth.js`):
  - Per-user salted `scrypt` password hashing (`crypto.scryptSync` + `crypto.timingSafeEqual`)
  - SHA-256 hashed session tokens with `Remember Me` persistence
  - Retailer/Player registration & `+100 FREE CHIPS` login bonus
  - Demo accounts: `R001 / 1234` and `R002 / 1234`
- **Spin 2 Win Timer Engine** (`server/gameEngine.js`):
  - Synchronized 2-minute draw countdown with real-time Server-Sent Events (`/api/stream`)
  - CSPRNG (`crypto.randomInt`) 0–9 draw generation & 5-second bet lock window
  - 9× straight payout multiplier (`0–9`)
  - **Advance Draw**: place bets across 2–20 consecutive upcoming draws
  - **Ticket Claim & Cancel**: automatic (`Auto claim`) or manual (`Ticket No` + `CLAIM`) payout verification with double-claim prevention, plus pending-ticket cancellation
- **Playable Multi-View Terminal UI** (`public/`):
  - `SPIN 2 WIN`: 10-segment Canvas wheel, chips rack (`1, 2, 5, 10, 20, 50, 100, 500`), `INFO`, `ADVANCE`, `DOUBLE`, `REPEAT`, `CLEAR`, `BET`, synthesized Web Audio FX
  - `ANDAR BAHAR`: instant 52-card Joker-match game mode
  - `GOLDEN CASINO`: tickets & transaction ledger hub

## Quick Start
```bash
npm start
```
Open `http://localhost:3000` in your browser.

## Run Tests
```bash
npm test
```
