/**
 * Audit 6 reliability: a real Redis connection loss during a live match.
 *
 * Both API instances (this process and a forked second server) reach a real Redis through a TCP proxy owned by this
 * test, so the outage is real connection loss for the app while the Redis instance itself is untouched:
 *  - "down": every connection is cut and new ones are refused (Redis stopped or crashed);
 *  - "blackhole": connections are accepted but nothing is answered (a network partition);
 *  - "up": forwarding again (Redis back).
 * Needs TEST_REDIS_URL. Set OUTAGE_REPORT=<file> to write the measurements there.
 */
import { fork, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { io, type Socket } from 'socket.io-client';
import type { BallEvent, MatchEvent } from '@krikbuzz/shared';

type Mode = 'up' | 'down' | 'blackhole';
function redisProxy(target: URL) {
  let mode: Mode = 'up';
  const pairs = new Set<{ client: net.Socket; upstream: net.Socket | null }>();
  const server = net.createServer((client) => {
    client.on('error', () => {});
    if (mode === 'down') return void client.destroy();
    const pair = { client, upstream: null as net.Socket | null };
    pairs.add(pair);
    client.on('close', () => { pair.upstream?.destroy(); pairs.delete(pair); });
    if (mode === 'blackhole') return; // accepted, never answered
    const upstream = net.connect(Number(target.port || 6379), target.hostname);
    pair.upstream = upstream;
    upstream.on('error', () => client.destroy());
    upstream.on('close', () => client.destroy());
    client.pipe(upstream).pipe(client);
  });
  return {
    listen: () => new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as net.AddressInfo).port))),
    set(next: Mode) {
      const prev = mode;
      mode = next;
      for (const p of [...pairs]) {
        // Down: cut everything. Back up after a black hole: drop the stuck connections so clients reconnect.
        if (next === 'down' || (next === 'up' && prev === 'blackhole')) { p.client.destroy(); p.upstream?.destroy(); }
        // Black hole: established connections stay open but nothing goes through either way.
        if (next === 'blackhole') { p.client.unpipe(); p.upstream?.unpipe(); p.client.pause(); p.upstream?.pause(); }
      }
    },
    close: () => new Promise((r) => { for (const p of pairs) { p.client.destroy(); p.upstream?.destroy(); } server.close(r); }),
  };
}

