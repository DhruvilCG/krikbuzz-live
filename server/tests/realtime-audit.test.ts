/**
 * Audit 6: real-time delivery over Socket.IO and the native /ws endpoint, against the real server, simulator and
 * PostgreSQL. Socket.IO and /ws are tested separately: they share the subscription hub but not their contracts.
 * Set REALTIME_REPORT=<file> to write the measured latency figures there.
 */
import { writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { io, type Socket } from 'socket.io-client';
import WebSocket from 'ws';
import type { BallEvent, MatchEvent } from '@krikbuzz/shared';
import { toBallEvent, ballInclude } from '../src/services/match/ballRepository';
import { eventBus, hub, presence } from '../src/services/realtime';
import { SubscriptionHub } from '../src/services/realtime/subscriptionHub';
import { startMatch, stopMatch } from '../src/services/simulator/simulatorService';
import { prisma } from '../src/utils/prisma';
import { redis } from '../src/utils/redis';
import { boot, newMatch, play, runs, until } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
const failures: string[] = [];
const onRejection = (e: unknown) => failures.push(`unhandledRejection: ${String(e)}`);
const onException = (e: unknown) => failures.push(`uncaughtException: ${String(e)}`);
beforeAll(async () => { process.on('unhandledRejection', onRejection); process.on('uncaughtException', onException); app = await boot(); });
afterAll(() => { process.off('unhandledRejection', onRejection); process.off('uncaughtException', onException); });

const KNOWN = new Set(['ball', 'commentary', 'chat', 'leaderboard', 'status', 'over_lock', 'summary', 'notification', 'phase', 'viewers']);
interface Got { e: MatchEvent; at: number }
interface Client { kind: 'native' | 'socket.io'; got: Got[]; closes: number; close(): void; balls(): BallEvent[]; ws?: WebSocket; socket?: Socket }
const record = (kind: Client['kind']): Client => {
  const c: Client = { kind, got: [], closes: 0, close() {}, balls: () => c.got.filter((g) => g.e.type === 'ball').map((g) => g.e as BallEvent) };
  return c;
};
async function native(matchId: string, since = 0, token?: string): Promise<Client> {
  const c = record('native');
  const ws = new WebSocket(`${app.ws}/ws?matchId=${matchId}&since=${since}${token ? `&token=${token}` : ''}`);
  c.ws = ws;
  ws.on('message', (d) => c.got.push({ e: JSON.parse(String(d)), at: Date.now() }));
  ws.on('close', () => { c.closes += 1; });
  c.close = () => ws.terminate();
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  return c;
}
async function socketIo(matchId: string, since = 0, token?: string, viewerId?: string): Promise<Client> {
  const c = record('socket.io');
  const socket = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false, auth: token ? { token } : {} });
  c.socket = socket;
  socket.onAny((_name, e) => c.got.push({ e, at: Date.now() }));
  socket.on('disconnect', () => { c.closes += 1; });
  c.close = () => { socket.disconnect(); };
  await new Promise((r, j) => { socket.on('connect', () => r(null)); socket.on('connect_error', j); });
  const ack = await socket.emitWithAck('match:join', { matchId, since, ...(viewerId && { viewerId }) });
  expect(ack).toMatchObject({ ok: true });
  return c;
}
const finished = async (id: string) => ['COMPLETED', 'ABANDONED'].includes((await prisma.match.findUniqueOrThrow({ where: { id } })).status);
const seqs = (c: Client) => c.balls().map((b) => b.seq);
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const pct = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.floor(xs.length * p))];
const report: Record<string, unknown> = {};
/** Records deliveries through the real path, then publishes each one as the simulator does after its commit. */
async function playLive(id: string, script: Parameters<typeof play>[1]) {
  const { events } = await play(id, script);
  for (const e of events) eventBus.publish({ ...e, emittedAt: Date.now() });
  return events;
}

