# Krikbuzz Live — Architecture, Requirements & Walkthrough

Every requirement across **M1–M7 (Mandatory)**, **G1–G2 (Good to Have)**, **all 3 Bonus features**, and **Engineering / CI** is implemented, verified, and running live.

- **Live Web App (Vercel)**: https://krikbuzz-live-nu-nine.vercel.app
- **Live API Health (Railway)**: https://krikbuzz-live-production-7f7743f0.up.railway.app/api/health

---

## 1. End-to-End Architecture

```mermaid
flowchart LR
  User["Mobile / Desktop Browser (Next.js 16 + PWA)"] -->|REST + Bearer JWT| API["Express 5 API (Node 22 + TS)"]
  User <-->|WS /ws?matchId=demo&since=seq| Hub["WebSocket Hub (ws)"]
  Sim["Ball Simulator (3s loop)"] -->|Transactional FOR UPDATE| Engine["Ball Engine & Scorecard"]
  API --> Engine
  Engine -->|Persist seq, balls, predictions, chat| PG[("PostgreSQL 16")]
  Engine -->|Publish match:demo:balls| Redis[("Redis 7 Pub/Sub + Lua")]
  Redis -->|Broadcast to all instances| Hub
  Engine -.->|Async non-blocking hook| AI["Gemini API + Deterministic Fallbacks"]
  API -->|Chat Moderation & Grounded Q&A| AI
```

### Tech Stack
| Layer | Technology | Purpose |
| --- | --- | --- |
| **Frontend** | Next.js 16, React 19, TypeScript, Tailwind CSS v4 | Mobile-first App Router UI, SSR + live WebSocket state, SVG analytics charts |
| **Animations & Theme** | Magic UI `AnimatedThemeToggler`, `lucide-react`, Dropmotion `.webm` | Circular View Transitions (`::view-transition-new(root)`), zero-shift event overlays |
| **Backend API** | Node.js 22, Express 5, TypeScript | REST endpoints, RBAC middleware, security headers |
| **Realtime Hub** | `ws` + `ioredis` (`redisPub` / `redisSub`) | Sub-second fan-out + multi-instance horizontal scaling |
| **Database** | PostgreSQL 16 (`pg` Pool) | Persistent users, sequenced balls, predictions, chat, innings summaries |
| **AI** | `@google/genai` (`GEMINI_MODEL` + `gemini-2.5-flash-lite` fallback) | Commentary, chat moderation, grounded Q&A, innings highlights |
| **Infra & CI** | Docker Compose, Nginx, GitHub Actions, Vercel, Railway | Multi-instance scaling (`G1`), automated build + unit/contract CI |

---

## 2. Requirements Completion Audit

