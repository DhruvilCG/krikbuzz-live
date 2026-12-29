# Krikbuzz Live: Judge Questions and Answers

Each question has: **Say** (a short spoken answer), **Explain** (beginner explanation), **Where** (the code that proves it). "Status" appears when something is not implemented or not verified. Never claim more than the "Say" line.

Background for every answer: [the complete guide](KRIKBUZZ_COMPLETE_PROJECT_GUIDE.md).

---

## 1. Basic project understanding

**1. What is Krikbuzz Live in one sentence?**
- Say: A live cricket match centre where simulated matches are played ball by ball, saved safely and pushed instantly to every viewer in a 3D stadium, with predictions, chat and grounded AI.
- Where: `README.md`, `ARCHITECTURE.md`.

**2. Are these real matches?**
- Say: No. Teams and players are fictional, and a simulator generates every ball with a real cricket rules engine.
- Explain: Showing real matches needs paid data rights; simulation lets us demonstrate the whole system any time.
- Where: `server/src/engine/generator.ts`, `server/src/prisma/seedData.ts`.

**3. Who are the users?**
- Say: Visitors can watch, fans sign in to predict, chat and ask, and administrators run matches in the control room.
- Where: `client/src/App.tsx`, `server/src/middleware/auth.ts`.

**4. What happens when I open a match?**
- Say: The page loads the match over normal requests, then opens a live connection saying "I have up to ball N", and from then on every new ball is pushed to it.
- Where: `client/src/hooks/useMatchStream.ts`.

**5. Is there always something to watch?**
- Say: Yes, demo mode keeps one match live and a few upcoming; a new one starts after each result.
- Explain: A supervisor checks every 3 seconds.
- Where: `server/src/services/simulator/demoFixtures.ts`, `simulatorService.ts`.
- Status: The demo bowls a ball every 10 seconds, not every 3, and match ids are generated ids, not a fixed id `demo`.

## 2. Problem statement and solution

**6. What problem are you solving?**
- Say: Score sites are passive and can miss updates. We make updates reliable, visual and interactive.

**7. How is this better than refreshing a page?**
- Say: The server pushes each ball the moment it is saved, so there is no waiting and no wasted requests.
- Where: `services/realtime/eventBus.ts`.

**8. What is the most important guarantee?**
- Say: Every viewer gets every ball exactly once and in order, even after a disconnection.
- Where: `services/realtime/subscriptionHub.ts`, `client/src/services/ballSequencer.ts`; tests `replay.test.ts`.

**9. Why add 3D?**
- Say: To make the ball feel like a broadcast, not a number. It is optional; a 2D field is available.
- Where: `client/src/three/`, `components/match/FlatField.tsx`.

## 3. Technology stack

**10. Why TypeScript?**
- Say: Types catch mistakes early, and the same types are shared by the server and the website.
- Where: `shared/src/types.ts`.

**11. Why Node.js and Express?**
- Say: One language end to end, very good at many open connections, and Express is small and well known.
- Where: `server/src/app.ts`.

**12. Why PostgreSQL?**
- Say: We need transactions, row locks and unique constraints to keep scoring correct; PostgreSQL does all three well.
- Where: `server/prisma/schema.prisma`, `deliveryService.ts`.

**13. Why Prisma?**
- Say: Safe queries, typed results and versioned migrations.
- Where: `server/prisma/migrations/` (9 migrations).

**14. Why React and zustand?**
- Say: React for components; zustand is a small store, enough for match and sign-in state.
- Where: `client/src/store/`.

**15. Why three.js through React Three Fiber?**
- Say: It is the standard WebGL library, and Fiber lets us build the scene as components.
- Where: `client/src/three/BroadcastScene.tsx`.

**16. Did you use any paid services?**
- Say: No. Render free plan, Neon free plan, and AI is optional with free-tier providers.
- Where: `render.yaml`.

## 4. Frontend

**17. How does the website know about a new ball?**
- Say: Socket.IO pushes a `ball` event; the sequencer applies it if it is the next number.
- Where: `useMatchStream.ts`, `ballSequencer.ts`.

**18. Why does the score change only after the animation?**
- Say: The broadcast store reveals the new state at the moment the result is visible, so the score does not spoil the ball.
- Where: `client/src/store/broadcast.ts`.

**19. What happens if a page fails to load?**
- Say: An error boundary shows a friendly message instead of a blank screen.
- Where: `client/src/App.tsx` (`PageBoundary`).

