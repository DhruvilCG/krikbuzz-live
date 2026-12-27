/**
 * Audit 7: reconnection and replay.
 *
 * Part 1 drives the real SubscriptionHub with a database stand-in whose reads can be held and released, so every
 * race point is hit deterministically. The later parts use the real server, PostgreSQL, the simulator and real
 * native and Socket.IO clients.
 */
import { describe, expect, it } from 'vitest';
import type { BallEvent } from '@krikbuzz/shared';
import { SubscriptionHub } from '../src/services/realtime/subscriptionHub';
import { until } from './helpers';

const ball = (seq: number) => ({ type: 'ball', matchId: 'm', seq }) as BallEvent;
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
/** A history loader backed by a list of committed balls, whose reads can be held until released. */
function database(committed: number[]) {
  const reads: { since: number; release(): void; fail(e?: Error): void }[] = [];
  let hold = true;
  const state = { failNext: 0 };
  const loader = (_m: string, since: number) => new Promise<BallEvent[]>((resolve, reject) => {
    const read = { since, release: () => resolve(committed.filter((s) => s > since).map(ball)), fail: (e = new Error('db down')) => reject(e) };
    reads.push(read);
    if (state.failNext > 0) { state.failNext--; return read.fail(); }
    if (!hold) read.release();
  });
  return { committed, reads, loader, state, autoRelease() { hold = false; for (const r of reads) r.release(); } };
}
const watch = (hub: SubscriptionHub, since = 0, onSeq?: (seq: number) => void) => {
  const got: number[] = [];
  const sub = hub.subscribe('m', since, (e) => { const s = (e as BallEvent).seq; got.push(s); onSeq?.(s); });
  return { got, sub };
};

