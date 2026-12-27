# Krikbuzz Live

A real-time, mobile-first cricket match centre featuring sub-second WebSocket fan-out, gapless reconnect replay, over-by-over predictions & live leaderboard, rate-limited & AI-moderated fan chat with floating reactions, interactive match analytics, and grounded AI commentary & Q&A.

- **Live Web App (Vercel)**: https://krikbuzz-live-nu-nine.vercel.app
- **Live API & Health Check (Railway)**: https://krikbuzz-live-production-7f7743f0.up.railway.app/api/health
- **Architecture & Walkthrough Diagrams**: See [ARCHITECTURE.md](ARCHITECTURE.md) for Mermaid diagrams, data model ERD, trade-offs, full M1–M7 / G1–G2 / Bonus audit, and 100k-fan scaling notes.
- **CI Pipeline**: `.github/workflows/ci.yml` runs backend build + Postgres/Redis contract tests and frontend lint/typecheck/build on every push.

## Test Logins

| Environment | Role | Email | Password | Notes |
| --- | --- | --- | --- | --- |
| **Live Production** | `admin` | `admin@krikbuzz.live` | `KrikAdmin2026!` | Controls `/simulate`, `/simulator`, and chat clear |
| **Live Production** | `fan` | *(Sign up on site)* | *(Your choice, >= 6 chars)* | Public signup forces `fan` role |
| **Local Dev / Tests** | `admin` | `admin@krikbuzz.live` | `admin123` | Auto-seeded when `NODE_ENV !== "production"` |
| **Local Dev / Tests** | `fan` | `fan@krikbuzz.live` | `fan123` | Auto-seeded when `NODE_ENV !== "production"` |

---

## Architecture Overview

```mermaid
flowchart LR
  Client["Next.js Web Client (PWA / Mobile-First)"] -->|REST + Bearer JWT| API["Express API + Auth + Simulator"]
  Client <-->|WS /ws?matchId=demo&since=seq| Hub["WebSocket Hub"]
  API -->|Record Ball + Scorecard + Predictions| PG[("PostgreSQL 16")]
  API -->|Publish Events & Rate Limits| Redis[("Redis 7 Pub/Sub")]
  Redis -->|Fan-out Across Instances| Hub
  API -->|Async Commentary, Moderation, Q&A, Summaries| AI["Gemini API + Deterministic Fallbacks"]
```

### Tech Stack
- **Frontend**: Next.js 16 (App Router, React 19, TypeScript), Tailwind CSS v4, native WebSockets, PWA (`manifest.json` + `sw.js`), Web Speech API (`Mic` voice input & `Listen` audio commentary).
- **Backend**: Node.js, Express 5, TypeScript, `ws`, `pg` (PostgreSQL), `ioredis` (Redis Pub/Sub + atomic Lua chat rate limiting), `jsonwebtoken` (`HS256`), `bcryptjs`.
- **AI**: Google Gemini (`GEMINI_MODEL`, with `gemini-2.5-flash-lite` automatic fallback and deterministic local fallbacks when keys/quota are unavailable).
- **Scale & Reverse Proxy**: Docker Compose + Nginx sticky/WebSocket upstream config (`docker-compose.scale.yml`, `nginx.conf`) across 2 backend instances.

---

## Features Implemented

