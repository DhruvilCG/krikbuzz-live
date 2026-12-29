# Krikbuzz Live Guide: Security, Testing, Deployment, Demo (Parts 11 to 14, 16 to 18)

Back to the [main guide](KRIKBUZZ_COMPLETE_PROJECT_GUIDE.md). Judge questions are in [KRIKBUZZ_JUDGE_QA.md](KRIKBUZZ_JUDGE_QA.md).

---

# PART 11: Security

| Protection | What it means | How it is done here | Tested |
|---|---|---|---|
| Password hashing | Passwords are turned into a one-way scrambled value, so even the database owner cannot read them | bcrypt, cost 11, 72-byte limit, dummy-hash comparison for unknown emails | `auth.test.ts` |
| JWT | A signed login token | HS256 only, issuer checked, 7-day expiry, secret of at least 32 characters (server refuses to start otherwise) | `auth.test.ts`, `security.test.ts` |
| Session versioning | A number in the token that must match the database | Password change or "sign out everywhere" increases `tokenVersion`; old tokens stop working at once | `auth.test.ts` |
| Role-based access | What you may do depends on your role | `requireAdmin`; role read from the database on every request, never trusted from the token or the browser | 30-route matrix in `security.test.ts` |
| Admin-only routes | Create, edit, simulate, AI usage | 401 without token, 403 for fans | same |
| Input validation | Every input is checked | zod rules; control and invisible characters stripped; unknown fields refused; 32 KB body limit; malformed URLs refused | `security.test.ts`, `errors.test.ts` |
| SQL safety | Prevent "SQL injection" (tricking the database with text) | Prisma queries and tagged-template raw SQL (values sent separately) | `security.test.ts` |
| XSS protection | Prevent "cross-site scripting" (injected scripts running in other users' browsers) | React escapes all text; strict Content Security Policy (helmet); no HTML from users or AI is rendered | 12 XSS tests in `client/tests/ai-panels.test.tsx` |
| Rate limiting | Limits on how often | All `/api` 3,000/min; login 600 per 15 min + 10 failures per email per client; chat 5 / 10 s; Ask 30/min; predictions 60/min; Socket.IO joins 20 / 10 s | `security.test.ts`, `social.test.ts` |
| Brute-force protection | Stop password guessing | After 10 failures, the request is refused **before** the password is checked | `security.test.ts`; production check 28 Dec 2026 |
| Chat moderation | Block abuse | Local filter + optional AI; fail closed | `social.test.ts`, `ai-audit.test.ts` |
| Token validation on sockets | Live connections | Token optional (match data is public), but an invalid token is refused | `realtime.test.ts`, `contract.test.ts` |
| WebSocket safety | Live endpoints cannot be abused | `/ws` read-only, 1 KB message limit, 2 MiB slow-client cutoff, heartbeat; Socket.IO accepts only join/leave | `backpressure.test.ts`, `security.test.ts` |
| Proxy configuration | Behind a proxy, the server must see each visitor's real address | `TRUST_PROXY=1` on Render, so rate limits are per visitor; forged `X-Forwarded-For` headers do not bypass limits | `trustProxy.test.ts`; production check 28 Dec 2026 |
| Secret management | Keys never in code | `.env` is not committed; `.env.example` has placeholders; Render stores secrets (`sync: false`, generated JWT secret); logs redact `authorization`, cookies, passwords and tokens | Inspection |
| Push endpoint safety | The server posts to push URLs | Only known browser push services accepted (`INVALID_PUSH_ENDPOINT`) | `security.test.ts` |

## Known security limitations and actions still required

1. **Rotate the database password after judging.** Do it in Neon, update `DATABASE_URL` on Render, and never paste it anywhere.
2. **Demo accounts are public** (`DEMO_MODE=true`). Anyone can sign in as the demo admin and start, pause or stop matches. Set `DEMO_MODE=false` on Render after judging.
3. **Tokens are stored in `localStorage`.** A successful script injection could read them; the strict Content Security Policy reduces that risk.
4. **Plain sign-out** forgets the token only on that device; the token stays valid until expiry. "Sign out everywhere" revokes all.
5. No email verification, no password reset, no two-factor login.
6. Per-visitor rate limiting in production could not be fully tested from a single network.
7. `npm audit` reports advisories inside Prisma's command-line tool (development tooling), not in code that runs for users.

---

# PART 12: Testing and audit history

## 12.1 Kinds of test

| Kind | Simple meaning | In this project |
|---|---|---|
| **Unit test** | Checks one small piece alone | Scoring engine rules (`scoring.test.ts`), ball sequencer (client `sequencer.test.ts`), choreography |
| **Integration test** | Checks several pieces together, with a real database | Most server tests: they start the real server on a test database (`krikbuzz_test`) and call it over HTTP and sockets |
| **End-to-end test** | A real browser clicks through the real site | **Not automated.** Browser checks were done by hand in early audits (21 Dec 2026); later browser checks were deferred |
| **Mock test** | A fake stands in for an outside service | All AI tests use a stand-in AI; push delivery is not sent to real devices |
| **Load test** | Many simulated users at once | `server/load/load-test.ts`, `server/load/bench.ts` (local machine only) |
| **Manual testing** | A person checks by hand | Early browser and accessibility checks; production checks after deployment |

## 12.2 Current results (run on 29 December 2026, Windows 11 laptop, Node 24, PostgreSQL 18)

| Suite | Result |
|---|---|
| Client (`npm test -w client`) | **12 files, 259 tests passed**, exit code 0 |
| Server without Redis (`npm test -w server`) | **29 files passed, 4 skipped; 877 tests passed, 16 skipped**, exit code 0. The 16 skipped need a Redis server |
| Server with Redis | Last run on 28 Dec 2026 (Audit 15): 892 passed, 1 skipped, five runs in a row. **Not re-run on 29 Dec** |

Redis-only test files: `cluster.test.ts`, `redis-outage.test.ts`, `redis-recovery.test.ts`, plus Redis sections of `realtime-audit.test.ts`, `replay.test.ts`, `soak.test.ts`.

## 12.3 Audit history

The audit reports were delivered in working sessions. **They are not stored as files in this repository**, and the repository has only 5 commits (the first commit contains the whole project up to Audit 14). So defect lists below include only what can be traced in the code, migrations or the session notes; anything else is marked "details in the session report".

| # | Audit | Intended to verify | Notable outcomes traceable now | Status |
|---|---|---|---|---|
| 1 | Project Foundation and Architecture | Structure, setup, configuration, build | Workspaces, strict TypeScript, env validation | Closed (accepted) |
| 2 | Authentication and User Roles | Signup, login, JWT, roles | Lower-case email migration (`20261226090000_user_email_lowercase`), session versions | Closed |
| 3 | Match Management | Create, list, schedule, statuses | Match validation rules (details in the session report) | Closed |
| 4 | Cricket Scoring Engine | Every scoring rule | Run-out crossing recorded (`20261226163007_ball_run_out_crossed`), `runout.test.ts` | Closed (after two extra verification passes) |
| 5 | Ball Data Model and History | Storage, sequence, history, archive | Database CHECK constraints (`20261227090000`, `20261227093000`) | Closed |
| 6 | Real-time Communication | Both transports, many clients, Redis | A final reliability pass closed three remaining untested items (details in the session report) | Closed |
| 7 | Reconnection and Message Replay | Replay without loss or duplicates | `replay.test.ts`, client sequencer | Closed |
| 8 + 9 | Predictions; Leaderboard | Lock, one per over, points, ranks | `predictions-audit.test.ts` | Closed |
| 10 | Fan Chat | Limits, moderation, 422 | Fail-closed moderation policy accepted (`MODERATION_FALLBACK=closed`) | Closed |
| 11 | AI Ball-by-Ball Commentary | Every ball, non-blocking, grounding | Grounding checks; real AI deferred | Closed (real AI deferred) |
| 12 | Ask Match AI | Grounded answers | Out-of-scope refusals; real AI deferred | Closed (real AI deferred) |
| 13 | Final Automated Coverage | Close gaps in automated tests | Broader server and client tests | Closed |
| 14 | Admin Panel and Simulator | Control room, lifecycle, concurrency | Status changes take the ball lock; one rematch per match (`20261228090000_match_rematch_link`); 75 simulator tests | Closed |
| 15 | Complete Security Audit | Authorization, input, brute force, sockets, headers | Login refused before password check; `TRUST_PROXY`; Socket.IO join limit; malformed URL check; 59 security tests; deployed and checked in production on 28 Dec 2026 | Closed |
| 16 | Performance and Load Testing | Latency, load, replay, DB plans, resources | Benchmark tool written; local realtime results 1 to 200 viewers per transport with 0 lost, 0 duplicate, 0 out of order; full run interrupted; balls endpoint for a long match measured as the slowest | **Not closed: in progress** |
| 17 | Documentation and Code Quality | Docs match code, code scan | `ARCHITECTURE.md`, `docs/API.md`, README corrections, `.env.example` fix, seed side-effect defect fixed | **Not closed: in progress** |

## 12.4 What the tests prove and do not prove

**They prove** (on the test machine): the scoring rules, the one-ball transaction and its rollback, locking under simultaneous requests, replay without loss or duplicates, both transports, Redis outage and recovery (with Redis), authorization on every route, validation, rate limits, AI fallbacks and grounding with a stand-in AI, and many client behaviours in a simulated browser.

**They do not prove:** behaviour with a **real AI provider**, real **push delivery** to phones, the **look** of the 3D scene in real browsers since the last manual check, real **microphone** input, **screen readers**, performance **over the internet**, or the production database under load.

## 12.5 Performance evidence (local only)

From `server/load/bench.ts` on the laptop, production build settings, single server, no Redis:

| Measurement | Result |
|---|---|
| Socket.IO, 1 / 10 / 50 / 100 / 200 viewers | 0 missing, 0 duplicate, 0 out of order; p99 2 to 26 ms |
| Native WebSocket, same counts | 0 missing, 0 duplicate, 0 out of order; p99 0 to 23 ms |
| 100 viewers replaying a 470-ball match while 50 watch live | live p99 16 to 20 ms; full history reached the replaying viewers in about 4 to 4.4 s |
| API at 10 simultaneous requests (p50) | health 10 ms, match list 38 ms, login 292 ms (password hashing is deliberately slow), full 469-ball history 410 ms (the slowest) |
| AI stand-in that takes 1.5 s and fails every 5th call | balls still every 1,020 ms (configured 1,000 ms): AI does not delay play |

Latencies below about 10 ms are within the clock difference between processes on Windows.

---

# PART 13: Deployment and production

| Item | Actual setup |
|---|---|
| Frontend hosting | **Same service as the backend.** In production the Node server also serves the built website |
| Backend hosting | **Render**, one Docker web service, free plan (`render.yaml`), URL `https://krikbuzz-live-glc4.onrender.com` |
| Database | **Neon** PostgreSQL (AWS us-west-2), connected through `DATABASE_URL` |
| Redis | **None in production** (one instance does not need it) |
| Build | `Dockerfile`: Node 22, `npm ci`, generate Prisma client, build shared, server and client |
| Start | Removes `channel_binding` from the database URL, runs `prisma migrate deploy` (applies migrations), seeds (safe to repeat), starts the server |
| Health check | `GET /api/health` (Render) and `GET /api/ready` (Docker; checks the database) |
| Logging | pino JSON logs with secrets redacted, visible in Render's log page |
| Browser → server | Same origin: `/api` for requests, `/socket.io` for the live connection, `/ws` for plain WebSocket, all over HTTPS/WSS |
| Auto-deploy | Render deploys every push to `main` |

**Environment variable names** set on Render (values are secret and not shown): `NODE_ENV`, `DATABASE_URL`, `JWT_SECRET` (generated), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `DEMO_MODE` (true), `SIMULATOR` (true), `TRUST_PROXY` (1), `AI_PROVIDERS` (none), `GEMINI_API_KEY` (not set). Everything else uses defaults: for example a ball every 10 seconds, ceremonies on, browser voice.

**Free plan behaviour:** the service sleeps after about 15 minutes without visitors and takes up to a minute to wake. Open the site a few minutes before judging.

**Production evidence vs local evidence:**

- *Production (checked after deployment of the security fixes on 28 Dec 2026):* health and ready OK, database connected, the 11th failed login refused with 429 (forged address headers did not help), Socket.IO join limit active, live connections read-only, admin routes 401 without a token, no secrets in logs.
- *Production status today:* see the inspection report at the end of this file (checked after the latest push).
- *Everything else* (load numbers, Redis behaviour, test counts) is **local** evidence.

---

# PART 14: Judge demonstration guide

## 14.1 Before you start

1. Open the site 5 minutes early (free hosting wakes slowly). Confirm a match is LIVE on `/matches`.
2. Have two browser windows: one signed in as the demo **fan**, one as the demo **admin**.
3. Turn on sound in the fan window (click the sound button).
4. Backup: a local copy (`npm run db:local`, `npm run dev`) and the test output (`npm test`).

Pacing to remember: a ball every **10 seconds** plus pauses after big moments (about a minute per over); a new match spends about 50 seconds on line-ups, toss and walk-out first.

## 14.2 Five-minute overview

| Time | Show | Say |
|---|---|---|
| 0:00 | Landing page, then a live match | "Krikbuzz Live is a live cricket centre: simulated cricket, saved ball by ball, pushed to everyone instantly, shown in 3D." |
| 0:45 | A ball playing in 3D; score bar changes when the result appears | "The server decides the ball; the screen only shows it. The score waits until you see it." |
| 1:30 | Commentary tab, captions | "Every ball has commentary. With an AI key, AI writes it, and every sentence is checked against the data; on this site it's our built-in commentary script." |
| 2:15 | Predict an over; Ranks tab | "Fans predict an over's runs: 10 points for exact, 3 for close. Predictions lock as the over starts, enforced by a database lock." |
| 3:00 | Chat (one normal message, mention blocked abuse); Ask "How many sixes?" | "Chat is moderated and limited; Ask answers only from recorded balls." |
| 3:45 | Admin window: pause, then resume | "Admins control the simulator; the server checks the role on every request." |
| 4:15 | Architecture diagram (ARCHITECTURE.md) | "Save first, then publish; sequence numbers mean no ball is lost or repeated. 1,136 automated tests pass." |

## 14.3 Twenty-minute walkthrough

| # | Step | Click | Judges see | Say | Concept | Could go wrong | Backup |
|---|---|---|---|---|---|---|---|
| 1 | Introduction | Landing page | Live match card, viewer count | Problem: score sites are passive and can lose updates | Product | Site asleep | Open early; local copy |
| 2 | Problem and solution | Matches page | Live, upcoming, results | Reliable, visual, interactive | | | |
| 3 | Login and roles | Sign in → demo fan; welcome tour | Tour, profile | Fan by default; admin only via seed; server checks role | JWT, roles | Wrong password | Click the demo box button |
| 4 | Live match | Open the live match | 3D stadium, score bar | Each ball is pushed over a live connection | WebSocket | No live match | Admin: create and start one; or show a finished match |
| 5 | Ball-by-ball | Watch two balls | Ball flight, score update after the result | One database transaction per ball; publish after commit | Transactions | | Scorecard tab |
| 6 | 3D stadium | Point at players, crowd, big screen | | Built in code with three.js; 2D fallback | WebGL | Slow laptop | Switch to 2D |
| 7 | Cameras | Camera menu: Auto, Bowler, Ball tracking, Manual orbit | Different views | Auto director never gives away the result before contact | | | |
| 8 | Commentary | Commentary tab; sound on | Lines per ball, voice | Built-in script now; AI optional and checked | Grounding | No sound (browser blocked) | Show text |
| 9 | Ask Match | Ask "Who has the most runs?" and "Who will win?" | Answer from data; "not available" for the future | No invented facts | Hallucination guard | | |
| 10 | Predictions | Predict tab, choose a bucket | Saved; locks when the over starts | Row lock, unique index, scoring rules | Concurrency | Over already started | Choose the next over |
| 11 | Leaderboard | Ranks tab after an over | Points and movement | Settled inside the ball transaction | | | |
| 12 | Fan chat | Send a message; describe abuse blocking | Message appears in both windows | Limit 5 / 10 s; moderation before saving | Rate limit | | |
| 13 | Admin panel | Admin window `/admin` | Match list, create form | Validation messages; lock on started fields | Authorization | Demo admin changes affect everyone | Use pause/resume only |
| 14 | Simulator | Pause → fan window shows paused → Resume | Status change everywhere | Pause takes the same lock as a ball, so no ball sneaks in | Locks | | |
| 15 | Reconnection | Fan window: turn Wi-Fi off 20 s, then on (or DevTools "Offline") | Missed balls appear in order | Join with last sequence number; gap fill | Replay | Wi-Fi slow to return | Explain with Part 8 example |
| 16 | Offline / PWA | Reload while offline | Last score with an offline notice | Service worker cache | PWA | Cache empty | Skip |
| 17 | Architecture | ARCHITECTURE.md diagrams | | Components, ball pipeline, replay | | | |
| 18 | Testing | Run `npm test -w client` or show results | 259 client, 877 server (+Redis runs) | What tests prove and do not | | | |
| 19 | Honest limits | | | Real AI not yet switched on; local performance numbers; free hosting | | | |
| 20 | Conclusion | | | Reliability, experience, engagement | | | |

---

# PART 16: Glossary

| Term | Simple meaning | Example | In this project |
|---|---|---|---|
| API | A set of addresses a program can call | A menu of things you may ask for | `/api/...` |
| Endpoint | One address of the API | `GET /api/matches` | `routes/index.ts` |
| Request / response | The question and the answer | "Give me match X" → the match | Every API call |
| HTTP | The language of web requests | | REST API |
| REST | A style of API using addresses and methods (GET, POST, PATCH) | | `/api` |
| Frontend | What runs in the browser | The pages you see | `client/` |
| Backend | What runs on the server | The kitchen behind the restaurant | `server/` |
| Database | Organised permanent storage | A big filing cabinet | PostgreSQL |
| Schema | The design of the database tables | The labels on the drawers | `schema.prisma` |
| Model | One table in the design | `Ball`, `User` | Prisma models |
| Migration | A recorded step that changes the database design | "Add a column" | 9 migrations |
| ORM | A library that lets code use the database like objects | | Prisma |
| Primary / foreign key | A row's id / a pointer to another row | Ball → its match | All tables |
| Index | A lookup list that makes searches fast | A book's index | `(matchId, seq)` |
| Unique constraint | The database refuses a duplicate | One prediction per over | Ball seq, predictions |
| Transaction | A group of changes saved all together or not at all | Paying and receiving in one step | One per ball |
| Row lock | Only one change at a time on a row | A "busy" sign on a door | `FOR UPDATE` on `MatchState` |
| Controller | Code that handles one request | | `controllers/` |
| Service | Code that does the real work | | `services/` |
| Middleware | Code that runs before every request | A security guard at the door | auth, rate limit |
| Validation | Checking input | "Overs must be 1 to 50" | zod |
| Authentication | Proving who you are | Showing an ID card | Login, JWT |
| Authorization | What you are allowed to do | A staff-only door | `requireAdmin` |
| JWT | A signed token proving you signed in | A stamped wristband | `Authorization: Bearer` |
| Hash (bcrypt) | One-way scrambling of a password | | Passwords |
| WebSocket | A connection that stays open both ways | A phone call | `/ws` |
| Socket.IO | A WebSocket library with reconnection and acknowledgements | | Website live link |
| Real-time | Updates appear as they happen | | Balls, chat |
| Event | A message that something happened | "Ball 75 bowled" | `ball`, `chat`, `commentary` |
| Event bus | The single channel all events go through | A loudspeaker system | `eventBus.ts` |
| Pub/sub | Publish once, all subscribers receive | A radio station | Redis |
| Redis | Fast in-memory store and message passer | | Multi-server |
| Sequence number | The ball's number in order | Ticket numbers in a queue | `seq` |
| Replay | Sending missed events again | Catching up on a missed episode | Reconnect |
| Idempotent | Doing it twice has the same effect as once | Pressing a lift button twice | Rematch, settlement |
| Lease | A time-limited right to run something | Renting a room | Match runner |
| Simulator | Code that plays the cricket | | `simulator/` |
| Seeded random | Random numbers that repeat for the same seed | A shuffled deck you can reshuffle the same way | `rng.ts` |
| React component | A reusable piece of a page | A Lego brick | `components/` |
| Hook | A React function that adds behaviour | | `useMatchStream` |
| State | Data the page currently holds | | zustand stores |
| Rendering | Drawing the page or 3D picture | | React, three.js |
| WebGL | Browser technology for 3D graphics | | three.js |
| 3D scene | The virtual stadium with camera and lights | | `three/` |
| AI prompt | The text sent to an AI model | | `overCommentary.ts` |
| Model (AI) | The AI program that writes text | Gemini Flash Lite | providers |
| Grounding | Making AI stick to given facts | Checking a student's answer against the book | `grounding.ts` |
| Hallucination | AI inventing facts | Saying "3 sixes" when there were 2 | Rejected by grounding |
| Fallback | What is used when the main way fails | A spare tyre | Built-in commentary |
| Queue | Work waiting its turn | A line at a counter | Commentary queue |
| Retry / back-off | Trying again, waiting longer each time | | Database, gap fill |
| Rate limit | A maximum number of actions in a time | 5 messages per 10 s | Chat, login |
| Moderation | Checking messages for abuse | | Chat |
| CSP | Browser rule listing which scripts may run | | helmet |
| XSS | Injecting a script into a page | | Prevented |
| Unit / integration / load test | See Part 12.1 | | Vitest, bench |
| Mock | A fake replacement in tests | A crash-test dummy | Stand-in AI |
| Latency | Delay between sending and receiving | | Live delivery |
| p50 / p95 / p99 | The time that 50% / 95% / 99% of measurements were faster than | p99 26 ms: 99 of 100 balls arrived within 26 ms | Benchmarks |
| Event loop | Node's single worker that handles everything in turn | One cashier serving a line | Server |
| Deployment | Putting the app online | | Render |
| Environment variable | A setting given to the program from outside | | `.env`, Render |
| Docker | Packs the app with everything it needs | A shipping container | `Dockerfile` |
| Health / readiness check | "Are you alive?" / "Are you ready to serve?" | | `/api/health`, `/api/ready` |
| PWA | A website that can be installed and work offline | | `sw.js` |
| Service worker | A background script that caches files | | `sw.js` |
| Push notification | A message sent to the device even when the site is closed | | web-push |
| TTS | Text-to-speech | | Voice |
| Archive | Compressed storage of finished matches | Zipping old files | `archiveService.ts` |
| Proxy | A server in front that forwards requests | Render's load balancer | `TRUST_PROXY` |

---

# PART 17: What to memorise

**Two sentences:** Krikbuzz Live is a real-time cricket match centre where a server simulates matches ball by ball with a proper rules engine, saves every ball safely and pushes it instantly to every viewer, shown in a 3D stadium. Fans predict overs for points, chat in moderated chat, and ask questions answered only from recorded data, with optional AI that is checked so it cannot invent facts.

**Thirty seconds:** add: "If your connection drops, you get exactly the balls you missed, in order, never twice, because every ball has a sequence number and the server replays from the database. It runs as one Node.js service with PostgreSQL, Socket.IO and plain WebSocket, optional Redis for several servers, and over 1,100 automated tests."

**Stack:** React 19 + three.js (screen and 3D) · Node.js + Express 5 (server) · PostgreSQL + Prisma (data) · Socket.IO + ws (live) · Redis optional (several servers) · JWT + bcrypt (sign-in) · zod (input checks) · Vitest (tests) · Docker + Render + Neon (hosting).

**Architecture ideas:** save first, then publish · one transaction per ball · one loop per match with a lease · sequence numbers and replay · subscribe before reading history · AI after the ball, never before.

**Important APIs:** `GET /api/matches`, `GET /api/matches/:id/balls?since=`, `POST /api/matches/:id/predictions`, `GET /api/matches/:id/leaderboard`, `POST /api/matches/:id/chat`, `POST /api/matches/:id/ask`, `POST /api/matches/:id/simulate`, `ws://host/ws?matchId=&since=`, Socket.IO `match:join`.

**Important models:** `Match`, `MatchState`, `Ball`, `Commentary`, `Prediction`, `PredictionScore`, `User`, `ChatMessage`.

**Security:** bcrypt, JWT HS256 with session version, role from the database, admin checks on the server, zod validation, CSP, rate limits, login lock-out before password check, read-only `/ws`.

**Test evidence:** 259 client + 877 server tests passed on 29 Dec 2026 (16 Redis tests skipped without Redis; with Redis 892 passed in five runs on 28 Dec).

**Known limits:** real AI never switched on; push and microphone not tested on devices; performance local only; free hosting sleeps; demo admin is public; Audits 16 and 17 not closed.

**Five strongest achievements:**
1. Zero lost, duplicate or out-of-order balls at 200 viewers per transport, and through reconnects (tested).
2. One atomic transaction per ball, with locks that make predictions, pauses and stops race-free.
3. A full cricket rules engine including free hits and the run-out crossing law, reconciled over 60 full matches.
4. AI guarded by grounding checks, with complete built-in fallbacks.
5. A 3D broadcast that never spoils the result and falls back to 2D.

**Ten facts to remember:**
1. A ball is saved **before** it is broadcast.
2. Each ball has a sequence number; viewers join with "since".
3. Predictions lock when the over's first ball is bowled (row lock).
4. Points: 10 exact, 3 neighbouring, 0 otherwise.
5. Chat: 5 messages per 10 seconds; abuse → 422.
6. Ask Match answers from stored data; unknown → "not available".
7. The website uses Socket.IO; `/ws` is the plain WebSocket endpoint.
8. Redis is optional and not used in production (one server).
9. Production runs without AI (`AI_PROVIDERS=none`).
10. Admins control the simulator; they do not type in balls.

---

# PART 18: Final accuracy check and inspection report

## 18.1 Checklist

| Check | Result |
|---|---|
| Every major feature inspected | Yes: Parts 3 A to N, traced in client, server and schema |
| Every technology actually used | Yes: an automated scan found every declared dependency imported or used by a script |
| API routes accurate | Yes: taken from `server/src/routes/index.ts` and `docs/API.md` (checked against the code) |
| Model and file names accurate | Yes: taken from `schema.prisma` and the file list |
| Test counts supported | Yes: from today's runs (exit code 0); Redis figures marked with their date |
| AI provider status accurate | Yes: no real-provider verification; production `AI_PROVIDERS=none` |
| Production vs local separated | Yes: Part 13 |
| Limitations shown | Yes: Parts 11, 12.4, 17 |
| No secrets | Yes: only variable names; the demo accounts are intentionally public |
| Judge answers defensible | Each answer points to a file; see the Q&A file |

## 18.2 Inspection report

- **Areas inspected:** repository layout, all package manifests, server entry, app, routes, controllers, middleware, every service folder, engine, jobs, gateways, schema and all 9 migrations, seed, client routes, pages, stores, hooks, services, 3D modules, service worker, Dockerfile, `render.yaml`, `.env.example`, test files, git history.
- **Features confirmed (implemented + auto-tested):** authentication and roles, match management, scoring engine, real-time delivery and replay on both transports, Redis multi-server behaviour (with Redis), predictions, leaderboard, chat with local moderation, built-in commentary, computed Ask Match, scorecards and statistics, ceremonies, viewer counts, archive, admin control room, demo accounts, welcome tour.
- **Partially verified:** push notifications (logic tested; real device delivery not tested); 3D visuals and responsive layout (browser-checked on 21 Dec 2026, not since).
- **Not implemented:** email verification, password reset, a manual ball-entry screen for admins (by design, the simulator scores), a super over for ties, an always-live match with the fixed id `demo` at one ball every 3 seconds (the demo runs at one ball every 10 seconds with cuid match ids), automated end-to-end browser tests.
- **Manual verification pending:** real AI commentary, moderation and Ask Match; microphone voice questions; real speech services; screen reader; push on a phone; 3D look in current browsers.
- **Real AI provider verification:** none performed.
- **Production verification:** see the dated status below.
- **Could not inspect:** the contents of the Render and Neon dashboards beyond what was checked during deployment; production database contents (not read, by design).
- **Documentation complete:** yes, for what exists; audit reports themselves are not in the repository.

### Production status

Recorded after the latest push: see the final lines of this section.
