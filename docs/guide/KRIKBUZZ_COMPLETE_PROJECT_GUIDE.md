# Krikbuzz Live: Complete Project Guide

A beginner-friendly explanation of everything that has been built, how it works, and what has and has not been verified.

This guide was written by reading the actual code in this repository on 29 December 2026, and by running the automated tests on that day. Nothing in it is based on a feature's name alone: each feature was traced through the screen, the server and the database.

## How this guide is organised

| File | Parts |
|---|---|
| **This file** | 1 Overview · 2 Technology stack · 3 Feature inventory · 4 How the whole platform works (with diagrams) |
| [KRIKBUZZ_GUIDE_TECHNICAL.md](KRIKBUZZ_GUIDE_TECHNICAL.md) | 5 Backend · 6 Frontend · 7 Database · 8 Real-time system · 9 Cricket scoring engine · 10 AI |
| [KRIKBUZZ_GUIDE_SECURITY_TESTING_DEMO.md](KRIKBUZZ_GUIDE_SECURITY_TESTING_DEMO.md) | 11 Security · 12 Testing and audit history · 13 Deployment · 14 Judge demonstration guide · 16 Glossary · 17 What to memorise · 18 Accuracy check and inspection report |
| [KRIKBUZZ_JUDGE_QA.md](KRIKBUZZ_JUDGE_QA.md) | 15 Judge questions and answers (over 100) |

### Status labels used everywhere

| Label | Meaning |
|---|---|
| **Implemented + auto-tested** | The code exists and automated tests check it. |
| **Implemented, manual check pending** | The code exists, but nobody has checked it by hand in a browser or device recently (or ever). |
| **Mocked AI only** | It works with a pretend ("stand-in") AI in tests. It has never been tried with a real AI key. |
| **Partial** | Some of it exists; something is missing. |
| **Not implemented** | It does not exist. |
| **Not applicable** | It does not apply to this project. |

### The three most important honesty points

1. **Real AI has never been switched on.** The live website runs with `AI_PROVIDERS=none`. All commentary on the live site comes from a large built-in script, Ask Match answers are computed from the data, and chat moderation uses the built-in word filter. The AI code paths are tested only with a stand-in (mock) AI.
2. **Performance numbers are from one laptop**, not from the internet or the live server.
3. **The live site was last checked on 28 December 2026** (after the security fixes). Anything about "production" in this guide refers to that check unless stated otherwise.

---

# PART 1: Complete project overview

## 1.1 What exactly is Krikbuzz Live?

Krikbuzz Live is a website where you can **watch a cricket match ball by ball, live, in a 3D stadium**. While you watch, you can:

- read and hear **commentary** for every ball,
- **predict** how many runs the next over will score and earn points,
- see a **leaderboard** of the best predictors,
- **chat** with other fans (bad words are blocked),
- **ask questions** about the match ("Who has taken the most wickets?") and get answers taken from the real match data.

The matches are **simulated**. That means the computer plays the cricket. The teams (Mumbai Mariners, Delhi Dragoons, Bengaluru Blazers, Chennai Cyclones, Kolkata Comets, Hyderabad Hawks) and all players are fictional. No real match is shown.

## 1.2 What problem does it solve?

Normal score websites show numbers that refresh. They feel dead, they can miss balls when your internet drops, and fans just read. Krikbuzz Live tries to solve three problems:

1. **Reliability:** every ball reaches every viewer, in the right order, exactly once, even if their internet drops and comes back.
2. **Experience:** the ball is not just a number. It is shown in a 3D stadium with camera angles, a commentary box and a scoreboard that updates when you *see* the ball happen.
3. **Engagement:** fans take part (predictions, leaderboard, chat, questions), instead of only reading.

## 1.3 Who can use it?

| Who | What they need | What they can do |
|---|---|---|
| **Visitor** (not signed in) | Nothing | Watch any match, read commentary, scorecards, chat history, leaderboard, teams and players |
| **Fan** (signed in) | An account (sign up with email and password) | Everything above, plus predict, chat, Ask Match, spoken commentary from the server, alerts, profile |
| **Administrator** | An account with the `ADMIN` role | Everything above, plus the **control room** at `/admin`: create, edit, start, pause, resume, stop and rematch matches, and see AI usage |

For testing there are two shared demo accounts, shown on the sign-in page (only when `DEMO_MODE=true`):

| Role | Email | Password |
|---|---|---|
| Fan | `demo.fan@example.com` | `DemoFan2026` |
| Admin | `demo.admin@example.com` | `DemoAdmin2026` |

These are intentionally public. They cannot change their own name, password or sessions.

## 1.4 What makes it different from a normal cricket score website?

| Normal score site | Krikbuzz Live |
|---|---|
| Page refreshes or polls every few seconds | The server **pushes** each ball to everyone the moment it is saved |
| A dropped connection can lose balls | On reconnect, the viewer gets **exactly the balls it missed**, in order |
| Numbers only | A **3D stadium** with players, ball flight and TV-style cameras (and a 2D view if the device has no 3D support) |
| Commentary written by people | Commentary for **every ball**, by a two-person "commentary box" (built-in script, or an AI if a key is configured) |
| Passive reading | Predictions, points, leaderboard, moderated chat, questions |
| | The scoreboard waits until the ball is *seen* in 3D, so the score never spoils the animation |

## 1.5 Main features (short list)

1. Sign up, sign in, roles (fan and admin).
2. Match list with live, upcoming and finished matches.
3. Live match page: 3D (or 2D) broadcast, live score bar, camera choice.
4. Ball-by-ball scoring done by a real cricket rules engine (wides, no-balls, free hits, run-outs, and so on).
5. Real-time delivery over **Socket.IO** (used by the website) and a plain **WebSocket** endpoint `/ws` (for any other program).
6. Reconnect and replay with sequence numbers, so no ball is lost or repeated.
7. Commentary for every ball (built-in script; AI optional), plus innings summaries.
8. Over predictions (0-5, 6-10, 11+ runs) with 10 points for exact and 3 for the neighbouring range.
9. Live leaderboard.
10. Fan chat with moderation and a limit of 5 messages per 10 seconds.
11. Ask Match: questions answered only from stored match data.
12. Scorecards, statistics, charts, player profiles, team pages.
13. Broadcast ceremonies: line-ups, toss, walk-out, innings break, result, player of the match.
14. Admin control room.
15. Spoken commentary (browser voice, or a server voice when configured).
16. Alerts and push notifications (follow a match or a favourite team).
17. Installable web app (PWA) that shows the last score when offline.
18. A first-sign-in welcome tour that can be skipped.

