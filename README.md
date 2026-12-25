# Krikbuzz Live

Real-time mobile-first cricket match centre with sub-second WebSocket fan-out, gapless reconnect replay, over-by-over predictions, rate-limited & AI-moderated fan chat, and grounded match Q&A.

## Quick Start

1. **Start PostgreSQL & Redis**
   ```powershell
   docker compose up -d
   ```
2. **Backend (`http://localhost:4000`)**
   ```powershell
   cd backend
   cp .env.example .env   # add GEMINI_API_KEY if available (optional; deterministic fallbacks included)
   npm install
   npm run dev
   ```
   Migrations and seed data (`demo` match, `admin@krikbuzz.live` / `admin123`, `fan@krikbuzz.live` / `fan123`) run automatically on startup.
3. **Frontend (`http://localhost:3000`)**
   ```powershell
   cd frontend
   cp .env.example .env.local
   npm install
   npm run dev
   ```

## Tests

```powershell
cd backend
npm test
```
Runs unit tests (`scorecard.test.ts`) and contract + 50-client `< 1s` WebSocket fan-out tests (`core.contract.test.ts`).

## Multi-Instance WebSocket Scaling (G1)

Run 2 backend instances behind Nginx sharing Redis Pub/Sub:
```powershell
docker compose -f docker-compose.yml -f docker-compose.scale.yml up -d --build
```

## API & WebSocket Contract

- `GET /api/health` → `{ "status": "ok" }`
- `POST /api/auth/signup` `{ email, password, name }` → `{ token, user }` (always creates `fan`)
- `POST /api/auth/login` `{ email, password }` → `{ token, user }`
- `GET /api/matches` | `GET /api/matches/:id/balls?since=<seq>` → `{ balls: [...] }`
- `WS /ws?matchId=<id>&since=<seq>` → `{ type: "ball", seq, ... }`
- `POST /api/matches/:id/predictions` `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`)
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat` `{ text }` (5 msgs / 10s rate limit → `429`; moderation → `422`)
- `POST /api/matches/:id/ask` `{ question }` → `{ answer }`
- `POST /api/matches/:id/simulate` (Admin only → `403` for fans)

## Bonus Features

- **PWA Offline Scorecard:** `manifest.json` + `sw.js` + `localStorage` snapshot cache.
- **Wicket Push Notifications:** Opt-in browser notifications on `is_wicket: true`.
- **Voice "Ask the Match":** Web Speech API mic input in the Ask AI tab.

## Architecture Notes (Walkthrough)

- **Gapless Reconnect Replay:** On `/ws?matchId=<id>&since=<seq>`, the server subscribes to Redis Pub/Sub and buffers live events in `pendingLive`, replays all PostgreSQL balls with `seq > since` in order, drains `pendingLive` filtering `seq <= lastSentSeq`, then streams live.
- **Grounded AI:** Ball commentary runs asynchronously (never blocking WS fan-out). `POST /api/matches/:id/ask` builds an exact JSON stats snapshot from PostgreSQL and instructs the LLM to answer strictly from that JSON or refuse.
- **What Breaks First at 100k Fans:** Single-process WebSocket fan-out and DB read pressure on `GET /api/matches` / reconnect replays. Fix: horizontal WS edge nodes behind Redis Pub/Sub (`G1`), read replicas / Redis caching for `since` ball history, and pre-serialized broadcast payloads.
