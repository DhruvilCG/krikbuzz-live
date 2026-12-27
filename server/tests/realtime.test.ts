import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io, type Socket } from 'socket.io-client';
import WebSocket from 'ws';
import type { BallEvent, MatchEvent } from '@krikbuzz/shared';
import { SubscriptionHub } from '../src/services/realtime/subscriptionHub';
import { pauseMatch, startMatch, isRunning } from '../src/services/simulator/simulatorService';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch, play, runs, until } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
beforeAll(async () => { app = await boot(); });
afterAll(() => app.close());

interface Client { balls: BallEvent[]; arrivals: number[]; latency: number[]; events: MatchEvent[]; close(): void }
const seqs = (c: Client) => c.balls.map((b) => b.seq);
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

function record(): Client { return { balls: [], arrivals: [], latency: [], events: [], close() {} }; }
function take(c: Client, e: MatchEvent) {
  c.events.push(e);
  if (e.type !== 'ball') return;
  c.balls.push(e);
  c.arrivals.push(Date.now());
  if (e.emittedAt && !e.replay) c.latency.push(Date.now() - e.emittedAt);
}
async function native(matchId: string, since: number): Promise<Client> {
  const c = record();
  const ws = new WebSocket(`${app.ws}/ws?matchId=${matchId}&since=${since}`);
  ws.on('message', (d) => take(c, JSON.parse(String(d))));
  c.close = () => ws.terminate();
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  return c;
}
async function socketIo(matchId: string, since: number): Promise<Client & { socket: Socket }> {
  const socket = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false });
  const c = Object.assign(record(), { socket, close: () => { socket.disconnect(); } });
  socket.onAny((_n, e) => take(c, e));
  await new Promise((r) => socket.on('connect', () => r(null)));
  expect(await socket.emitWithAck('match:join', { matchId, since })).toMatchObject({ ok: true });
  return c;
}
const finished = async (id: string) => (await prisma.match.findUniqueOrThrow({ where: { id } })).status === 'COMPLETED';

describe('live delivery', () => {
  it('60 clients on both transports get every ball once, in order, well under a second', async () => {
    const id = await newMatch({ overs: 3, intervalMs: 40 });
    const clients = await Promise.all(range(1, 60).map((i) => (i % 2 ? native(id, 0) : socketIo(id, 0))));
    await startMatch(id);
    await until(() => finished(id), 15_000);
    const total = await prisma.ball.count({ where: { matchId: id } });
    await until(() => clients.every((c) => c.balls.length >= total));
    for (const c of clients) expect(seqs(c)).toEqual(range(1, total));
    // A ball committed while a client's first history read is still running reaches that client through the
    // history (marked replay) rather than live: still exactly once and in order, so it is counted, not dropped.
    const lat = clients.flatMap((c) => c.latency).sort((a, b) => a - b);
    const replayed = clients.reduce((n, c) => n + c.balls.filter((b) => b.replay).length, 0);
    expect(lat.length + replayed).toBe(total * 60);
    expect(lat[Math.floor(lat.length * 0.99)]).toBeLessThan(1000);
    // Every delivery, live or replayed, within a second of its row being written.
    const written = new Map((await prisma.ball.findMany({ where: { matchId: id }, select: { seq: true, createdAt: true } })).map((r) => [r.seq, r.createdAt.getTime()]));
    const worst = Math.max(...clients.flatMap((c) => c.balls.map((b, i) => c.arrivals[i] - written.get(b.seq)!)));
    expect(worst).toBeLessThan(1000);
    clients.forEach((c) => c.close());
  });

  it('both transports carry identical ball payloads', async () => {
    const id = await newMatch({ live: true });
    await play(id, [runs(4), null, null]);
    const [a, b] = await Promise.all([native(id, 0), socketIo(id, 0)]);
    await until(() => a.balls.length === 3 && b.balls.length === 3);
    expect(a.balls).toEqual(b.balls);
    a.close(); b.close();
  });
});

describe('reconnection', () => {
  it.each(['native', 'socket.io'])('%s: replays exactly what was missed, then continues live', async (kind) => {
    const connect = kind === 'native' ? native : socketIo;
    const id = await newMatch({ overs: 5, intervalMs: 40 });
    const first = await connect(id, 0);
    await startMatch(id);
    await until(() => first.balls.length >= 8);
    first.close();
    const last = first.balls.at(-1)!.seq;
    await until(async () => (await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } })).lastSeq >= last + 4);
    const second = await connect(id, last);
    await until(() => finished(id), 15_000);
    const total = await prisma.ball.count({ where: { matchId: id } });
    await until(() => second.balls.at(-1)?.seq === total);
    expect([...seqs(first), ...seqs(second)]).toEqual(range(1, total));
    expect(second.balls[0].replay).toBe(true);
    expect(second.balls.some((b) => !b.replay)).toBe(true);
    second.close();
  });

  it('clients joining at arbitrary moments of a fast match never lose or repeat a ball', async () => {
    const id = await newMatch({ overs: 10, intervalMs: 1 });
    await startMatch(id);
    const clients: Client[] = [];
    const joinedAfter: number[] = [];
    try {
      // A client joins every two balls, a random few milliseconds after the count changed, so joins land at
      // unaligned moments across the whole match. Tying them to the match's progress, not to the clock, keeps the
      // work the same however loaded the machine is (joining non-stop made ~240 clients replay ~28,000 balls and
      // slowed the match it was waiting for).
      let last = -2;
      while (!(await finished(id))) {
        const seq = (await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } })).lastSeq;
        if (seq - last >= 2) { last = seq; joinedAfter.push(seq); clients.push(await (clients.length % 2 ? native : socketIo)(id, 0)); }
        else await new Promise((r) => setTimeout(r, Math.random() * 8));
      }
      const total = await prisma.ball.count({ where: { matchId: id } });
      await until(() => clients.every((c) => c.balls.at(-1)?.seq === total));
      expect(clients.length).toBeGreaterThan(5);
      expect(Math.max(...joinedAfter)).toBeGreaterThan(total / 2);
      for (const c of clients) expect(seqs(c)).toEqual(range(1, total));
    } finally {
      clients.forEach((c) => c.close());
    }
  }, 40_000);
});