## 1.6 What happens when a user opens the platform?

1. The browser downloads the web app (built with React).
2. The **landing page** shows what is live now.
3. In the background, the app asks the server `GET /api/config` (is AI on? which voice?) and, if the user was signed in before, checks their session with `GET /api/auth/me`.
4. The user opens **Matches** (`/matches`) and picks a live match.
5. The match page (`/matches/:id`) loads the match, its balls, commentary, chat and leaderboard over normal web requests (REST).
6. Then it opens a **Socket.IO** connection and says "I want this match; I already have up to ball number N". From then on, every new ball is pushed to it.
7. The 3D stadium animates each new ball. When the result is visible, the score bar and commentary update.

## 1.7 What can a normal fan do?

- Watch, switch between 3D and 2D, choose a camera ("Auto director", "Bowler", "Batter", "Ball tracking", and others).
- Turn on sound and hear commentary.
- Predict the runs in an upcoming over, and see points after the over.
- See the leaderboard rise and fall.
- Chat (5 messages per 10 seconds; abusive messages are refused).
- Ask Match questions by typing, or by voice in browsers with speech recognition.
- Follow a match or a team (bell icon) and choose which alerts to get.
- Change their name or password; sign out everywhere.

## 1.8 What can an administrator do?

In the **control room** (`/admin`):

- Create a match: choose two teams, overs (1 to 50), seconds between balls (1 to 30), conditions (`BALANCED`, `BATTING`, `BOWLING`), venue and start time.
- Edit a match. Teams, overs and start time lock once it has started.
- **Start, Pause, Resume, Stop** ("Abandon match", with a confirmation).
- **Rematch** a finished match (creates one new match linked to the old one).
- See the AI allowance panel (which AI services are configured and how much they were used).

Important: **an administrator does not type in balls**. The simulator produces every ball. The admin controls *when* the simulator plays.

## 1.9 What role does AI play?

AI is **optional**. Everything works without it.

| Feature | With AI configured | Without AI (the live site today) |
|---|---|---|
| Commentary | One AI request writes a whole over of lines, checked for invented numbers and names | Built-in script of many phrases, never repeated until all are used |
| Ask Match | AI may rephrase the computed answer, still checked | The answer computed from the stored balls |
| Chat moderation | Built-in filter first, then AI judges the rest | Built-in filter (English and Hinglish abuse) |
| Innings summaries, ceremony lines | AI-written, checked | Built-in template |
| Voice | Separate speech service (not AI text) | Browser's own voice |

**AI never decides the score.** The score is decided by the cricket engine before any commentary is written.

## 1.10 What makes the platform real-time?

- The server keeps an open connection (Socket.IO or WebSocket) to every viewer.
- When a ball is saved in the database, the server **pushes** it at once to every viewer of that match. The viewer does not ask.
- Each ball has a **sequence number** (1, 2, 3, ...). Viewers use it to spot a missing ball and fetch it.
- On a laptop test with 200 viewers, 99% of balls arrived within about 26 milliseconds (0.026 seconds). That is local, not over the internet.

## 1.11 What you can say to a judge (about one minute)

> "Krikbuzz Live is a live cricket match centre. A server simulates realistic cricket ball by ball with a proper rules engine, saves each ball safely in a PostgreSQL database, and pushes it instantly to every viewer over WebSockets. Viewers watch it in a 3D stadium with TV-style cameras, read commentary for every ball, predict each over's runs for points, chat in a moderated chat, and ask questions that are answered only from the recorded data. If someone's internet drops, they get exactly the balls they missed when they come back, never twice and never out of order. AI is optional: when it is on, it writes the commentary, but every AI sentence is checked against the real data, so it cannot invent a score."

## 1.12 Example: one user from beginning to end

1. Riya opens the site. The landing page shows "Mumbai Mariners v Delhi Dragoons, LIVE".
2. She clicks **Sign in**, then the "Fan" demo login. A short welcome tour appears; she skips it.
3. She opens the match. The 3D stadium shows the bowler running in. The scoreboard says 45/2 after 6.2 overs.
4. The ball is hit for four. The camera cuts to the boundary, a FOUR graphic appears, the score becomes 49/2, and the commentary says something like "Driven through the covers, four!".
5. She opens the **Predict** tab and picks "6-10" runs for over 8. When over 8 starts, predictions for it lock.
6. Over 8 scores 9 runs. She gets 10 points. The **Ranks** tab shows her moving up.
7. In **Chat** she writes "What a shot!". It appears for everyone. A rude message would be refused with "Your message was blocked by moderation".
8. In **Ask** she types "How many sixes so far?" and gets the number counted from the stored balls.
9. Her Wi-Fi drops for 30 seconds. When it returns, the app rejoins with "I have up to ball 50", receives balls 51 to 55, and continues live.
10. At the end she sees the result, player of the match and the full scorecard.

---

# PART 2: Complete technology stack

Versions are from the `package.json` files (the `^` means "this version or a compatible newer one"). "Where used" gives folders in this repository.

