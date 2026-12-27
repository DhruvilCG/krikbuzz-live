# API contract verification

Run with `npm run test:contract`. Last run on 21 December 2026: **26 of 26 passed**. All rows below are asserted in `server/tests/contract.test.ts` unless another file is named.

Errors share one shape: `{ "error": { "code", "message", "details"? } }`. Protected routes accept `Authorization: Bearer <JWT>` and answer 401 without a valid token.

| Route | Access | Request | Success | Refusals | Result |
|---|---|---|---|---|---|
| `GET /api/health` | Public | | 200 `{"status":"ok"}` | | Pass |
| `POST /api/auth/signup` | Public | `{email, password, name}` | 201 `{token, user:{id,email,name,role}}` | 400 invalid, 409 email taken | Pass |
| `POST /api/auth/login` | Public | `{email, password}` | 200 `{token, user}` | 401 wrong credentials, 429 repeated failures | Pass |
| `GET /api/matches` | Public | | 200 `{matches:[...]}`, live first | | Pass |
| `GET /api/matches/:id/balls?since=<seq>` | Public | `since` optional, default 0 | 200 `{balls:[...]}`, ascending, `seq > since` | 400 bad `since`, 404 | Pass |
| `WS /ws?matchId=<id>&since=<seq>` | Public, read-only | | `{type:"ball", seq, ...}` | 400, 401 bad token, 404 | Pass |
| `POST /api/matches/:id/predictions` | Fan | `{innings, over, bucket}` | 201 `{prediction}` | 400 invalid, 409 `PREDICTION_LOCKED`, 409 `PREDICTION_EXISTS` | Pass |
| `GET /api/matches/:id/leaderboard` | Public | | 200 `{leaderboard:[{rank,userId,name,points,correct,predictions,change}]}` | 404 | Pass |
| `POST /api/matches/:id/chat` | Fan | `{text}` | 201 `{message, remaining}` | 422 abusive, 429 over 5 per 10 s, 503 when moderation is required but down | Pass (also `social.test.ts`) |
| `POST /api/matches/:id/ask` | Fan | `{question}` | 200 `{answer, source, grounded}` | 400 | Pass (also `social.test.ts`) |
| `POST /api/matches/:id/simulate` | Admin | none, or `{action}`: `start`, `pause`, `resume`, `stop`, `restart` | 200 `{ok, action, simulation}` | 403 fan, 409 wrong state | Pass (also `realtime.test.ts`) |

## `/ws` notes

- `since=0` replays the whole match. Without `since`, only new balls are sent.
- Replayed balls carry `replay: true`. Live ones carry `emittedAt` (server clock, ms) and `nextInMs`.
- Other message types share the socket: `commentary`, `chat`, `leaderboard`, `over_lock`, `status`, `summary`, `notification`. Filter on `type`. Only `ball` messages have `seq`.
- A token is optional because match data is public. A token that is supplied must be valid.
- Socket.IO clients emit `match:join` with `{matchId, since}` and receive the same payloads, using the message type as the event name.

## Additional routes

| Route | Access |
|---|---|
| `GET /api/ready`, `GET /api/config` | Public |
| `GET, PATCH /api/auth/me` | Signed in |
| `GET /api/matches/:id`, `/scorecard`, `/commentary`, `/chat` | Public |
| `GET /api/matches/:id/predictions/me`, `/balls/:seq/audio` | Signed in |
| `POST /api/matches`, `PATCH /api/matches/:id` | Admin |
| `GET /api/teams`, `/api/players/:id` | Public |
| `GET /api/notifications`, `POST /api/notifications/read`, `/api/push/subscribe`, `/api/push/unsubscribe` | Signed in |
