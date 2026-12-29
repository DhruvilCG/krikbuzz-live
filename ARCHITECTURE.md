# Architecture

Krikbuzz Live is one Node.js process (Express API, Socket.IO, a native WebSocket endpoint and the match simulator) in front of PostgreSQL, with Redis as an option for running several processes. The React client is built by Vite and, in production, served by the same process.

## 1. Components

```mermaid
flowchart LR
  subgraph Browser["Browser (React 19, Vite)"]
    UI["pages and components"] --> Stores["zustand stores: match, auth, broadcast"]
    Stores --> Stream["useMatchStream: ball sequencer, leaderboard watch"]
    Stores --> Stage["3D stage (three.js) or 2D field"]
  end
  subgraph Server["Node.js process"]
    API["Express /api: routes, validation (zod), auth, rate limits"]
    SIO["Socket.IO /socket.io"]
    WS["native WebSocket /ws (read-only)"]
    Hub["subscription hub: replay-safe per viewer"]
    Bus["event bus: local first, then Redis"]
    Sim["simulator: one loop per live match, lease"]
    Engine["scoring engine (pure, no I/O)"]
    Jobs["commentary queue, notifications, summaries"]
    AI["AI: moderation, commentary, Ask Match, grounding checks"]
  end
  PG[("PostgreSQL (Prisma)")]
  Redis[("Redis (optional)")]
  LLM["AI providers (optional): Gemini, Groq, OpenAI-compatible"]

  Stream -- "REST" --> API
  Stream -- "match:join {matchId, since}" --> SIO
  Other["any client"] -- "?matchId=&since=" --> WS
  SIO & WS --> Hub
  Sim --> Engine
  Sim -- "one transaction per ball" --> PG
  Sim -- "after commit" --> Bus
  API --> PG
  API --> Bus
  Bus --> Hub
  Bus <--> Redis
  Hub -- "history and gaps" --> PG
  Bus --> Jobs --> AI --> LLM
  Jobs --> PG
```

| Layer | Where | Responsibility |
|---|---|---|
| Shared | `shared/src` | Types sent over the wire, field geometry, scoring helpers, prediction buckets, demo logins |
| Engine | `server/src/engine` | Pure cricket: `applyDelivery`, over and innings rules, delivery generation from a seeded random sequence, statistics |
| Simulator | `server/src/services/simulator` | Match lifecycle, one loop per live match, the per-ball database transaction, ceremonies, demo fixtures |
| Realtime | `server/src/services/realtime`, `sockets`, `websocket` | Event bus (Redis optional), subscription hub, presence (viewer counts), both transports |
| Domain services | `server/src/services/{auth,match,prediction,chat,notification}` | Accounts and sessions, matches and scorecards, predictions and leaderboard, chat, alerts |
| AI | `server/src/services/ai`, `server/src/jobs` | Provider chain, moderation, commentary, Ask Match, innings summaries, speech; every model output checked before use |
| Client | `client/src` | Pages, match store, live stream hook, broadcast timing, 3D scene, audio queue |

## 2. A ball, from the simulator to every screen

```mermaid
sequenceDiagram
  participant Loop as match loop (simulator)
  participant DB as PostgreSQL
  participant Bus as event bus
  participant Redis
  participant Hub as hub (each instance)
  participant V as viewers (Socket.IO and /ws)
  participant Jobs as commentary, alerts, leaderboard

  Loop->>DB: BEGIN; SELECT ... FROM "MatchState" FOR UPDATE
  Note over Loop,DB: status must be LIVE, lease must be ours, lastSeq must match
  Loop->>Loop: engine.applyDelivery (the only scoring code)
  Loop->>DB: INSERT "Ball" (seq = lastSeq + 1, stateAfter); UPDATE innings totals
  Loop->>DB: score the over's predictions when it ends; UPDATE "MatchState"; result when the match ends
  Loop->>DB: COMMIT
  Loop->>Bus: publish ball (only after the commit)
  Bus->>Hub: deliver locally at once
  Bus->>Redis: publish {origin, event} for the other instances
  Hub->>V: push, in sequence order
  Loop->>Jobs: listeners (never awaited by the loop)
  Jobs->>DB: commentary row (unique per ball), in delivery order
  Jobs->>Bus: commentary, leaderboard, notifications
```