| Technology | Version | What it is (simple words) | Why we need it | Where used | Without it |
|---|---|---|---|---|---|
| **TypeScript** | 5.9 | JavaScript with types: the computer checks that, for example, a number is not used as text | Catches mistakes before running; shared types between server and website | Everywhere (`shared/`, `server/`, `client/`) | More bugs at runtime |
| **Node.js** | 20.11+ required; developed on 24, Docker image uses 22 | Runs JavaScript on a server | Runs the API, real-time connections and simulator in one process | `server/` | No backend |
| **npm workspaces** | npm 11 | One repository holding three packages | `shared` code used by both server and client | Root `package.json` | Code would be copied twice |
| **Express** | 5.3 | A small web-server framework | Defines the API routes (`/api/...`) | `server/src/app.ts`, `routes/` | Would have to handle raw HTTP by hand |
| **PostgreSQL** | 14+ required; 18 locally; Neon in production | A relational database (tables with rows) | Stores users, matches, every ball, predictions, chat | `server/prisma/schema.prisma` | Nothing would be saved |
| **Prisma** | 6.19 | An ORM: lets code use the database with functions instead of raw SQL, and manages schema changes ("migrations") | Safe queries, transactions, 9 migrations | `server/prisma/`, `server/src/utils/prisma.ts` | Hand-written SQL everywhere |
| **Socket.IO** | 4.8 | A real-time library on top of WebSocket, with automatic reconnection and acknowledgements | The website's live connection | `server/src/sockets/socketGateway.ts`, `client/src/hooks/useMatchStream.ts` | The site would have to poll |
| **ws** (native WebSocket) | 8.23 | Plain WebSocket server | The `/ws` endpoint any program can use (required by the brief, used by load tests) | `server/src/websocket/nativeGateway.ts` | No plain WebSocket contract |
| **Redis** (via **ioredis** 6.2) | Redis 7 in tests; optional | A very fast in-memory store that also passes messages between servers | Lets several server copies share balls, chat, rate limits and viewer counts | `server/src/utils/redis.ts`, `services/realtime/eventBus.ts`, `services/rateLimiter.ts` | Only one server copy can run (fine for the current deployment, which has no Redis) |
| **jsonwebtoken** | 9 | Creates and checks JWT login tokens | Stateless sign-in | `services/auth/authService.ts`, `middleware/auth.ts` | Would need server sessions |
| **bcrypt** | 6 | Slow, salted password hashing | Passwords are never stored in readable form | `services/auth/authService.ts` | Passwords would be at risk |
| **zod** | 4.6 | Checks the shape of incoming data | Every request body and query is validated | `server/src/utils/validation.ts` | Bad input reaches the code |
| **helmet** | 9 | Sets security headers, including a strict Content Security Policy | Reduces XSS and click-jacking risk | `server/src/app.ts` | Weaker browser protection |
| **cors** | 2.8 | Controls which websites may call the API | Only the app's own origin(s) | `server/src/app.ts` | Any site could call it from a browser |
| **compression** | 1.8 | Gzips responses | A 470-ball history shrinks from about 835 KB to about 50 KB | `server/src/app.ts` | Slower loads |
| **pino / pino-http** | 10 / 11 | Fast structured logging, with secrets removed (redaction) | Request and error logs without passwords or tokens | `server/src/utils/logger.ts` | Hard to debug; secrets could leak into logs |
| **web-push** | 4 | Sends browser push notifications | Wicket and result alerts | `services/notification/notificationService.ts` | No push alerts |
| **dotenv** | 18 | Loads settings from `.env` | Configuration | `server/src/config/env.ts` | Settings must be typed by hand |
| **Gemini / Groq / Cerebras / Mistral / OpenRouter / OpenAI-compatible** | Gemini default model `gemini-flash-lite-latest`; others need a model name | AI text services | Optional commentary, moderation, Ask Match rephrasing | `server/src/services/ai/providers/` | Built-in text is used (this is the live site today) |
| **Kokoro voice (local server voice)** | runs in a worker | A neural text-to-speech voice that runs on the server | Optional spoken commentary without keys | `server/voice/worker.mjs`, `services/ai/localVoice.ts` | Browser voice is used (the live site default) |
| **React** | 19.3 | Builds web pages from components | The whole website | `client/src/` | No interface |
| **React Router** | 7.18 | Page navigation without reloading | `/`, `/matches`, `/matches/:id`, `/admin`, ... | `client/src/App.tsx` | One page only |
| **zustand** | 5.1 | Small state store shared by components | Match state, sign-in, broadcast, follows | `client/src/store/` | State passed by hand everywhere |
| **socket.io-client** | 4.8 | Browser side of Socket.IO | The live connection | `client/src/hooks/useMatchStream.ts` | No live updates |
| **three.js** | 0.188 | 3D graphics using WebGL | Stadium, players, ball | `client/src/three/` | No 3D |
| **@react-three/fiber + drei** | 9.8 / 10.7 | Use three.js through React components, plus helpers | The 3D scene structure and camera | `client/src/three/` | Much more 3D code |
| **framer-motion** | 15 | Animation library for page elements | FOUR/SIX/WICKET graphics, panels, reduced-motion support | `client/src/components/` | Plain, jumpy interface |
| **Tailwind CSS** | 4.3 | Utility-class styling | All styling, responsive layouts | `client/src/` | Hand-written CSS |
| **lucide-react** | 1.94 | Icon set | Buttons and labels | `client/src/components/` | No icons |
| **@fontsource Inter, Archivo** | 5.3 | Fonts bundled with the app (no external font requests) | Typography, also works offline | `client/src/main.tsx` | System fonts |
| **Web Speech API** (browser built-in) | | Browser speech output and speech recognition | Browser voice; voice questions | `client/src/services/audio.ts`, `AskPanel.tsx` | No voice without server voice |
| **Service worker + manifest** | | A script the browser keeps to cache files; makes the site installable | PWA, offline last score | `client/public/sw.js`, `manifest.webmanifest` | No offline view |
| **Vite** | 8.4 | Builds and serves the frontend | Fast development server and production build | `client/vite.config.ts` | Slow builds |
| **esbuild / tsx** | 0.28 / 4.23 | Fast TypeScript compilation and running | Server build and scripts | `server/` scripts | Slower build |
| **Vitest** | 5.1 | Test runner | 877 server and 259 client tests passed on 29 Dec 2026 | `server/tests`, `client/tests` | No automated checks |
| **happy-dom** | 21 | A fake browser for tests | Lets client tests click buttons and read the page | `client/tests` | Client tests would need a real browser |
| **Docker** | | Packages the app with everything it needs | Render builds the `Dockerfile` | `Dockerfile`, `docker-compose.yml` | Host-specific setup |
| **Render** | free plan | Hosting service | Runs the app in production | `render.yaml` | No public site |
| **Neon** | free plan | Hosted PostgreSQL | Production database | `DATABASE_URL` on Render | No production database |
| **concurrently** | 10 | Runs server and client together in development | `npm run dev` | Root `package.json` | Two terminals |

Libraries with no meaningful role were not found: an automated check confirmed every declared dependency is imported or used by a script (type packages such as `@types/node` only provide type information for TypeScript).

**Not used:** no CSS framework other than Tailwind, no Redux, no GraphQL, no Next.js, no separate frontend hosting (Vercel is not used; the same Render service serves the website).

---

# PART 3: Complete platform features

Each feature has: **What** it does · **Why** · **User sees** · **Interaction** · **Frontend** · **Backend** · **Database** · **Real-time?** · **AI?** · **Tests** · **Limits / unverified** · **Status**.