/** Runs a live match to the end with `n` clients (half on each transport) subscribed before the first ball. */
async function loadRun(n: number, overs: number, intervalMs: number, seed: number) {
  // A fixed seed: the same match, and so the same number of balls, on every run.
  const id = await newMatch({ overs, intervalMs, seed });
  const clients = await Promise.all(range(n).map((i) => (i % 2 ? native(id) : socketIo(id, 0, undefined, `load-viewer-${i}`))));
  // For two clients, check at the moment each live ball arrives that it is already committed, and identical to its row.
  const committed: string[] = [];
  for (const c of [clients[0], clients[1]]) {
    const check = (e: MatchEvent) => {
      if (e.type !== 'ball' || e.replay) return;
      prisma.ball.findUnique({ where: { matchId_seq: { matchId: id, seq: e.seq } }, include: ballInclude }).then((row) => {
        if (!row) return committed.push(`seq ${e.seq} not in the database when ${c.kind} received it`);
        const { emittedAt: _a, nextInMs: _b, replay: _c, ...sent } = e as BallEvent & { nextInMs?: number };
        if (!isDeepStrictEqual(sent, JSON.parse(JSON.stringify(toBallEvent(row))))) committed.push(`seq ${e.seq} differs from its row`);
      }, (err) => committed.push(String(err)));
    };
    if (c.ws) c.ws.on('message', (d) => check(JSON.parse(String(d)))); else c.socket!.onAny((_n, e) => check(e));
  }
  const t0 = Date.now();
  await startMatch(id);
  await until(() => finished(id), 60_000);
  const total = await prisma.ball.count({ where: { matchId: id } });
  await until(() => clients.every((c) => c.balls().at(-1)?.seq === total), 10_000);
  const rows = await prisma.ball.findMany({ where: { matchId: id }, orderBy: { seq: 'asc' }, select: { seq: true, createdAt: true } });
  const createdAt = new Map(rows.map((r) => [r.seq, r.createdAt.getTime()]));
  const fromRow: number[] = []; const fromPublish: number[] = []; const perClientMax: number[] = [];
  let replayed = 0;
  for (const c of clients) {
    let worst = 0;
    for (const g of c.got) {
      if (g.e.type !== 'ball') continue;
      // A ball committed while this client's first history read was still running arrives through the history
      // (replay) instead of live: it still counts, and must still arrive within a second of its row.
      const lat = g.at - createdAt.get(g.e.seq)!;
      fromRow.push(lat); worst = Math.max(worst, lat);
      if (g.e.replay) replayed++; else fromPublish.push(g.at - g.e.emittedAt!);
    }
    perClientMax.push(worst);
  }
  fromRow.sort((a, b) => a - b); fromPublish.sort((a, b) => a - b); perClientMax.sort((a, b) => a - b);
  const stats = {
    clients: n, balls: total, deliveries: fromRow.length, replayed, matchMs: Date.now() - t0,
    fromRowMs: { p50: pct(fromRow, 0.5), p95: pct(fromRow, 0.95), p99: pct(fromRow, 0.99), max: fromRow.at(-1) },
    fromPublishMs: { p50: pct(fromPublish, 0.5), p95: pct(fromPublish, 0.95), p99: pct(fromPublish, 0.99), max: fromPublish.at(-1) },
    worstClientMaxMs: perClientMax.at(-1), bestClientMaxMs: perClientMax[0],
  };
  return { id, clients, total, stats, committed };
}

