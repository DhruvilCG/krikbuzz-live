# Krikbuzz Live Guide: Technical Parts (5 to 10)

Back to the [main guide](KRIKBUZZ_COMPLETE_PROJECT_GUIDE.md). Paths: backend files are in `server/src/`, frontend in `client/src/`.

---

# PART 5: Backend explanation

The **backend** is the program that runs on the server. Browsers never see its code; they only talk to it.

## 5.1 Folder structure

```
server/
  prisma/schema.prisma      the database design (tables)
  prisma/migrations/        9 step-by-step changes to the database design
  src/
    index.ts                starts the server, handles shutdown signals
    server.ts               connects everything: API, both live gateways, simulator, background jobs
    app.ts                  the Express app: security headers, JSON body limit, rate limit, routes, errors
    config/env.ts           reads and checks every setting (DATABASE_URL, JWT_SECRET, ...)
    config/probabilities.ts how likely each outcome is (entertainment tuning, not real statistics)
    routes/index.ts         the list of every API address
    controllers/            small functions: read the request, call a service, send the answer
    services/               the real work (auth, match, prediction, chat, simulator, realtime, ai, notification)
    engine/                 pure cricket logic: scoring, generator, statistics, seeded random numbers
    jobs/commentaryQueue.ts background commentary in ball order
    middleware/             auth checks, rate limits, error handling
    sockets/                Socket.IO gateway
    websocket/              native /ws gateway
    utils/                  database client, Redis client, logger, validation, error helpers
    prisma/seed.ts          creates teams, players, admin, demo matches
  voice/worker.mjs          optional local text-to-speech voice
  tests/                    33 test files
  load/                     load test and benchmark tools
```

## 5.2 Entry point and startup

1. `index.ts` calls `startServer` (`server.ts`).
2. `server.ts`: connects to the database, prepares push keys, builds the Express app, attaches the **native WebSocket gateway** and the **Socket.IO gateway** to the same HTTP server, and starts listening on the port (4100 by default).
3. If `SIMULATOR=true`: starts the **supervisor** (every 3 seconds it resumes live matches that lost their loop, starts due fixtures, keeps demo fixtures topped up, archives old matches) and **recovers commentary** for any ball left without a line (for example after a crash).
4. It wires the "after each ball" reactions: commentary queue, notifications, innings summary.
5. On `SIGTERM` / `SIGINT` (a stop signal from the host): stop the simulator, finish commentary (up to 4 s), close both gateways, Redis and the database; forced exit after 12 seconds.

If the database cannot be reached at start, it prints a clear message and exits.

## 5.3 Routes, controllers and services

A **route** is an address plus a method (for example `POST /api/matches/:id/chat`). The **controller** reads the request and calls a **service**. The service does the real work. The full route list with request and response formats is in `docs/API.md`.

| Area | Routes (all start with `/api`) | Controller | Service |
|---|---|---|---|
| System | `GET /health`, `/ready`, `/config`, `/teams`, `/players/:id`, `/admin/ai` | `systemController.ts` | `teamService.ts`, `providers/index.ts` |
| Accounts | `POST /auth/signup`, `/auth/login`, `/auth/sign-out-everywhere`; `GET, PATCH /auth/me` | `authController.ts` | `auth/authService.ts` |
| Matches | `GET /matches`, `/matches/:id`, `/:id/balls`, `/:id/commentary`, `/:id/scorecard`; admin `POST /matches`, `PATCH /matches/:id`, `POST /:id/simulate` | `matchController.ts` | `match/matchService.ts`, `simulator/simulatorService.ts` |
| Fans | `POST /:id/predictions`, `GET /:id/predictions/me`, `GET /:id/leaderboard`, `GET, POST /:id/chat`, `POST /:id/ask`, audio | `fanController.ts` | `prediction/`, `chat/`, `ai/askService.ts`, `ai/ttsService.ts` |
| Alerts | `GET /notifications`, `POST /notifications/read`, `PATCH /notifications/prefs`, `GET, PUT /follows`, `POST /push/subscribe`, `/push/unsubscribe` | `systemController.ts` | `notification/notificationService.ts` |

## 5.4 Middleware