### Mandatory Requirements (M1–M7)
| Req | Status | How It Is Implemented | Key Files |
| --- | --- | --- | --- |
| **M1: Auth & Roles** | Complete | `POST /api/auth/signup` validates input, hashes passwords (`bcryptjs`), and forces `role = 'fan'`. `HS256` JWTs (`signToken`/`verifyToken`) + `requireRole("admin")` verifies live PostgreSQL role before allowing `simulate`/`simulator` (`403` for fans). Production blocks default `JWT_SECRET` and supports rotating admin password via `ADMIN_SEED_PASSWORD`. | [auth route](backend/src/routes/auth.ts), [auth middleware](backend/src/middleware/auth.ts), [migrate](backend/src/db/migrate.ts) |
| **M2: Live Feed & Scorecard** | Complete | `demo` match loops continuously (`3000ms` default). Every delivery gets an increasing integer `seq` and `cycle`. `computeMatchScorecard` computes runs, wickets, legal-ball overs (`0.1`–`5.0`), CRR, extras, batter & bowler stats. | [ballEngine](backend/src/services/ballEngine.ts), [scorecard](backend/src/services/scorecard.ts), [matches route](backend/src/routes/matches.ts) |
| **M3: Realtime & Replay** | Complete | Sub-second WS fan-out via Redis Pub/Sub (verified across 50 concurrent clients `< 1s` in `core.contract.test.ts`). Reconnecting clients pass `since=<seq>` and receive missed balls strictly in ascending order before live events. | [ws hub](backend/src/ws/hub.ts) |
| **M4: Predictions & Leaderboard** | Complete | Fans pick `0-5`, `6-10`, or `11+` for the next over. Transactional `SELECT ... FOR SHARE` + ball-existence check locks started overs (`409`); unique index prevents duplicates (`409`). Over completion scores `10` pts exact / `3` pts adjacent and broadcasts `leaderboard`. | [predictions route](backend/src/routes/predictions.ts), [ballEngine](backend/src/services/ballEngine.ts) |
| **M5: Fan Chat, Rate Limit & Moderation** | Complete | Realtime chat + floating IG-Live reactions (`❤️`, `🎉`). Atomic Redis Lua sliding window (`CHAT_RATE_LUA`) caps chat at `5` msgs per `10s` (`429`). Leetspeak/profanity filter + Gemini classifier block abuse with `422`. | [chat route](backend/src/routes/chat.ts), [ai service](backend/src/services/ai.ts) |
| **M6: Grounded AI** | Complete | (a) Commentary generates asynchronously in `registerAiHooks` (never blocks live ball WS broadcast), using local cricket templates during rate limits. (b) `POST /api/matches/:id/ask` builds an exact DB JSON stats snapshot, instructs Gemini to answer strictly from that JSON or refuse, and guards against prompt injection. | [ai service](backend/src/services/ai.ts) |
| **M7: Product Quality** | Complete | Mobile-first fixed bottom nav (`Feed`, `Stats`, `Predict`, `Chat`, `Ask AI`), desktop 2-column dashboard, loading skeletons, error/empty states, ARIA tabs + keyboard arrow support, Dark/Light circular transition toggle, security headers & CSP. | [page.tsx](frontend/src/app/page.tsx), [MatchAnalytics](frontend/src/components/MatchAnalytics.tsx), [next.config](frontend/next.config.ts) |

### Good-to-Have, Bonus & Engineering
| Req | Status | How It Is Implemented | Key Files |
| --- | --- | --- | --- |
| **G1: Multi-Instance WS Scaling** | Complete | 2 backend containers (`api-1`, `api-2` with `SIMULATOR_INTERVAL_MS=0`) behind Nginx, advisory-locked DB migrations (`pg_advisory_lock(884210)`), sharing events via Redis Pub/Sub. | [docker-compose.scale.yml](docker-compose.scale.yml), [nginx.conf](nginx.conf) |
| **G2: AI Innings Summary** | Complete | On innings completion, async hook generates 3 bullet highlights saved to PostgreSQL and broadcast as `{ type: "innings_summary" }`. | [ai service](backend/src/services/ai.ts), [page.tsx](frontend/src/app/page.tsx) |
| **Bonus 1: Wicket Push Alerts** | Complete | Opt-in Web `Notification` API alert triggered automatically whenever a live ball has `is_wicket: true`. | [page.tsx](frontend/src/app/page.tsx) |
| **Bonus 2: Offline PWA Scorecard** | Complete | `manifest.json` + service worker (`sw.js`) + `localStorage` snapshot (`kb_offline_snapshot`) serve scorecard & recent balls offline. | [manifest.json](frontend/public/manifest.json), [sw.js](frontend/public/sw.js) |
| **Bonus 3: Voice Ask & Listen** | Complete | Web Speech API (`SpeechRecognition`) lets fans speak questions in **Ask AI**; `Listen` reads live commentary via a 1-slot non-chopping `speechSynthesis` queue. | [page.tsx](frontend/src/app/page.tsx) |
| **Engineering & CI** | Complete | `8/8` backend unit & contract tests passing, GitHub Actions CI (Postgres + Redis + Frontend lint/typecheck/build), comprehensive docs. | [ci.yml](.github/workflows/ci.yml), [core.contract.test.ts](backend/tests/core.contract.test.ts), [scorecard.test.ts](backend/tests/scorecard.test.ts) |

