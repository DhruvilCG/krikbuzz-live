# Krikbuzz Live

Simulated T20 cricket, broadcast ball by ball in a live 3D stadium, with AI commentary, over-by-over predictions, moderated fan chat and a match assistant that answers only from recorded data.

Every match, team and player is fictional. No real fixture is streamed.

- [Architecture](ARCHITECTURE.md): components, the ball pipeline, replay, data model, trade-offs
- [API reference](docs/API.md): every route, both realtime transports
- [Requirement checklist](docs/COMPETITION_REQUIREMENTS_CHECKLIST.md)
- [API contract and test results](docs/API_CONTRACT.md)

## Run it

Needs Node 20.11+ (developed on Node 24) and PostgreSQL 14+ (developed on 18). No API keys and no Redis are required.

```bash
npm install
npm run setup        # creates .env with a random JWT secret and admin password, generates Prisma
npm run db:local     # private PostgreSQL in ./.pgdata on port 5544 (uses installed PostgreSQL binaries)
npm run db:migrate
npm run db:seed      # teams, players, admin, two finished matches, fixtures
npm run dev          # web http://localhost:5173, API http://localhost:4100
```

**Without local PostgreSQL binaries**, use Docker instead of `db:local`: run `docker compose up -d db` and set `DATABASE_URL=postgresql://krikbuzz:krikbuzz@127.0.0.1:5545/krikbuzz` in `.env`.

A match goes live a few seconds after the API starts, and another follows each result, so there is always something to watch.

**Admin account:** `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env`. Change them and run `npm run db:seed` again to rotate. The control room is at `/admin`.

**Test logins.** With `DEMO_MODE=true` (the default) the seed also creates two shared accounts, listed on the sign-in page with one-click sign-in. Their name, password and sessions cannot be changed through the app, and every start restores them.

| Role | Email | Password |
|---|---|---|
| Fan | `demo.fan@example.com` | `DemoFan2026` |
| Admin | `demo.admin@example.com` | `DemoAdmin2026` |

They are public: set `DEMO_MODE=false` on a deployment that should not have them.

| Command | Purpose |
|---|---|
| `npm run build` / `npm start` | Production build / start. With `NODE_ENV=production` the API also serves the web app |
| `npm test` | Every test (needs the `krikbuzz_test` database, which `db:local` creates). Tests never call an AI service |
| `TEST_REDIS_URL=redis://127.0.0.1:6379 npm test -w server` | Also runs the Redis tests (several instances, outages, recovery). Keys use a per-run prefix and are removed afterwards |
| `npm run test:contract` | Mandatory API contract only |
| `npm run load -- --clients 50 --seconds 30` | Load test against a running server. Options: `--transport io\|ws\|both`, `--rest off`, `--churn off`, `--match <id>`, `--out <file>` |
| `DATABASE_URL=…/krikbuzz_bench npx tsx load/bench.ts` (in `server/`) | Full benchmark on its own database: API, realtime at 1 to 200 viewers per transport, replay, AI with a slow stand-in, query plans. `--quick`, `--only <sections>`, `--redis <url>` |
| `npm run typecheck` | All workspaces |
| `npm run db:local:stop` | Stop the private database |

On Windows, stop the API before `npm run db:generate`: Prisma cannot replace its engine file while it is in use.

## How it works

```
shared/   wire types, field geometry, scoring helpers (one definition for both sides)
server/src
  engine/                 pure cricket: scoring, delivery generation, statistics. No I/O
  services/simulator/     one-ball transaction, match loop, demo fixtures
  services/realtime/      event bus (Redis optional) and the replay-safe subscription hub
  services/ai/            providers, commentary, moderation, Ask Match, summaries, speech
  services/{auth,match,prediction,chat,notification}/
  sockets/  websocket/    thin Socket.IO and native /ws transports over the same hub
  jobs/                   ordered background commentary
  controllers/ routes/ middleware/ config/ utils/
client/src
  three/                  stadium, players, cameras, ball, animation planning
  store/ services/ hooks/ match state, broadcast director, audio queue, live stream
  components/ pages/ layouts/
```