### Mandatory (M1–M7)
- **M1 Auth & Roles**: Signup/login (`POST /api/auth/signup`, `POST /api/auth/login`) with bcrypt password hashing, pinned `HS256` JWTs, live PostgreSQL role lookup (`fan` vs `admin`), and strict server-side `403` enforcement. Signup always forces the `fan` role.
- **M2 Live Feed & Scorecard**: Every ball stored with an increasing integer `seq` and match `cycle`. Accurate legal-ball overs (`0.1`..`5.0`), CRR, RRR, chase equations, batter strike rates, bowler figures, and extras (`wide`, `no_ball`, `bye`, `leg_bye`).
- **M3 Realtime Fan-out & Replay**: Sub-second WebSocket fan-out (`< 1s` across 50 concurrent clients) plus gapless `since=<seq>` reconnect replay.
- **M4 Predictions & Leaderboard**: Predict `0-5`, `6-10`, or `11+` runs for the next over before it starts (`POST /api/matches/:id/predictions`). Transactional lock checks (`FOR SHARE`) enforce one prediction per fan per over and auto-reject locked/completed overs. Automatic scoring at over completion (`10` pts exact, `3` pts adjacent bucket) broadcasts live leaderboard updates.
- **M5 Fan Chat, Rate Limit & Moderation**: Real-time fan chat per match with atomic Redis Lua sliding rate limit (`5` messages per `10s` → `HTTP 429`), AI + heuristic/leetspeak abuse moderation (`HTTP 422`), and ephemeral Instagram-Live-style floating emoji reactions (`POST /api/matches/:id/react`).
- **M6 Grounded AI**:
  - Asynchronous ball-by-ball commentary (never blocks ball delivery or WebSocket broadcast).
  - Grounded `POST /api/matches/:id/ask` Q&A fed exclusively with the live JSON match snapshot, refusing out-of-scope questions (e.g. toss winner, weather, unrecorded facts) instead of hallucinating.
- **M7 Product Quality**: Mobile-first fixed bottom navigation (`Feed`, `Stats`, `Predict`, `Chat`, `Ask AI`), desktop 2-column match centre, dark/light theme toggle, keyboard tab navigation, loading skeletons, empty/error states, and zero-layout-shift boundary/wicket celebration overlays.

### Good to Have & Bonus (G1, G2, +Bonus)
- **G1 Multi-Instance Scale**: Redis Pub/Sub fan-out tested with 2 API containers behind Nginx (`docker-compose.scale.yml`).
- **G2 AI Innings Summary**: 3-point highlights card generated automatically at the end of an innings (`innings_summary` WS event).
- **Match Analytics (`Stats`)**: Live Win Probability split bar, Over-by-Over bucket grid (`0-5`, `6-10`, `11+`, wicket indicator) with click-to-inspect balls, interactive SVG charts (`Runs by over`, `Worm`, `Run rate`, `Distribution`), Fall of Wickets, and `Catch me up` AI recap.
- **Bonus Live Features**:
  - **Wicket Push Notifications**: Opt-in browser notifications triggered on live wickets.
  - **Offline PWA Scorecard**: Service worker + `localStorage` snapshot cache.
  - **Voice "Ask the Match" & Audio Commentary**: Mic speech-to-text query input (`Ask AI`) and live `Listen` speech synthesis toggle in the ball-by-ball feed.
- **Admin Simulator Studio**: Play/pause loop, speed switcher (`1.5s`, `3s`, `5s`), custom delivery overrides (`0`, `1`, `2`, `4`, `6`, `Wide`, `No Ball`, `Wicket` + dismissal type), `Finish Over`, `Reset Match`, and `Clear` chat.

---

## API & WebSocket Contract

| Endpoint / Channel | Auth | Purpose |
| --- | --- | --- |
| `GET /api/health` | Public | Health check → `{ "status": "ok" }` |
| `POST /api/auth/signup` | Public | `{ email, password, name }` → `{ token, user }` |
| `POST /api/auth/login` | Public | `{ email, password }` → `{ token, user }` |
| `GET /api/auth/me` | Bearer | Returns verified user `{ user }` |
| `GET /api/matches` | Public | Match list with computed live scorecards |
| `GET /api/matches/:id/balls?since=<seq>` | Public | All deliveries after `seq` for the current cycle |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Replays missed balls in order, then streams `{ type: "ball", seq, ... }`, `commentary`, `chat`, `leaderboard`, `reaction`, `innings_summary`, `match_reset` |
| `POST /api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` (`0-5` \| `6-10` \| `11+`) |
| `GET /api/matches/:id/leaderboard` | Public | Ranked fan prediction points |
| `POST /api/matches/:id/chat` | Bearer | `{ text }` → `201`, `422` (moderated), or `429` (rate limit) |
| `POST /api/matches/:id/react` | Public | `{ kind: "heart" \| "confetti" }` ephemeral live reaction |
| `POST /api/matches/:id/ask` | Public | `{ question }` → `{ answer }` strictly grounded in DB stats |
| `POST /api/matches/:id/simulate` | Admin | Records next ball (supports optional outcome overrides) |
| `GET/POST /api/matches/:id/simulator` | Admin | Inspect or control simulator (`paused`, `intervalMs`, `action`) |

