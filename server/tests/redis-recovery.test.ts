/**
 * Audit 6 closure: does a ball delivered while Redis is unreachable reach the other server's viewers once Redis is
 * back, with no further ball to trigger recovery? The missed ball here is the final, match-winning delivery.
 *
 * Server A is this process; Server B is a forked second server. Each reaches the real Redis through its own TCP
 * proxy owned by this test, so an outage can hit both servers, only A, or only B. Deliveries go through the real
 * delivery path on A (playDelivery) and A's real event bus, exactly as the simulator publishes them.
 * Needs TEST_REDIS_URL. RECOVERY_REPORT=<file> receives the measurements.
 */
import { fork, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { io, type Socket } from 'socket.io-client';
import type { BallEvent, MatchEvent } from '@krikbuzz/shared';

function redisProxy(target: URL) {
  let down = false;
  const pairs = new Set<{ client: net.Socket; upstream: net.Socket }>();
  const server = net.createServer((client) => {
    client.on('error', () => {});
    if (down) return void client.destroy();
    const upstream = net.connect(Number(target.port || 6379), target.hostname);
    const pair = { client, upstream };
    pairs.add(pair);
    upstream.on('error', () => client.destroy());
    client.on('close', () => { upstream.destroy(); pairs.delete(pair); });
    upstream.on('close', () => client.destroy());
    client.pipe(upstream).pipe(client);
  });
  return {
    listen: () => new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as net.AddressInfo).port))),
    cut() { down = true; for (const p of [...pairs]) { p.client.destroy(); p.upstream.destroy(); } },
    restore() { down = false; },
    close: () => new Promise((r) => { for (const p of pairs) { p.client.destroy(); p.upstream.destroy(); } server.close(r); }),
  };
}