**20. How are loading and empty states handled?**
- Say: Skeleton placeholders while loading, clear empty and error messages with retry.
- Where: `client/src/components/ui.tsx`.

**21. Is it responsive?**
- Say: Yes, layouts adapt from phone to desktop; checked in a browser at 390, 1440 and 1920 pixels.
- Status: Last browser check 21 Dec 2026.

## 5. Backend

**22. How is the backend organised?**
- Say: Routes call controllers, controllers call services, services use the engine and the database.
- Where: `server/src/routes/index.ts`, `controllers/`, `services/`.

**23. What runs when the server starts?**
- Say: Database connection, the API, both live gateways, the supervisor and commentary recovery.
- Where: `server/src/server.ts`.

**24. How does the server stop safely?**
- Say: It stops the simulator, finishes commentary, closes connections and the database, within 12 seconds.
- Where: `server/src/index.ts`, `server.ts` (`close`).

**25. How are errors returned?**
- Say: One format everywhere: `{ error: { code, message, details } }`.
- Where: `middleware/errors.ts`, `utils/errors.ts`.

**26. What are background jobs here?**
- Say: The commentary queue, the supervisor, archiving, viewer counts and notifications. None of them can delay a ball.
- Where: `jobs/commentaryQueue.ts`, `simulatorService.ts`.

## 6. Database

**27. Which tables matter most?**
- Say: `Match`, `MatchState`, `Ball`, `Commentary`, `Prediction`, `PredictionScore`, `User`, `ChatMessage`.
- Where: `schema.prisma`.

**28. What does `MatchState` do?**
- Say: One row per match with the last ball number, the live score, the broadcast phase and the lease. Every ball locks it.

**29. How do you store a ball?**
- Say: One row with its sequence number, outcome, players, trajectory and the full score after the ball.
- Where: `Ball` model; `deliveryService.ts`.

**30. Why store the full state on every ball?**
- Say: Any ball can be shown or replayed alone, and scorecards need no recalculation. It costs about 1.8 KB per ball.

**31. What stops two balls with the same number?**
- Say: A unique index on match and sequence, plus the row lock and the last-number check.

**32. What happens to old matches?**
- Say: An hour after the end, balls and commentary are compressed into one archive row; everything still reads the same.
- Where: `services/match/archiveService.ts`.

**33. Which indexes did you add?**
- Say: Matches by status and time, predictions by over, chat by time, balls by match and sequence.

## 7. Authentication and security

**34. How are passwords stored?**
- Say: Only as bcrypt hashes, cost 11; never in readable form.
- Where: `services/auth/authService.ts`.

**35. What is in the token?**
- Say: The user id and a session version, signed with HS256, issuer checked, 7-day expiry.

**36. Can a fan make themselves admin?**
- Say: No. Signup always creates a fan, and the role is read from the database on every request, not from the token or the browser.
- Where: `middleware/auth.ts`; 30-route matrix in `security.test.ts`.

**37. How do you secure admin access?**
- Say: Every admin route has a server-side admin check; the browser only hides the page for convenience.
- Where: `routes/index.ts` (`requireAdmin`).

**38. How do you stop password guessing?**
- Say: After 10 failures for one email from one client in 15 minutes, we refuse before even checking the password.
- Where: `rateLimiter.ts` (`isLimited`), `authService.ts`.

**39. How do you prevent SQL injection?**
- Say: Prisma queries, and raw SQL only through tagged templates that send values separately.

**40. How do you prevent XSS?**
- Say: React escapes all text, nothing from users or AI is inserted as HTML, and a strict Content Security Policy blocks foreign scripts.
- Where: `app.ts` (helmet); 12 XSS tests in `client/tests/ai-panels.test.tsx`.

**41. What does "sign out everywhere" do?**
- Say: Increases the session version, so every older token stops working at once.

**42. What security risks remain?**
- Say: Tokens in browser storage, public demo admin while judging, no password reset or two-factor, and the database password needs one more rotation.

## 8. Cricket scoring

**43. Where are the cricket rules?**
- Say: In a pure engine, `engine/scoring.ts`: it only calculates, it never touches the database.

**44. How do you handle wides and no-balls?**
- Say: Both add a 1-run penalty and do not count as legal balls; a no-ball also makes the next ball a free hit.

**45. What is a free hit in your code?**
- Say: After a no-ball, only a run-out can dismiss the batter; it carries over a following wide or no-ball.

