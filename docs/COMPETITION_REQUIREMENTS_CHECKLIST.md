# Competition requirements checklist

Verified on 21 December 2026 on Windows 11, Node 24, PostgreSQL 18. Automated tests: 163 server, 64 client, plus 2 that need Redis. Paths are relative to `server/` unless they start with `client/`.

A ticked item works and has passed the check in its last column. Partial evidence is stated.

| | Requirement | Implementation | Verified by |
|---|---|---|---|
| [x] | M1: Signup, login, JWT, FAN/ADMIN roles | `src/services/auth`, `src/middleware/auth.ts` | `contract.test.ts` (auth, admin routes), `social.test.ts` (accounts) |
| [x] | M2: Every delivery stored with sequence number | `src/services/simulator/deliveryService.ts`, unique `(matchId, seq)`. Finished matches are compressed by `src/services/match/archiveService.ts` | `realtime.test.ts` (lifecycle), `archive.test.ts` (every route answers identically after compression) |
| [x] | M2: Correct runs, wickets, overs and run rate | `src/engine/scoring.ts`, `stats.ts` | `engine.test.ts`: each rule, plus 60 complete matches reconciled with their scorecards |
| [x] | M3: Live delivery within 1 second | `src/services/realtime` | Load test: p99 13 ms at 50 viewers, 33 ms at 200 (same machine, so without internet latency) |
| [x] | M3: At least 50 connected clients | `src/websocket`, `src/sockets` | `realtime.test.ts` (60 clients), load test (50 and 200) |
| [x] | M3: Reconnect and replay every missed ball in order | `src/services/realtime/subscriptionHub.ts` | `realtime.test.ts` (both transports, forced races), load test: 0 missing, 0 duplicate |
| [x] | M4: Predictions before each over | `src/services/prediction` | `predictions.test.ts` |
| [x] | M4: Lock when the over starts | Row lock shared with the delivery transaction | `predictions.test.ts` (concurrency) |
| [x] | M4: One prediction per fan per over | Unique index | `predictions.test.ts` (8 simultaneous requests, 1 accepted) |
| [x] | M4: Exact = 10 points | `shared/src/cricket.ts` | `engine.test.ts`, `predictions.test.ts` |
| [x] | M4: Adjacent = 3 points | `shared/src/cricket.ts` | `engine.test.ts`, `predictions.test.ts` |
| [x] | M4: Live leaderboard | `leaderboard` event | `predictions.test.ts` |
| [x] | M5: Realtime chat | `src/services/chat` | `social.test.ts`, browser run |
| [x] | M5: Five messages per 10 seconds | `src/services/rateLimiter.ts` | `social.test.ts` (9 in parallel, 5 accepted), `cluster.test.ts` with Redis |
| [x] | M5: AI moderation | `src/services/ai/moderationService.ts` | `social.test.ts` with a stand-in model. **Not yet run against a real AI key** |
| [x] | M5: HTTP 422 for abusive messages | `src/services/chat/chatService.ts` | `social.test.ts`, browser run |
| [x] | M6: AI commentary for every delivery | `src/jobs/commentaryQueue.ts`, `src/services/ai/commentaryService.ts` | `social.test.ts`, `providers.test.ts`, `commentary.test.ts` (no repeated line in a match), `overCommentary.test.ts` (one request per over, preview identical to play, spoiler guard, fan answers). **Real AI output needs a key**; templates are used without one |
| [x] | M6: Commentary does not block delivery | Runs after broadcast | `social.test.ts` (hanging model) |
| [x] | M6: Ask Match grounded in stored data | `src/services/ai/askService.ts` | `social.test.ts` |
| [x] | M6: Unknown information is not invented | `src/services/ai/grounding.ts` | `social.test.ts` (out-of-scope questions, invented number discarded) |
| [x] | M7: Responsive interface | `client/src` | Browser run at 390, 1440 and 1920 px, no horizontal overflow |
| [x] | M7: Loading, empty and error states | `client/src/components/ui.tsx` | Browser run, code review |
| [x] | M7: Keyboard and screen-reader accessibility | Roving tabs, labels, live regions, skip link, reduced motion | axe (WCAG 2 A/AA) on 8 views. No manual screen-reader pass was done |
| [ ] | Bonus: Wicket push notifications | `src/services/notification` (follows, preferences, watcher exclusion, throttling), `client/public/sw.js` | Audience, preferences, feed and choice of moments tested in `broadcast.test.ts`. Delivery to a real device has **not** been confirmed |
| [x] | Bonus: PWA and offline scorecard | `client/public/sw.js`, manifest | Browser run: reloaded with no network, last score shown with an offline notice |
| [ ] | Bonus: Voice Ask Match | `client/src/components/match/AskPanel.tsx` | Implemented with browser speech recognition. **Not tested with a microphone** |
| [x] | Engineering: tests, documentation, security, maintainability | Whole repository | 227 automated tests, strict TypeScript, this folder |

## Load test

`npm run load`, production build, database on the same machine. A fifth of the viewers disconnected mid-match and returned.

| Viewers | Connections | Balls missing / duplicated / out of order | Latency p50 / p95 / p99 | Slowest REST route, p95 | REST errors |
|---|---|---|---|---|---|
| 50 | 60 of 60 | 0 / 0 / 0 | 10 / 12 / 13 ms | 47 ms (`/balls`) | 0 |
| 200 | 240 of 240 | 0 / 0 / 0 | 12 / 30 / 33 ms | 69 ms (`/balls`) | 0 |

## Several instances

`cluster.test.ts` starts a second API process and checks that viewers on both see each ball once and that chat crosses over. It passed against Redis 7 and is skipped when `TEST_REDIS_URL` is unset.