const REDIS = process.env.TEST_REDIS_URL;
describe.skipIf(!REDIS)('recovery of a ball missed during a Redis outage', () => {
  const target = new URL(REDIS ?? 'redis://127.0.0.1:6379');
  const proxyA = redisProxy(target);
  const proxyB = redisProxy(target);
  let h: typeof import('./helpers');
  let dsvc: typeof import('../src/services/simulator/deliveryService');
  let bus: typeof import('../src/services/realtime');
  let prisma: typeof import('../src/utils/prisma').prisma;
  let app: Awaited<ReturnType<typeof import('./helpers').boot>>;
  let other: ChildProcess;
  const PORT = 4199;
  const B = `http://127.0.0.1:${PORT}`;
  const report: Record<string, unknown> = {};

  beforeAll(async () => {
    const [portA, portB] = await Promise.all([proxyA.listen(), proxyB.listen()]);
    process.env.REDIS_URL = `redis://127.0.0.1:${portA}`;
    h = await import('./helpers');
    dsvc = await import('../src/services/simulator/deliveryService');
    bus = await import('../src/services/realtime');
    prisma = (await import('../src/utils/prisma')).prisma;
    app = await h.boot();
    other = fork('src/index.ts', { execArgv: ['--import', 'tsx'], env: { ...process.env, REDIS_URL: `redis://127.0.0.1:${portB}`, SERVER_PORT: String(PORT), SIMULATOR: 'false' }, stdio: 'ignore' });
    await h.until(() => fetch(`${B}/api/health`).then((r) => r.ok, () => false), 25_000);
  }, 40_000);
  afterAll(async () => {
    if (process.env.RECOVERY_REPORT) writeFileSync(process.env.RECOVERY_REPORT, JSON.stringify(report, null, 2));
    other?.kill();
    await app?.close();
    await Promise.all([proxyA.close(), proxyB.close()]);
  });

  interface C { name: string; got: { e: MatchEvent; at: number }[]; close(): void; balls(): BallEvent[]; reconnects: number }
  const make = (name: string): C => { const c: C = { name, got: [], reconnects: 0, close() {}, balls: () => c.got.filter((g) => g.e.type === 'ball').map((g) => g.e as BallEvent) }; return c; };
  const native = async (base: string, matchId: string, name: string) => {
    const c = make(name); const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?matchId=${matchId}&since=0`);
    ws.on('message', (d) => c.got.push({ e: JSON.parse(String(d)), at: Date.now() })); ws.on('close', () => { c.reconnects++; }); c.close = () => ws.terminate();
    await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); }); return c;
  };
  const socketIo = async (base: string, matchId: string, name: string) => {
    const c = make(name); const s: Socket = io(base, { transports: ['websocket'], forceNew: true, reconnection: false });
    s.onAny((_n, e) => c.got.push({ e, at: Date.now() })); s.on('disconnect', () => { c.reconnects++; }); c.close = () => { s.disconnect(); };
    await new Promise((r) => s.on('connect', () => r(null)));
    await s.emitWithAck('match:join', { matchId, since: 0, viewerId: `recovery-${name}` }); return c;
  };
  /** Delivers one ball through the real path on Server A and publishes it as the simulator does. */
  const bowl = async (live: import('../src/services/simulator/deliveryService').LiveMatch, o: import('../src/engine/scoring').Outcome) => {
    const r = await dsvc.playDelivery(live, null, o);
    if ('stopped' in r) throw new Error(r.stopped);
    bus.eventBus.publish({ ...r.event, emittedAt: Date.now() });
    if (r.event.state.matchComplete) bus.eventBus.publish({ type: 'status', matchId: live.setup.matchId, status: 'COMPLETED', result: r.event.state.result });
    return r.match;
  };
  const runs = (n: number) => ({ batterRuns: n, extras: 0, extraType: null, runsRun: n >= 4 ? 0 : n, wicketType: null, dismissedId: null, fielderId: null });

  it.each([
    ['both servers lose Redis', 'both'],
    ['only Server A loses Redis (its publish fails; B stays connected)', 'a'],
    ['only Server B loses Redis (Redis drops messages for its absent subscriber)', 'b'],
    ['only Server A loses Redis for 8 seconds (long enough for its publish to be given up)', 'a-long'],
  ] as const)('%s: B\'s native and Socket.IO viewers get the missed final ball, once, with no further ball', async (_label, who) => {
    const id = await h.newMatch({ overs: 1, live: true });
    let live = await dsvc.loadLiveMatch(id);
    const viewers = [await native(B, id, `${who}-B-native`), await socketIo(B, id, `${who}-B-sio`)];
    const local = [await native(app.base, id, `${who}-A-native`), await socketIo(app.base, id, `${who}-A-sio`)];
    const all = [...viewers, ...local];
    // First innings: six dots (target 1). Everyone sees them live.
    for (let i = 0; i < 6; i++) live = await bowl(live, runs(0));
    await h.until(() => all.every((c) => c.balls().length === 6), 10_000);

    // Redis becomes unreachable; the winning single is delivered on A during the outage.
    if (who !== 'b') proxyA.cut();
    if (who === 'both' || who === 'b') proxyB.cut();
    await new Promise((r) => setTimeout(r, 500));
    live = await bowl(live, runs(1));
    await new Promise((r) => setTimeout(r, who === 'a-long' ? 8000 : 1500));
    const duringOutage = Object.fromEntries(all.map((c) => [c.name, c.balls().length]));
    // Redis is back. No further ball is delivered: the match is over.
    const tRestore = Date.now();
    proxyA.restore(); proxyB.restore();
    const recovered = await h.until(() => viewers.every((c) => c.balls().length === 7), 15_000).then(() => true, () => false);
    await new Promise((r) => setTimeout(r, 1000)); // anything extra (a duplicate) would show up here
    const match = await prisma.match.findUniqueOrThrow({ where: { id } });
    report[who] = {
      duringOutage, recovered, recoveryMs: recovered ? Math.max(...viewers.map((c) => c.got.find((g) => g.e.type === 'ball' && (g.e as BallEvent).seq === 7)?.at ?? 0)) - tRestore : null,
      final: Object.fromEntries(all.map((c) => [c.name, { seqs: c.balls().map((b) => b.seq).join(','), viaHistory: c.balls().filter((b) => b.replay).length, finalState: c.balls().at(-1)?.state.result ?? null, reconnects: c.reconnects }])),
      dbBalls: await prisma.ball.count({ where: { matchId: id } }), status: match.status, result: match.result,
    };
    expect(match.status).toBe('COMPLETED');
    expect(await prisma.ball.count({ where: { matchId: id } })).toBe(7);
    // Local viewers were never affected.
    for (const c of local) expect(duringOutage[c.name]).toBe(7);
    // B's viewers: the missed ball arrives by itself, once, in order, with the right final score; no reconnect.
    expect(recovered).toBe(true);
    for (const c of viewers) {
      expect(c.balls().map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(c.balls().at(-1)!.state).toMatchObject({ matchComplete: true, result: match.result, runs: 1 });
      expect(c.reconnects).toBe(0);
    }
    all.forEach((c) => c.close());
  }, 60_000);

  it('non-ball events across a both-server outage: what B\'s viewers get live, and what B can serve from the database', async () => {
    const sim = await import('../src/services/simulator/simulatorService');
    const { enqueueCommentary } = await import('../src/jobs/commentaryQueue');
    const id = await h.newMatch({ overs: 2, live: true });
    let live = await dsvc.loadLiveMatch(id);
    const fan = await app.fan('Outage Chatter');
    const viewers = [await native(B, id, 'events-B-native'), await socketIo(B, id, 'events-B-sio')];
    const local = [await native(app.base, id, 'events-A-native')];
    live = await bowl(live, runs(1));
    await h.until(() => [...viewers, ...local].every((c) => c.balls().length === 1));
    proxyA.cut(); proxyB.cut();
    await new Promise((r) => setTimeout(r, 500));
    // During the outage, on Server A: a chat message (real HTTP path), a ball with its commentary (real job), a pause.
    const chat = await app.call('POST', `/api/matches/${id}/chat`, { token: fan.token, body: { text: 'Shouted during the outage' } });
    expect(chat.status).toBe(201);
    live = await bowl(live, runs(2));
    const ballTwo = (await prisma.ball.findFirstOrThrow({ where: { matchId: id, seq: 2 }, include: (await import('../src/services/match/ballRepository')).ballInclude }));
    enqueueCommentary((await import('../src/services/match/ballRepository')).toBallEvent(ballTwo));
    await h.until(async () => (await prisma.commentary.count({ where: { matchId: id, seq: 2 } })) === 1, 10_000);
    await sim.pauseMatch(id);
    await new Promise((r) => setTimeout(r, 1000));
    const seenDuring = (c: C, type: string) => c.got.filter((g) => g.e.type === type).length;
    const localDuring = { chat: seenDuring(local[0], 'chat'), commentary: seenDuring(local[0], 'commentary'), status: seenDuring(local[0], 'status') };
    const tRestore = Date.now();
    proxyA.restore(); proxyB.restore();
    await h.until(() => viewers.every((c) => c.balls().length === 2), 15_000);
    await new Promise((r) => setTimeout(r, 6000)); // republish, resubscribe and the 4-second viewer-count tick
    const liveAfter = Object.fromEntries(viewers.map((c) => [c.name, {
      ball2: c.balls().filter((b) => b.seq === 2).length,
      chat: c.got.filter((g) => g.e.type === 'chat' && g.at > tRestore).length,
      commentary: c.got.filter((g) => g.e.type === 'commentary' && g.at > tRestore).length,
      status: c.got.filter((g) => g.e.type === 'status' && g.at > tRestore).length,
      viewerCounts: c.got.filter((g) => g.e.type === 'viewers' && g.at > tRestore).map((g) => (g.e as { count: number }).count),
    }]));
    // What Server B serves from PostgreSQL after the outage.
    const fromB = {
      chat: ((await (await fetch(`${B}/api/matches/${id}/chat`)).json()) as { messages: { text: string }[] }).messages.map((m) => m.text),
      commentarySeqs: ((await (await fetch(`${B}/api/matches/${id}/commentary?since=0`)).json()) as { commentary: { seq: number }[] }).commentary.map((c) => c.seq),
      status: ((await (await fetch(`${B}/api/matches/${id}`)).json()) as { match: { status: string } }).match.status,
    };
    report['non-ball events'] = { localDuringOutage: localDuring, liveOnBAfterRestore: liveAfter, servedByBFromDatabase: fromB };
    // Guaranteed: local viewers had everything at once; balls reach B exactly once; B serves all of it from the database.
    expect(localDuring).toEqual({ chat: 1, commentary: 1, status: 1 });
    for (const c of viewers) expect(c.balls().map((b) => b.seq)).toEqual([1, 2]);
    expect(fromB.chat).toContain('Shouted during the outage');
    expect(fromB.commentarySeqs).toContain(2);
    expect(fromB.status).toBe('PAUSED');
    // Viewer counts are recomputed every few seconds on each server, so B's viewers get a correct count again.
    for (const c of viewers) expect(liveAfter[c.name].viewerCounts.at(-1)).toBe(3);
    [...viewers, ...local].forEach((c) => c.close());
  }, 60_000);

  it('viewers joining Server B during a Redis outage replay from the database (including balls bowled during it), then continue live', async () => {
    const id = await h.newMatch({ overs: 2, live: true });
    let live = await dsvc.loadLiveMatch(id);
    for (let i = 0; i < 3; i++) live = await bowl(live, runs(1));
    proxyA.cut(); proxyB.cut();
    await new Promise((r) => setTimeout(r, 300));
    for (let i = 0; i < 3; i++) live = await bowl(live, runs(2)); // 4..6 during the outage
    // New viewers join B now (Redis still down): history comes from PostgreSQL, not Redis.
    const late = [await native(B, id, 'outage-join-native'), await socketIo(B, id, 'outage-join-sio')];
    await h.until(() => late.every((c) => c.balls().length === 6), 10_000);
    live = await bowl(live, runs(0)); // 7, still during the outage: reaches B only after Redis returns
    proxyA.restore(); proxyB.restore();
    await h.until(() => late.every((c) => c.balls().length === 7), 15_000);
    live = await bowl(live, runs(4)); // 8, live again
    await h.until(() => late.every((c) => c.balls().length === 8), 10_000);
    await new Promise((r) => setTimeout(r, 500));
    // Leave no queued republish behind for the next test.
    await h.until(() => (bus.eventBus as unknown as { unsent: unknown[] }).unsent.length === 0, 15_000);
    for (const c of late) {
      expect(c.balls().map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(c.balls().slice(0, 6).every((b) => b.replay)).toBe(true);
      expect(c.balls().at(-1)!.state).toEqual((await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } })).live);
    }
    late.forEach((c) => c.close());
  }, 60_000);

  it('only Server B loses Redis: once it is back, its connected viewers get the chat and commentary published meanwhile', async () => {
    const { enqueueCommentary } = await import('../src/jobs/commentaryQueue');
    const repo = await import('../src/services/match/ballRepository');
    const id = await h.newMatch({ overs: 2, live: true });
    let live = await dsvc.loadLiveMatch(id);
    const fan = await app.fan('Lonely Outage');
    const viewers = [await native(B, id, 'catchup-B-native'), await socketIo(B, id, 'catchup-B-sio')];
    live = await bowl(live, runs(1));
    await h.until(() => viewers.every((c) => c.balls().length === 1));
    proxyB.cut();
    await new Promise((r) => setTimeout(r, 500));
    // Server A still has Redis, so its publishes succeed: they simply never reach B.
    expect((await app.call('POST', `/api/matches/${id}/chat`, { token: fan.token, body: { text: 'Said while B was away' } })).status).toBe(201);
    live = await bowl(live, runs(2));
    enqueueCommentary(repo.toBallEvent(await prisma.ball.findFirstOrThrow({ where: { matchId: id, seq: 2 }, include: repo.ballInclude })));
    await h.until(async () => (await prisma.commentary.count({ where: { matchId: id, seq: 2 } })) === 1, 10_000);
    await new Promise((r) => setTimeout(r, 300));
    const before = viewers.map((c) => c.got.filter((g) => g.e.type === 'chat' || g.e.type === 'commentary').length);
    proxyB.restore();
    await h.until(() => viewers.every((c) => c.balls().length === 2), 15_000);
    const got = (c: C) => ({
      chat: c.got.filter((g) => g.e.type === 'chat' && (g.e as { message: { text: string } }).message.text === 'Said while B was away').length,
      commentary: c.got.filter((g) => g.e.type === 'commentary' && (g.e as { ballSeq: number }).ballSeq === 2).length,
    });
    await h.until(() => viewers.every((c) => got(c).chat >= 1 && got(c).commentary >= 1), 15_000).catch(() => undefined);
    report['B alone loses Redis'] = { beforeRestore: before, afterRestore: Object.fromEntries(viewers.map((c) => [c.name, got(c)])) };
    expect(before).toEqual([0, 0]);
    for (const c of viewers) expect(got(c), c.name).toEqual({ chat: 1, commentary: 1 });
    viewers.forEach((c) => c.close());
  }, 60_000);

  it('leaderboard during an outage: the over is scored on A; afterwards B serves the updated leaderboard from the database', async () => {
    const { settleOver: _s, leaderboard } = await import('../src/services/prediction/predictionService');
    const id = await h.newMatch({ overs: 1, live: true });
    let live = await dsvc.loadLiveMatch(id);
    const fan = await app.fan('Outage Predictor');
    expect((await app.call('POST', `/api/matches/${id}/predictions`, { token: fan.token, body: { innings: 1, over: 1, bucket: '0-5' } })).status).toBe(201);
    const viewer = await native(B, id, 'board-B-native');
    for (let i = 0; i < 5; i++) live = await bowl(live, runs(0));
    proxyA.cut(); proxyB.cut();
    await new Promise((r) => setTimeout(r, 300));
    live = await bowl(live, runs(1)); // completes over 1: scored inside the delivery transaction on A
    bus.eventBus.publish({ type: 'leaderboard', matchId: id, innings: 1, over: 1, overRuns: 1, bucket: '0-5', leaderboard: await leaderboard(id) });
    await new Promise((r) => setTimeout(r, 1000));
    proxyA.restore(); proxyB.restore();
    await new Promise((r) => setTimeout(r, 5000));
    const fromB = ((await (await fetch(`${B}/api/matches/${id}/leaderboard`)).json()) as { leaderboard: { userId: string; points: number }[] }).leaderboard;
    expect(fromB).toEqual([expect.objectContaining({ userId: fan.id, points: 10, rank: 1 })]);
    report['leaderboard during outage'] = { pushReachedBViewer: viewer.got.some((g) => g.e.type === 'leaderboard'), apiOnB: fromB };
    viewer.close();
    await h.until(() => (bus.eventBus as unknown as { unsent: unknown[] }).unsent.length === 0, 15_000);
  }, 60_000);

  it('five outages in a row leave nothing behind: listeners, subscriptions and queued events stay level', async () => {
    const internals = () => {
      const b = bus.eventBus as unknown as { emitter: { listenerCount(n: string): number }; reconnectListeners: unknown[]; unsent: unknown[]; subscriber: { listenerCount(n: string): number } };
      return { busListeners: b.emitter.listenerCount('event'), reconnectListeners: b.reconnectListeners.length, unsent: b.unsent.length, subscriberReadyListeners: b.subscriber.listenerCount('ready'), subscriberMessageListeners: b.subscriber.listenerCount('message') };
    };
    const id = await h.newMatch({ overs: 5, live: true });
    let live = await dsvc.loadLiveMatch(id);
    const viewers = [await native(B, id, 'repeat-B-native'), await socketIo(B, id, 'repeat-B-sio')];
    const local = [await native(app.base, id, 'repeat-A-native'), await socketIo(app.base, id, 'repeat-A-sio')];
    // Baseline once anything queued by earlier tests has gone out.
    await h.until(() => internals().unsent === 0, 15_000);
    const before = internals();
    const rejections: unknown[] = []; const onRejection = (e: unknown) => rejections.push(e);
    process.on('unhandledRejection', onRejection);
    let seq = 0;
    for (let round = 0; round < 5; round++) {
      live = await bowl(live, runs(1)); seq++;
      await h.until(() => [...viewers, ...local].every((c) => c.balls().length === seq), 10_000);
      proxyA.cut(); proxyB.cut();
      live = await bowl(live, runs(0)); seq++; // missed by B while Redis is away
      await new Promise((r) => setTimeout(r, 1000));
      proxyA.restore(); proxyB.restore();
      await h.until(() => [...viewers, ...local].every((c) => c.balls().length === seq), 15_000);
    }
    // Events Redis refused during the last outage are sent again once it is back (reconnect backoff + 1 s grace):
    // the queue must drain, not stay.
    const t = Date.now();
    await h.until(() => internals().unsent === 0, 15_000);
    const drainMs = Date.now() - t;
    const after = internals();
    process.off('unhandledRejection', onRejection);
    report['repeated outages'] = { before, after, drainMs, viewersOnA: bus.hub.viewers(id), seqs: Object.fromEntries([...viewers, ...local].map((c) => [c.name, c.balls().map((b) => b.seq).join(',')])) };
    expect(after, JSON.stringify({ before, after, drainMs })).toEqual(before);
    expect(after.unsent).toBe(0);
    expect(bus.hub.viewers(id)).toBe(2);
    for (const c of [...viewers, ...local]) { expect(c.balls().map((b) => b.seq)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1)); expect(c.reconnects).toBe(0); }
    expect(rejections).toEqual([]);
    [...viewers, ...local].forEach((c) => c.close());
    await h.until(() => bus.hub.viewers(id) === 0);
  }, 120_000);
});