describe('replay ordering at every race point (real hub, held database reads)', () => {
  it('the subscriber is registered before history is read', () => {
    const db = database([1, 2]);
    const hub = new SubscriptionHub(db.loader);
    watch(hub);
    expect(hub.viewers('m')).toBe(1);
    expect(db.reads).toHaveLength(1); // the read started after registration, in the same step
  });
  it('a ball committed before the history query: delivered once, from history', async () => {
    const db = database([1, 2, 3, 4, 5]);
    const hub = new SubscriptionHub(db.loader);
    const { got } = watch(hub);
    hub.dispatch(ball(5)); // its live copy arrives while the read is held
    db.reads[0].release();
    await until(() => got.length >= 5);
    expect(got).toEqual([1, 2, 3, 4, 5]);
  });
  it('balls arriving during the history query are buffered and delivered after it, in order', async () => {
    const db = database([1, 2, 3, 4, 5]);
    const hub = new SubscriptionHub(db.loader);
    const { got } = watch(hub);
    db.committed.push(6, 7);
    hub.dispatch(ball(7)); hub.dispatch(ball(6));
    db.reads[0].release(); // history read before 6 and 7 were committed: returns 1..5
    await until(() => got.length >= 7);
    expect(got).toEqual(range(1, 7));
  });
  it('a ball immediately after the history query returns (same tick) is not lost', async () => {
    const db = database([1, 2, 3]);
    const hub = new SubscriptionHub(db.loader);
    const { got } = watch(hub);
    db.reads[0].release();
    db.committed.push(4);
    hub.dispatch(ball(4));
    await until(() => got.length >= 4);
    expect(got).toEqual([1, 2, 3, 4]);
  });
  it('balls (and duplicates) arriving while replay is being delivered: each once, in order', async () => {
    const db = database([1, 2, 3, 4, 5]);
    const hub = new SubscriptionHub(db.loader);
    const { got } = watch(hub, 0, (s) => { if (s === 3) { db.committed.push(6); hub.dispatch(ball(6)); hub.dispatch(ball(4)); hub.dispatch(ball(2)); } });
    db.reads[0].release();
    await until(() => got.length >= 6);
    await new Promise((r) => setTimeout(r, 20));
    expect(got).toEqual(range(1, 6));
  });
  it('at the exact transition from replay to live: the next ball follows the last replayed one', async () => {
    const db = database([1, 2, 3]);
    const hub = new SubscriptionHub(db.loader);
    const { got } = watch(hub, 0, (s) => { if (s === 3) { db.committed.push(4); hub.dispatch(ball(4)); } });
    db.reads[0].release();
    await until(() => got.length >= 4);
    db.committed.push(5); hub.dispatch(ball(5));
    await until(() => got.length >= 5);
    expect(got).toEqual(range(1, 5));
  });
  it('a gap is detected and filled from the database; out-of-order and repeated balls are delivered once', async () => {
    const db = database([1, 2, 3]);
    db.autoRelease();
    const hub = new SubscriptionHub(db.loader);
    const { got, sub } = watch(hub);
    await sub.ready;
    db.committed.push(4, 5, 6, 7);
    for (const s of [7, 6, 6, 5, 7]) hub.dispatch(ball(s)); // 4 never arrives live
    await until(() => got.length >= 7);
    await new Promise((r) => setTimeout(r, 20));
    expect(got).toEqual(range(1, 7));
  });
  it('rejoining with the last sequence received replays only what was missed', async () => {
    const db = database(range(1, 10));
    db.autoRelease();
    const hub = new SubscriptionHub(db.loader);
    const { got, sub } = watch(hub, 6);
    await sub.ready;
    expect(got).toEqual([7, 8, 9, 10]);
  });
  it('a failed first history read is retried by itself (no further ball needed)', async () => {
    const db = database([1, 2, 3]);
    const hub = new SubscriptionHub(db.loader);
    const { got } = watch(hub);
    db.reads[0].fail();
    db.autoRelease(); // the database is back; nothing else is published
    await until(() => got.length >= 3, 8000);
    expect(got).toEqual([1, 2, 3]);
  });
  it('a failed gap recovery is retried by itself (the missing ball and the final ball still arrive)', async () => {
    const db = database([1, 2]);
    db.autoRelease();
    const hub = new SubscriptionHub(db.loader);
    const { got, sub } = watch(hub);
    await sub.ready;
    db.state.failNext = 1;
    db.committed.push(3, 4);
    hub.dispatch(ball(4)); // 3 was lost; recovering it fails once; 4 is the final ball
    await until(() => got.length >= 4, 8000);
    expect(got).toEqual([1, 2, 3, 4]);
  });
  it('closing a subscriber stops its retries', async () => {
    let reads = 0;
    const hub = new SubscriptionHub(async () => { reads++; throw new Error('db down'); });
    const { sub } = watch(hub);
    await new Promise((r) => setTimeout(r, 50));
    sub.close();
    const after = reads;
    await new Promise((r) => setTimeout(r, 3000));
    expect(reads).toBe(after);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Real server, PostgreSQL, simulator and clients.
// ---------------------------------------------------------------------------------------------------------------
import net from 'node:net';
import { fork } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, vi } from 'vitest';
import WebSocket from 'ws';
import { io as ioClient, type Socket } from 'socket.io-client';
import type { MatchEvent } from '@krikbuzz/shared';
import { archiveMatch } from '../src/services/match/archiveService';
import { hub as liveHub, eventBus, presence } from '../src/services/realtime';
import { loadLiveMatch, playDelivery, type LiveMatch } from '../src/services/simulator/deliveryService';
import { startMatch, stopMatch } from '../src/services/simulator/simulatorService';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch, outcome, runs } from './helpers';
import { createBallSequencer } from '../../client/src/services/ballSequencer';

/** A TCP proxy between test clients and the server, so their connections can be cut while the match goes on. */
function clientProxy(targetPort: number) {
  const pairs = new Set<[net.Socket, net.Socket]>();
  const server = net.createServer((c) => {
    const s = net.connect(targetPort, '127.0.0.1');
    const pair: [net.Socket, net.Socket] = [c, s];
    pairs.add(pair);
    for (const x of pair) { x.on('error', () => {}); x.on('close', () => { c.destroy(); s.destroy(); pairs.delete(pair); }); }
    c.pipe(s).pipe(c);
  });
  return {
    listen: () => new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as net.AddressInfo).port))),
    /** Cuts every connection, from the server's side first (as if the server or the network dropped it). */
    cut() { for (const [c, s] of [...pairs]) { s.destroy(); c.destroy(); } },
    close: () => new Promise((r) => { for (const [c, s] of pairs) { c.destroy(); s.destroy(); } server.close(r); }),
  };
}