---

## Local Setup

### 1. Start PostgreSQL & Redis
```powershell
docker compose up -d
```

### 2. Backend (`http://localhost:4000`)
```powershell
cd backend
cp .env.example .env
npm install
npm run dev
```
Schema migration and demo seed accounts run automatically (with advisory lock protection `pg_advisory_lock(884210)`):
- **Demo Admin**: `admin@krikbuzz.live` / `admin123`
- **Demo Fan**: `fan@krikbuzz.live` / `fan123`

### 3. Frontend (`http://localhost:3000`)
```powershell
cd frontend
cp .env.example .env.local
npm install
npm run dev
```
For testing on another device over local Wi-Fi/LAN (dev only):
```powershell
npm run dev:lan
```

---

## Environment Variables

### Backend (`backend/.env`)
| Variable | Default / Example | Notes |
| --- | --- | --- |
| `PORT` | `4000` | HTTP + WebSocket port |
| `DATABASE_URL` | `postgresql://krikbuzz:krikbuzz_password@localhost:5432/krikbuzz` | PostgreSQL connection string |
| `REDIS_URL` | `redis://localhost:6379` | Used for Pub/Sub & chat rate limits |
| `JWT_SECRET` | — | **Must be a non-default secret in `NODE_ENV=production`** |
| `GEMINI_API_KEY` | — | Optional; deterministic cricket fallbacks run if omitted/rate-limited |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Primary model (auto-falls back on `429`/`503`) |
| `SIMULATOR_INTERVAL_MS` | `3000` | Auto-loop delivery interval (`>= 500`, `0` disables simulator on secondary instances) |
| `CORS_ORIGIN` | `http://localhost:3000` | Comma-separated allowed origins in production |
| `ADMIN_SEED_EMAIL` | `admin@krikbuzz.live` | Admin login email provisioned on startup |
| `ADMIN_SEED_PASSWORD` | — | Optional production password (`>= 6` chars) to provision/rotate admin credentials |

### Frontend (`frontend/.env.local`)
| Variable | Example | Notes |
| --- | --- | --- |
| `NEXT_PUBLIC_API_URL` | `https://your-api-domain.com` | Backend HTTPS origin (`http://localhost:4000` locally) |
| `NEXT_PUBLIC_WS_URL` | `wss://your-api-domain.com` | Backend WSS origin (`ws://localhost:4000` locally) |

---

## Tests & Verification

### Backend Build + Unit & Contract Tests
```powershell
cd backend
npm run build
npm test
```
Covers scorecard unit logic (`scorecard.test.ts`), auth & admin RBAC, prediction locking/scoring, rate limits, obfuscated moderation (`422`), grounded Q&A refusals, simulator controls, gapless WebSocket reconnect replay, and 50-client `< 1s` concurrent fan-out (`core.contract.test.ts`).

### Frontend Lint, Typecheck & Production Build
```powershell
cd frontend
npm run lint
npx tsc --noEmit
npm run build
```

### Multi-Instance WebSocket Scaling (`G1`)
```powershell
docker compose -f docker-compose.yml -f docker-compose.scale.yml up -d --build
```
Starts `api-1` (simulator active) and `api-2` (`SIMULATOR_INTERVAL_MS=0`) behind Nginx (`http://localhost:4000`), sharing state via PostgreSQL and fan-out via Redis Pub/Sub.

---

## Walkthrough & Architecture Notes

1. **How a reconnecting fan gets missed balls**:
   On connecting to `/ws?matchId=<id>&since=<seq>`, the hub **immediately** subscribes to Redis Pub/Sub and buffers incoming live events in `pendingLive`. Next, it queries PostgreSQL for all persisted balls in the current cycle with `seq > since`, streams them in ascending `seq` order, drains `pendingLive` deduplicating anything with `seq <= lastSentSeq`, and then switches to live pass-through streaming.