**Middleware** is code that runs on every request before (or after) the route.

| File / place | Does |
|---|---|
| `app.ts` helmet | Security headers and a strict Content Security Policy (only the site's own scripts may run) |
| `app.ts` cors | Only allowed origins (`CLIENT_URL`, Render's own URL) |
| `app.ts` | Refuses URLs containing control characters (400 "Malformed URL.") |
| `app.ts` | JSON bodies up to 32 KB; compression |
| `middleware/rateLimit.ts` | 3,000 requests per minute per user or IP for all of `/api`, plus tighter limits on specific routes |
| `middleware/auth.ts` | `requireAuth` (valid token, user still exists, session version matches), `requireAdmin` |
| `middleware/errors.ts` | Turns every error into `{ "error": { code, message, details } }`; database down → 503; unknown errors → 500 with a generic message |

## 5.5 Database access

All database access goes through Prisma (`utils/prisma.ts`). Raw SQL is used only where needed (row locks, the leaderboard query, `EXPLAIN` in benchmarks), always with Prisma's **tagged templates**, which send values separately from the SQL text, so they cannot inject SQL.

## 5.6 Authentication and authorization

- **Authentication** = "who are you?" (token check in `middleware/auth.ts`).
- **Authorization** = "are you allowed?" (`requireAdmin` for admin routes; fans can only see their own predictions; push unsubscribe only removes your own).

## 5.7 Real-time gateways

- `sockets/socketGateway.ts`: Socket.IO. Accepts only `match:join` (with an acknowledgement reply) and `match:leave`. Limit: 20 joins per 10 seconds per connection. A newer join cancels an older one ("SUPERSEDED").
- `websocket/nativeGateway.ts`: `/ws?matchId=&since=`. Read-only; a message from the client over 1 KB closes it; ping every 30 s; a client with more than 2 MiB waiting is disconnected (it reconnects and replays).

## 5.8 Event bus and Redis

- `services/realtime/eventBus.ts`: one stream of match events. `publish` delivers to this server's viewers first, then sends to Redis (if set) with an "origin" tag so the server ignores its own echo.
- With Redis: other servers receive the event. If Redis refuses, up to 1,000 events wait in an `unsent` queue. After a Redis reconnect, every viewer re-syncs from the database, and chat and commentary written meanwhile are re-sent.
- `services/realtime/presence.ts`: viewer counts, added across servers with Redis.
- `services/rateLimiter.ts`: sliding-window limits, in Redis (with a small Lua script, so the check and count happen as one step) or in memory.

## 5.9 AI integration

`services/ai/providers/index.ts` keeps a **chain** of AI services in the order of `AI_PROVIDERS`. If one fails or hits its limit, it "rests" (an hour for daily limits, briefly for per-minute limits) and the next is used. The admin page shows this (`GET /api/admin/ai`). Details: Part 10.

## 5.10 Error handling and validation

- Validation: `utils/validation.ts` with zod. Every body and query is checked; unknown fields on match creation (such as `status`) are refused.
- Errors: `utils/errors.ts` defines `AppError(status, code, message)`. Error codes are listed in `docs/API.md`.
- Background errors (commentary, notifications) are logged and never stop the match.

## 5.11 Background jobs and queues

| Job | File | What |
|---|---|---|
| Commentary queue | `jobs/commentaryQueue.ts` | Generates lines in parallel, **saves and publishes them in ball order**; retries saves; fills gaps at start-up |
| Supervisor | `simulatorService.ts` | Every 3 s: resume, start fixtures, demo top-up, archive |
| Archive | `match/archiveService.ts` | One finished match per call, 60 minutes after the end: balls + commentary → one compressed (Brotli) row |
| Presence | `realtime/presence.ts` | Viewer counts pushed within about a second |
| Notifications | `notificationService.ts` | Push and tray alerts with throttling |

## 5.12 Important backend files

| File | Responsibility | Simple explanation |
|---|---|---|
| `index.ts` | Process start and stop | Turns the server on and off safely |
| `server.ts` | Wiring | Plugs all parts together |
| `app.ts` | HTTP app | Security, limits, routes, errors |
| `config/env.ts` | Settings | Reads `.env`, refuses bad values (for example a short JWT secret) |
| `routes/index.ts` | Address list | Which address goes to which code, with which limits |
| `middleware/auth.ts` | Access checks | Checks the token and role |
| `middleware/errors.ts` | Error answers | One error format everywhere |
| `utils/validation.ts` | Input checks | Rules for every request body |
| `services/auth/authService.ts` | Accounts | Signup, login, tokens, password changes, sign-out everywhere |
| `services/match/matchService.ts` | Matches | List, details, create, edit, scorecard, toss |
| `services/match/ballTable.ts`, `ballRepository.ts` | Ball history | Reads balls from the table or the archive |
| `services/match/archiveService.ts` | Archive | Compresses finished matches |
| `services/simulator/simulatorService.ts` | Match lifecycle | Loops, lease, start/pause/stop, supervisor, rematch |
| `services/simulator/deliveryService.ts` | One ball | The single database transaction per ball |
| `services/simulator/ceremonyService.ts` | Broadcast phases | Line-ups, toss, walk-out, break, result |
| `services/simulator/demoFixtures.ts` | Demo | Keeps one match live and a few upcoming |
| `engine/scoring.ts` | Cricket rules | Pure scoring |
| `engine/generator.ts` | Next ball | Chooses outcome, then a consistent shot and trajectory |
| `engine/stats.ts` | Statistics | Scorecard numbers from balls |
| `engine/rng.ts` | Random numbers | Seeded, so a match can be replayed exactly |
| `services/prediction/predictionService.ts` | Predictions | Submit, lock, settle, leaderboard |
| `services/chat/chatService.ts` | Chat | Limit, moderate, save, publish |
| `services/realtime/eventBus.ts` | Event stream | Local + Redis delivery |
| `services/realtime/subscriptionHub.ts` | Per-viewer delivery | Replay, buffer, gap fill, no duplicates |
| `sockets/socketGateway.ts` | Socket.IO | The website's live connection |
| `websocket/nativeGateway.ts` | `/ws` | Plain WebSocket endpoint |
| `services/ai/*` | AI | Providers, commentary, grounding, Ask, moderation, summaries, speech |
| `jobs/commentaryQueue.ts` | Commentary order | Lines in ball order |
| `services/notification/notificationService.ts` | Alerts | Follows, preferences, push |
| `prisma/seed.ts` | Starting data | Teams, players, admin, demo accounts, two finished matches, fixtures |

---

# PART 6: Frontend explanation

The **frontend** is the website in the browser.

## 6.1 Folder structure

```
client/src/
  main.tsx              starts React, loads fonts and styles, registers the service worker
  App.tsx               pages and protection rules
  layouts/AppLayout.tsx header, navigation, notifications bell, footer
  pages/                Landing, Matches, Match, Auth (login/signup), Profile, Admin, Teams/Player
  components/           reusable pieces; components/match/ for the match page
  hooks/                useMatchStream (live connection), useAsync (loading data)
  services/             api (REST), ballSequencer, audio, leaderboardWatch, push
  store/                zustand stores: auth, match, broadcast, follows
  three/                the 3D scene: stadium, players, ball, cameras, animation planning
  utils/                formatting, schedule text, redirects
client/public/          service worker (sw.js), manifest, icons, images
```

## 6.2 Entry, routing and pages

`main.tsx` renders `App`. `App.tsx` defines the pages:

| Address | Page | Who |
|---|---|---|
| `/` | `LandingPage` | Everyone |
| `/login`, `/signup` | `AuthPage` (with demo accounts box) | Everyone |
| `/matches` | `MatchesPage` | Everyone |
| `/matches/:id` | `MatchPage` (stage, score bar, tabs: Commentary, Scorecard, Stats, Predict, Ranks, Chat, Ask) | Everyone (some tabs need sign-in) |
| `/teams`, `/players/:id` | `TeamsPages` | Everyone |
| `/profile` | `ProfilePage` (name, password, alert settings, sign out everywhere) | Signed in |
| `/admin` | `AdminPage` (control room) | Admin, after the server confirms the role |
| anything else | "That page is out of bounds" | |

Pages are **lazy-loaded** (downloaded only when opened) and wrapped in an error boundary that shows a friendly message if a page fails to load.

## 6.3 State management

| Store | Holds |
|---|---|
| `store/auth.ts` | Token and user (saved in `localStorage`), whether the server confirmed it, the welcome message; keeps tabs in sync |
| `store/match.ts` | The match, all balls (merged by sequence number: duplicates vanish, order is guaranteed), commentary, chat, leaderboard, phase (phases only move forward) |
| `store/broadcast.ts` | What the 3D scene plays now, the camera choice, which balls are revealed |
| `store/follows.ts` | Followed matches and teams |

## 6.4 Talking to the backend

- **REST:** `services/api.ts` wraps `fetch`, adds the token, turns error answers into messages, and signs the user out on a 401.
- **Live:** `hooks/useMatchStream.ts` opens Socket.IO, sends `match:join {matchId, since, viewerId}`, and on each event updates the store. `viewerId` lets the server count several tabs of one browser as one viewer.
- **After a reconnect:** it rejoins with the last sequence number; commentary, chat and leaderboard (not numbered) are re-read over REST.

## 6.5 Ball sequencing (`services/ballSequencer.ts`)

- Accepts a ball only if it is exactly the next number.
- Ignores a ball it already has.
- If a ball jumps ahead (a hole), it reads the missing balls with `GET /balls?since=` and retries with back-off.
- A commentary line or "match finished" for a ball it does not have also triggers a fill, so even the **last ball** of a match is never missed.

## 6.6 3D rendering, animation and audio

- `three/BroadcastScene.tsx` builds the scene; `Stadium/`, `Players/`, `Ball/`, `Cameras/` draw it. Players are posed directly each frame (not by React re-rendering), for speed.
- `three/Animations/choreography.ts` turns a stored delivery into a timed plan (pure functions of delivery and time).
- `store/broadcast.ts` reveals the score at the moment the result is visible.
- `framer-motion` animates the page elements (FOUR/SIX/WICKET graphic, panels) and respects "reduce motion" settings.
- `services/audio.ts` plays speech in order, one voice at a time, skipping waiting lines to stay with the live ball.

## 6.7 Error, loading and responsive layouts

- `components/ui.tsx`: `Skeleton` (grey placeholder while loading), `Empty` (nothing to show), `ErrorState` (with retry).
- Tailwind breakpoints make the match page a column on phones and side-by-side panels on large screens.
- Offline: the service worker serves cached public data and the page says it is not live.

## 6.8 Important frontend files

| File | What it does |
|---|---|
| `App.tsx` | Pages and access rules |
| `layouts/AppLayout.tsx` | Header, navigation, notification bell |
| `pages/MatchPage.tsx` | The live match screen and its tabs |
| `pages/AdminPage.tsx` | Control room |
| `pages/AuthPage.tsx` | Login, signup, demo accounts box |
| `hooks/useMatchStream.ts` | Live connection, join, rejoin, refresh after gaps |
| `services/ballSequencer.ts` | Exactly-once, in-order balls |
| `services/api.ts` | All REST calls |
| `store/match.ts` | Match data in memory |
| `store/broadcast.ts` | Playback, cameras, reveal timing |
| `components/match/Stage.tsx` | 3D/2D switch, camera menu, sound controls, big-moment graphic |
| `components/match/ScoreBar.tsx` | Live score line |
| `components/match/PredictPanel.tsx`, `LeaderboardPanel.tsx`, `ChatPanel.tsx`, `AskPanel.tsx`, `Commentary.tsx`, `Scorecards.tsx`, `Stats.tsx` | The tabs |
| `components/match/Ceremony.tsx` | Line-ups, toss, result overlays |
| `components/match/FlatField.tsx` | 2D view |
| `three/BroadcastScene.tsx`, `three/Cameras/CameraDirector.tsx`, `three/Animations/choreography.ts` | The 3D broadcast |
| `services/audio.ts` | Spoken commentary |
| `services/push.ts`, `components/Notifications.tsx`, `AlertSettings.tsx`, `FollowButtons.tsx` | Alerts |
| `components/WelcomeTour.tsx` | First sign-in tour |
| `public/sw.js` | Offline cache |

---

# PART 7: Database and data models

## 7.1 Which database

**PostgreSQL**: version 18 on the development machine, **Neon** (hosted PostgreSQL, AWS us-west-2) in production. The design is in `server/prisma/schema.prisma`; changes are applied by **9 migrations** in `server/prisma/migrations/` (from `20261221074008_init` to `20261228090000_match_rematch_link`).

## 7.2 Models (tables)

| Model | Stores | Real-world example |
|---|---|---|
| `User` | Email (unique), name, password **hash**, role, `tokenVersion`, alert preferences | "Riya, FAN, version 0" |
| `Team` | Name and short name (both unique), city, colours | "Mumbai Mariners, MUM, blue and gold" |
| `Player` | Name, team, role, batting hand, bowling style, skills, batting order (unique per team) | "No. 3 for Delhi, right-handed batter" |
| `Match` | Teams, overs, interval, preset, venue, status, schedule, start and end times, toss, result, winner, `rematchOfId` (unique), seed | "MUM v DEL, 20 overs, LIVE" |
| `MatchState` | One per match: `lastSeq`, the live score snapshot (`live`), broadcast `phase`, which over started (prediction lock), `runnerId` and `leaseUntil` (lease) | "last ball 74, over 13 started, run by server X until 12:00:15" |
| `MatchInnings` | Innings 1 or 2: batting and bowling team, runs, wickets, legal balls, target, completed | "Innings 2: 120/4 chasing 168" |
| `Ball` | One delivery: `seq`, innings, over, ball, striker, non-striker, bowler, runs, extras and type, wicket and type, dismissed, fielder, run-out crossing, free hit, shot, trajectory, animation, **full score after the ball** (`stateAfter`) | "Ball 75: over 13.3, four through cover" |
| `Commentary` | One line per ball (`ballId` unique, `seq` unique per match), text, source (ai/template), extra (joke, fan answer) | "Ball 75: 'Driven, four!'" |
| `MatchArchive` | A finished match's balls and commentary, compressed into one row | |
| `PlayerMatchStats` | Per player per match totals (for profiles) | "Player X: 54 runs, 2 wickets in match Y" |
| `Prediction` | Fan, match, innings, over, bucket (unique per fan/match/innings/over) | "Riya: innings 1 over 8, 6-10" |
| `PredictionScore` | One per prediction (unique): points and actual runs | "10 points, 9 runs" |
| `ChatMessage` | Match, user, text, time | |
| `Notification`, `PushSubscription`, `Follow` | Alerts tray, browser push addresses, follows (unique per user/kind/target) | |
| `AppSetting` | Small stored settings (for example generated push keys) | |

## 7.3 Relationship diagram

```mermaid
erDiagram
  User ||--o{ Prediction : makes
  User ||--o{ ChatMessage : writes
  User ||--o{ Follow : follows
  Team ||--o{ Player : has
  Team ||--o{ Match : "home or away"
  Match ||--|| MatchState : "live state"
  Match ||--o{ MatchInnings : "2 innings"
  Match ||--o{ Ball : "balls by seq"
  Match ||--o| MatchArchive : "after it ends"
  Ball ||--o| Commentary : "one line"
  Match ||--o{ Prediction : ""
  Prediction ||--o| PredictionScore : "settled"
  Match ||--o{ ChatMessage : ""
```

## 7.4 Keys, indexes and constraints

- **Primary key** = the unique id of each row (`cuid` strings like `cm5x...`). **Foreign key** = a column pointing to another table's row (for example `Ball.matchId` → `Match.id`); deleting a match deletes its balls ("cascade").
- **Unique constraints that protect correctness:** `Ball (matchId, seq)`, `Commentary.ballId`, `Commentary (matchId, seq)`, `Prediction (userId, matchId, innings, over)`, `PredictionScore.predictionId`, `Match.rematchOfId`, `User.email`.
- **CHECK constraints** (migrations `20261227090000_ball_integrity_checks` and `20261227093000_...`): the database itself refuses impossible balls (for example negative runs).
- **Indexes** (for speed): matches by `(status, scheduledAt)`, predictions by `(matchId, innings, over)`, chat by `(matchId, createdAt)`, balls by `(matchId, innings, over)`, striker, bowler.

## 7.5 How data is saved and protected

- **A ball is saved in one transaction** (Part 4.1). A transaction is "all or nothing": either every change is saved, or none is.
- **Duplicate deliveries are impossible** three ways: the row lock means only one save at a time per match; the `lastSeq` check rejects an outdated loop; and the unique `(matchId, seq)` index would reject a second ball with the same number.
- **Match history:** every ball keeps its full state after the ball, so any moment can be shown. After 60 minutes, finished matches are moved into `MatchArchive` (about 26 KB instead of about 450 KB plus indexes); readers do not notice.
- **Scorecards** are rebuilt from the balls (`engine/stats.ts`), so they always agree with the history. The engine can also replay all stored balls (`replayDeliveries`) to rebuild the exact state, which is how a restarted server resumes a match.
- **If a database operation fails:** the transaction rolls back; nothing is published; the loop retries with back-off; the API answers 503 with `Retry-After`; tests in `rollback.test.ts` force failures and check nothing partial remains.

---

# PART 8: Real-time system explanation

## 8.1 The ideas

- **Real-time** means you see a change the moment it happens, without pressing refresh.
- **HTTP** (normal web request) is like sending a letter and getting a reply: the browser must ask each time.
- **WebSocket** is like a phone call that stays open: either side can speak at any moment. The server can push a ball as soon as it exists.
- **Socket.IO** is a library built on WebSocket that adds automatic reconnection, "rooms", named events, acknowledgements ("I got your join request") and a fallback to normal requests if WebSockets are blocked.

## 8.2 Why both exist here

- The **website uses Socket.IO** (reconnection and acknowledgements make it robust).
- **`/ws` is a plain WebSocket** so *any* program (a test tool, a script, another app) can watch a match with a standard WebSocket and JSON, as the brief requires. It is read-only.
- Both read from the **same subscription hub**, so they get exactly the same events.

## 8.3 What happens when 50 people watch

Each of the 50 browsers has one open connection. When ball 75 is saved, the server loops over the subscribers of that match and sends the same message to each. No viewer has to ask. In the local benchmark, 50 Socket.IO viewers received 1,000 of 1,000 messages with p99 about 5 ms; 200 viewers received 4,000 of 4,000 with p99 about 26 ms (same machine, so internet delay is not included).

## 8.4 Sequence numbers and order

Each ball of a match has a number: 1, 2, 3, ... (`seq`). Order matters because the score after ball 3 depends on ball 2. The viewer keeps "the last number I applied". It applies only the next number, ignores repeats, and fetches any gap.

## 8.5 Example with three balls

1. Ball 1 (dot) and ball 2 (single) arrive. The viewer holds 1 and 2.
2. The viewer's internet drops. Ball 3 (four) is saved and published, but the viewer does not receive it.
3. Internet returns. Socket.IO reconnects automatically. The website sends `match:join {since: 2}`.
4. The hub registers the viewer, starts buffering, reads balls with `seq > 2` from the database → ball 3, sends it with `replay: true`.
5. Ball 4 was saved during the read; it was in the buffer too. The hub sends it once (duplicates removed by `seq`).
6. If somehow ball 5 arrives before 4, the website sees a hole and calls `GET /balls?since=3`.

## 8.6 Redis and multiple servers

With one server (the current deployment), Redis is not needed. With several servers behind a load balancer, viewers of the same match may be on different servers, while only one server runs that match. **Redis pub/sub** ("publish/subscribe": a radio channel that every server listens to) carries each event to the other servers. Redis also shares chat rate limits, login limits and viewer counts.

**During a Redis outage:** each server keeps serving its own viewers; events that could not be sent wait in a queue (at most 1,000). **After recovery:** the queue is resent, every viewer re-reads missed balls from the database, and chat and commentary written meanwhile are re-sent. Tested in `redis-outage.test.ts`, `redis-recovery.test.ts`, `cluster.test.ts` (with a real Redis, five runs on 28 Dec 2026).

---

# PART 9: Cricket scoring engine

Code: `server/src/engine/scoring.ts` (rules), `generator.ts` (what happens on the next ball), `stats.ts` (scorecards). The engine is **pure**: given the state and an outcome, it returns the new state. It never reads the database.

## 9.1 Words

| Word | Meaning |
|---|---|
| **Delivery** | Any ball bowled, including wides and no-balls |
| **Legal ball** | A delivery that counts towards the 6 of an over: not a wide, not a no-ball |
| **Batter runs** | Runs hit off the bat; credited to the batter |
| **Extras** | Runs not off the bat: wides, no-balls (the 1-run penalty), byes, leg-byes |
| **Total runs** | Batter runs + extras; added to the team score |
| **Runs run** | How many times the batters crossed; decides who faces the next ball |

## 9.2 The rules as coded

| Rule | Code behaviour | Example |
|---|---|---|
| Wide | 1 run (+ any run), not legal, not a ball faced, charged to bowler | Wide that also runs 1: extras 2, total 2 |
| No-ball | 1-run penalty + batter runs, not legal, counts as faced, **next ball is a free hit** | No-ball hit for 4: batter 4, extras 1, total 5 |
| Bye / leg-bye | Extras, legal ball, **not charged to the bowler** | 2 leg-byes: extras 2, bowler conceded 0 |
| Bat runs | Credited to batter and bowler; a 4 or 6 with no running counts as a boundary | |
| Strike rotation | Odd runs run → batters swap; end of over → swap again | Single off the 6th ball: the same batter faces the next over's first ball |
| Over completion | After the 6th legal ball; maiden if bowler conceded 0; the bowler cannot bowl the next over | |
| Bowler quota | Maximum overs = overs ÷ 5, rounded up (4 in a T20) | |
| Wickets | Bowled, caught, LBW, stumped: no runs on that ball; caught and stumped need a fielder; credited to the bowler | |
| Run-out | Can happen on any ball, including no-balls and free hits; not credited to the bowler; the crossing rule (Law 18.12.1) decides the ends | |
| Free hit | After a no-ball; carries over a following wide or no-ball; only a run-out can dismiss | |
| Impossible combinations refused | for example "caught on a wide", "runs on a bowled ball", "fielder on an LBW" | Engine throws "Invalid outcome" |
| Innings complete | 10 wickets, or all overs bowled, or target reached | |
| All out | 10 wickets: no new batter comes in | |
| Target and chase | Target = first-innings runs + 1. Required runs, balls left and required rate are shown | First innings 167 → target 168 |
| Result | Chasing side reaches the target → "won by N wickets" (10 − wickets lost). Ends 1 short → "Match tied". Otherwise "won by N runs" (target − 1 − runs) | Chasing 168, all out 160 → won by 7 runs |

## 9.3 Worked example: one over

Bowler starts over 5 with the score 40/1 (24 legal balls):

| Ball | Outcome | Batter | Extras | Total | Legal balls | Score |
|---|---|---|---|---|---|---|
| 4.1 | Dot | 0 | 0 | 0 | 25 | 40/1 |
| 4.2 | Wide | 0 | 1 | 1 | 25 | 41/1 |
| 4.2 | Four | 4 | 0 | 4 | 26 | 45/1 |
| 4.3 | No-ball, single run | 1 | 1 | 2 | 26 | 47/1 (next is a free hit; batters swapped) |
| 4.3 | Free hit, six | 6 | 0 | 6 | 27 | 53/1 |
| 4.4 | Leg-bye 1 | 0 | 1 | 1 | 28 | 54/1 (swap; bowler not charged) |
| 4.5 | Caught | 0 | 0 | 0 | 29 | 54/2 (new batter on strike) |
| 4.6 | Single | 1 | 0 | 1 | 30 | 55/2 (over ends; ends swap twice → same batter faces) |

The over had **8 deliveries but 6 legal balls**. Over runs = 15 (used for predictions: bucket `11+`). Bowler conceded 14 (the leg-bye is not charged).

The display `4.3` means "4 overs and 3 balls"; the API also gives `over: 5` (overs counted from 1).

## 9.4 How the next delivery is decided (`generator.ts`)

1. Pick the outcome first, from weights in `config/probabilities.ts`: for example dot 32, single 35, four 11, six 5, wicket 5, wide 3. These change with the preset (`BATTING`, `BOWLING`), the phase (powerplay, middle, death overs), and a chasing side's asking rate.
2. Pick the dismissal type if out (caught 58, bowled 19, LBW 10, run-out 8, stumped 5).
3. Then pick a shot, trajectory and animation **consistent with the outcome** (a six goes over the rope; a catch goes to a fielder).
4. The random numbers come from a seeded generator `(match seed, ball number)`, so the same match can be reproduced and previewed exactly.

These weights are entertainment tuning, not real cricket statistics.

## 9.5 Statistics

`engine/stats.ts` builds batting (runs, balls, fours, sixes, strike rate = runs ÷ balls × 100), bowling (overs, maidens, runs, wickets, economy = runs ÷ overs), extras, fall of wickets, partnerships and over runs from the stored balls. Tests reconcile 60 complete simulated matches with their scorecards (`engine.test.ts`).

---

# PART 10: AI implementation

## 10.1 Providers and models

| Setting | Meaning |
|---|---|
| `AI_PROVIDERS` | List in order, for example `gemini,groq`. `none` = no AI (**production setting**) |
| Gemini | `GEMINI_API_KEY`, model `GEMINI_MODEL` (default `gemini-flash-lite-latest`) |
| Groq, Cerebras, Mistral, OpenRouter | `<NAME>_API_KEY` and `<NAME>_MODEL` (no default model) |
| OpenAI-compatible | `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL` |
| `AI_COMMENTARY_RPM` | Commentary requests per minute (default 30) |
| `MODERATION_USE_AI` | `false` keeps chat moderation local |
| `MODERATION_FALLBACK` | `closed` (default): refuse when AI moderation gives no verdict. `local`: use built-in verdict |

**Real-provider verification: none.** No real AI key has been configured in any audit (the audits deliberately deferred it). Production has `AI_PROVIDERS=none`. Everything below is verified with **stand-in (mock) AI** in tests.

## 10.2 Feature by feature

| | Commentary | Ask Match | Moderation | Innings summary |
|---|---|---|---|---|
| **When called** | Once per **over** (not per ball), before it starts, only if someone is watching; a single-ball request if no plan exists | Per question, only if in scope | Per chat message that passes the local filter | End of each innings |
| **Input** | Facts of the over's balls: players involved, runs, wickets, score, plus up to 2 recent chat questions | The computed answer and verified match facts | The message text only | Innings facts |
| **Timeout** | 12 s (over), 5 s (single ball) | 8 s | 4 s | 12 s |
| **Output check** | `grounding.ts`: every number must be in the facts; outcome words must match the ball; only involved people named; line released only with its ball | Only numbers and people from the facts; must keep the computed figures; no invented result | JSON verdict | Number check |
| **Retries** | The provider chain moves to the next provider; no repeated request to the same provider | same | same | same |
| **Fallback** | Built-in line | Computed answer | Refuse 503 (default) | Built-in template |
| **Rate limit** | 30 per minute; big moments may use a reserved share | 30 questions per minute per fan | 5 messages / 10 s per fan | |
| **Privacy** | No user data sent | Private / personal questions never sent | Only the text | |
| **Tests (mock)** | `overCommentary.test.ts`, `commentary.test.ts`, `ai-audit.test.ts`, `social.test.ts` | `social.test.ts`, `ai-audit.test.ts` | `social.test.ts`, `ai-audit.test.ts` | `broadcast.test.ts` |

## 10.3 What AI does and does not do

**Does:** writes commentary wording, rephrases computed answers, judges borderline chat messages, writes innings summaries and ceremony lines.

**Does not:** decide any ball, score, wicket, prediction point or ranking; read or store user data; answer questions outside the match data; hold up a ball.

## 10.4 Speech

Spoken commentary is separate from AI text. `TTS_PROVIDER`: `browser` (default; production), `local` (Kokoro voice on the server, no key), `google`, `openai` (keys). Not tested with real paid speech services.

Continue: [KRIKBUZZ_GUIDE_SECURITY_TESTING_DEMO.md](KRIKBUZZ_GUIDE_SECURITY_TESTING_DEMO.md).