**The server decides, the picture follows.** Each delivery is drawn from a seeded generator, scored by the pure engine, and committed in one transaction with the innings totals, over lock and prediction points. The client turns the stored delivery into an animation plan and cannot change a result. The scoreboard updates when the result is visible in 3D, not before.

**No ball is lost.** A client joins with its last sequence number. The hub starts buffering live balls *before* it reads history, sends history, then flushes the buffer. Duplicates are dropped by sequence number and gaps are refilled from the database.

**Predictions cannot beat the lock.** Each delivery locks the match-state row for update; each prediction takes a shared lock on the same row. A prediction therefore commits before the over starts or is refused. A unique index allows one per fan per over.

**One loop per match.** The next ball is scheduled only after the previous one commits. A database lease stops a second process from running the same match, and an interrupted match resumes where it stopped.

**The database stays small.** An hour after a match ends, its deliveries and commentary move into one compressed row, about 26 KB instead of 450 KB plus indexes. History, scorecards, replays, Ask Match and player profiles read from it as before. At most two fixtures start by themselves at once, and notifications are kept for a week.

**It is broadcast like a real match, only shorter.** About 50 seconds before the first ball: both playing elevens, the captains meeting the umpire for the toss, the toss result, and the players walking out. The toss really decides who bats first. Then a ball every 10 seconds, an innings break with the target, and a result with a player of the match. A pause, a restart or a late viewer picks up the broadcast where it is.

**Alerts work like a cricket app's.** Nothing is sent unless a fan asked. The bell on a match follows it: toss, first ball, wickets, fifties and hundreds, three-wicket spells, innings break, a close finish and the result. A starred favourite team brings only its big moments. Each kind can be switched off on the profile page. Nobody is alerted about a match they are watching, wickets and milestones are held to one push a minute per match, and each match keeps one notification in the tray, replaced as the match moves on. Follows of finished matches lapse after a day.

**Viewers are counted for real.** The eye badge on the broadcast and on live match cards shows people watching now, updated within a second. Several tabs of one browser count once, and with Redis all servers' viewers are added together.

**One AI request writes a whole over.** The engine is deterministic, so before an over the server works out its balls in private and asks the AI for the whole over at once: about six times the commentary from the same free allowance, and jokes that build across the over. Each line is released only when its ball is bowled, and a line is discarded if it uses a number from a later ball. If the settings change mid-over, the plan is dropped and the next one is written fresh.

**Fans can ask the commentators.** A chat message ending in a question mark (or mentioning the commentators) may be picked, at most two per over and from different fans. The answer is read on air after the over's last ball and shown in the commentary feed, and the chat message is marked "Answered on air". Match questions are answered only from recorded data.

**AI services take over from each other.** `AI_PROVIDERS` lists services in order, for example `gemini,groq`. When one reaches a daily limit it rests (and is retried hourly) while the next takes over; a per-minute limit rests it only briefly. The control room's AI allowance panel shows each service's state and use today. `MODERATION_USE_AI=false` keeps chat moderation off the allowance.

**AI is spent only on an audience.** With nobody watching a match, no AI request and no speech are made for it: each ball is still recorded with a free built-in line, so the commentary feed is complete for anyone who opens the match later. AI commentary resumes from the next ball once someone is watching.

**The commentary box has two people in it.** One calls the ball, the other jokes. Each match remembers what was said and uses up every phrase before one returns. The words come from the AI model when a key is set, otherwise from a large built-in script.

**AI never holds up play and never supplies numbers.** Commentary runs after the ball is broadcast. Any model output containing a number that is absent from the supplied facts is discarded for the computed text.

### Rules worth knowing

- Overs are numbered from 1 everywhere in the API (`over: 5` is the fifth over). `overDisplay` uses scorecard notation, such as `4.3`.
- Any over that has not started can be predicted. The interface offers the next one.
- If an innings ends mid-over, that over is settled on the runs scored in it.
- Restarting a finished match creates a rematch. The original history and points are kept.
- A tied match is recorded as a tie. There is no super over.
- The visiting captain calls the toss. Toss and batting order are fixed from the match seed when the toss phase arrives, never earlier, and are written once.

## Configuration

`.env.example` documents every variable. The main ones:

| Variable | Purpose |
|---|---|
| `DATABASE_URL`, `JWT_SECRET` | Required. The secret needs at least 32 characters |
| `CLIENT_URL`, `SERVER_PORT` | Allowed browser origins, API port |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Used only by the seed |
| `AI_PROVIDERS` | In order of preference: `gemini`, `groq`, `cerebras`, `mistral`, `openrouter`, `openai` (any OpenAI-compatible endpoint). Each needs its own key |
| `GROQ_API_KEY`, `GROQ_MODEL` (and the same for the others) | Free keys from each provider; the model id from its models page |
| `MODERATION_USE_AI` | `false` checks chat with the built-in filter only |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Gemini |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL` | OpenAI-compatible |
| `MODERATION_FALLBACK` | When AI moderation is configured but gives no verdict. `closed` (default): refuse the message with 503. `local`: the built-in classifier decides |
| `TTS_PROVIDER`, `TTS_API_KEY`, `TTS_VOICE` | `local` (natural voice, no key), `browser`, `google` or `openai`. `TTS_VOICE` takes `lead,joker` |
| `REDIS_URL` | Only for several API instances |
| `DEMO_MODE`, `DEMO_BALL_INTERVAL_MS`, `DEMO_OVERS`, `BROADCAST_DWELL` | Demo match pacing. The default is a ball every 10 seconds, longer after big moments: about a minute an over and 50 minutes a match |
| `CEREMONY` | Line-ups, toss, walk-out and innings break. `false` goes straight to cricket |
| `MAX_LIVE_MATCHES`, `ARCHIVE_AFTER_MINUTES` | Automatic fixtures live at once, delay before a finished match is compressed |

**Without keys** everything still works: commentary and reports come from factual templates, Ask Match from computed answers, moderation from the built-in English and Hinglish classifier, and speech from a neural voice that runs on the server. That voice (Kokoro, Apache 2.0) downloads 330 MB on first use and needs about 700 MB of memory while someone listens. On a small host set `TTS_PROVIDER=browser`.

Outcome weights are in `server/src/config/probabilities.ts`. They are entertainment tuning, not real statistics.

## Deploy

The simulator and sockets need **one long-running process**. Use a container or VM host, not serverless functions.

```bash
docker compose --profile app up --build    # app, PostgreSQL and Redis on http://localhost:4100
```

For a hosting platform, use the `Dockerfile`: it migrates, seeds idempotently, then starts. Set `DATABASE_URL`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `CLIENT_URL` (the public URL). Then:

- Serve over HTTPS. Push notifications, voice input and installation require it.
- Allow WebSocket upgrades for `/socket.io` and `/ws`, with an idle timeout above 60 seconds.
- Set `TRUST_PROXY` to the number of proxies in front (1 behind one load balancer, such as Render), so that rate limits see each visitor's own address.
- Use `/api/ready` for readiness and allow about 15 seconds to stop.
- For more than one instance, set `REDIS_URL`. If the client is on another origin, build it with that host proxying `/api`, `/socket.io` and `/ws`.

**Render.** `render.yaml` is a blueprint for one Docker web service (free plan, `TRUST_PROXY=1`, `DEMO_MODE=true`, a generated `JWT_SECRET`). The database is external, for example a free Neon PostgreSQL: Render asks for `DATABASE_URL`, `ADMIN_EMAIL` and `ADMIN_PASSWORD` when the blueprint is applied. Use the database's direct (not pooled) connection string. A `channel_binding` parameter in it is removed at start, because Prisma does not need it. A free Render service sleeps after 15 minutes without visitors and takes up to a minute to wake.

## Known limits

- Players are original procedural models with keyframed clips, not motion-captured GLB characters. No third-party 3D assets are used.
- Below about 5 seconds a ball, most deliveries have time for only two or three camera shots.
- Session tokens are kept in `localStorage`. A strict content security policy reduces the script-injection risk that this carries.
- The server voice is spoken in English with a British accent. Voice questions need a browser with speech recognition, such as Chrome or Edge.
- A viewer joining with a long history builds it from the database for that viewer: 100 viewers replaying a 470-ball match at once wait about 4 seconds for it on a laptop. Live balls are pushed directly and are not delayed by this.
- The demo plays continuously. At roughly 28 matches a day, archives add about 1 MB a day.