**46. How do byes differ from batter runs?**
- Say: Byes and leg-byes are extras, count for the team, not the batter, and are not charged to the bowler.

**47. How is strike rotated?**
- Say: Odd runs run swap the batters, and the end of an over swaps them again.

**48. How are run-outs handled?**
- Say: We record whether the batters had crossed; the law decides which end the new batter takes.
- Where: `scoring.ts`, `runout.test.ts`.

**49. When does an innings end?**
- Say: Ten wickets, all overs bowled, or the target reached.

**50. How is the result decided?**
- Say: Chasing side reaches target: won by wickets left. One run short: tie. Otherwise won by the run margin.

**51. How do you know the displayed score is correct?**
- Say: The same engine produces every ball and can replay all stored balls to rebuild the score; tests check every rule and reconcile 60 full matches with their scorecards.
- Where: `engine.test.ts`, `scoring.test.ts`.

**52. Are the probabilities real statistics?**
- Say: No, they are tuning for entertainment, stated in the code.
- Where: `config/probabilities.ts`.

**53. Can the simulator produce an impossible ball?**
- Say: The engine refuses impossible combinations, and the database has CHECK constraints as a second guard.

## 9. Socket.IO and WebSocket

**54. Why use both Socket.IO and native WebSocket?**
- Say: Socket.IO powers our website with reconnection and acknowledgements; the plain `/ws` lets any WebSocket program watch, as the brief asked. Both use the same hub.

**55. What can a client send?**
- Say: On Socket.IO only join and leave; `/ws` is read-only. Actions go through the REST API.

**56. What happens to a slow client?**
- Say: On `/ws`, more than 2 MiB waiting closes it; it reconnects and replays without loss.
- Where: `nativeGateway.ts`, `backpressure.test.ts`.

**57. Do live connections need a login?**
- Say: No, match data is public, but a token that is sent must be valid.

**58. Can someone flood the join request?**
- Say: Joins are limited to 20 per 10 seconds per connection.
- Where: `socketGateway.ts`.

## 10. Real-time communication

**59. How does one ball reach everyone?**
- Say: After the database commit the ball goes to the event bus, then the hub sends it to each subscriber of that match.

**60. Why publish after saving?**
- Say: So viewers never see a ball that might be rolled back.

**61. How fast is delivery?**
- Say: On a laptop, 99% of balls reached 200 viewers within about 26 ms. Over the internet it will be higher; we have not measured that.

**62. What happens if 1,000 users connect?**
- Say: We tested up to 200 per transport locally with no loss. For 1,000 we would add server instances behind a load balancer with Redis; the code supports that, but we have not load-tested 1,000.

**63. How do you count viewers?**
- Say: Each server counts its viewers, tabs of one browser count once, and with Redis counts are added across servers.
- Where: `presence.ts`.

## 11. Redis

**64. What is Redis used for?**
- Say: Passing events between servers, shared rate limits and viewer counts. It is optional.

**65. Is Redis used in production?**
- Say: No, production is one server, which does not need it.

**66. What happens if Redis goes down?**
- Say: Each server keeps serving its own viewers; unsent events wait in a queue of up to 1,000; on recovery everyone re-syncs from the database.
- Where: `eventBus.ts`; `redis-outage.test.ts`, `redis-recovery.test.ts`.

**67. How did you test multiple instances?**
- Say: A test starts a second server process with Redis and checks viewers on both see each ball once and chat crosses over.
- Where: `cluster.test.ts`.

## 12. Reconnection and replay

**68. How do you guarantee no ball is lost?**
- Say: Every ball is saved first with a sequence number. A reconnecting viewer sends its last number and receives everything after it from the database; any gap is fetched again.

**69. What if a ball is saved while I am reconnecting?**
- Say: The hub starts listening before it reads history, so that ball is in the history, the buffer or both, and duplicates are dropped by number.

**70. How are duplicates prevented?**
- Say: Sequence numbers on both sides: a ball already held is ignored.

**71. What if the very last ball is lost?**
- Say: The match-finished event or a later commentary line proves a ball exists, which triggers a fill.
- Where: `ballSequencer.ts`.

**72. How do you recover after a server restart?**
- Say: The match state is in the database; the supervisor resumes the match, the engine rebuilds state from stored balls, and missing commentary is filled.

**73. Can I replay a whole match?**
- Say: Yes, join with `since=0` or call `GET /balls`; a 469-ball match replays in order.