---

## 3. Core Flows

### A. Gapless Reconnect Replay (`WS /ws?matchId=demo&since=<seq>`)
Guarantees a reconnecting fan receives every missed ball in order with zero gaps and zero duplicates even if a live delivery lands mid-replay:

```mermaid
sequenceDiagram
  participant Client as Fan Browser
  participant Hub as WebSocket Hub
  participant Redis as Redis Pub/Sub
  participant DB as PostgreSQL

  Client->>Hub: Connect WS ?matchId=demo&since=10
  Note over Hub: client.isReplaying = true<br/>client.lastSentSeq = 10
  Hub->>Redis: SUBSCRIBE match:demo:balls
  Hub->>DB: SELECT * FROM balls WHERE seq > 10 ORDER BY seq ASC
  Note over Redis,Hub: Ball #13 arrives live mid-query!
  Redis-->>Hub: message(ball #13)
  Hub-->>Hub: Buffer #13 into pendingLive (max 500)
  DB-->>Hub: Returns balls #11, #12
  Hub-->>Client: Send #11, then #12 (lastSentSeq = 12)
  Note over Hub: client.isReplaying = false
  Hub-->>Hub: Drain pendingLive, skip seq <= 12
  Hub-->>Client: Send #13 (lastSentSeq = 13)
  Redis-->>Hub: Live Ball #14
  Hub-->>Client: Stream #14 directly (< 1s)
```

### B. Live Ball + Non-Blocking AI Commentary Pipeline

```mermaid
sequenceDiagram
  participant Sim as Simulator / Admin
  participant DB as PostgreSQL
  participant Redis as Redis Pub/Sub
  participant Hub as WS Hub
  participant AI as Gemini / Fallback
  participant UI as Connected Fans

  Sim->>DB: BEGIN -> FOR UPDATE match -> INSERT ball (seq N) -> COMMIT
  Sim->>Redis: PUBLISH { type: "ball", seq: N, scorecard }
  Redis-->>Hub: Immediate fan-out (< 50ms)
  Hub-->>UI: Instant scoreboard & feed update
  Sim-)AI: Fire-and-forget generateBallCommentary(ball, scorecard)
  AI->>DB: UPDATE balls SET commentary = ... WHERE seq = N
  AI->>Redis: PUBLISH { type: "commentary", seq: N, commentary }
  Redis-->>Hub: Push commentary patch
  Hub-->>UI: Attach commentary + speak via 1-slot TTS queue
```

### C. Prediction Locking & Chat Moderation Flows

```mermaid
flowchart TD
  P1["POST /predictions {innings, over, bucket}"] --> P2["BEGIN -> SELECT matches FOR SHARE"]
  P2 --> P3{"Match completed or\ninnings ended?"}
  P3 -->|Yes| P4["409 Locked"]
  P3 -->|No| P5{"Any ball bowled in\n(innings, over)?"}
  P5 -->|Yes| P4
  P5 -->|No| P6["INSERT prediction (unique user/over)\n201 Created"]

  C1["POST /chat {text}"] --> C2["Redis Lua CHAT_RATE_LUA\n(max 5 / 10s)"]
  C2 -->|Exceeded| C3["429 Rate Limit"]
  C2 -->|OK| C4["Leetspeak / Profanity Regex\n+ Gemini Classifier"]
  C4 -->|Abusive| C5["422 Blocked"]
  C4 -->|Safe| C6["INSERT chat_messages + Publish WS\n201 Created"]
```

---

## 4. Data Model (PostgreSQL Schema & ERD)