2. **How the AI is prevented from inventing stats**:
   `POST /api/matches/:id/ask` computes a fresh deterministic JSON stats snapshot straight from PostgreSQL (`runs`, `wickets`, `overs`, `runRate`, `batters`, `bowlers`, `lastBall`, `summaries`) and constrains the prompt to answer **only** from those fields or explicitly refuse unrecorded info (e.g., toss, weather, venue). If the LLM is unavailable or rate-limited, an intent-aware deterministic resolver answers directly from the snapshot.
3. **Security Hardening**:
   - Production startup fails fast if `JWT_SECRET` is missing or left at a weak default.
   - `HS256` algorithm pinning + live DB role verification in `requireRole`.
   - Security headers (`X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `Content-Security-Policy`, production HSTS), WebSocket `Origin` allowlist checks, per-IP WS connection caps, and `maxPayload` bounds.
4. **What breaks first at 100,000 fans**:
   - **First bottleneck**: Single-node Node.js `ws` socket count, file descriptors, and per-message JSON serialization CPU (`100k * serialized string` per delivery) plus PostgreSQL read spikes if thousands reconnect simultaneously.
   - **Mitigation path**: Horizontally scale stateless WS gateway nodes behind Nginx/L4 load balancer sharing Redis Pub/Sub (`G1`), serialize outbound frames once per ball rather than per socket, serve `GET /api/matches` and `balls?since=` snapshots from a short-TTL Redis read cache / read replica, and stagger client reconnect jitter.

---

## Feature Status

| Area | Requirement | Status |
| --- | --- | --- |
| **M1** | Auth & Roles (`fan` signup forced, `admin` server RBAC, `403` enforcement) | Complete |
| **M2** | Live Feed & Scorecard (sequenced deliveries, legal-ball overs, CRR/RRR) | Complete |
| **M3** | Realtime & Reconnect Replay (`< 1s` fan-out across 50 clients, `since=<seq>` replay) | Complete |
| **M4** | Predictions & Leaderboard (over-start locking, 1/fan/over, `10`/`3` scoring) | Complete |
| **M5** | Fan Chat (realtime stream, `5/10s` rate limit → `429`, AI + regex moderation → `422`) | Complete |
| **M6** | AI Features (non-blocking ball commentary + strictly grounded Ask AI + refusals) | Complete |
| **M7** | Product Quality (mobile-first bottom nav, loading/empty/error states, ARIA, security headers) | Complete |
| **G1** | Multi-instance WebSocket scaling across 2 API nodes via Redis Pub/Sub + Nginx | Complete |
| **G2** | AI 3-highlight innings summary broadcast at innings completion | Complete |
| **Bonus** | Wicket push notifications, offline PWA scorecard, Voice "Ask the match" (+ audio Listen) | Complete |
| **Extra** | Match Analytics (`Over by over`, SVG `Runs`/`Worm`/`Run rate`/`Distribution`), Recent Match archive modal, GitHub Actions CI | Complete |

---

## AI Usage Log

- **Runtime LLM (`@google/genai`)**: Used asynchronously for ball-by-ball commentary, chat safety moderation, 3-highlight innings summaries, and grounded `POST /api/matches/:id/ask` Q&A, paired with strict JSON-only prompts, prompt-injection guards, cooldown rate handling, and deterministic fallbacks so live play never stalls on quota limits.
- **Development Assistance (Antigravity)**: Used iteratively to implement the backend engine, security hardening (JWT `HS256` pinning, DB role re-checks, advisory locks, Redis Lua sliding rate limits), React/Next.js mobile UI (`MatchAnalytics`, `RecentMatchesCard`, WebM overlays, Magic UI `AnimatedThemeToggler`), contract/unit tests, `ARCHITECTURE.md`, and `.github/workflows/ci.yml`. All changes were validated locally and in CI with `npm test` (`8/8` passing), `eslint`, `tsc --noEmit`, and `next build`.