Paths: frontend in `client/src/`, backend in `server/src/`, tests in `server/tests/` and `client/tests/`.

## A. Authentication

### A1. Signup
- **What:** creates an account with name, email and password.
- **Why:** predictions, chat and Ask need to know who you are.
- **User sees:** `/signup` form; errors next to fields ("Password must include at least one letter and one number.").
- **Interaction:** `POST /api/auth/signup` → returns a token and the user; the app stores it and signs you in.
- **Frontend:** `pages/AuthPage.tsx`, `store/auth.ts`, `services/api.ts`.
- **Backend:** `controllers/authController.ts` → `services/auth/authService.ts`; validation `utils/validation.ts` (`signupBody`).
- **Database:** `User` (email unique, lower-cased by a migration and on input).
- **Real-time / AI:** no / no.
- **Tests:** `auth.test.ts`, `contract.test.ts`, `security.test.ts`, client `auth.test.ts`, `forms.test.tsx`.
- **Limits:** no email verification and no "forgot password".
- **Status:** Implemented + auto-tested.

### A2. Login
- **What:** email + password → token.
- **Interaction:** `POST /api/auth/login`. Wrong details → 401 "INVALID_CREDENTIALS". After 10 failures for one email from one client in 15 minutes → 429, and the password is not even checked.
- **Backend:** `authService.login`; `services/rateLimiter.ts` (`isLimited`).
- **Tests:** `auth.test.ts`, `security.test.ts` (brute force), `trustProxy.test.ts`.
- **Status:** Implemented + auto-tested. Production check on 28 Dec 2026: the 11th failed login got 429.

### A3. Logout
- **What:** "Sign out" removes the token from the browser (`store/auth.ts`, `logout`).
- **Limit:** a plain sign-out only forgets the token on that device; the token itself stays valid until it expires (7 days) unless the user uses **Sign out everywhere**.
- **Status:** Implemented + auto-tested (client tests).

### A4. JWT and sessions
- **What:** the token is a signed JWT (algorithm HS256, issuer `krikbuzz-live`) that holds the user id and a **session version** `v`. It expires after 7 days (`JWT_EXPIRES_IN`).
- **Every request re-reads the user from the database**, so role changes and "sign out everywhere" (which increases `tokenVersion`) take effect immediately.
- **Backend:** `middleware/auth.ts` (`requireAuth`, `requireAdmin`), `authService.verifyToken`.
- **Tests:** `auth.test.ts`, `security.test.ts` (expired, forged, wrong-algorithm and revoked tokens across 30 routes).
- **Status:** Implemented + auto-tested.

### A5. Password security
- bcrypt with cost 11 (4 in tests for speed). Passwords 8 to 72 bytes, with a letter and a number. Unknown emails are checked against a dummy hash so the response time does not reveal which emails exist.
- **Status:** Implemented + auto-tested.

### A6. Roles, admin and fan access
- Roles: `FAN` (every signup) and `ADMIN` (only through the seed, from `ADMIN_EMAIL`/`ADMIN_PASSWORD`, or the demo admin). A signup that sends `role: "ADMIN"` is ignored.
- The website hides admin pages and waits for the server to confirm the role (`App.tsx` `Protected`), but **the server decides** on every admin request (`requireAdmin`).
- **Tests:** `security.test.ts` authorization matrix (30 routes × no token / bad token / expired / fan / admin).
- **Status:** Implemented + auto-tested.

## B. Match management

| Feature | What happens | Backend | Database | Tests | Status |
|---|---|---|---|---|---|
| Match list | `/matches`: live and paused first, next 20 upcoming, latest 20 results (`GET /api/matches`) | `services/match/matchService.ts` (`listMatches`) | `Match`, `MatchState`, `Team` | `matches.test.ts`, client `matches.test.tsx` | Implemented + auto-tested |
| Match details | Teams, squads, innings, phase, viewers (`GET /api/matches/:id`) | `matchService` | `Match`, `MatchInnings`, `Player` | `matches.test.ts`, `contract.test.ts` | Implemented + auto-tested |
| Match creation | Admin form → `POST /api/matches`; same two teams within 2 hours refused (`DUPLICATE_MATCH`) | `matchController`, `matchService.createMatch`, `validation.createMatchBody` | `Match`, `MatchState` | `matches.test.ts`, `simulator-audit.test.ts`, client `forms.test.tsx` | Implemented + auto-tested |
| Scheduling | `scheduledAt` (not in the past, at most a year ahead). The supervisor starts a due fixture automatically (at most `MAX_LIVE_MATCHES`, default 2) | `simulatorService.ts` (supervisor every 3 s), `demoFixtures.ts` | `Match.scheduledAt` | `simulator-audit.test.ts` | Implemented + auto-tested |
| Start / pause / resume / stop | `POST /api/matches/:id/simulate {action}`. Each change takes the same database row lock as a ball, so no ball is saved after a pause or stop | `simulatorService.transition` | `Match.status`, `MatchState` | `simulator-audit.test.ts` (75 tests), `realtime.test.ts` | Implemented + auto-tested |
| Abandon | "Stop" = abandon (status `ABANDONED`), with a confirmation in the control room | same | same | same | Implemented + auto-tested |
| Status | `UPCOMING`, `LIVE`, `PAUSED`, `COMPLETED`, `ABANDONED` | `schema.prisma` enum | `Match.status` | many | Implemented + auto-tested |
| Teams and players | 6 fictional teams with squads; `/teams`, `/players/:id` with career figures from stored balls | `services/match/teamService.ts`, `prisma/seedData.ts` | `Team`, `Player`, `PlayerMatchStats` | `history.test.ts`, `matches.test.ts` | Implemented + auto-tested |
| Rematch | `restart` on a finished match creates **one** linked new match. Repeating the request returns the same one (unique `rematchOfId`) | `simulatorService.restartMatch` | `Match.rematchOfId` (unique) | `simulator-audit.test.ts` | Implemented + auto-tested |

Frontend: `pages/MatchesPage.tsx`, `components/MatchCard.tsx`, `pages/AdminPage.tsx`, `pages/TeamsPages.tsx`.

## C. Live cricket scoring

All of this is in the **pure scoring engine** `server/src/engine/scoring.ts` ("pure" means it only calculates; it does not touch the database or network). Details and examples are in Part 9.