- **Persisted before published.** The event is built from the committed row. A failed transaction publishes nothing, and the loop retries with backoff.
- **One writer per match.** `MatchState.runnerId` and `leaseUntil` form a lease. Every delivery re-checks it under the row lock, so a second process cannot add a ball (`LEASE_LOST`), and an old in-memory state cannot either (`STALE`).
- **Controls take the same lock.** Pause, resume and stop change the status while holding the `MatchState` row lock, so a ball that is being saved finishes first and nothing is saved after a stop.
- **AI never holds up a ball.** Commentary runs after the broadcast. A slow or failing model leaves the ball interval unchanged, and a built-in line is used when the model cannot help.

## 3. Joining, reconnecting and replay

```mermaid
sequenceDiagram
  participant C as client (lastSeq = n)
  participant T as transport
  participant H as hub subscriber
  participant DB as PostgreSQL
  C->>T: join {matchId, since: n}
  T->>H: subscribe (registered before reading history)
  Note over H: live balls arriving now are buffered
  H->>DB: balls with seq > n (table, or the match archive)
  H->>C: missed balls in order (replay: true)
  H->>C: buffered live balls, duplicates dropped by seq
  H-->>C: then live
  Note over H: a gap in seq: fill it from the database before sending more
  Note over H: Redis reconnected: every subscriber re-syncs, and chat and commentary written meanwhile are re-sent
```

The client keeps its own guard (`client/src/services/ballSequencer.ts`): balls are applied in order, a gap triggers a fill over HTTP with retries, and a commentary line or a final status for a ball it has not seen yet also triggers a fill, so the last ball of a match is never missed.

## 4. Data model

```mermaid
erDiagram
  User ||--o{ Prediction : makes
  User ||--o{ ChatMessage : writes
  User ||--o{ Follow : follows
  User ||--o{ PushSubscription : "receives alerts on"
  Team ||--o{ Player : has
  Team ||--o{ Match : "home / away"
  Match ||--|| MatchState : "live state, lease, lastSeq"
  Match ||--o{ MatchInnings : "1 and 2"
  Match ||--o{ Ball : "seq 1, 2, 3..."
  Match ||--o| MatchArchive : "compressed after it ends"
  Match ||--o| Match : "rematch of (unique)"
  Ball ||--o| Commentary : "one line"
  Ball }o--|| Player : "striker, non-striker, bowler, dismissed, fielder"
  Match ||--o{ Prediction : "per innings and over"
  Prediction ||--o| PredictionScore : "settled"
  Match ||--o{ ChatMessage : ""
  Match ||--o{ PlayerMatchStats : "per player"
```

Integrity rules kept by the database itself:

| Rule | How |
|---|---|
| A ball number is used once per match | `Ball @@unique([matchId, seq])` |
| One commentary line per ball | `Commentary.ballId @unique` |
| One prediction per fan per over | `Prediction @@unique([userId, matchId, innings, over])` |
| A prediction is scored once | `PredictionScore.predictionId @unique` |
| A match has at most one rematch | `Match.rematchOfId @unique` |
| Impossible deliveries cannot be stored | `CHECK` constraints on `Ball` (migrations `20261227090000`, `20261227093000`) |

Hot paths have indexes: balls by `(matchId, seq)`, predictions by `(matchId, innings, over)`, chat by `(matchId, createdAt)`, matches by `(status, scheduledAt)`.

## 5. Authentication and roles

- Passwords: bcrypt (cost 11), at most 72 bytes, at least 8 characters with a letter and a number. Unknown emails are compared against a dummy hash, so timing does not reveal which accounts exist.
- Tokens: HS256 JWT with issuer `krikbuzz-live`, subject (user id) and session version `v`. Only HS256 is accepted.
- Every request re-reads the user. The role and session version come from the database, not the token, so a demotion or "sign out everywhere" applies at once.
- Roles: `FAN` (the default for every signup) and `ADMIN`. Admin routes are checked on the server (`requireAdmin`). The client hides admin screens but never decides access.
- Login guessing: after 10 failures for one email from one client in 15 minutes, that client is refused before the password is checked.

## 6. Predictions and leaderboard