const REDIS = process.env.TEST_REDIS_URL;
describe.skipIf(!REDIS)('Redis connection loss during a live match', () => {
  const proxy = redisProxy(new URL(REDIS ?? 'redis://127.0.0.1:6379'));
  let h: typeof import('./helpers');
  let sim: typeof import('../src/services/simulator/simulatorService');
  let prisma: typeof import('../src/utils/prisma').prisma;
  let app: Awaited<ReturnType<typeof import('./helpers').boot>>;
  let other: ChildProcess;
  const PORT = 4198;
  const report: Record<string, unknown> = {};

  beforeAll(async () => {
    const port = await proxy.listen();
    // Point this process's Redis clients at the proxy before any app module reads the environment.
    process.env.REDIS_URL = `redis://127.0.0.1:${port}`;
    h = await import('./helpers');
    sim = await import('../src/services/simulator/simulatorService');
    prisma = (await import('../src/utils/prisma')).prisma;
    app = await h.boot();
    other = fork('src/index.ts', { execArgv: ['--import', 'tsx'], env: { ...process.env, SERVER_PORT: String(PORT), SIMULATOR: 'false' }, stdio: 'ignore' });
    await h.until(() => fetch(`http://127.0.0.1:${PORT}/api/health`).then((r) => r.ok, () => false), 25_000);
  }, 40_000);
  afterAll(async () => {
    if (process.env.OUTAGE_REPORT) writeFileSync(process.env.OUTAGE_REPORT, JSON.stringify(report, null, 2));
    other?.kill();
    await app?.close();
    await proxy.close();
  });

  interface C { name: string; got: { e: MatchEvent; at: number }[]; close(): void; balls(): BallEvent[] }
  const make = (name: string): C => { const c: C = { name, got: [], close() {}, balls: () => c.got.filter((g) => g.e.type === 'ball').map((g) => g.e as BallEvent) }; return c; };
  const native = async (base: string, matchId: string, name: string) => {
    const c = make(name); const ws = new WebSocket(`${base}/ws?matchId=${matchId}&since=0`);
    ws.on('message', (d) => c.got.push({ e: JSON.parse(String(d)), at: Date.now() })); c.close = () => ws.terminate();
    await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); }); return c;
  };
  const socketIo = async (matchId: string, name: string) => {
    const c = make(name); const s: Socket = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false });
    s.onAny((_n, e) => c.got.push({ e, at: Date.now() })); c.close = () => { s.disconnect(); };
    await new Promise((r) => s.on('connect', () => r(null)));
    await s.emitWithAck('match:join', { matchId, since: 0, viewerId: `outage-${name}-viewer` }); return c;
  };

  it.each(['down', 'blackhole'] as const)('Redis %s mid-match: what local and remote viewers get, during and after', async (outage) => {
    const id = await h.newMatch({ overs: 4, intervalMs: 150, seed: 99 });
    const local = [await native(app.ws, id, 'local-native'), await socketIo(id, 'local-sio')];
    const remote = await native(`ws://127.0.0.1:${PORT}`, id, 'remote-native');
    const all = [...local, remote];
    await sim.startMatch(id);
    const lastSeq = async () => (await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } })).lastSeq;
    await h.until(async () => (await lastSeq()) >= 8 && all.every((c) => c.balls().length >= 8), 20_000);

    // Outage: 3 seconds of real connection loss while the simulator keeps committing balls.
    const tDown = Date.now(); const seqAtDown = await lastSeq();
    proxy.set(outage);
    await new Promise((r) => setTimeout(r, 3000));
    const seqAtUp = await lastSeq();
    // Still inside the outage: a ball committed a moment ago may be in flight, so give local viewers up to 1 s.
    await h.until(() => local.every((c) => (c.balls().at(-1)?.seq ?? 0) >= seqAtUp), 1000).catch(() => undefined);
    const gotDuring = Object.fromEntries(all.map((c) => [c.name, c.balls().filter((b) => b.seq > seqAtDown && b.seq <= seqAtUp).length]));
    const tUp = Date.now();
    proxy.set('up');

    await h.until(async () => (await prisma.match.findUniqueOrThrow({ where: { id } })).status === 'COMPLETED', 60_000);
    const total = await prisma.ball.count({ where: { matchId: id } });
    await h.until(() => all.every((c) => c.balls().at(-1)?.seq === total), 30_000).catch(() => undefined);
    const rows = new Map((await prisma.ball.findMany({ where: { matchId: id }, orderBy: { seq: 'asc' }, select: { seq: true, createdAt: true } })).map((r) => [r.seq, r.createdAt.getTime()]));
    const latency = (c: C, from: number, to: number) => {
      const xs = c.got.filter((g) => g.e.type === 'ball' && (g.e as BallEvent).seq > from && (g.e as BallEvent).seq <= to).map((g) => g.at - rows.get((g.e as BallEvent).seq)!);
      return xs.length ? Math.max(...xs) : null;
    };
    report[outage] = {
      total, seqAtDown, seqAtUp, outageMs: tUp - tDown, ballsCommittedDuringOutage: seqAtUp - seqAtDown,
      dbSeqs: [...rows.keys()].every((s, i) => s === i + 1),
      clients: Object.fromEntries(all.map((c) => [c.name, {
        received: c.balls().length, inOrderNoDuplicates: JSON.stringify(c.balls().map((b) => b.seq)) === JSON.stringify(Array.from({ length: total }, (_, i) => i + 1)),
        duringOutage: gotDuring[c.name], viaHistory: c.balls().filter((b) => b.replay).length,
        maxLatencyDuringOutageMs: latency(c, seqAtDown, seqAtUp), maxLatencyAfterMs: latency(c, seqAtUp, total),
      }])),
    };
    if (process.env.OUTAGE_REPORT) writeFileSync(process.env.OUTAGE_REPORT, JSON.stringify(report, null, 2));
    // The database is the source of truth throughout: every ball stored once, in order.
    expect([...rows.keys()]).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    expect(seqAtUp - seqAtDown).toBeGreaterThan(5);
    // After recovery every viewer, on both servers, has every ball exactly once and in order.
    for (const c of all) expect(c.balls().map((b) => b.seq)).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    // Viewers on the server that bowls keep getting balls during the outage, each within a second.
    for (const c of local) {
      expect(gotDuring[c.name]).toBe(seqAtUp - seqAtDown);
      expect(latency(c, seqAtDown, seqAtUp)).toBeLessThan(1000);
    }
    all.forEach((c) => c.close());
  }, 120_000);
});