| Feature | Status | Tests |
|---|---|---|
| Ball-by-ball scoring (one ball = one stored row with sequence number) | Implemented + auto-tested | `engine.test.ts`, `scoring.test.ts`, `rollback.test.ts` |
| Runs (batter runs, extras, total) | Implemented + auto-tested | `scoring.test.ts` |
| Wickets: bowled, caught, LBW, run out, stumped, with legality rules (for example, only a run-out on a no-ball or free hit) | Implemented + auto-tested | `scoring.test.ts`, `runout.test.ts` |
| Extras: wide, no-ball, bye, leg-bye | Implemented + auto-tested | `scoring.test.ts` |
| Overs: 6 legal balls; a bowler cannot bowl two overs in a row or more than their quota (overs ÷ 5, rounded up) | Implemented + auto-tested | `engine.test.ts` |
| Strike changes: odd runs swap ends; end of over swaps ends; run-out crossing rule (Law 18.12.1) | Implemented + auto-tested | `runout.test.ts` |
| Innings: ends at 10 wickets, overs finished, or target reached | Implemented + auto-tested | `engine.test.ts` |
| Target and chase: target = first-innings runs + 1; required runs, balls and rate | Implemented + auto-tested | `engine.test.ts` |
| Result: "won by N wickets", "won by N runs" or "Match tied" (no super over) | Implemented + auto-tested | `engine.test.ts` |
| Scorecard: batting, bowling, extras, fall of wickets, partnerships, overs (`GET /api/matches/:id/scorecard`) | Implemented + auto-tested | `history.test.ts`, `engine.test.ts` (60 full matches reconciled) |
| Player statistics: per match and career | Implemented + auto-tested | `history.test.ts` |

Frontend: `components/match/ScoreBar.tsx`, `Scorecards.tsx`, `Stats.tsx`, `charts.tsx`.

## D. Real-time communication

| Feature | Status | Evidence |
|---|---|---|
| Socket.IO connection (used by the website) | Implemented + auto-tested | `realtime.test.ts`, `realtime-audit.test.ts` |
| Native WebSocket `/ws` (read-only, for any client) | Implemented + auto-tested | `contract.test.ts`, `backpressure.test.ts` |
| A ball reaches all viewers | Implemented + auto-tested | `realtime.test.ts` (60 clients); local load test 200 viewers per transport, 0 lost |
| Reconnect with last sequence number | Implemented + auto-tested | `replay.test.ts`, client `sequencer.test.ts` |
| Missed balls recovered in order | Implemented + auto-tested | `replay.test.ts` (including forced races) |
| Duplicates prevented | Implemented + auto-tested | sequence numbers on server and client |
| Redis failure and recovery | Implemented + auto-tested **with Redis** | `redis-outage.test.ts`, `redis-recovery.test.ts`, `cluster.test.ts` (these 16 tests are skipped unless a Redis server is given; last run with Redis on 28 Dec 2026, 5 runs, all passed) |

Full explanation: Part 8.

## E. Predictions

- **Options:** `0-5`, `6-10`, `11+` runs in one over (`shared/src/cricket.ts`, `bucketFor`).
- **Submission:** Predict tab → `POST /api/matches/:id/predictions {innings, over, bucket}`.
- **Locking:** an over is open until its first ball. The ball transaction holds a lock on the match's `MatchState` row; a prediction takes a shared lock on the same row, so it is either saved before the over starts or refused with `PREDICTION_LOCKED`. An `over_lock` event tells the screen.
- **One per fan per over:** unique index on `Prediction (userId, matchId, innings, over)` → `PREDICTION_EXISTS`.
- **Scoring:** exact range 10, neighbouring range 3, otherwise 0 (`0-5` vs `11+` is 0). Done inside the transaction of the ball that ends the over. An innings ending mid-over settles that over on the runs scored.
- **History:** `GET /api/matches/:id/predictions/me` shows each prediction, its points and the actual runs.
- **Frontend:** `components/match/PredictPanel.tsx`. **Backend:** `services/prediction/predictionService.ts`. **Database:** `Prediction`, `PredictionScore`.
- **Tests:** `predictions.test.ts` (8 simultaneous requests → 1 accepted), `predictions-audit.test.ts`, client `predictions.test.tsx`.
- **Status:** Implemented + auto-tested.

## F. Leaderboard

- **Ranking:** one SQL query; sorted by points, then exact hits, then fewer predictions, then earliest prediction.
- **Ties:** fans with the same points share the same rank number.
- **Movement:** `change` = rank before the last scored over minus rank now (positive = moved up).
- **Live updates:** a `leaderboard` event after every scored over. If it does not arrive within a few seconds, the website fetches it (`services/leaderboardWatch.ts`).
- **Frontend:** `LeaderboardPanel.tsx` ("Ranks" tab). **Backend:** `predictionService.ts` (`leaderboard`). **Endpoint:** `GET /api/matches/:id/leaderboard`.
- **Tests:** `predictions.test.ts`, `predictions-audit.test.ts`, client tests.
- **Status:** Implemented + auto-tested.

## G. Fan chat

- **Order of checks:** rate limit → moderation → save → publish (`services/chat/chatService.ts`).
- **Rate limit:** 5 messages per fan per 10 seconds (shared across servers with Redis).
- **Moderation:** built-in classifier (English and Hinglish, catches spaced-out and disguised spellings) → if an AI is configured, AI judges the rest. If AI moderation is configured but gives no answer, the message is refused with 503 (`MODERATION_FALLBACK=closed`, the default) so nothing unchecked is published.
- **Abusive message:** 422 `MESSAGE_BLOCKED`, not saved, not shown to anyone.
- **Cross-server:** chat events go through the event bus and Redis to other servers.
- **Security:** text is cleaned of control and invisible characters, max 280 characters; React escapes it when showing (no HTML runs). Tested with 12 XSS (script-injection) tests in `client/tests/ai-panels.test.tsx`.
- **Answered on air:** a chat question (ending in "?") may be picked by the commentary box (at most two per over) when AI is on.
- **Frontend:** `ChatPanel.tsx`. **Database:** `ChatMessage`.
- **Tests:** `social.test.ts` (9 in parallel → 5 accepted), `ai-audit.test.ts`, `cluster.test.ts` (Redis).
- **Status:** Implemented + auto-tested. AI moderation: **Mocked AI only**.

## H. AI commentary