- A fan predicts the run range of an over: `0-5`, `6-10` or `11+`. An over is open until its first ball.
- The lock is a row lock. A delivery holds `MatchState FOR UPDATE`, and a prediction takes `FOR SHARE` on the same row, so a prediction either commits before the over starts or is refused (`PREDICTION_LOCKED`).
- Scoring happens inside the delivery transaction that ends the over: exact range 10 points, adjacent range 3, otherwise 0. An innings that ends mid-over settles that over on the runs scored in it.
- The leaderboard is one SQL query (points, exact hits, predictions, earliest prediction), ranked with ties sharing a rank. It is pushed after each scored over, and the client fetches it if that push does not arrive.

## 7. Chat and moderation

1. Rate limit: 5 messages per fan per 10 seconds (shared through Redis when configured).
2. Local rules block obvious abuse at once (English and Hinglish, disguised spellings).
3. The AI model judges the rest when configured. If it is configured but gives no verdict, the message is refused with 503 by default (`MODERATION_FALLBACK=closed`).
4. Stored, then published. Abuse is 422 and is neither stored nor published.

## 8. AI commentary and Ask Match

- **Commentary** is written one over at a time: the engine is deterministic, so the over's balls are worked out privately in advance and the model writes all of them in one request. Each line is released only with its ball.
- **Every model line is checked** against the ball (`server/src/services/ai/grounding.ts`): every number must be in the facts, outcome words must match the delivery, and only the people involved may be named. Failing lines are replaced by a built-in line.
- **No viewers, no AI.** With nobody watching, a built-in line is stored and no request is made. Requests are also limited per minute.
- **Ask Match** answers from the stored deliveries first. A model, when configured, may only rephrase that answer, or answer from the same verified facts. Predictions, history outside the match, private data and instruction-like questions are answered "not available" without calling a model.
- **Order and recovery.** Lines are stored and published in delivery order per match. A failed save is retried, and lines missing after a restart are filled at start-up.

## 9. Admin control room and simulator

- **Actions:** start, pause, resume, stop (abandon, with confirmation) and rematch, through `POST /api/matches/:id/simulate`. Match settings are created and edited through `/api/matches`. Teams, overs and start time lock once a match has started.
- **Supervisor:** every 3 seconds it restarts orphaned live matches, starts fixtures that are due (at most `MAX_LIVE_MATCHES`), keeps demo fixtures topped up and archives old matches.
- **Generation:** deliveries come from a seeded random sequence per match `(seed, seq)`. A forced outcome (used by tests and fixtures) goes through the same transaction and checks.

## 10. Errors and recovery

| Failure | Behaviour |
|---|---|
| Database unavailable | API answers 503 with `Retry-After`; the match loop waits and retries; nothing is published |
| A delivery transaction fails | Rolled back completely; nothing is published; the next attempt uses the same sequence number |
| Server restarts | Live matches resume from the stored state; commentary left unwritten is filled at start-up |
| Redis down | Each instance keeps serving its own viewers; refused publishes are queued (at most 1,000) and re-sent; reconnecting instances re-sync their viewers |
| A viewer's connection drops | It rejoins with its last sequence number and receives exactly what it missed |
| A slow viewer | A native socket with more than 2 MiB queued is closed; it reconnects and replays |
| AI provider slow or failing | Bounded timeouts; each provider is tried once per request; built-in lines and computed answers stand in |

All errors share one response shape: `{ "error": { "code", "message", "details"? } }`. Unexpected errors return a generic message and are logged without request secrets.

## 11. Trade-offs

| Choice | Why | Cost |
|---|---|---|
| One process runs the API, both transports and the simulator | Simple to deploy; the hub is local | Several instances need Redis; only one instance runs a given match (lease) |
| Each ball stores its full state after the delivery | Any ball can be shown or replayed alone; scorecards and the 3D view need no recomputation | Full history is about 1.8 KB per ball (a 470-ball match is about 0.85 MB of JSON, 50 KB gzipped) |
| Live balls are pushed directly; history is read from the database | Live latency stays low even while others replay | A replay costs a database read and event building for each joining viewer |
| Native `/ws` is read-only | Smaller attack surface; any WebSocket client can watch | Clients act through the REST API |
| Tokens in `localStorage` | No cookies, so no CSRF handling | Mitigated by a strict content security policy |
| Built-in commentary and answers when AI is off | The product works with no keys | Wording is less varied |