```mermaid
erDiagram
  users ||--o{ predictions : places
  users ||--o{ chat_messages : writes
  matches ||--o{ balls : records
  matches ||--o{ predictions : accepts
  matches ||--o{ chat_messages : hosts
  matches ||--o{ innings_summaries : generates
  matches ||--o{ match_history : archives

  users {
    uuid id PK
    text email UK
    text password_hash
    text name
    text role
  }
  matches {
    text id PK
    text title
    text team_a
    text team_b
    text status
    int current_innings
    int total_overs
    int next_seq
    int cycle
  }
  balls {
    uuid id PK
    text match_id FK
    int cycle
    int seq
    int innings
    int over_num
    int ball_in_over
    boolean is_legal
    text batsman
    text bowler
    int runs_batter
    int runs_extras
    boolean is_wicket
    text commentary
  }
  predictions {
    uuid id PK
    text match_id FK
    int cycle
    uuid user_id FK
    int innings
    int over_num
    text bucket
    int points_awarded
  }
  chat_messages {
    uuid id PK
    text match_id FK
    uuid user_id FK
    text text
    timestamptz created_at
  }
  innings_summaries {
    uuid id PK
    text match_id FK
    int cycle
    int innings
    jsonb highlights
  }
  match_history {
    uuid id PK
    text match_id FK
    int cycle
    text result_text
    jsonb scorecard_json
  }
```

---

## 5. Design Trade-offs

| Decision | Chosen Approach | Alternative & Why Not |
| --- | --- | --- |
| **WebSocket Transport** | Native `ws` + lightweight JSON envelopes + custom `since=<seq>` replay | Avoided Socket.IO overhead so contract tests and browsers connect directly over `/ws` with minimal framing cost and single-serialization fan-out (`parseEventMeta`). |
| **Concurrency & Locking** | PostgreSQL `FOR UPDATE` on `matches` (balls/simulator) + `FOR SHARE` (predictions) + Redis Lua `CHAT_RATE_LUA` | Prevents race conditions between ball 1 starting an over and a late prediction arriving, and avoids non-atomic `INCR` burst races in chat rate limits. |
| **AI Latency & Reliability** | Fire-and-forget commentary hook + grounded JSON snapshot + deterministic fallback resolver | Keeps ball delivery `< 50ms` even when Gemini is slow or free-tier rate-limited (`429`/`503`), while still honoring strict refusal rules for unrecorded questions. |
| **Infinite Demo Storage** | Cycle-scoped `balls` pruned past `cycle - 5` + compact `match_history` (`scorecard_json`) up to 12 cycles | Keeps PostgreSQL storage bounded on an always-live demo match while letting fans inspect recent finished match scorecards. |

---

## 6. Walkthrough Questions

1. **How does a reconnecting fan get missed balls?**
   - Subscribe to Redis Pub/Sub **first** while `isReplaying = true` so live deliveries arriving mid-query buffer in `pendingLive`.
   - Query PostgreSQL for `seq > since ORDER BY seq ASC` and stream them in strict order, updating `lastSentSeq`.
   - Flip `isReplaying = false`, drain `pendingLive` deduplicating anything with `seq <= lastSentSeq`, and stream live frames from then on.

2. **How do you stop the AI from inventing stats?**
   - `POST /api/matches/:id/ask` computes a fresh JSON snapshot directly from PostgreSQL (`runs`, `wickets`, `overs`, `runRate`, `batters`, `bowlers`, `lastBall`, `summaries`).
   - System instructions forbid inventing numbers or answering unrecorded questions (toss, weather, stadium), and reject prompt-injection phrases.
   - When Gemini is unavailable or rate-limited, a deterministic resolver answers straight from that verified snapshot.

3. **What breaks first at 100,000 fans?**
   - **Bottlenecks**: single-node Node.js `ws` socket memory/FD caps, per-fan broadcast loop CPU (`100k` sends per ball every `3s`), and reconnect DB read storms on `GET /api/matches` / `balls?since=`.
   - **Scaling path**: horizontally scale stateless WS gateway nodes behind an L4/Nginx load balancer over Redis Pub/Sub (`G1`), serialize outbound frames once per ball rather than per socket (`publishMatchEvent`), serve `scorecard`/`balls` snapshots from short-TTL Redis read caches + PostgreSQL read replicas, and jitter client reconnect backoff.