describe('50 clients (the competition requirement), then 200', () => {
  it.each([[50, 3, 40, 7], [200, 3, 40, 7]])('%i clients: every ball reaches every client once, in order, each within 1 s', async (n, overs, interval, seed) => {
    const r = await loadRun(n, overs, interval, seed);
    report[`${n} clients`] = r.stats;
    if (process.env.REALTIME_REPORT) writeFileSync(process.env.REALTIME_REPORT, JSON.stringify(report, null, 2));
    expect(r.total).toBeGreaterThan(20);
    for (const c of r.clients) {
      expect(seqs(c)).toEqual(range(r.total)); // none missing, none twice, in order
      for (const g of c.got) { expect(KNOWN.has(g.e.type)).toBe(true); expect(g.e.matchId).toBe(r.id); }
      // Simulator-published balls also carry the publish time and the gap before the next ball.
      for (const b of c.balls().filter((x) => !x.replay)) { expect(typeof b.emittedAt).toBe('number'); expect(typeof (b as BallEvent & { nextInMs?: number }).nextInMs).toBe('number'); }
      expect(c.closes).toBe(0);
    }
    // Every live delivery, to every client, within one second of its row being written (the strictest clock).
    expect(r.stats.deliveries).toBe(r.total * n);
    expect(r.stats.fromRowMs.max).toBeLessThan(1000);
    expect(r.committed).toEqual([]);
    r.clients.forEach((c) => c.close());
    await until(() => hub.viewers(r.id) === 0);
  }, 120_000);
});

describe('a ball committed just before a client subscribes', () => {
  it.each(['native', 'socket.io'] as const)('%s: arrives exactly once, through the history, and the late live copy is dropped', async (kind) => {
    const id = await newMatch({ live: true });
    const { events } = await play(id, [runs(4)]); // committed, not yet published
    const c = kind === 'native' ? await native(id, 0) : await socketIo(id, 0, undefined, 'late-live-viewer');
    await until(() => c.balls().length === 1);
    eventBus.publish({ ...events[0], emittedAt: Date.now() }); // the live copy arrives after the history read
    await new Promise((r) => setTimeout(r, 300));
    expect(c.balls().map((b) => [b.seq, !!b.replay])).toEqual([[1, true]]);
    c.close();
  });
});