- **Generated how:** before an over starts, the server privately works out all its balls (the engine is deterministic), then asks the AI for the whole over in one request (`services/ai/overCommentary.ts`). If there is no plan, one request per ball (`commentaryService.ts`), and if that fails, a built-in line (`commentaryTemplates.ts`).
- **Information sent to AI:** match facts only: names of players involved, runs, wickets, over, score. No user data.
- **When:** after the ball is broadcast; the ball never waits for commentary.
- **Saved:** `Commentary` table, one line per ball (unique), stored and published strictly in ball order (`jobs/commentaryQueue.ts`).
- **Reaches viewers:** a `commentary` event; shown in the Commentary tab and as a caption on the stage.
- **Wrong AI commentary prevented:** `services/ai/grounding.ts` rejects a line with any number not in the facts, with an outcome word that does not match the ball ("six" on a dot ball), or naming someone not involved. A line is also released only with its own ball, so it cannot give away a later ball.
- **AI unavailable:** built-in line is used. Nobody watching → no AI request at all.
- **AI vs fallback:** each line has `source: "ai"` or `"template"`.
- **Tests:** `commentary.test.ts`, `overCommentary.test.ts`, `providers.test.ts`, `ai-audit.test.ts`, `social.test.ts` (hanging AI does not slow balls), `zz-noai.test.ts`.
- **Status:** Built-in commentary: Implemented + auto-tested. AI commentary: **Mocked AI only** (never run with a real key).

## I. Ask Match AI

