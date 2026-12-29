# API reference

Derived from `server/src/routes/index.ts`, `server/src/utils/validation.ts` and the controllers, and checked by `server/tests/contract.test.ts` and `server/tests/security.test.ts` (which tests every route below with no token, a bad token, an expired token, a fan and an admin).

Base path: `/api`. Request and response bodies are JSON. Request bodies are limited to 32 KB.

## Conventions

**Authentication.** Send `Authorization: Bearer <token>`. Tokens come from signup and login. Every request re-reads the user, so a changed role or "sign out everywhere" takes effect at once. "Fan" below means any signed-in user; "Admin" means role `ADMIN`.

**Errors.** One shape everywhere:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "over starts at 1.", "details": [{ "field": "over", "message": "over starts at 1." }] } }
```

| Status | Codes | When |
|---|---|---|
| 400 | `VALIDATION_ERROR`, `INVALID_JSON`, `BAD_REQUEST`, `INVALID_OVER`, `UNKNOWN_TEAM`, `WRONG_PASSWORD`, `INVALID_PUSH_ENDPOINT` | Invalid input. `BAD_REQUEST` is also a URL with control characters; `WRONG_PASSWORD` is a wrong current password when changing it |
| 401 | `UNAUTHORIZED`, `INVALID_TOKEN`, `INVALID_CREDENTIALS` | No, invalid, expired or revoked token; wrong email or password |
| 403 | `FORBIDDEN`, `DEMO_ACCOUNT` | Not an admin; a shared demo account trying to change its profile or sessions |
| 404 | `NOT_FOUND` | Unknown route or record |
| 409 | `CONFLICT`, `EMAIL_TAKEN`, `PREDICTION_EXISTS`, `PREDICTION_LOCKED`, `MATCH_FINISHED`, `NOT_LIVE`, `NOT_STARTED`, `MATCH_IN_PROGRESS`, `MATCH_STARTED`, `MATCH_STATE_CHANGED`, `DUPLICATE_MATCH` | Conflicts with the current state |
| 413 | `TOO_LARGE` | Body over 32 KB |
| 422 | `MESSAGE_BLOCKED` | Chat message refused by moderation |
| 429 | `RATE_LIMITED` | Over a rate limit. `Retry-After` and `details.retryAfterMs` say when to retry |
| 500 | `INTERNAL_ERROR` | Unexpected; the message is generic and no internals are returned |
| 503 | `DATABASE_UNAVAILABLE`, `MODERATION_UNAVAILABLE` | Temporarily unavailable, with `Retry-After` |
| 404, 502, 503 | `TTS_NOT_CONFIGURED` (404), `TTS_FAILED` (502), `VOICE_BUSY`, `VOICE_LOADING` (503) | Speech endpoints only |

**Rate limits.** Per signed-in user, otherwise per IP address (behind a proxy, set `TRUST_PROXY`). All of `/api`: 3,000 requests a minute.

| Limit | Applies to |
|---|---|
| 300 per 15 min | signup |
| 600 per 15 min, and 10 failures per email per client per 15 min | login |
| 20 per min | profile changes, sign out everywhere |
| 60 per min | predictions, follows |
| 5 per 10 s per fan | chat |
| 30 per min | Ask Match |
| 90 per min | commentary audio |
| 20 per min | push subscribe |

## System

| Method and path | Access | Response |
|---|---|---|
| `GET /api/health` | Public | `200 {"status":"ok"}` |
| `GET /api/ready` | Public | `200 {"status":"ok","database":true,"redis":true|false|null}`; `503` with `"status":"unavailable"` when the database does not answer. `redis` is `null` without Redis |
| `GET /api/config` | Public | `{ ai: string|null, tts: "server"|"browser", vapidPublicKey: string|null, demo: boolean }` |
| `GET /api/teams` | Public | `{ teams: [ { id, name, short, city, primary, secondary, players: [...] } ] }` |
| `GET /api/players/:id` | Public | `{ player }` with career figures from stored deliveries; 404 unknown |
| `GET /api/admin/ai` | Admin | `{ providers: [ { name, model, status, availableAt, usedToday, failedToday } ], moderationUsesAi, perMinuteBudget }` |

## Accounts

| Method and path | Access | Body | Response |
|---|---|---|---|
| `POST /api/auth/signup` | Public | `{ email, password, name }` | `201 { token, user: { id, email, name, role } }`. Role is always `FAN`. `409 EMAIL_TAKEN` |
| `POST /api/auth/login` | Public | `{ email, password }` | `200 { token, user }`; `401 INVALID_CREDENTIALS`; `429` after repeated failures |
| `GET /api/auth/me` | Fan | | `{ user, stats: { predictions, settled, points, exact, messages } }` |
| `PATCH /api/auth/me` | Fan | `{ name? , currentPassword?, newPassword? }` (at least one change) | `{ token, user }`. A new password needs the current one and signs other devices out |
| `POST /api/auth/sign-out-everywhere` | Fan | `{}` | `{ token, user }`: a fresh token for this device; every older token stops working |

Validation: email is trimmed, lower-cased, at most 254 characters. Password: at least 8 characters, a letter and a number, at most 72 bytes. Name: 2 to 60 characters after removing control characters. Unknown fields such as `role` are ignored.

## Matches

| Method and path | Access | Response |
|---|---|---|
| `GET /api/matches` | Public | `{ matches: [...] }`: live and paused first, then the next 20 upcoming by start time, then the latest 20 results |
| `GET /api/matches/:id` | Public | `{ match }`: summary, both squads, innings summaries, broadcast phase, viewers now |
| `GET /api/matches/:id/balls?since=<seq>` | Public | `{ balls: [...] }` with `seq > since`, ascending. `since` is a whole number ≥ 0, default 0. Each ball includes the state after it |
| `GET /api/matches/:id/commentary?since=<seq>` | Public | `{ commentary: [ { seq, text, source, extra } ] }` |
| `GET /api/matches/:id/scorecard` | Public | `{ scorecard: { innings: [ batting, bowling, extras, fall of wickets, partnerships, overs ] } }` |
| `POST /api/matches` | Admin | Body below. `201 { match }`. `409 DUPLICATE_MATCH` for the same teams within two hours |
| `PATCH /api/matches/:id` | Admin | Any of the same fields; only those sent change. Teams, overs and start time only before the start (`409 MATCH_STARTED`) |
| `POST /api/matches/:id/simulate` | Admin | `{ action }`: `start` (default), `pause`, `resume`, `stop`, `restart`. `200 { ok, action, simulation: { matchId, status, running, lastSeq, intervalMs } }` |

Match body: `homeTeamId`, `awayTeamId` (different teams), `oversLimit` 1 to 50 (default 20), `intervalMs` 1,000 to 30,000 (default 10,000), `preset` `BALANCED` | `BATTING` | `BOWLING`, `venue` 2 to 80 characters (default: the home city's ground), `scheduledAt` (ISO time, not more than 5 minutes ago, at most a year ahead). Unknown fields, including `status`, are refused with 400.

Simulator actions by state:

| State | start / resume | pause | stop | restart |
|---|---|---|---|---|
| UPCOMING | LIVE | 409 `NOT_LIVE` | ABANDONED | 409 `NOT_STARTED` |
| LIVE | stays LIVE | PAUSED | ABANDONED | 409 `MATCH_IN_PROGRESS` |
| PAUSED | LIVE | stays PAUSED | ABANDONED | 409 `MATCH_IN_PROGRESS` |
| COMPLETED / ABANDONED | 409 `MATCH_FINISHED` | 409 `NOT_LIVE` | 409 `MATCH_FINISHED` | a rematch, returned as `simulation.matchId`. A match has one rematch: repeating the request returns the same one |

## Predictions and leaderboard

| Method and path | Access | Body | Response |
|---|---|---|---|
| `POST /api/matches/:id/predictions` | Fan | `{ innings: 1|2, over: 1..50, bucket: "0-5"|"6-10"|"11+" }` | `201 { prediction }`. `409 PREDICTION_EXISTS`, `409 PREDICTION_LOCKED` (the over has started), `409 MATCH_FINISHED`, `400 INVALID_OVER` (beyond the match) |
| `GET /api/matches/:id/predictions/me` | Fan | | `{ predictions: [ { id, innings, over, bucket, points, actualRuns, locked, createdAt } ] }` |
| `GET /api/matches/:id/leaderboard` | Public | | `{ leaderboard: [ { rank, userId, name, points, correct, predictions, change } ] }`. Ties share a rank |

Scoring: exact range 10, adjacent range 3, otherwise 0, when the over ends.

## Chat and Ask Match

| Method and path | Access | Body | Response |
|---|---|---|---|
| `GET /api/matches/:id/chat` | Public | | `{ messages: [ { id, userId, name, text, createdAt } ] }`: the latest 60, oldest first |
| `POST /api/matches/:id/chat` | Fan | `{ text }`: 1 to 280 characters | `201 { message, remaining }`; `422 MESSAGE_BLOCKED`; `429`; `503 MODERATION_UNAVAILABLE` |
| `POST /api/matches/:id/ask` | Fan | `{ question }`: 2 to 300 characters | `200 { answer, source: "data"|"ai", grounded: true }`. Unknown facts: "That information is not available in the match data." |

## Audio, alerts and follows

| Method and path | Access | Notes |
|---|---|---|
| `GET /api/matches/:id/balls/:seq/audio?part=0..7` | Fan | Commentary speech for one ball, when server speech is configured |
| `GET /api/matches/:id/phase/audio?part=0..3` | Fan | Speech for the current broadcast phase |
| `GET /api/notifications` | Fan | `{ notifications, unread, follows, prefs }` |
| `POST /api/notifications/read` | Fan | `204` |
| `PATCH /api/notifications/prefs` | Fan | Any of `TOSS, START, WICKET, MILESTONE, INNINGS, CLOSE, RESULT` as booleans; `{ prefs }` |
| `GET /api/follows` | Fan | `{ matches: [ids], teams: [ids] }` |
| `PUT /api/follows` | Fan | `{ kind: "MATCH"|"TEAM", targetId, on: boolean }` |
| `POST /api/push/subscribe` | Fan | `{ endpoint, keys: { p256dh, auth } }`; only known push services; `204` |
| `POST /api/push/unsubscribe` | Fan | `{ endpoint }`; removes only the caller's own; `204` |

## Realtime

Both transports carry the same events from the same hub. Match data is public, so a token is optional; a token that is sent must be valid. Clients cannot publish anything: messages sent by clients are ignored (Socket.IO accepts only `match:join` and `match:leave`).

### Event payloads

Every event has `type` and `matchId`.

| `type` | Payload | Notes |
|---|---|---|
| `ball` | `seq, innings, over, ball, overDisplay`, the outcome (`batterRuns, extras, extraType, totalRuns, isLegal, isWicket, wicketType, isFreeHit`), `striker, nonStriker, bowler, dismissed, fielder`, `trajectory, animation`, `state` (score after the ball), `createdAt` | Live balls add `emittedAt` (server time, ms) and `nextInMs`; replayed balls carry `replay: true`. Only `ball` events have `seq` |
| `commentary` | `ballSeq, text, source: "ai"|"template", extra?` | |
| `chat` | `message: { id, userId, name, text, createdAt }` | |
| `leaderboard` | `innings, over, overRuns, bucket, leaderboard` | After each scored over |
| `over_lock` | `innings, over` | Predictions for this over are closed |
| `status` | `status, result?` | LIVE, PAUSED, COMPLETED, ABANDONED |
| `phase` | `phase, endsAt, data` | Line-ups, toss, walk-out, innings break, result |
| `summary` | `innings, summary, source` | Innings report |
| `viewers` | `count` | People watching now |
| `notification` | an alert for a signed-in viewer | |

### Native WebSocket: `/ws`

```
ws(s)://<host>/ws?matchId=<id>&since=<seq>[&token=<jwt>]
```

- `since` is optional: omitted means new balls only; `since=0` replays the whole match; `since=n` sends every ball with `seq > n`, then continues live.
- A token may also be sent as `Authorization: Bearer <jwt>`.
- Refusals are plain HTTP answers to the upgrade: `400` (no `matchId`, bad `since`), `401` (invalid token), `404` (unknown match).
- Messages are JSON text frames, one event each. The socket is read-only; a client message over 1 KB closes it (code 1009).
- The server pings every 30 seconds and closes a client that does not answer. A client with more than 2 MiB waiting is closed; it should reconnect with its last `seq`.

### Socket.IO: `/socket.io`

```js
const socket = io(url, { auth: { token }, transports: ['websocket'] }); // token optional
socket.emit('match:join', { matchId, since, viewerId }, (ack) => { /* { ok: true, lastSeq } or { ok: false, error } */ });
socket.on('ball', (e) => {}); // the event name is the event type
```

- `match:join` payload: `matchId` (1 to 64 characters), `since` (whole number ≥ 0, optional), `viewerId` (optional, 8 to 64 letters, digits, `_` or `-`; counts several tabs as one viewer).
- Ack errors: `INVALID_PAYLOAD`, `MATCH_NOT_FOUND`, `SUPERSEDED` (a newer join on the same socket), `RATE_LIMITED` (more than 20 joins in 10 seconds).
- Joining another match leaves the previous one. `match:leave` leaves without joining.
- A connection with an invalid token is refused with the error `INVALID_TOKEN`.

### Sequence handling and reconnection

1. Keep the highest `seq` applied.
2. On reconnect, join with `since` set to it. Missed balls arrive first, in order, then live ones; no ball is sent twice.
3. If a ball arrives with `seq` more than one ahead, fetch `GET /api/matches/:id/balls?since=<last>` (the web client does this automatically).
4. Commentary, chat and the leaderboard are not numbered: after a reconnect, read them again over REST (the web client does).