describe('Socket.IO contract', () => {
  let id: string;
  beforeAll(async () => { id = await newMatch({ live: true }); await play(id, [runs(1), runs(4), runs(0)]); });

  it('sends nothing until a match is joined; after joining, history then live balls with integer, increasing seq', async () => {
    const socket = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false });
    const got: MatchEvent[] = [];
    socket.onAny((_n, e) => got.push(e));
    await new Promise((r) => socket.on('connect', () => r(null)));
    await playLive(id, [runs(2)]);
    await new Promise((r) => setTimeout(r, 300));
    expect(got).toEqual([]);
    const ack = await socket.emitWithAck('match:join', { matchId: id, since: 0 });
    expect(ack).toEqual({ ok: true, lastSeq: 4 });
    await until(() => got.filter((e) => e.type === 'ball').length === 4);
    await playLive(id, [runs(6)]);
    await until(() => got.filter((e) => e.type === 'ball').length === 5);
    const balls = got.filter((e): e is BallEvent => e.type === 'ball');
    expect(balls.map((b) => [b.seq, Number.isInteger(b.seq), b.matchId, !!b.replay])).toEqual([[1, true, id, true], [2, true, id, true], [3, true, id, true], [4, true, id, true], [5, true, id, false]]);
    socket.disconnect();
  });
  it.each([
    ['nothing', undefined], ['a string', 'abc'], ['no matchId', { since: 0 }], ['a numeric matchId', { matchId: 5 }], ['an empty matchId', { matchId: '' }],
    ['a 65-character matchId', { matchId: 'x'.repeat(65) }], ['negative since', { matchId: 'MATCH', since: -1 }], ['fractional since', { matchId: 'MATCH', since: 1.5 }],
    ['text since', { matchId: 'MATCH', since: '2' }], ['a bad viewerId', { matchId: 'MATCH', viewerId: 'x' }],
  ])('refuses a join with %s (INVALID_PAYLOAD) and subscribes to nothing', async (_l, payload) => {
    const c = await socketIo(id);
    c.got.length = 0;
    const p = payload && typeof payload === 'object' && 'matchId' in payload && payload.matchId === 'MATCH' ? { ...payload, matchId: id } : payload;
    expect(await c.socket!.timeout(3000).emitWithAck('match:join', p)).toEqual({ ok: false, error: 'INVALID_PAYLOAD' });
    c.close();
  });
  it('unknown match: MATCH_NOT_FOUND; a join without an acknowledgement callback does not break the socket', async () => {
    const socket = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false });
    await new Promise((r) => socket.on('connect', () => r(null)));
    expect(await socket.emitWithAck('match:join', { matchId: 'no-such-match', since: 0 })).toEqual({ ok: false, error: 'MATCH_NOT_FOUND' });
    socket.emit('match:join', { matchId: id, since: 0 }); // no ack
    const got: MatchEvent[] = [];
    socket.onAny((_n, e) => got.push(e));
    await until(() => got.filter((e) => e.type === 'ball').length >= 3);
    expect(socket.connected).toBe(true);
    socket.disconnect();
  });
  it('joining twice, or switching matches, leaves one subscription: no live ball twice, nothing from the old match', async () => {
    const other = await newMatch({ live: true });
    const socket = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false });
    const got: MatchEvent[] = [];
    socket.onAny((_n, e) => got.push(e));
    await new Promise((r) => socket.on('connect', () => r(null)));
    const last = (await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } })).lastSeq;
    // Two joins at once: the first is superseded, the second is the only subscription.
    const [a, b] = await Promise.all([socket.emitWithAck('match:join', { matchId: id }), socket.emitWithAck('match:join', { matchId: id })]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    await playLive(id, [runs(1)]);
    await until(() => got.some((e) => e.type === 'ball'));
    await new Promise((r) => setTimeout(r, 200));
    expect(got.filter((e) => e.type === 'ball').map((e) => (e as BallEvent).seq)).toEqual([last + 1]);
    // Switch to the other match: balls of the first no longer arrive.
    got.length = 0;
    expect(await socket.emitWithAck('match:join', { matchId: other })).toMatchObject({ ok: true });
    await playLive(id, [runs(2)]);
    await playLive(other, [runs(3)]);
    await until(() => got.some((e) => e.type === 'ball'));
    await new Promise((r) => setTimeout(r, 200));
    expect(got.every((e) => e.matchId === other)).toBe(true);
    // Leaving stops delivery.
    socket.emit('match:leave');
    await new Promise((r) => setTimeout(r, 100));
    got.length = 0;
    await playLive(other, [runs(4)]);
    await new Promise((r) => setTimeout(r, 300));
    expect(got.filter((e) => e.type === 'ball')).toEqual([]);
    socket.disconnect();
  });
  it('a disconnected client is removed from the hub, and can connect and join again', async () => {
    await until(() => hub.viewers(id) === 0); // earlier tests' clients have gone
    const before = 0;
    const c = await socketIo(id, 0, undefined, 'reconnect-viewer-1');
    expect(hub.viewers(id)).toBe(before + 1);
    c.close();
    await until(() => hub.viewers(id) === before);
    const again = await socketIo(id, 0, undefined, 'reconnect-viewer-1');
    await until(() => again.balls().length >= 3);
    expect(hub.viewers(id)).toBe(before + 1);
    again.close();
    await until(() => hub.viewers(id) === before);
  });
});