- **How users ask:** Ask tab, typed or spoken (`AskPanel.tsx`) → `POST /api/matches/:id/ask {question}` (30 per minute).
- **How answered:** `services/ai/askService.ts` first computes the answer from stored balls (top scorer, wickets, sixes, run rate, a player's figures, and so on). With AI configured, the AI may only rephrase it or answer from the same verified facts, and the reply is rejected if it has a number or person not in them.
- **Unsupported questions** (outside the data, predictions of the future, other matches, private data, attempts to change the rules like "ignore your instructions"): answered "That information is not available in the match data." **without calling any AI**.
- **Names not in this match** (for example a real famous player) are recognised and refused.
- **Tests:** `social.test.ts`, `ai-audit.test.ts` (many question types, invented numbers discarded).
- **Status:** Computed answers: Implemented + auto-tested. AI rephrasing: **Mocked AI only**.

## J. 3D cricket stadium

- **Library:** three.js through React Three Fiber (`client/src/three/`), loaded lazily (only when needed).
- **Stadium:** `Stadium/Stadium.tsx` (stands filled with a crowd of simple spectator figures drawn efficiently in one batch, pitch, boundary), `BigScreen.tsx` (in-stadium scoreboard), textures generated in code (`textures.ts`).
- **Players:** `Players/Actors.tsx`, `figure.ts`: all 15 people on the field (11 fielders, 2 batters, 2 umpires), original procedural models (made from shapes in code, not downloaded 3D models), with key-framed poses (`Animations/poses.ts`).
- **Ball movement:** `Ball/BallAndStumps.tsx` with a short trail; stumps break only when the plan says so.
- **Delivery animation plan:** `Animations/choreography.ts` turns the stored delivery (decided by the server) into a timed plan: run-up, release, ball path from the stored `trajectory`, shot, fielding, throw, stumps.
- **Four/six/wicket:** camera follows the result; a FOUR / SIX / WICKET graphic appears (`components/match/Stage.tsx`).
- **Cameras:** Auto director, Stadium wide, Bowler, Batter, Ball tracking, Boundary, Wicket close-up, Tactical field, Manual orbit (`store/broadcast.ts`, `Cameras/CameraDirector.tsx`). In Auto, shots before the bat hits the ball depend only on the ball number, not the result, so the camera does not spoil the outcome.
- **WebGL fallback:** if the device has no WebGL2, the 2D field (`FlatField.tsx`) is shown with a notice; users can also switch to 2D.
- **Connected to data:** the scene only *shows* stored balls. The score bar is revealed when the result is visible (`store/broadcast.ts`). If the viewer is behind (hidden tab, reconnect), balls are revealed at once instead of queued.
- **Tests:** client `stage.test.tsx`, `stage3d.test.tsx`, `choreography.test.ts`, `counter-reduced.test.tsx`.
- **Limits:** visual quality was checked in a browser during earlier audits (21 Dec 2026); browser visual testing was deferred in later audits. Players are not motion-captured.
- **Status:** Implemented + auto-tested (logic); visual check pending since later changes.

## K. Audio and voice

- **Spoken commentary:** `client/src/services/audio.ts`: one voice at a time, in ball order, two voices (caller and joker).
- **Text-to-speech options:** `TTS_PROVIDER` = `browser` (browser's own voice; the default and the live site's setting), `local` (Kokoro voice on the server), `google` or `openai` (need keys).
- **Controls:** sound button, mute, volume slider on the stage.
- **Permissions:** sound always starts off; the browser requires a click before audio.
- **Voice Ask Match:** microphone button uses browser speech recognition (Chrome, Edge).
- **Unavailable audio:** if server voice fails or is loading, the browser voice is used; if nothing is available the feature hides or shows an error.
- **Tests:** client `ux.test.tsx`, `ai-panels.test.tsx`; server `broadcast.test.ts`.
- **Limits:** the local server voice downloads about 330 MB on first use; voice questions **have not been tested with a real microphone**.
- **Status:** Implemented; microphone and real speech output: manual check pending.

## L. Scorecards and statistics

- Batting (runs, balls, 4s, 6s, strike rate, how out), bowling (overs, maidens, runs, wickets, economy), extras, fall of wickets, partnerships, over-by-over runs, charts in `charts.tsx` (over-by-over run lines comparing both innings, runs-per-over columns, a wagon wheel of where shots went, and bar charts), player of the match, player career profiles.
- **How calculated:** from the stored balls only (`engine/stats.ts`, `matchService.getScorecard`), so the scorecard always matches the ball history. Archived matches are read from the compressed archive the same way.
- **Tests:** `history.test.ts`, `archive.test.ts`, `engine.test.ts`.
- **Status:** Implemented + auto-tested.

## M. Bonus features

| Feature | Status | Notes |
|---|---|---|
| PWA (installable) | Implemented; checked in a browser on 21 Dec 2026 | `manifest.webmanifest`, `sw.js` |
| Offline scorecard | Implemented; checked in a browser on 21 Dec 2026 | Service worker caches public match data, network first; page shows "not live" notice (`x-from-cache`) |
| Push notifications | **Partial verification** | Follows, preferences, throttling, "not while watching" are auto-tested (`broadcast.test.ts`). Real delivery to a phone has **not** been tested |
| Voice Ask Match | Implemented, manual check pending | Not tested with a microphone |
| Broadcast ceremonies (line-ups, toss, walk-out, break, result, player of the match) | Implemented + auto-tested | `ceremonyService.ts`, `broadcast.test.ts` |
| Live viewer count | Implemented + auto-tested | `presence.ts`, `viewers.test.ts` |
| Automatic archive of finished matches | Implemented + auto-tested | `archiveService.ts`, `archive.test.ts` |
| Welcome tour | Implemented + auto-tested | `WelcomeTour.tsx`, client tests |
| Demo accounts | Implemented + auto-tested | `shared/src/demo.ts`, `demoAccounts.test.ts` |

## N. User experience

| Item | Status | Evidence |
|---|---|---|
| Responsive design (phone and desktop) | Implemented; browser check at 390, 1440 and 1920 px on 21 Dec 2026 | Tailwind layouts |
| Loading states (skeletons) | Implemented + auto-tested | `components/ui.tsx`, client `ux.test.tsx` |
| Empty states ("No matches") | Implemented + auto-tested | `ui.tsx` `Empty` |
| Error messages (API errors shown in plain words; page failure boundary) | Implemented + auto-tested | `App.tsx` `PageBoundary`, `ErrorState` |
| Accessibility: labels, live regions, skip link, reduced motion | Implemented; automated accessibility scan (axe) on 8 views on 21 Dec 2026 | |
| Keyboard support (tabs with arrow keys) | Implemented + auto-tested | `ux.test.tsx` |
| Screen-reader support | Implemented; **no manual screen-reader test was done** | |

---

# PART 4: How the entire platform works

## 4.1 The journey of one ball (the corrected version of the example)

Your example was close. The real order, checked in the code, is:

1. **The match is live.** An admin pressed Start, or the supervisor (every 3 seconds) started a fixture that was due. A "match loop" runs for this match on exactly one server (it holds a **lease** in `MatchState.runnerId` / `leaseUntil`).
2. **The simulator produces the next delivery.** `engine/generator.ts` draws an outcome from a seeded random sequence (so it can be repeated), using weights from `config/probabilities.ts` (for example, more sixes in the last overs). It then picks a shot, trajectory and animation that match the outcome. **No administrator types in balls.**
3. **The server opens one database transaction** (`services/simulator/deliveryService.ts`, `playDelivery`) and locks the match's `MatchState` row (`SELECT ... FOR UPDATE`).
4. **It validates:** the match must still be `LIVE`, the lease must still belong to this loop, and the stored last ball number must equal the one in memory. Otherwise it stops and saves nothing.
5. **The scoring engine calculates the new state** (`engine/scoring.ts`, `applyDelivery`), and refuses impossible deliveries (for example "caught off a wide").
6. **The database saves**, in the same transaction: the `Ball` row (with `seq = last + 1` and the full score after the ball), the innings totals, prediction points if the over ended, the new `MatchState`, and the result if the match ended. Then **COMMIT**. If anything fails, *everything* is undone and nothing is published.
7. **Only after the commit, the server publishes the ball** to the event bus (`services/realtime/eventBus.ts`): first to viewers on this server, then through Redis (if configured) to other servers.
8. **Connected viewers receive it** through the subscription hub (`subscriptionHub.ts`), over Socket.IO or `/ws`.
9. **The website checks the sequence number** (`client/src/services/ballSequencer.ts`), plays the ball in 3D, and **reveals the new score when the result is visible** (`store/broadcast.ts`).
10. **Side effects run in the background** (never delaying the next ball): commentary is generated and saved in order, leaderboard pushed after a scored over, alerts sent, innings summary written at the end of an innings.
11. The loop waits the interval (10 seconds on the demo, plus a pause after fours, sixes, wickets and over ends) and schedules the next ball **only after this one committed**, so balls can never overlap.

## 4.2 Overall platform architecture

```mermaid
flowchart LR
  subgraph Browser["Viewer's browser"]
    UI["React pages"] --> Store["State stores"]
    Store --> Scene["3D stadium or 2D field"]
    Stream["Live stream hook"] --> Store
  end
  subgraph Server["One Node.js server process"]
    API["REST API /api"]
    GW["Socket.IO and /ws gateways"]
    Hub["Subscription hub"]
    Bus["Event bus"]
    Sim["Simulator and scoring engine"]
    Jobs["Commentary, alerts, leaderboard"]
    AI["AI layer and checks"]
  end
  DB[("PostgreSQL")]
  R[("Redis, optional")]
  LLM["AI services, optional"]
  UI -- "requests" --> API
  Stream -- "live connection" --> GW
  GW --> Hub
  Sim -- "save each ball" --> DB
  Sim -- "then publish" --> Bus
  Bus --> Hub
  Bus <--> R
  Hub -- "missed balls" --> DB
  API --> DB
  Bus --> Jobs --> AI --> LLM
  Jobs --> DB
```

- **Boxes:** *React pages* are the screens; *State stores* hold the current match in memory; *3D stadium* draws it; *Live stream hook* keeps the live connection. On the server, *REST API* answers normal requests; *gateways* hold live connections; *Subscription hub* sends each viewer what it needs; *Event bus* is the single stream of events; *Simulator* creates balls; *Jobs* do work after each ball; *AI layer* talks to AI services and checks their answers.
- **Arrows:** "requests" are normal web calls (sign in, predict). "live connection" is the open socket. "save each ball, then publish" shows the most important rule: **save first, then broadcast**. Redis has a two-way arrow because it both receives and delivers events between servers. "missed balls" means the hub reads history from the database for a viewer who joins late or reconnects.

## 4.3 Login and authentication

```mermaid
sequenceDiagram
  participant U as Browser
  participant A as API
  participant L as Login limiter
  participant D as Database
  U->>A: POST /api/auth/login (email, password)
  A->>L: too many failures for this email from this client?
  alt yes
    A-->>U: 429 RATE_LIMITED (password not checked)
  else no
    A->>D: find user by email
    A->>A: bcrypt compare (dummy hash if no such user)
    alt wrong
      A->>L: count a failure
      A-->>U: 401 INVALID_CREDENTIALS
    else right
      A-->>U: 200 token (user id + session version) and user
    end
  end
  U->>A: later requests with Authorization: Bearer token
  A->>A: check signature, issuer, expiry (HS256 only)
  A->>D: read user: role and session version must still match
  A-->>U: answer, or 401 if revoked
```

- *Browser* sends the email and password once. *Login limiter* stops password guessing. *Database* holds the user and the password hash. The **token** is like a signed wristband: the server can check it was issued by itself and not changed. On every request the server still looks the user up, so a revoked wristband stops working at once.

## 4.4 Match creation and management

```mermaid
flowchart TD
  Admin["Admin in control room"] -->|"POST /api/matches"| V["Validate: teams, overs 1-50, interval 1-30 s, start time"]
  V -->|"invalid"| E400["400 with the reason"]
  V -->|"same teams within 2 h"| E409["409 DUPLICATE_MATCH"]
  V -->|"ok"| M["Match UPCOMING + MatchState created"]
  M -->|"Start, or supervisor when due"| Live["LIVE: match loop with lease"]
  Live -->|"Pause"| P["PAUSED"]
  P -->|"Resume"| Live
  Live -->|"Stop"| Ab["ABANDONED"]
  P -->|"Stop"| Ab
  Live -->|"last ball"| C["COMPLETED: result, player of the match"]
  C -->|"Rematch"| M2["One new linked match"]
  C -->|"after 1 hour"| Arch["Balls compressed into the archive"]
```

- Each arrow from Live is a **status change**. Status changes take the same database lock as a ball, so a pause or stop can never sneak in the middle of saving a ball.

## 4.5 Ball delivery and score update

```mermaid
sequenceDiagram
  participant L as Match loop
  participant E as Scoring engine
  participant D as Database
  participant B as Event bus
  participant V as Viewers
  L->>D: BEGIN, lock MatchState row
  D-->>L: status LIVE? lease ours? lastSeq matches?
  L->>E: apply the generated delivery
  E-->>L: new score, or "invalid delivery"
  L->>D: insert Ball (seq + 1), update innings, settle predictions, update state
  L->>D: COMMIT
  L->>B: publish ball
  B->>V: push to everyone watching
  L->>L: wait interval, then next ball
```

## 4.6 Real-time event delivery

```mermaid
flowchart LR
  P["Publisher on server A"] --> LB["Local bus A"]
  LB --> HA["Hub A"] --> VA["Viewers on A"]
  LB -->|"if Redis set"| R[("Redis channel")]
  R --> LBB["Bus on server B"] --> HB["Hub B"] --> VB["Viewers on B"]
  LB -.->|"Redis refused"| Q["Queue up to 1000, resend when back"]
```

- Viewers on the same server get the ball immediately, **before** Redis is involved. Redis only carries it to other servers. If Redis refuses, events wait in a queue (at most 1,000) and are sent when Redis returns; other servers' viewers also re-read anything missed from the database.

## 4.7 Reconnection and replay

```mermaid
sequenceDiagram
  participant C as Viewer (has ball 50)
  participant H as Hub
  participant D as Database
  Note over C: internet drops, balls 51-55 are played
  C->>H: rejoin match, since = 50
  H->>H: register first, start buffering live balls
  H->>D: read balls with seq > 50
  D-->>H: 51, 52, 53, 54, 55
  H->>C: 51 to 55 in order (marked replay)
  H->>C: buffered live ball 56, duplicates dropped
  Note over C: if a gap appears later, fetch it over REST
```

- The key trick: the hub starts **listening before reading history**. Any ball saved at that exact moment is in the history, the buffer, or both, and the sequence number removes the copy.

## 4.8 AI commentary

```mermaid
flowchart TD
  Pre["Before an over"] --> W{"Anyone watching and AI available?"}
  W -->|"no"| T["Built-in line for each ball when bowled"]
  W -->|"yes"| Plan["Work out the over's balls privately"]
  Plan --> Req["One AI request for the whole over"]
  Req --> Check["Grounding check per line: numbers, outcome words, names"]
  Check -->|"fails or AI error"| T
  Check -->|"passes"| Hold["Hold each line until its ball is bowled"]
  Ball["Ball committed and broadcast"] --> Q["Commentary queue: in ball order"]
  Hold --> Q
  T --> Q
  Q --> Save["Save Commentary row (one per ball)"]
  Save --> Pub["Publish commentary event"]
```

## 4.9 Ask Match AI

```mermaid
flowchart TD
  Q["Fan question"] --> Val["Clean and validate, 2-300 characters, 30 per minute"]
  Val --> Scope{"Outside match data, future, private, rule-breaking, or unknown name?"}
  Scope -->|"yes"| NA["Not available in the match data (no AI call)"]
  Scope -->|"no"| Comp["Compute answer from stored balls"]
  Comp --> AIon{"AI configured?"}
  AIon -->|"no"| Ans["Return computed answer, source data"]
  AIon -->|"yes"| Rew["AI rephrases using only verified facts"]
  Rew --> Chk{"Only allowed numbers and people?"}
  Chk -->|"yes"| AnsAI["Return AI wording, source ai"]
  Chk -->|"no"| Ans
```

## 4.10 Prediction and leaderboard

```mermaid
sequenceDiagram
  participant F as Fan
  participant A as API
  participant D as Database
  participant L as Match loop
  F->>A: predict over 8 = 6-10
  A->>D: lock MatchState FOR SHARE
  A->>D: over 8 not started? not finished match? one per fan?
  D-->>A: saved (or PREDICTION_LOCKED / PREDICTION_EXISTS)
  L->>D: ball that ends over 8 (same transaction): score all over-8 predictions
  L->>F: leaderboard event (new ranks and movement)
```

## 4.11 Fan chat moderation

```mermaid
flowchart TD
  M["Fan sends message"] --> RL{"Over 5 in 10 seconds?"}
  RL -->|"yes"| E429["429 wait a few seconds"]
  RL -->|"no"| Local{"Built-in filter finds abuse?"}
  Local -->|"yes"| E422["422 MESSAGE_BLOCKED, not saved"]
  Local -->|"no"| AIm{"AI moderation configured?"}
  AIm -->|"no"| Save["Save and publish to everyone"]
  AIm -->|"yes"| Verdict{"AI verdict"}
  Verdict -->|"abusive"| E422
  Verdict -->|"fine"| Save
  Verdict -->|"no answer"| E503["503 try again (fail closed)"]
```

Continue with the technical parts: [KRIKBUZZ_GUIDE_TECHNICAL.md](KRIKBUZZ_GUIDE_TECHNICAL.md).