describe('subscription hub (deterministic races)', () => {
  const ball = (seq: number) => ({ type: 'ball', matchId: 'm', seq }) as BallEvent;
  it('buffers balls published while history loads, and removes the overlap', async () => {
    let release!: (b: BallEvent[]) => void;
    const hub = new SubscriptionHub(() => new Promise((r) => { release = r; }));
    const got: number[] = [];
    const sub = hub.subscribe('m', 20, (e) => got.push((e as BallEvent).seq));
    [24, 25].forEach((s) => hub.dispatch(ball(s)));
    expect(got).toEqual([]);
    release([21, 22, 23, 24].map(ball));
    await sub.ready;
    hub.dispatch(ball(26));
    await until(() => got.length === 6);
    expect(got).toEqual([21, 22, 23, 24, 25, 26]);
  });
  it('fills a gap from the database and ignores duplicates and late arrivals', async () => {
    const db = range(1, 10).map(ball);
    const hub = new SubscriptionHub(async (_m, since) => db.filter((b) => b.seq > since && b.seq <= limit));
    let limit = 2;
    const got: number[] = [];
    await hub.subscribe('m', 0, (e) => got.push((e as BallEvent).seq)).ready;
    limit = 6;
    [6, 6, 4].forEach((s) => hub.dispatch(ball(s))); // 3, 4 and 5 were lost in transit.
    await until(() => got.length === 6);
    expect(got).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it('recovers after the history query fails', async () => {
    let fail = true;
    const hub = new SubscriptionHub(async (_m, since) => { if (fail) throw new Error('db down'); return range(since + 1, 3).map(ball); });
    const got: number[] = [];
    await hub.subscribe('m', 0, (e) => got.push((e as BallEvent).seq)).ready;
    fail = false;
    hub.dispatch(ball(3));
    await until(() => got.length === 3);
    expect(got).toEqual([1, 2, 3]);
  });
  it('closing removes the subscriber from the room', () => {
    const hub = new SubscriptionHub(async () => []);
    const sub = hub.subscribe('m', 0, () => {});
    expect(hub.viewers('m')).toBe(1);
    sub.close(); sub.close();
    expect(hub.viewers('m')).toBe(0);
  });
});

describe('simulator lifecycle', () => {
  it('concurrent starts create one loop and no duplicate deliveries', async () => {
    const id = await newMatch({ overs: 2, intervalMs: 30 });
    await Promise.all(range(1, 10).map(() => startMatch(id)));
    await until(() => finished(id), 15_000);
    const balls = await prisma.ball.findMany({ where: { matchId: id }, orderBy: { seq: 'asc' } });
    expect(balls.map((b) => b.seq)).toEqual(range(1, balls.length));
    const gaps = balls.slice(1).map((b, i) => b.createdAt.getTime() - balls[i].createdAt.getTime());
    expect(gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)]).toBeGreaterThanOrEqual(28);
  });
  it('pause stops deliveries, resume continues the same innings', async () => {
    const admin = await app.admin();
    const id = await newMatch({ overs: 5, intervalMs: 30 });
    const act = (action: string) => app.call('POST', `/api/matches/${id}/simulate`, { token: admin, body: { action } });
    await act('start');
    const count = () => prisma.ball.count({ where: { matchId: id } });
    await until(async () => (await count()) >= 5);
    expect((await act('pause')).body.simulation).toMatchObject({ status: 'PAUSED', running: false });
    const paused = await count();
    await new Promise((r) => setTimeout(r, 200));
    expect(await count()).toBe(paused);
    expect((await act('restart')).status).toBe(409);
    await act('resume');
    await until(async () => (await count()) >= paused + 5);
    expect((await act('stop')).body.simulation.status).toBe('ABANDONED');
    expect(isRunning(id)).toBe(false);
    expect((await act('start')).status).toBe(409);
    const rematch = await act('restart');
    expect(rematch.body.simulation.matchId).not.toBe(id);
    expect(await count()).toBeGreaterThan(0); // The original history survives.
    await pauseMatch(rematch.body.simulation.matchId).catch(() => undefined);
  });
  it('a second process cannot drive a leased match', async () => {
    const id = await newMatch({ live: true });
    await prisma.matchState.update({ where: { matchId: id }, data: { runnerId: 'other-process', leaseUntil: new Date(Date.now() + 60_000) } });
    await startMatch(id);
    await until(() => !isRunning(id));
    expect(await prisma.ball.count({ where: { matchId: id } })).toBe(0);
  });
});