describe('native /ws contract (independent of Socket.IO)', () => {
  let id: string;
  beforeAll(async () => { id = await newMatch({ live: true }); await play(id, [runs(1), runs(4), runs(0)]); });
  const status = (q: string, headers?: Record<string, string>) => new Promise<number>((resolve) => {
    const ws = new WebSocket(`${app.ws}${q}`, { headers });
    ws.on('unexpected-response', (_r, res) => { resolve(res.statusCode!); res.destroy(); });
    ws.on('open', () => { resolve(101); ws.terminate(); });
    ws.on('error', () => {});
  });

  it('upgrades (101) and sends {type:"ball", integer seq} for the requested match, history then live', async () => {
    const c = await native(id, 0);
    await until(() => c.balls().length === 3);
    await playLive(id, [runs(6)]);
    await until(() => c.balls().length === 4);
    for (const b of c.balls()) { expect(b.type).toBe('ball'); expect(Number.isInteger(b.seq)).toBe(true); expect(b.matchId).toBe(id); }
    expect(seqs(c)).toEqual([1, 2, 3, 4]);
    expect(c.balls().map((b) => !!b.replay)).toEqual([true, true, true, false]);
    c.close();
  });
  it('since leaves out what the client already has; no since starts from now', async () => {
    const fromTwo = await native(id, 2);
    await until(() => fromTwo.balls().length === 2);
    expect(seqs(fromTwo)).toEqual([3, 4]);
    const now = await new Promise<Client>((resolve) => {
      const c = record('native'); const ws = new WebSocket(`${app.ws}/ws?matchId=${id}`);
      ws.on('message', (d) => c.got.push({ e: JSON.parse(String(d)), at: Date.now() })); c.close = () => ws.terminate(); ws.on('open', () => resolve(c));
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(now.balls()).toEqual([]);
    await playLive(id, [runs(2)]);
    await until(() => now.balls().length === 1);
    expect(seqs(now)).toEqual([5]);
    fromTwo.close(); now.close();
  });
  it.each([
    ['/ws', 400], ['/ws?since=0', 400], ['/ws?matchId=MATCH&since=-1', 400], ['/ws?matchId=MATCH&since=1.5', 400], ['/ws?matchId=MATCH&since=abc', 400],
    ['/ws?matchId=no-such-match&since=0', 404], ['/ws?matchId=MATCH&since=0&token=not.a.jwt', 401], ['/ws?matchId=MATCH&since=0', 101],
  ])('%s → %i', async (q, code) => {
    expect(await status(q.replace('MATCH', id))).toBe(code);
  });
  it('tokens: a valid one (query or Bearer header) is accepted, expired and forged ones are refused', async () => {
    const fan = await app.fan('Ws Fan');
    expect(await status(`/ws?matchId=${id}&since=0&token=${fan.token}`)).toBe(101);
    expect(await status(`/ws?matchId=${id}&since=0`, { authorization: `Bearer ${fan.token}` })).toBe(101);
    const expired = jwt.sign({ v: 0, role: 'FAN', exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET!, { algorithm: 'HS256', issuer: 'krikbuzz-live', subject: fan.id });
    expect(await status(`/ws?matchId=${id}&since=0&token=${expired}`)).toBe(401);
    const otherSecret = jwt.sign({ v: 0, role: 'ADMIN' }, 'a-different-secret-a-different-secret', { algorithm: 'HS256', issuer: 'krikbuzz-live', subject: fan.id, expiresIn: '1h' });
    expect(await status(`/ws?matchId=${id}&since=0&token=${otherSecret}`)).toBe(401);
    expect(await status(`/ws?matchId=${id}&since=0`, { authorization: 'Bearer garbage' })).toBe(401);
  });
  it('a message over 1 KB, or unexpected input, closes only that client; others carry on and the hub is clean', async () => {
    await until(() => hub.viewers(id) === 0);
    const before = 0;
    const [bad, good] = await Promise.all([native(id, 0), native(id, 0)]);
    await until(() => bad.balls().length >= 3 && good.balls().length >= 3);
    bad.ws!.send('{"type":"admin","action":"stop"}');
    bad.ws!.send('not json');
    bad.ws!.send('x'.repeat(5000));
    await until(() => bad.closes === 1);
    const last = good.balls().at(-1)!.seq;
    await playLive(id, [runs(1)]);
    await until(() => good.balls().at(-1)?.seq === last + 1);
    expect((await prisma.match.findUniqueOrThrow({ where: { id } })).status).toBe('LIVE'); // messages trigger nothing
    good.close();
    await until(() => hub.viewers(id) === before);
  });
  it('a client that stops reading does not hold up the others, and catches up in order when it resumes', async () => {
    const live = await newMatch({ overs: 2, intervalMs: 40 });
    const [slow, ...others] = await Promise.all(range(6).map(() => native(live, 0)));
    (slow.ws as unknown as { _socket: { pause(): void; resume(): void } })._socket.pause();
    await startMatch(live);
    await until(() => finished(live), 30_000);
    const total = await prisma.ball.count({ where: { matchId: live } });
    await until(() => others.every((c) => c.balls().at(-1)?.seq === total));
    const rows = new Map((await prisma.ball.findMany({ where: { matchId: live }, select: { seq: true, createdAt: true } })).map((r) => [r.seq, r.createdAt.getTime()]));
    const worst = Math.max(...others.flatMap((c) => c.got.filter((g) => g.e.type === 'ball').map((g) => g.at - rows.get((g.e as BallEvent).seq)!)));
    expect(worst).toBeLessThan(1000);
    expect(slow.balls().length).toBeLessThan(total);
    (slow.ws as unknown as { _socket: { resume(): void } })._socket.resume();
    await until(() => slow.balls().at(-1)?.seq === total);
    expect(seqs(slow)).toEqual(range(total));
    [slow, ...others].forEach((c) => c.close());
    await until(() => hub.viewers(live) === 0);
  }, 60_000);
});

describe('event contract', () => {
  it('a ball event carries the delivery and score fields the client uses, equal to the stored delivery', async () => {
    const id = await newMatch({ live: true });
    const c = await native(id, 0);
    await playLive(id, [runs(4), { ...runs(0), extraType: 'WIDE', extras: 1 }]);
    await until(() => c.balls().length === 2);
    const rows = await prisma.ball.findMany({ where: { matchId: id }, orderBy: { seq: 'asc' }, include: ballInclude });
    for (const [i, b] of c.balls().entries()) {
      const stored = toBallEvent(rows[i]);
      const { emittedAt, ...sent } = b;
      expect(sent).toEqual(stored);
      expect(typeof emittedAt).toBe('number');
      expect(sent).toMatchObject({ type: 'ball', matchId: id, seq: i + 1, innings: 1, over: 1 });
      expect(Object.keys(sent.state)).toEqual(expect.arrayContaining(['runs', 'wickets', 'overs', 'legalBalls', 'striker', 'nonStriker', 'bowler', 'thisOver', 'target', 'required']));
    }
    expect(c.balls()[1]).toMatchObject({ extraType: 'WIDE', extras: 1, isLegal: false, state: { runs: 5, legalBalls: 1 } });
    c.close();
  });
  it('non-ball events never look like balls: their own type, no seq', async () => {
    const id = await newMatch({ live: true });
    const c = await native(id, 0);
    hub.dispatch({ type: 'viewers', matchId: id, count: 9 });
    hub.dispatch({ type: 'status', matchId: id, status: 'PAUSED', result: null });
    await until(() => c.got.length >= 2);
    for (const g of c.got) { expect(g.e.type).not.toBe('ball'); expect('seq' in g.e).toBe(false); }
    expect(c.balls()).toEqual([]);
    c.close();
  });
  it('nothing sensitive is broadcast', async () => {
    const id = await newMatch({ live: true });
    const fan = await app.fan('Secret Fan');
    const c = await socketIo(id, 0, fan.token);
    await playLive(id, [runs(1)]);
    await until(() => c.balls().length === 1);
    const text = JSON.stringify(c.got);
    expect(text).not.toMatch(/passwordHash|tokenVersion|email|"seed"|battingSkill|bowlingSkill|runnerId|leaseUntil|JWT_SECRET/);
    expect(text).not.toContain(fan.token);
    c.close();
  });
});

describe('two matches at once', () => {
  it('each client gets only its own match, viewer counts are per match, and one match\'s viewers leaving changes nothing for the other', async () => {
    const [a, b] = await Promise.all([newMatch({ overs: 2, intervalMs: 30 }), newMatch({ overs: 2, intervalMs: 30 })]);
    const onA = await Promise.all([native(a), socketIo(a, 0, undefined, 'iso-a-viewer-1'), socketIo(a, 0, undefined, 'iso-a-viewer-2')]);
    const onB = await Promise.all([native(b), socketIo(b, 0, undefined, 'iso-b-viewer-1')]);
    await until(() => presence.count(a) === 3 && presence.count(b) === 2, 8000);
    await Promise.all([startMatch(a), startMatch(b)]);
    // Halfway through, A's viewers leave; B must not notice.
    await until(async () => (await prisma.matchState.findUniqueOrThrow({ where: { matchId: a } })).lastSeq >= 6);
    onA.forEach((c) => c.close());
    await until(async () => (await finished(a)) && (await finished(b)), 30_000);
    const totalB = await prisma.ball.count({ where: { matchId: b } });
    await until(() => onB.every((c) => c.balls().at(-1)?.seq === totalB));
    for (const c of onA) for (const g of c.got) expect(g.e.matchId).toBe(a);
    for (const c of onB) {
      for (const g of c.got) expect(g.e.matchId).toBe(b);
      expect(seqs(c)).toEqual(range(totalB));
    }
    const countsB = onB.flatMap((c) => c.got.filter((g) => g.e.type === 'viewers').map((g) => (g.e as { count: number }).count));
    expect(countsB.length).toBeGreaterThan(0);
    expect(countsB.every((n) => n <= 2)).toBe(true);
    onB.forEach((c) => c.close());
    await until(() => hub.viewers(a) === 0 && hub.viewers(b) === 0);
  }, 60_000);
  it('a subscriber whose send throws does not stop delivery to others, in its match or another', async () => {
    const local = new SubscriptionHub(async () => []);
    const got: string[] = [];
    local.subscribe('A', 0, () => { throw new Error('socket exploded'); });
    local.subscribe('A', 0, (e) => got.push(`A:${(e as BallEvent).seq}`));
    local.subscribe('B', 0, (e) => got.push(`B:${(e as BallEvent).seq}`));
    await new Promise((r) => setTimeout(r, 20));
    local.dispatch({ type: 'ball', matchId: 'A', seq: 1 } as BallEvent);
    local.dispatch({ type: 'ball', matchId: 'B', seq: 1 } as BallEvent);
    await until(() => got.length === 2);
    expect(got.sort()).toEqual(['A:1', 'B:1']);
  });
});

describe('lifecycle, failures and security', () => {
  it('300 rapid connects and disconnects leave no subscriptions, viewers or open sockets behind', async () => {
    const id = await newMatch({ live: true });
    const listeners = (eventBus as unknown as { emitter: { listenerCount(n: string): number } }).emitter.listenerCount('event');
    const connections = () => new Promise<number>((r) => app.http.getConnections((_e, n) => r(n)));
    const baseline = await connections();
    for (let round = 0; round < 10; round++) {
      const batch = await Promise.all(range(30).map((i) => (i % 2 ? native(id) : socketIo(id, 0, undefined, `churn-${round}-${i}`))));
      batch.forEach((c) => c.close());
    }
    await until(() => hub.viewers(id) === 0 && !hub.activeMatches().includes(id));
    await until(async () => (await connections()) <= baseline, 5000);
    expect((eventBus as unknown as { emitter: { listenerCount(n: string): number } }).emitter.listenerCount('event')).toBe(listeners);
    await until(() => presence.count(id) === 0, 8000);
  }, 60_000);
  it('a client terminated mid-match is cleaned up while the match goes on', async () => {
    const id = await newMatch({ overs: 2, intervalMs: 30 });
    const [quitter, stayer] = await Promise.all([native(id), socketIo(id, 0, undefined, 'stayer-1')]);
    await startMatch(id);
    await until(() => quitter.balls().length >= 3);
    quitter.ws!.terminate();
    await until(() => hub.viewers(id) === 1);
    await until(() => finished(id), 30_000);
    const total = await prisma.ball.count({ where: { matchId: id } });
    await until(() => stayer.balls().at(-1)?.seq === total);
    expect(seqs(stayer)).toEqual(range(total));
    stayer.close();
  }, 60_000);
  it('Socket.IO: invalid, expired and forged tokens are refused; guests may watch; client events cannot run admin actions', async () => {
    const id = await newMatch({ live: true });
    const fan = await app.fan('Socket Fan');
    const err = (auth: Record<string, string>) => new Promise<string>((resolve) => {
      const s = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false, auth });
      s.on('connect', () => { resolve('connected'); s.disconnect(); });
      s.on('connect_error', (e) => resolve(e.message));
    });
    expect(await err({ token: 'not.a.jwt' })).toBe('INVALID_TOKEN');
    expect(await err({ token: jwt.sign({ v: 0, role: 'FAN', exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET!, { algorithm: 'HS256', issuer: 'krikbuzz-live', subject: fan.id }) })).toBe('INVALID_TOKEN');
    expect(await err({ token: jwt.sign({ v: 0, role: 'ADMIN' }, 'a-different-secret-a-different-secret', { algorithm: 'HS256', issuer: 'krikbuzz-live', subject: fan.id, expiresIn: '1h' }) })).toBe('INVALID_TOKEN');
    expect(await err({})).toBe('connected');
    // A fan token carrying a forged ADMIN role (signed with the real secret) still connects as a fan, and nothing a
    // socket sends can start, stop or edit a match.
    const lying = jwt.sign({ v: 0, role: 'ADMIN' }, process.env.JWT_SECRET!, { algorithm: 'HS256', issuer: 'krikbuzz-live', subject: fan.id, expiresIn: '1h' });
    const c = await socketIo(id, 0, lying);
    for (const name of ['simulate', 'match:simulate', 'match:start', 'match:stop', 'admin', 'match:update']) c.socket!.emit(name, { matchId: id, action: 'stop' });
    await new Promise((r) => setTimeout(r, 300));
    const m = await prisma.match.findUniqueOrThrow({ where: { id } });
    expect([m.status, (await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } })).lastSeq]).toEqual(['LIVE', 0]);
    expect(c.socket!.connected).toBe(true);
    c.close();
  });
  it.skipIf(!redis)('if Redis refuses a publish, local viewers still get the ball once', async () => {
    const id = await newMatch({ live: true });
    const c = await native(id, 0);
    const spy = vi.spyOn(redis!, 'publish').mockRejectedValueOnce(new Error('redis down'));
    await playLive(id, [runs(4)]);
    await until(() => c.balls().length === 1);
    await new Promise((r) => setTimeout(r, 300));
    expect(seqs(c)).toEqual([1]);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    c.close();
  });
  it('no unhandled rejections or exceptions happened during any of this', () => {
    expect(failures).toEqual([]);
  });
  // Last: closing the server also closes the shared event bus for this file.
  it('server shutdown closes every client cleanly', async () => {
    const id = await newMatch({ live: true });
    const clients = await Promise.all([native(id), native(id), socketIo(id, 0, undefined, 'shutdown-1')]);
    const codes: number[] = [];
    clients[0].ws!.on('close', (code) => codes.push(code));
    await stopMatch(id).catch(() => undefined);
    await app.close();
    await until(() => clients.every((c) => c.closes >= 1));
    expect(codes).toEqual([1001]);
    expect(failures).toEqual([]);
  });
});