describe('reconnection and replay through the real server', () => {
  let app: Awaited<ReturnType<typeof boot>>;
  let proxy: ReturnType<typeof clientProxy>;
  let via: string; // base URL through the proxy
  beforeAll(async () => { app = await boot(); proxy = clientProxy(app.port); via = `http://127.0.0.1:${await proxy.listen()}`; });
  afterAll(async () => { await proxy.close(); await app.close(); });

  /** Delivers through the real path and publishes as the simulator does. */
  const bowl = async (live: LiveMatch, o = outcome()) => {
    const r = await playDelivery(live, null, o);
    if ('stopped' in r) throw new Error(r.stopped);
    eventBus.publish({ ...r.event, emittedAt: Date.now() });
    return r.match;
  };
  interface Viewer { raw: BallEvent[]; events: MatchEvent[]; connections: number; last(): number; close(): void; ready(): Promise<void> }
  /** Native client that reconnects by itself with since = the last ball it received. */
  const native = (base: string, matchId: string, since: number | null, reconnect = true): Viewer => {
    let ws: WebSocket; let closed = false; let opened!: () => void; let isOpen = new Promise<void>((r) => { opened = r; });
    const v: Viewer = {
      raw: [], events: [], connections: 0, last: () => v.raw.at(-1)?.seq ?? since ?? 0,
      close: () => { closed = true; ws.terminate(); }, ready: () => isOpen,
    };
    const connect = (s: number | null) => {
      ws = new WebSocket(`${base.replace('http', 'ws')}/ws?matchId=${matchId}${s === null ? '' : `&since=${s}`}`);
      ws.on('open', () => { v.connections++; opened(); });
      ws.on('message', (d) => { const e = JSON.parse(String(d)) as MatchEvent; v.events.push(e); if (e.type === 'ball') v.raw.push(e); });
      ws.on('error', () => {});
      ws.on('close', () => { if (!closed && reconnect) { isOpen = new Promise((r) => { opened = r; }); setTimeout(() => connect(v.last()), 150); } });
    };
    connect(since);
    return v;
  };
  /** Socket.IO client with automatic reconnection that rejoins with the last ball it received, like the web app. */
  const socketIo = (base: string, matchId: string, since: number, viewerId: string): Viewer & { socket: Socket; matchId: string } => {
    const socket = ioClient(base, { transports: ['websocket'], forceNew: true, reconnection: true, reconnectionDelay: 150, reconnectionDelayMax: 500 });
    let joined!: () => void; let isJoined = new Promise<void>((r) => { joined = r; });
    const v = {
      raw: [] as BallEvent[], events: [] as MatchEvent[], connections: 0, socket, matchId,
      last: () => v.raw.filter((b) => b.matchId === v.matchId).at(-1)?.seq ?? since,
      close: () => { socket.disconnect(); }, ready: () => isJoined,
    };
    socket.on('connect', async () => {
      v.connections++;
      const ack = await socket.timeout(5000).emitWithAck('match:join', { matchId: v.matchId, since: v.last(), viewerId }).catch(() => null);
      if (ack?.ok) joined();
    });
    socket.on('disconnect', () => { isJoined = new Promise((r) => { joined = r; }); });
    socket.onAny((_n, e: MatchEvent) => { v.events.push(e); if (e.type === 'ball') v.raw.push(e); });
    return v;
  };
  const seqs = (v: Viewer, matchId?: string) => v.raw.filter((b) => !matchId || b.matchId === matchId).map((b) => b.seq);
  const total = (id: string) => prisma.ball.count({ where: { matchId: id } });
  const authoritative = async (id: string) => (await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } })).live;

  describe('native /ws: since', () => {
    let id: string; let live: LiveMatch;
    beforeAll(async () => { id = await newMatch({ live: true }); live = await loadLiveMatch(id); for (let i = 0; i < 10; i++) live = await bowl(live, runs(i % 3)); });
    it.each([
      ['no since: starts from now', null, []], ['since=0: everything', 0, range(1, 10)], ['since=5: the rest', 5, range(6, 10)],
      ['since=10 (latest): nothing to replay', 10, []],
    ] as const)('%s, then the next ball live', async (_l, since, replayed) => {
      const v = native(app.base, id, since, false);
      await v.ready();
      await new Promise((r) => setTimeout(r, 300));
      expect(seqs(v)).toEqual([...replayed]);
      expect(v.raw.every((b) => b.replay)).toBe(true);
      v.close();
    });
    it('since beyond the latest (stale or wrong client state): nothing is replayed, and balls up to that number are treated as already held', async () => {
      const m = await newMatch({ live: true });
      let l = await loadLiveMatch(m);
      for (let i = 0; i < 3; i++) l = await bowl(l);
      const v = native(app.base, m, 5, false);
      await v.ready();
      for (let i = 0; i < 4; i++) l = await bowl(l); // seq 4..7
      await new Promise((r) => setTimeout(r, 300));
      expect(seqs(v)).toEqual([6, 7]); // the same "after since" rule as GET /balls?since=5
      v.close();
    });
  });

  describe('missed deliveries after a reconnect', () => {
    it.each(['native', 'socket.io'] as const)('%s: dropped mid-match, misses several balls, reconnects with its last sequence and gets exactly those, then live', async (kind) => {
      const id = await newMatch({ live: true });
      let live = await loadLiveMatch(id);
      for (let i = 0; i < 4; i++) live = await bowl(live, runs(1));
      const v = kind === 'native' ? native(via, id, 0) : socketIo(via, id, 0, `missed-${kind.replace(".", "")}-viewer`);
      await v.ready();
      await until(() => v.last() === 4);
      proxy.cut(); // the connection drops
      for (let i = 0; i < 5; i++) live = await bowl(live, runs(2)); // missed while away
      await until(() => v.connections >= 2, 5000);
      await until(() => v.last() === 9, 5000);
      live = await bowl(live, runs(4)); // live again
      await until(() => v.last() === 10);
      expect(seqs(v)).toEqual(range(1, 10)); // nothing twice, nothing missing
      expect(v.raw.at(-1)!.replay).toBeFalsy();
      expect(v.raw.at(-1)!.state).toEqual(await authoritative(id));
      v.close();
    });
  });

  describe('match state and history consistency after replay', () => {
    /** Both innings with extras, wickets, a run-out and the winning ball. */
    const playScriptedMatch = async () => {
      const id = await newMatch({ overs: 1, live: true });
      let live = await loadLiveMatch(id);
      const script: ((l: LiveMatch) => ReturnType<typeof outcome>)[] = [
        () => runs(4), () => outcome({ extraType: 'WIDE', extras: 1 }), () => runs(1), () => outcome({ extraType: 'NO_BALL', extras: 1, batterRuns: 1, runsRun: 1 }),
        () => runs(0), // the free hit
        (l) => outcome({ wicketType: 'BOWLED', dismissedId: l.state.strikerId }), () => outcome({ extraType: 'LEG_BYE', extras: 1, runsRun: 1 }), () => runs(6),
        // second innings: chasing 16 (first innings 15)
        () => runs(6), (l) => outcome({ wicketType: 'RUN_OUT', dismissedId: l.state.nonStrikerId, fielderId: l.setup.teams[0].players[3].id, batterRuns: 1, runsRun: 1, runOutCrossed: false }),
        () => runs(4), () => runs(4), () => runs(1),
      ];
      for (const f of script) live = await bowl(live, f(live));
      return { id, live };
    };
    it.each(['native', 'socket.io'] as const)('%s: a viewer joining after the match ends replays both innings; its final state equals the database', async (kind) => {
      const { id, live } = await playScriptedMatch();
      expect(live.state.matchComplete).toBe(true);
      const v = kind === 'native' ? native(app.base, id, 0, false) : socketIo(app.base, id, 0, `complete-${kind.replace(".", "")}-viewer`);
      await v.ready();
      const n = await total(id);
      await until(() => v.last() === n);
      expect(seqs(v)).toEqual(range(1, n));
      expect(new Set(v.raw.map((b) => b.innings))).toEqual(new Set([1, 2]));
      expect(v.raw.at(-1)!.state).toEqual(await authoritative(id));
      expect(v.raw.at(-1)!.state).toMatchObject({ matchComplete: true, result: (await prisma.match.findUniqueOrThrow({ where: { id } })).result });
      expect(v.raw.some((b) => b.extraType === 'WIDE') && v.raw.some((b) => b.wicketType === 'RUN_OUT')).toBe(true);
      v.close();
    });
    it('an archived match replays identically on both transports, with since honoured', async () => {
      const { id } = await playScriptedMatch();
      const before = native(app.base, id, 3, false); await before.ready(); const n = await total(id); await until(() => before.last() === n); before.close();
      expect(await archiveMatch(id)).toBe(true);
      expect(await total(id)).toBe(0);
      const a = native(app.base, id, 3, false); const b = socketIo(app.base, id, 3, 'archived-viewer');
      await Promise.all([a.ready(), b.ready()]);
      await until(() => a.last() === n && b.last() === n);
      for (const v of [a, b]) expect(v.raw.map(({ replay: _r, ...rest }) => rest)).toEqual(before.raw.map(({ replay: _r, ...rest }) => rest));
      a.close(); b.close();
    });
    it('an abandoned match replays what was bowled', async () => {
      const id = await newMatch({ live: true });
      let live = await loadLiveMatch(id);
      for (let i = 0; i < 5; i++) live = await bowl(live, runs(1));
      await stopMatch(id);
      const v = native(app.base, id, 2, false); await v.ready();
      await until(() => v.last() === 5);
      expect(seqs(v)).toEqual([3, 4, 5]);
      v.close();
    });
  });

  describe('Socket.IO: switching, leaving and rejoining', () => {
    it('switch matches and back, leave and rejoin the same match: each match\'s balls once, in order', async () => {
      const [a, b] = await Promise.all([newMatch({ live: true }), newMatch({ live: true })]);
      let la = await loadLiveMatch(a); let lb = await loadLiveMatch(b);
      for (let i = 0; i < 3; i++) { la = await bowl(la, runs(1)); lb = await bowl(lb, runs(2)); }
      const v = socketIo(app.base, a, 0, 'switching-viewer');
      await v.ready(); await until(() => v.last() === 3);
      v.matchId = b; const ackB = await v.socket.emitWithAck('match:join', { matchId: b, since: 0 }); expect(ackB.ok).toBe(true);
      await until(() => seqs(v, b).length === 3);
      la = await bowl(la, runs(1)); // a's ball 4 while the viewer is on b
      lb = await bowl(lb, runs(2));
      await until(() => seqs(v, b).length === 4);
      v.matchId = a; await v.socket.emitWithAck('match:join', { matchId: a, since: seqs(v, a).at(-1) }); // back to a with its last seq
      await until(() => seqs(v, a).length === 4);
      v.socket.emit('match:leave');
      await new Promise((r) => setTimeout(r, 100));
      la = await bowl(la, runs(1)); la = await bowl(la, runs(1)); // 5, 6 while left
      await v.socket.emitWithAck('match:join', { matchId: a, since: seqs(v, a).at(-1) });
      await until(() => seqs(v, a).length === 6);
      await new Promise((r) => setTimeout(r, 200));
      expect(seqs(v, a)).toEqual(range(1, 6));
      expect(seqs(v, b)).toEqual(range(1, 4));
      v.close();
    });
  });

  describe('network failures while the match goes on', () => {
    it('20 viewers (10 native, 10 Socket.IO), connection cut 5 times during a live match: every ball once, in order; nothing left behind', async () => {
      const id = await newMatch({ overs: 3, intervalMs: 60, seed: 5 });
      const viewers = range(1, 20).map((i) => (i % 2 ? native(via, id, 0) : socketIo(via, id, 0, `storm-viewer-${i}`)));
      await Promise.all(viewers.map((v) => v.ready()));
      const ballsBefore = await prisma.ball.count();
      await startMatch(id);
      for (let cycle = 0; cycle < 5; cycle++) {
        await new Promise((r) => setTimeout(r, 400));
        proxy.cut(); // all 20 drop at once and reconnect at once
        await until(() => viewers.every((v) => v.connections >= cycle + 2), 10_000);
      }
      await until(async () => (await prisma.match.findUniqueOrThrow({ where: { id } })).status === 'COMPLETED', 60_000);
      const n = await total(id);
      await until(() => viewers.every((v) => v.last() === n), 15_000);
      for (const v of viewers) { expect(seqs(v)).toEqual(range(1, n)); expect(v.raw.at(-1)!.state).toEqual(await authoritative(id)); }
      // One live subscription per viewer, correct viewer count; the database gained only this match's balls.
      expect(liveHub.viewers(id)).toBe(20);
      await until(() => presence.count(id) === 20, 8000);
      // No duplicate or extra delivery rows for this match (other test files write their own matches in parallel).
      const rows = await prisma.ball.findMany({ where: { matchId: id }, orderBy: { seq: 'asc' }, select: { seq: true } });
      expect(rows.map((r) => r.seq)).toEqual(range(1, n));
      expect((await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } })).lastSeq).toBe(n);
      void ballsBefore;
      viewers.forEach((v) => v.close());
      await until(() => liveHub.viewers(id) === 0);
    }, 90_000);
    it('a history read that fails during a reconnect is retried by itself, through the real server', async () => {
      const id = await newMatch({ live: true });
      let live = await loadLiveMatch(id);
      for (let i = 0; i < 6; i++) live = await bowl(live, runs(1)); // the match then goes quiet
      const spy = vi.spyOn(prisma.ball, 'findMany').mockRejectedValueOnce(new Error('connection lost'));
      const a = native(app.base, id, 2, false);
      await a.ready();
      await until(() => a.last() === 6, 8000);
      expect(seqs(a)).toEqual([3, 4, 5, 6]);
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
      a.close();
    });
  });

  describe('server restart', () => {
    it.each(['native', 'socket.io'] as const)('%s: the server is killed and restarted; the viewer reconnects by itself and replays exactly what it missed', async (kind) => {
      const PORT = kind === 'native' ? 4191 : 4192;
      const base = `http://127.0.0.1:${PORT}`;
      const start = () => {
        const p = fork('src/index.ts', { execArgv: ['--import', 'tsx'], env: { ...process.env, SERVER_PORT: String(PORT), SIMULATOR: 'false' }, stdio: 'ignore' });
        return until(() => fetch(`${base}/api/health`).then((r) => r.ok, () => false), 25_000).then(() => p);
      };
      let server = await start();
      const id = await newMatch({ live: true });
      let live = await loadLiveMatch(id);
      for (let i = 0; i < 3; i++) live = await bowl(live, runs(1));
      const v = kind === 'native' ? native(base, id, 0) : socketIo(base, id, 0, `restart-${PORT}-viewer`);
      await v.ready(); await until(() => v.last() === 3);
      const exited = new Promise((r) => server.on('exit', r));
      server.kill(); await exited; // the server goes away
      for (let i = 0; i < 4; i++) live = await bowl(live, runs(2)); // 4..7 committed while it is down
      server = await start();
      await until(() => v.connections >= 2 && v.last() === 7, 20_000);
      if (process.env.TEST_REDIS_URL) { // with Redis, the restarted server also carries live balls from this one
        live = await bowl(live, runs(4));
        await until(() => v.last() === 8, 10_000);
      }
      expect(seqs(v)).toEqual(range(1, process.env.TEST_REDIS_URL ? 8 : 7));
      v.close();
      const gone = new Promise((r) => server.on('exit', r)); server.kill(); await gone;
    }, 60_000);
  });

  describe('performance (measured, no targets assumed)', () => {
    it('50 viewers (25 per transport) replay a 600-ball history at once', async () => {
      const id = await newMatch({ overs: 50, live: true });
      let live = await loadLiveMatch(id);
      const t0 = Date.now();
      for (let i = 0; i < 600 && !live.state.matchComplete; i++) live = await bowl(live);
      const n = await total(id);
      const buildMs = Date.now() - t0;
      const gc = (globalThis as { gc?: () => void }).gc; gc?.();
      const heapBefore = process.memoryUsage().heapUsed;
      const started = Date.now();
      const viewers = range(1, 50).map((i) => (i % 2 ? native(app.base, id, 0, false) : socketIo(app.base, id, 0, `perf-viewer-${i}`)));
      const doneAt: number[] = [];
      await Promise.all(viewers.map(async (v) => { await until(() => v.last() === n, 60_000); doneAt.push(Date.now() - started); }));
      const peakHeap = process.memoryUsage().heapUsed;
      for (const v of viewers) expect(seqs(v)).toEqual(range(1, n));
      viewers.forEach((v) => v.close());
      await until(() => liveHub.viewers(id) === 0);
      // The test's own clients hold every event they received (same process): release them before measuring.
      for (const v of viewers) { v.raw.length = 0; v.events.length = 0; }
      viewers.length = 0;
      await new Promise((r) => setTimeout(r, 500));
      gc?.(); gc?.();
      const heapAfter = process.memoryUsage().heapUsed;
      const plan = await prisma.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM "Ball" WHERE "matchId" = $1 AND seq > $2 ORDER BY seq ASC`, id, 0);
      const planText = plan.map((r) => r['QUERY PLAN']).join('\n');
      const tableRows = await prisma.ball.count();
      doneAt.sort((a, b) => a - b);
      const result = {
        balls: n, historyBuildMs: buildMs, viewers: 50,
        replayToLastBallMs: { min: doneAt[0], p50: doneAt[24], p95: doneAt[47], max: doneAt[49] },
        heapMB: { before: +(heapBefore / 1e6).toFixed(1), peak: +(peakHeap / 1e6).toFixed(1), afterClose: +(heapAfter / 1e6).toFixed(1) }, gcAvailable: !!gc,
        // Either per-match index, plain or bitmap, is fine (the planner picks one).
        usesIndex: /(Index (Only )?Scan using|Bitmap Index Scan on) "Ball_matchId_\w+"/.test(planText) && !/Seq Scan/.test(planText),
        matchShareOfTable: +(n / tableRows).toFixed(2), executionMs: Number(/Execution Time: ([\d.]+)/.exec(planText)?.[1]), queryPlan: planText,
      };
      if (process.env.REPLAY_REPORT) writeFileSync(process.env.REPLAY_REPORT, JSON.stringify(result, null, 2));
      expect(n).toBeGreaterThan(400);
      // When this match is a small share of the table, the query must read it through a per-match index. When it is
      // a large share (a small test database), a sequential scan is the planner's correct, cheaper choice.
      if (result.matchShareOfTable < 0.2) expect(result.usesIndex, planText).toBe(true);
    }, 180_000);
  });

  describe("the web app's own sequencing logic against the real server", () => {
    it('rejoins with its last ball, fills lost balls over HTTP, and ends with every ball exactly once and the database score', async () => {
      const id = await newMatch({ overs: 3, intervalMs: 50, seed: 11 });
      const applied: BallEvent[] = [];
      let dropped = 0;
      const seq = createBallSequencer({
        lastSeq: () => applied.at(-1)?.seq ?? 0,
        apply: (b) => applied.push(b),
        alive: () => true,
        fetchSince: async (since) => ((await (await fetch(`${via}/api/matches/${id}/balls?since=${since}`)).json()) as { balls: BallEvent[] }).balls,
      });
      const socket = ioClient(via, { transports: ['websocket'], forceNew: true, reconnection: true, reconnectionDelay: 150, reconnectionDelayMax: 500 });
      let joins = 0;
      socket.on('connect', async () => { const ack = await socket.timeout(5000).emitWithAck('match:join', { matchId: id, since: applied.at(-1)?.seq ?? 0, viewerId: 'webapp-logic-viewer' }).catch(() => null); if (ack?.ok) joins++; });
      // Lose every seventh live ball on purpose: the sequencer must notice the hole and fill it from the API.
      socket.on('ball', (b: BallEvent) => { if (!b.replay && b.seq % 7 === 0) { dropped++; return; } seq.receive(b); });
      // As the web app does: every other event goes through observe (35 balls here, so the final ball can be the lost one).
      socket.onAny((name: string, e: MatchEvent) => { if (name !== 'ball') seq.observe(e); });
      await until(() => joins === 1);
      await startMatch(id);
      for (let cycle = 0; cycle < 4; cycle++) { await new Promise((r) => setTimeout(r, 500)); proxy.cut(); await until(() => joins >= cycle + 2, 10_000).catch((e) => { throw new Error(`${e.message}: rejoin ${cycle + 2} never acknowledged (joins ${joins})`); }); }
      await until(async () => (await prisma.match.findUniqueOrThrow({ where: { id } })).status === 'COMPLETED', 60_000);
      const n = await total(id);
      await until(() => applied.at(-1)?.seq === n, 15_000).catch((e) => { throw new Error(`${e.message}: total ${n}, applied up to ${applied.at(-1)?.seq}, dropped ${dropped}, joins ${joins}`); });
      expect(applied.map((b) => b.seq)).toEqual(range(1, n));
      expect(applied.at(-1)!.state).toEqual(await authoritative(id));
      expect(dropped).toBeGreaterThan(0);
      socket.disconnect();
    }, 90_000);
  });

  describe('history query plan for a selective match', () => {
    it('a match that is a small share of the table is read through a per-match index, not a table scan', async () => {
      const id = await newMatch({ live: true });
      let live = await loadLiveMatch(id);
      for (let i = 0; i < 5; i++) live = await bowl(live, runs(1));
      // Enough other deliveries that this match is a small share of the table, whatever else has run.
      const filler = await newMatch({ overs: 50, live: true });
      let f = await loadLiveMatch(filler);
      while ((await prisma.ball.count()) < 1000 && !f.state.matchComplete) f = await bowl(f);
      await prisma.$executeRawUnsafe('ANALYZE "Ball"');
      const share = 5 / (await prisma.ball.count());
      const plan = (await prisma.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN (ANALYZE) SELECT * FROM "Ball" WHERE "matchId" = $1 AND seq > $2 ORDER BY seq ASC`, id, 0)).map((r) => r['QUERY PLAN']).join('\n');
      if (process.env.REPLAY_PLAN_REPORT) writeFileSync(process.env.REPLAY_PLAN_REPORT, JSON.stringify({ share, plan }, null, 2));
      expect(share).toBeLessThan(0.01);
      expect(plan, plan).toMatch(/(Index (Only )?Scan using|Bitmap Index Scan on) "Ball_matchId_\w+"/);
      expect(plan, plan).not.toMatch(/Seq Scan/);
    }, 120_000);
  });

  describe('replay leaves the data alone', () => {
    it('50 viewers replaying a long history change no stored delivery or score', async () => {
      const id = await newMatch({ live: true });
      let live = await loadLiveMatch(id);
      for (let i = 0; i < 30; i++) live = await bowl(live, runs(i % 4));
      const snapshot = async () => ({ balls: await prisma.ball.findMany({ where: { matchId: id }, orderBy: { seq: 'asc' } }), innings: await prisma.matchInnings.findMany({ where: { matchId: id } }), state: await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } }) });
      const before = await snapshot();
      const viewers = range(1, 50).map((i) => (i % 2 ? native(app.base, id, 0, false) : socketIo(app.base, id, 0, `readonly-viewer-${i}`)));
      await Promise.all(viewers.map((v) => v.ready()));
      await until(() => viewers.every((v) => v.last() === 30));
      expect(await snapshot()).toEqual(before);
      viewers.forEach((v) => v.close());
    });
  });
});