## 13. AI commentary

**74. Is AI called for every ball?**
- Say: No, once per over: the engine works out the over privately and one request writes all its lines. Each line is released only when its ball is bowled.
- Where: `services/ai/overCommentary.ts`.

**75. What information goes to the AI?**
- Say: Only match facts for those balls, plus up to two recent chat questions. No personal data.

**76. Does commentary delay the ball?**
- Say: No, it runs after the broadcast. With a slow, failing stand-in AI the ball interval stayed at about 1 second as configured.
- Where: `social.test.ts`; benchmark.

**77. What if the AI provider goes down?**
- Say: The chain tries the next provider, and if none answers, a built-in line is used.
- Where: `providers/index.ts`, `commentaryTemplates.ts`.

**78. Is the live site using AI now?**
- Say: No, production runs with `AI_PROVIDERS=none`, so commentary is the built-in script.
- Status: Real AI has not been verified with a real key.

**79. How do you save commentary in order?**
- Say: Lines are generated in parallel but saved and published strictly in ball order, one per ball (unique).
- Where: `jobs/commentaryQueue.ts`.

**80. Do you spend AI when nobody watches?**
- Say: No, an unwatched match gets built-in lines only.

## 14. Ask Match AI

**81. How does Ask Match answer?**
- Say: It computes the answer from the stored balls first; an AI may only rephrase it.
- Where: `services/ai/askService.ts`.

**82. What about questions outside the data?**
- Say: Future predictions, other matches, private data and instruction tricks get "not available in the match data" without calling any AI.

**83. What if I ask about a real famous player?**
- Say: A name that belongs to nobody in this match is recognised and refused.

**84. Is it limited?**
- Say: 30 questions per minute per fan, 2 to 300 characters.

## 15. AI hallucinations and grounding

**85. How do you prevent AI from inventing cricket statistics?**
- Say: Every number in AI output must already be in the facts we gave it; outcome words must match the ball; only involved people may be named. Anything failing is replaced by computed text.
- Where: `services/ai/grounding.ts`; `ai-audit.test.ts`.

**86. Could AI give away the next ball?**
- Say: No, each line may use only numbers from its own ball or earlier, and is released only with its ball.

**87. How did you test grounding without a real AI?**
- Say: A stand-in AI returns deliberately wrong lines, and tests check they are rejected.
- Status: Not tested with a real model.

## 16. Predictions and leaderboard

**88. How does the prediction lock work?**
- Say: Each ball locks the match-state row; each prediction takes a shared lock on the same row, so it is saved before the over starts or refused.
- Where: `predictionService.ts`, `deliveryService.ts`.

**89. What if I press predict twice at the same moment?**
- Say: A unique index allows one per fan per over; in a test, 8 simultaneous requests gave exactly 1 success.
- Where: `predictions.test.ts`.

**90. How are points calculated?**
- Say: Exact range 10, neighbouring range 3, otherwise 0, inside the transaction of the ball that ends the over.

**91. How are ties ranked?**
- Say: Equal points share a rank; order within uses exact hits, fewer predictions, then earliest prediction.

**92. How does the leaderboard update live?**
- Say: Pushed after every scored over; if the push does not arrive, the website fetches it.
- Where: `client/src/services/leaderboardWatch.ts`.

## 17. Chat moderation

**93. How is chat moderated?**
- Say: A built-in filter catches obvious abuse, including disguised spelling and Hinglish; if AI is configured it judges the rest.
- Where: `services/ai/moderationService.ts`.

**94. What happens to an abusive message?**
- Say: 422 MESSAGE_BLOCKED; it is not saved and nobody sees it.

**95. What if the AI moderator is down?**
- Say: By default we refuse with 503 so nothing unchecked is published; this is configurable.
- Status: In production there is no AI, so the built-in filter decides by design.

**96. What is the chat limit?**
- Say: 5 messages per fan per 10 seconds, shared across servers with Redis.

## 18. 3D stadium

**97. Where do the players come from?**
- Say: They are original models built in code, with keyframed poses, not downloaded assets.
- Where: `three/Players/figure.ts`.

**98. How does 3D connect to real data?**
- Say: The server's stored delivery (trajectory, shot, outcome) is turned into a timed animation plan; the scene cannot change any result.
- Where: `three/Animations/choreography.ts`.

**99. What if the device cannot do 3D?**
- Say: We detect WebGL2; without it the 2D field is shown with a notice.
- Where: `components/match/Stage.tsx`.

## 19. Camera and animations

**100. What camera angles are there?**
- Say: Auto director, Stadium wide, Bowler, Batter, Ball tracking, Boundary, Wicket close-up, Tactical field and Manual orbit.
- Where: `store/broadcast.ts`.

**101. Does the camera spoil the result?**
- Say: No, in Auto mode the shots before contact depend only on the ball number, not the outcome.

**102. How are fours, sixes and wickets shown?**
- Say: The camera follows the result and a FOUR, SIX or WICKET graphic appears when it is visible.

## 20. Audio and voice

**103. How does spoken commentary work?**
- Say: One voice at a time in ball order; the live site uses the browser's own voice, and a server voice can be configured.
- Where: `client/src/services/audio.ts`, `server/src/services/ai/ttsService.ts`.

**104. Why does sound start off?**
- Say: Browsers block audio before a click, so we wait for the user to turn it on.

**105. Can I ask by voice?**
- Say: Yes, in browsers with speech recognition such as Chrome or Edge.
- Status: Not tested with a real microphone.

## 21. PWA and offline

**106. What works offline?**
- Say: The app shell and the last public match data, shown with a "not live" notice.
- Where: `client/public/sw.js`.

**107. Do you cache private data?**
- Say: No, anything tied to an account is never cached.

**108. Do push notifications work?**
- Say: The logic (follows, preferences, throttling, not while watching) is tested; delivery to a real phone has not been tested.
- Status: Partially verified.

## 22. Testing

**109. How many tests do you have?**
- Say: On 29 December, 259 client and 877 server tests passed, with 16 Redis tests skipped; with Redis, 892 passed in five runs on 28 December.

**110. Do tests use a real database?**
- Say: Yes, a separate PostgreSQL test database that is wiped first, and a real Redis for the Redis tests.

**111. Do tests call real AI?**
- Say: No, a stand-in AI is used, so tests are free and repeatable.

**112. What do your tests not prove?**
- Say: Real AI quality, real phone push, browser looks since the last manual check, microphone, screen readers, and internet-scale performance.

**113. Do you have end-to-end browser tests?**
- Say: Not automated; client behaviour is tested in a simulated browser and the real browser checks were manual.

## 23. Performance and scalability

**114. What did you measure?**
- Say: Delivery latency at 1 to 200 viewers per transport, replay, API latency, CPU, memory, event loop and query plans, all on a laptop.
- Where: `server/load/bench.ts`.

**115. What is the slowest part?**
- Say: Downloading the full history of a long match: about 410 ms median at 10 simultaneous requests for 469 balls. Live balls are not affected.

**116. How would you scale?**
- Say: Several instances with Redis; only one instance runs each match thanks to the lease.

**117. Why do you need a lease?**
- Say: So two servers never play the same match; every ball re-checks the lease under the lock.

## 24. Deployment

**118. Where is it deployed?**
- Say: Render, one Docker service that serves the website, the API and both live connections, with Neon PostgreSQL.

**119. How do migrations run in production?**
- Say: At start, `prisma migrate deploy` applies any new migrations, then a safe seed runs, then the server starts.
- Where: `Dockerfile`.

**120. How do you know production is healthy?**
- Say: `/api/health` and `/api/ready` (which checks the database).

**121. Why is the first load slow sometimes?**
- Say: The free plan sleeps after 15 minutes idle and takes up to a minute to wake.

## 25. Limitations and future improvements

**122. What is the biggest technical challenge?**
- Say: Guaranteeing no lost or duplicate balls while viewers reconnect at any moment; we solved it with save-then-publish, sequence numbers and subscribe-before-history.

**123. How do you prevent two administrators from scoring the same ball?**
- Say: Admins do not score balls; the simulator does. Two admins pressing buttons at once are safe because status changes take the same row lock, and the ball save checks the status, lease and last number.

**124. How do you prevent duplicate scoring?**
- Say: One transaction per ball with a row lock, a last-number check and a unique index; prediction scores are unique per prediction.

**125. What would you improve with more time?**
- Say: Switch on and verify real AI, automated browser tests, a cache for long match histories, password reset, and a fixed always-live demo match with faster balls.

**126. What is not implemented?**
- Say: Email verification, password reset, two-factor login, super overs, manual ball entry, automated end-to-end tests, and the fixed `demo` match id.
