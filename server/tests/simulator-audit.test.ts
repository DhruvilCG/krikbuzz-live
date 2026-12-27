/**
 * Audit 14: the admin controls and the match simulator. Generated matches use fixed seeds, chosen
 * so that together they contain every kind of delivery and dismissal, an all-out innings, a target
 * defended, a target chased and a tie. Each is checked against a scorecard rebuilt here, from the
 * stored rows and the Laws, independently of the scoring engine.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { io, type Socket } from 'socket.io-client';
import type { Ball, Player } from '@prisma/client';
import type { MatchEvent } from '@krikbuzz/shared';
import { createMatch } from '../src/services/match/matchService';
import { eventBus, hub } from '../src/services/realtime';
import { loadLiveMatch, playDelivery } from '../src/services/simulator/deliveryService';
import * as sim from '../src/services/simulator/simulatorService';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch as createTestMatch, play, runs, until } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
let admin: string;
beforeAll(async () => {
  app = await boot();
  admin = await app.admin();
  // Test-only triggers: slow down or fail the saving of a ball, for registered matches only.
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "_TestA14" (match_id text NOT NULL, mode text NOT NULL, PRIMARY KEY (match_id, mode))`);
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION _test_a14_ball() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF EXISTS (SELECT 1 FROM "_TestA14" WHERE match_id = NEW."matchId" AND mode = 'slow') THEN PERFORM pg_sleep(0.8); END IF;
    IF EXISTS (SELECT 1 FROM "_TestA14" WHERE match_id = NEW."matchId" AND mode = 'fail') THEN RAISE EXCEPTION 'injected failure saving a ball'; END IF;
    RETURN NEW; END $$`);
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS _fail_a14_ball ON "Ball"`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER _fail_a14_ball BEFORE INSERT ON "Ball" FOR EACH ROW EXECUTE FUNCTION _test_a14_ball()`);
});
afterAll(async () => {
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS _fail_a14_ball ON "Ball"`);
  await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS _test_a14_ball()`);
  await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "_TestA14"`);
  await app.close();
});
const mode = (matchId: string, m: 'slow' | 'fail') => prisma.$executeRaw`INSERT INTO "_TestA14" (match_id, mode) VALUES (${matchId}, ${m})`;
const clearModes = (matchId: string) => prisma.$executeRaw`DELETE FROM "_TestA14" WHERE match_id = ${matchId}`;
const simulate = (id: string, action: string, token: string | undefined = admin) => app.call('POST', `/api/matches/${id}/simulate`, { token, body: { action } });
const status = async (id: string) => (await prisma.match.findUniqueOrThrow({ where: { id } })).status;
const seqs = async (id: string) => (await prisma.ball.findMany({ where: { matchId: id }, orderBy: { seq: 'asc' }, select: { seq: true } })).map((b) => b.seq);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stopped = new Set<string>();
/**
 * Every match this file creates is ended after its test (abandoned if it is still upcoming or live), so none is
 * left upcoming or running to crowd other files: the public list, for one, shows only the 20 next fixtures.
 */
const newMatch = async (o?: Parameters<typeof createTestMatch>[0]) => { const id = await createTestMatch(o); stopped.add(id); return id; };
afterEach(async () => { for (const id of stopped) await sim.stopMatch(id).catch(() => undefined); stopped.clear(); });

// ───────────────────────── admin access ─────────────────────────
describe('admin access is checked on the server, on every request', () => {
  const someMatch = () => newMatch();
  it('an admin demoted during the session is refused at once: create, edit, simulate and the AI meter; nothing changes', async () => {
    const email = `demoted-${Date.now()}@example.com`;
    await app.call('POST', '/api/auth/signup', { body: { email, password: 'password123', name: 'Soon Demoted' } });
    await prisma.user.update({ where: { email }, data: { role: 'ADMIN' } });
    const token = (await app.call('POST', '/api/auth/login', { body: { email, password: 'password123' } })).body.token as string;
    const id = await someMatch();
    expect((await app.call('GET', '/api/admin/ai', { token })).status).toBe(200);
    await prisma.user.update({ where: { email }, data: { role: 'FAN' } });
    const before = await prisma.match.findUniqueOrThrow({ where: { id } });
    const [a, b] = await prisma.team.findMany({ take: 2 });
    for (const r of [
      await simulate(id, 'start', token),
      await app.call('PATCH', `/api/matches/${id}`, { token, body: { venue: 'Demoted Ground' } }),
      await app.call('POST', '/api/matches', { token, body: { homeTeamId: a.id, awayTeamId: b.id, venue: 'Demoted Ground' } }),
      await app.call('GET', '/api/admin/ai', { token }),
    ]) expect(r.status).toBe(403);
    expect(await prisma.match.findUniqueOrThrow({ where: { id } })).toEqual(before);
    expect(await prisma.match.count({ where: { venue: 'Demoted Ground' } })).toBe(0);
  });
  it('a session ended by "sign out everywhere", and a deleted account, get 401', async () => {
    const id = await someMatch();
    const email = `revoked-${Date.now()}@example.com`;
    await app.call('POST', '/api/auth/signup', { body: { email, password: 'password123', name: 'Revoked Admin' } });
    await prisma.user.update({ where: { email }, data: { role: 'ADMIN' } });
    const old = (await app.call('POST', '/api/auth/login', { body: { email, password: 'password123' } })).body.token as string;
    const fresh = (await app.call('POST', '/api/auth/sign-out-everywhere', { token: old, body: {} })).body.token as string;
    expect((await simulate(id, 'start', old)).status).toBe(401);
    expect(await status(id)).toBe('UPCOMING');
    await prisma.user.delete({ where: { email } });
    expect((await simulate(id, 'start', fresh)).status).toBe(401);
    expect(await status(id)).toBe('UPCOMING');
  });
});

// ───────────────────────── admin match actions ─────────────────────────
describe('every action in every state', () => {
  /** A match in the given state, through the real lifecycle. */
  const inState = async (s: string) => {
    const id = await newMatch({ overs: 1, intervalMs: 60_000 });
    if (s === 'UPCOMING') return id;
    if (s === 'COMPLETED') { await prisma.match.update({ where: { id }, data: { status: 'LIVE' } }); await play(id, [...Array(6).fill(runs(1)), runs(6), runs(1)]); return id; }
    await sim.startMatch(id); stopped.add(id);
    if (s === 'PAUSED') await sim.pauseMatch(id);
    if (s === 'ABANDONED') await sim.stopMatch(id);
    return id;
  };
  // [state, action] → [HTTP status, status afterwards or error code]
  const TABLE: [string, string, number, string][] = [
    ['UPCOMING', 'start', 200, 'LIVE'], ['UPCOMING', 'pause', 409, 'NOT_LIVE'], ['UPCOMING', 'stop', 200, 'ABANDONED'], ['UPCOMING', 'restart', 409, 'NOT_STARTED'],
    ['LIVE', 'start', 200, 'LIVE'], ['LIVE', 'resume', 200, 'LIVE'], ['LIVE', 'pause', 200, 'PAUSED'], ['LIVE', 'stop', 200, 'ABANDONED'], ['LIVE', 'restart', 409, 'MATCH_IN_PROGRESS'],
    ['PAUSED', 'resume', 200, 'LIVE'], ['PAUSED', 'start', 200, 'LIVE'], ['PAUSED', 'pause', 200, 'PAUSED'], ['PAUSED', 'stop', 200, 'ABANDONED'], ['PAUSED', 'restart', 409, 'MATCH_IN_PROGRESS'],
    ['COMPLETED', 'start', 409, 'MATCH_FINISHED'], ['COMPLETED', 'resume', 409, 'MATCH_FINISHED'], ['COMPLETED', 'pause', 409, 'NOT_LIVE'], ['COMPLETED', 'stop', 409, 'MATCH_FINISHED'],
    ['ABANDONED', 'start', 409, 'MATCH_FINISHED'], ['ABANDONED', 'pause', 409, 'NOT_LIVE'], ['ABANDONED', 'stop', 409, 'MATCH_FINISHED'],
  ];
  it.each(TABLE)('%s + %s → %i %s', async (state, action, code, outcome) => {
    const id = await inState(state);
    const before = await prisma.match.findUniqueOrThrow({ where: { id } });
    const r = await simulate(id, action);
    expect(r.status).toBe(code);
    if (code === 200) expect([r.body.simulation.status, await status(id)]).toEqual([outcome, outcome]);
    else {
      expect(r.body.error.code).toBe(outcome);
      const after = await prisma.match.findUniqueOrThrow({ where: { id } });
      expect([after.status, after.result, after.completedAt]).toEqual([before.status, before.result, before.completedAt]);
    }
  });
  it.each(['COMPLETED', 'ABANDONED'])('%s + restart: a rematch with the same settings, live; the original and its balls untouched', async (state) => {
    const id = await inState(state);
    const ballsBefore = await seqs(id);
    const r = await simulate(id, 'restart');
    expect(r.status).toBe(200);
    const next = r.body.simulation.matchId as string;
    stopped.add(next);
    expect(next).not.toBe(id);
    const [a, b] = await Promise.all([prisma.match.findUniqueOrThrow({ where: { id } }), prisma.match.findUniqueOrThrow({ where: { id: next } })]);
    expect([b.status, b.homeTeamId, b.awayTeamId, b.oversLimit, b.intervalMs, b.preset, b.venue]).toEqual(['LIVE', a.homeTeamId, a.awayTeamId, a.oversLimit, a.intervalMs, a.preset, a.venue]);
    expect([a.status, await seqs(id)]).toEqual([state, ballsBefore]);
  });
  it('an unknown match: 404 for every action; an unknown action: 400', async () => {
    for (const action of ['start', 'pause', 'resume', 'stop', 'restart']) expect((await simulate('no-such-match', action)).status).toBe(404);
    expect((await simulate(await newMatch(), 'explode')).status).toBe(400);
  });
});

// ───────────────────────── races between controls and the simulator ─────────────────────────
describe('controls racing the simulator', () => {
  it('stop while a ball is being saved: the ball finishes first, then the stop; viewers never get a ball after "abandoned"', async () => {
    const id = await newMatch({ overs: 2, live: true });
    await play(id, [runs(1), runs(2)]);
    const live = await loadLiveMatch(id);
    const order: string[] = [];
    const off = eventBus.on((e) => { if (e.matchId !== id) return; if (e.type === 'ball') order.push(`ball ${e.seq}`); if (e.type === 'status') order.push(e.status); });
    await mode(id, 'slow');
    // Published once saved, exactly as the simulator loop does.
    const ball = playDelivery(live, null, runs(4)).then((r) => { if ('event' in r) eventBus.publish(r.event); return r; });
    await sleep(200);
    await Promise.all([ball, sim.stopMatch(id)]);
    await clearModes(id);
    off();
    expect([await status(id), await seqs(id)]).toEqual(['ABANDONED', [1, 2, 3]]);
    expect(order).toEqual(['ball 3', 'ABANDONED']);
  });
  it.each(['stop', 'pause'] as const)('%s while the winning ball is being saved: refused, because the match has just finished; result kept', async (action) => {
    const id = await newMatch({ overs: 1, live: true });
    await play(id, [...Array(6).fill(runs(1)), runs(6)]);
    const live = await loadLiveMatch(id);
    await mode(id, 'slow');
    const ball = playDelivery(live, null, runs(1));
    await sleep(200);
    const ctl = (action === 'stop' ? sim.stopMatch(id) : sim.pauseMatch(id)).then(() => 'done', (e: { code: string }) => e.code);
    const [b, c] = await Promise.all([ball, ctl]);
    await clearModes(id);
    expect('event' in b && b.event.state.matchComplete).toBe(true);
    expect(c).toBe(action === 'stop' ? 'MATCH_FINISHED' : 'NOT_LIVE');
    const m = await prisma.match.findUniqueOrThrow({ where: { id } });
    expect([m.status, m.result]).toEqual(['COMPLETED', b && 'event' in b ? b.event.state.result : null]);
  });
  it('stop first, ball second: the ball is refused and nothing is stored', async () => {
    const id = await newMatch({ overs: 2, live: true });
    await play(id, [runs(1)]);
    const live = await loadLiveMatch(id);
    await sim.stopMatch(id);
    expect(await playDelivery(live, null, runs(4))).toEqual({ stopped: 'NOT_LIVE' });
    expect(await seqs(id)).toEqual([1]);
  });
  it('five simultaneous rematch requests create one rematch, and all five get it; a later request gets it too', async () => {
    const id = await newMatch({ overs: 1, live: true });
    await play(id, [...Array(6).fill(runs(1)), runs(6), runs(1)]);
    const results = await Promise.all(Array.from({ length: 5 }, () => simulate(id, 'restart')));
    expect(results.map((r) => r.status)).toEqual(Array(5).fill(200));
    const ids = new Set(results.map((r) => r.body.simulation.matchId as string));
    expect(ids.size).toBe(1);
    const [rematch] = ids;
    stopped.add(rematch);
    // Counted by the link, not over the whole table: other test files create matches at the same time.
    const rematches = () => prisma.match.findMany({ where: { rematchOfId: id }, select: { id: true } });
    expect(await rematches()).toEqual([{ id: rematch }]);
    expect([await status(rematch), (await prisma.match.findUniqueOrThrow({ where: { id: rematch } })).rematchOfId]).toEqual(['LIVE', id]);
    const later = await simulate(id, 'restart');
    expect([later.status, later.body.simulation.matchId]).toEqual([200, rematch]);
    expect(await rematches()).toEqual([{ id: rematch }]);
  });
  it('a rematch can itself be replayed once it has finished: a chain, one link each', async () => {
    const id = await newMatch({ overs: 1, live: true });
    await play(id, [...Array(6).fill(runs(1)), runs(6), runs(1)]);
    const first = (await simulate(id, 'restart')).body.simulation.matchId as string;
    await sim.stopMatch(first);
    const second = (await simulate(first, 'restart')).body.simulation.matchId as string;
    stopped.add(second);
    expect(new Set([id, first, second]).size).toBe(3);
    expect((await prisma.match.findUniqueOrThrow({ where: { id: second } })).rematchOfId).toBe(first);
  });
  it('ten simultaneous starts: one loop, no duplicate or missing ball, through to the result', async () => {
    const id = await newMatch({ overs: 1, intervalMs: 30 });
    const r = await Promise.all(Array.from({ length: 10 }, () => simulate(id, 'start')));
    expect(r.map((x) => x.status)).toEqual(Array(10).fill(200));
    await until(async () => (await status(id)) === 'COMPLETED', 20_000);
    const s = await seqs(id);
    expect(s).toEqual(Array.from({ length: s.length }, (_, i) => i + 1));
    await until(() => !sim.isRunning(id), 10_000); // the loop ends with the match
  });
  it('a storm of start, pause, resume and stop: it ends abandoned, with no loop left and nothing bowled after the stop', async () => {
    const id = await newMatch({ overs: 5, intervalMs: 20 });
    await simulate(id, 'start');
    const actions = ['pause', 'resume', 'start', 'pause', 'resume', 'pause', 'start', 'resume', 'pause', 'resume'];
    await Promise.all(actions.map((a, i) => sleep(i * 15).then(() => simulate(id, a))));
    await simulate(id, 'stop');
    const m = await prisma.match.findUniqueOrThrow({ where: { id } });
    const n = (await seqs(id)).length;
    expect(m.status).toBe('ABANDONED');
    expect(sim.isRunning(id)).toBe(false);
    await sleep(300);
    const s = await seqs(id);
    expect(s).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    const last = await prisma.ball.findFirst({ where: { matchId: id }, orderBy: { seq: 'desc' } });
    if (last) expect(last.createdAt.getTime()).toBeLessThanOrEqual(m.completedAt!.getTime());
  });
});

// ───────────────────────── the simulator loop ─────────────────────────
describe('simulator controls (the real loop)', () => {
  it('pause stops the balls; resume carries on from the next sequence number; a pace change applies to the next ball', async () => {
    const id = await newMatch({ overs: 5, intervalMs: 40 });
    stopped.add(id);
    const gaps: number[] = [];
    const off = eventBus.on((e) => { if (e.type === 'ball' && e.matchId === id) gaps.push(e.nextInMs ?? -1); });
    await simulate(id, 'start');
    await until(async () => (await seqs(id)).length >= 4);
    await simulate(id, 'pause');
    expect(sim.isRunning(id)).toBe(false);
    const atPause = await seqs(id);
    await sleep(400);
    expect(await seqs(id)).toEqual(atPause);
    expect((await app.call('PATCH', `/api/matches/${id}`, { token: admin, body: { intervalMs: 1000 } })).status).toBe(200);
    await simulate(id, 'resume');
    await until(async () => (await seqs(id)).length > atPause.length);
    off();
    const all = await seqs(id);
    expect(all).toEqual(Array.from({ length: all.length }, (_, i) => i + 1));
    expect(gaps.slice(0, atPause.length).every((g) => g === 40)).toBe(true);
    expect(gaps[atPause.length]).toBe(1000);
  });
  it('a crashed server\'s match: while its lease is valid nobody else bowls; once it lapses this server takes over with no duplicate', async () => {
    const id = await newMatch({ overs: 5, intervalMs: 30, live: true });
    stopped.add(id);
    await play(id, [runs(1), runs(0), runs(2)]);
    await prisma.matchState.update({ where: { matchId: id }, data: { runnerId: 'crashed-server', leaseUntil: new Date(Date.now() + 60_000) } });
    await sim.startMatch(id); // already live: tries to run it
    await sleep(500);
    expect([await seqs(id), sim.isRunning(id)]).toEqual([[1, 2, 3], false]);
    await prisma.matchState.update({ where: { matchId: id }, data: { leaseUntil: new Date(Date.now() - 1000) } });
    await sim.startMatch(id);
    await until(async () => (await seqs(id)).length >= 6);
    const s = await seqs(id);
    expect(s).toEqual(Array.from({ length: s.length }, (_, i) => i + 1));
    // The replayed state is the stored one: the first new ball follows ball 3 exactly.
    const [three, four] = await prisma.ball.findMany({ where: { matchId: id, seq: { in: [3, 4] } }, orderBy: { seq: 'asc' } });
    expect((four.stateAfter as { runs: number }).runs - four.totalRuns).toBe((three.stateAfter as { runs: number }).runs);
  });
  it('a stale or foreign writer cannot add a ball: STALE and LEASE_LOST, nothing stored', async () => {
    const id = await newMatch({ overs: 2, live: true });
    const old = await loadLiveMatch(id);
    await play(id, [runs(1)]);
    expect(await playDelivery(old, null, runs(4))).toEqual({ stopped: 'STALE' });
    await prisma.matchState.update({ where: { matchId: id }, data: { runnerId: 'another-server', leaseUntil: new Date(Date.now() + 60_000) } });
    expect(await playDelivery(await loadLiveMatch(id), null, runs(4))).toEqual({ stopped: 'LEASE_LOST' });
    expect(await seqs(id)).toEqual([1]);
  });
  it('a database failure while saving: nothing is published, the loop retries, and play resumes with the next number once it recovers', async () => {
    const id = await newMatch({ overs: 5, intervalMs: 30 });
    stopped.add(id);
    const published: number[] = [];
    const off = eventBus.on((e) => { if (e.type === 'ball' && e.matchId === id) published.push(e.seq); });
    await simulate(id, 'start');
    await until(async () => (await seqs(id)).length >= 3);
    await mode(id, 'fail');
    const atFailure = (await seqs(id)).length;
    await sleep(1200);
    expect((await seqs(id)).length).toBeLessThanOrEqual(atFailure + 1); // at most the ball already in flight
    const stuck = (await seqs(id)).length;
    expect(published).toEqual(Array.from({ length: stuck }, (_, i) => i + 1));
    expect(await status(id)).toBe('LIVE');
    await clearModes(id);
    await until(async () => (await seqs(id)).length >= stuck + 3, 15_000);
    off();
    const s = await seqs(id);
    expect(s).toEqual(Array.from({ length: s.length }, (_, i) => i + 1));
    expect(published.slice(0, s.length)).toEqual(s.slice(0, published.length));
  }, 30_000);
  it('every published ball is already in the database when it is published', async () => {
    const id = await newMatch({ overs: 1, intervalMs: 20 });
    const checks: Promise<boolean>[] = [];
    const off = eventBus.on((e) => { if (e.type === 'ball' && e.matchId === id) checks.push(prisma.ball.count({ where: { matchId: id, seq: e.seq } }).then((n) => n === 1)); });
    await simulate(id, 'start');
    await until(async () => (await status(id)) === 'COMPLETED', 20_000);
    off();
    expect(checks.length).toBe((await seqs(id)).length);
    expect(await Promise.all(checks)).toEqual(checks.map(() => true));
  });
});

// ───────────────────────── generated matches, rebuilt independently ─────────────────────────
type Row = Ball & { striker: Player; nonStriker: Player; bowler: Player; dismissed: Player | null };
/** The scorecard of one innings from its stored balls, by the Laws, without the engine. */
function rebuild(balls: Row[]) {
  const bat = new Map<string, { runs: number; balls: number; fours: number; sixes: number }>();
  const bowl = new Map<string, { runs: number; wickets: number; legal: number }>();
  const extras = { wides: 0, noBalls: 0, byes: 0, legByes: 0 };
  for (const b of balls) {
    const p = bat.get(b.strikerId) ?? { runs: 0, balls: 0, fours: 0, sixes: 0 };
    p.runs += b.batterRuns;
    if (b.extraType !== 'WIDE') p.balls += 1;
    if (b.batterRuns === 4 && b.runsRun === 0) p.fours += 1;
    if (b.batterRuns === 6) p.sixes += 1;
    bat.set(b.strikerId, p);
    const w = bowl.get(b.bowlerId) ?? { runs: 0, wickets: 0, legal: 0 };
    w.runs += b.totalRuns - (b.extraType === 'BYE' || b.extraType === 'LEG_BYE' ? b.extras : 0);
    if (b.isWicket && b.wicketType !== 'RUN_OUT') w.wickets += 1;
    if (b.isLegal) w.legal += 1;
    bowl.set(b.bowlerId, w);
    if (b.extraType === 'WIDE') extras.wides += b.extras;
    if (b.extraType === 'NO_BALL') extras.noBalls += b.extras;
    if (b.extraType === 'BYE') extras.byes += b.extras;
    if (b.extraType === 'LEG_BYE') extras.legByes += b.extras;
  }
  return { runs: balls.reduce((t, b) => t + b.totalRuns, 0), wickets: balls.filter((b) => b.isWicket).length, legal: balls.filter((b) => b.isLegal).length, bat, bowl, extras };
}
const overs = (legal: number) => `${Math.floor(legal / 6)}.${legal % 6}`;

describe.each([
  { seed: 3, preset: 'BALANCED', oversLimit: 5 },
  { seed: 35, preset: 'BALANCED', oversLimit: 5 },
  { seed: 2, preset: 'BOWLING', oversLimit: 10 },
  { seed: 10, preset: 'BALANCED', oversLimit: 5 },
] as const)('generated match: seed $seed, $preset, $oversLimit overs', ({ seed, preset, oversLimit }) => {
  let id: string;
  let rows: Row[];
  let teamOf: Map<string, string>;
  beforeAll(async () => {
    const [a, b] = await prisma.team.findMany({ orderBy: { short: 'asc' }, take: 2 });
    id = (await createMatch({ homeTeamId: a.id, awayTeamId: b.id, oversLimit, intervalMs: 50, preset, seed })).id;
    await prisma.match.update({ where: { id }, data: { status: 'LIVE', startedAt: new Date() } });
    let live = await loadLiveMatch(id);
    for (let i = 0; i < 1000 && !live.state.matchComplete; i++) {
      const r = await playDelivery(live, null); // the simulator's own generator, no forced outcomes
      if ('stopped' in r) throw new Error(r.stopped);
      live = r.match;
    }
    rows = await prisma.ball.findMany({ where: { matchId: id }, orderBy: { seq: 'asc' }, include: { striker: true, nonStriker: true, bowler: true, dismissed: true } });
    teamOf = new Map((await prisma.player.findMany({ where: { teamId: { in: [a.id, b.id] } } })).map((p) => [p.id, p.teamId]));
  }, 120_000);
  const inn = (n: number) => rows.filter((r) => r.innings === n);

  it('sequence numbers run 1, 2, 3… with no gap, and the match completed', async () => {
    expect(rows.map((r) => r.seq)).toEqual(rows.map((_, i) => i + 1));
    expect(await status(id)).toBe('COMPLETED');
  });
  it('every delivery is a possible one', () => {
    for (const r of rows) {
      const where = `ball ${r.seq}`;
      expect(r.totalRuns, where).toBe(r.batterRuns + r.extras);
      expect(r.isLegal, where).toBe(r.extraType !== 'WIDE' && r.extraType !== 'NO_BALL');
      if (r.extraType === 'WIDE' || r.extraType === 'BYE' || r.extraType === 'LEG_BYE') expect(r.batterRuns, where).toBe(0);
      if (r.extraType) expect(r.extras, where).toBeGreaterThan(0); else expect(r.extras, where).toBe(0);
      expect(r.isWicket, where).toBe(r.wicketType !== null);
      if (r.isWicket) expect([r.strikerId, r.nonStrikerId], where).toContain(r.dismissedId);
      if (r.wicketType && r.wicketType !== 'RUN_OUT') expect(r.dismissedId, where).toBe(r.strikerId);
      if (r.isFreeHit) expect([null, 'RUN_OUT'], where).toContain(r.wicketType);
      if (r.extraType === 'NO_BALL') expect(['BOWLED', 'CAUGHT', 'LBW', 'STUMPED'], where).not.toContain(r.wicketType);
      expect(r.strikerId, where).not.toBe(r.nonStrikerId);
      expect(teamOf.get(r.strikerId), where).toBe(teamOf.get(r.nonStrikerId));
      expect(teamOf.get(r.bowlerId), where).not.toBe(teamOf.get(r.strikerId));
    }
  });
  it('free hits follow no-balls, and last until a legal ball', () => {
    for (const n of [1, 2]) {
      const balls = inn(n);
      let pending = false;
      for (const b of balls) {
        expect(b.isFreeHit, `innings ${n} ball ${b.seq}`).toBe(pending);
        if (b.extraType === 'NO_BALL') pending = true; else if (b.isLegal) pending = false;
      }
    }
  });
  it('strike rotates on odd runs and at the end of each over; a dismissed batter never bats again', () => {
    for (const n of [1, 2]) {
      const balls = inn(n);
      const out = new Set<string>();
      let legal = 0;
      for (const [i, b] of balls.entries()) {
        expect(out.has(b.strikerId) || out.has(b.nonStrikerId), `ball ${b.seq}`).toBe(false);
        if (b.isLegal) legal++;
        if (b.dismissedId) out.add(b.dismissedId);
        const next = balls[i + 1];
        if (!next || b.isWicket) continue;
        const swap = (b.runsRun % 2 === 1) !== (b.isLegal && legal % 6 === 0);
        expect(next.strikerId, `strike after ball ${b.seq}`).toBe(swap ? b.nonStrikerId : b.strikerId);
      }
    }
  });
  it('overs: six legal balls each, never beyond the limit; no bowler bowls two in a row or more than his share', () => {
    for (const n of [1, 2]) {
      const balls = inn(n);
      expect(balls.filter((b) => b.isLegal).length).toBeLessThanOrEqual(oversLimit * 6);
      const byOver = new Map<number, Row[]>();
      for (const b of balls) byOver.set(b.over, [...(byOver.get(b.over) ?? []), b]);
      const order = [...byOver.keys()].sort((a, b) => a - b);
      expect(order).toEqual(order.map((_, i) => i + 1));
      for (const [i, o] of order.entries()) {
        const ballsIn = byOver.get(o)!;
        expect(new Set(ballsIn.map((b) => b.bowlerId)).size, `over ${o}`).toBe(1);
        if (i < order.length - 1) expect(ballsIn.filter((b) => b.isLegal).length, `over ${o}`).toBe(6);
        if (i > 0) expect(ballsIn[0].bowlerId, `over ${o}`).not.toBe(byOver.get(order[i - 1])![0].bowlerId);
      }
      const spells = new Map<string, number>();
      for (const o of order) spells.set(byOver.get(o)![0].bowlerId, (spells.get(byOver.get(o)![0].bowlerId) ?? 0) + 1);
      for (const [, count] of spells) expect(count).toBeLessThanOrEqual(Math.ceil(oversLimit / 5));
    }
  });
  it('each innings ends for a reason the Laws allow, and the result follows from the totals', async () => {
    const [one, two] = [rebuild(inn(1)), rebuild(inn(2))];
    expect(one.legal === oversLimit * 6 || one.wickets === 10).toBe(true);
    const target = one.runs + 1;
    const chased = two.runs >= target;
    expect(chased || two.legal === oversLimit * 6 || two.wickets === 10).toBe(true);
    if (chased) expect(two.runs - inn(2).at(-1)!.totalRuns).toBeLessThan(target); // stopped the moment it was reached
    const m = await prisma.match.findUniqueOrThrow({ where: { id }, include: { homeTeam: true, awayTeam: true } });
    const name = (playerId: string) => (teamOf.get(playerId) === m.homeTeamId ? m.homeTeam.name : m.awayTeam.name);
    const expected = chased ? `${name(inn(2)[0].strikerId)} won by ${10 - two.wickets} wicket${10 - two.wickets === 1 ? '' : 's'}`
      : two.runs === one.runs ? 'Match tied' : `${name(inn(1)[0].strikerId)} won by ${one.runs - two.runs} run${one.runs - two.runs === 1 ? '' : 's'}`;
    expect(m.result).toBe(expected);
  });
  it('the stored totals, live state and scorecard equal the rebuilt scorecard, player by player', async () => {
    const card = (await app.call('GET', `/api/matches/${id}/scorecard`)).body.scorecard;
    const stored = await prisma.matchInnings.findMany({ where: { matchId: id }, orderBy: { number: 'asc' } });
    for (const n of [1, 2]) {
      const mine = rebuild(inn(n));
      const c = card.innings.find((x: { innings: number }) => x.innings === n);
      expect([stored[n - 1].runs, stored[n - 1].wickets, stored[n - 1].legalBalls]).toEqual([mine.runs, mine.wickets, mine.legal]);
      expect([c.runs, c.wickets, c.legalBalls, c.overs.replace(/^(\d+)$/, '$1.0')]).toEqual([mine.runs, mine.wickets, mine.legal, overs(mine.legal)]);
      expect({ wides: c.extras.wides, noBalls: c.extras.noBalls, byes: c.extras.byes, legByes: c.extras.legByes }).toEqual(mine.extras);
      for (const [pid, p] of mine.bat) expect(c.batting.find((x: { id: string }) => x.id === pid), `batter ${pid}`).toMatchObject(p);
      for (const [pid, w] of mine.bowl) {
        const row = c.bowling.find((x: { id: string }) => x.id === pid);
        expect([row.runs, row.wickets, row.overs.replace(/^(\d+)$/, '$1.0')], `bowler ${pid}`).toEqual([w.runs, w.wickets, overs(w.legal)]);
      }
    }
    const state = await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } });
    expect(state.live).toEqual(rows.at(-1)!.stateAfter);
    expect(state.lastSeq).toBe(rows.length);
  });
  it('replaying the stored deliveries reproduces the final state exactly', async () => {
    const replayed = await loadLiveMatch(id);
    expect([replayed.lastSeq, replayed.state.runs, replayed.state.wickets, replayed.state.result]).toEqual([rows.length, rebuild(inn(2)).runs, rebuild(inn(2)).wickets, (await prisma.match.findUniqueOrThrow({ where: { id } })).result]);
  });
});

describe('the fixed seeds cover what they are meant to', () => {
  it('every delivery and dismissal kind, free hits, all out, a target defended, a target chased and a tie', async () => {
    const ids = (await prisma.match.findMany({ where: { seed: { in: [3, 35, 2, 10] }, status: 'COMPLETED', oversLimit: { in: [5, 10] } }, select: { id: true, result: true, seed: true, preset: true, oversLimit: true } }))
      .filter((m) => [[3, 'BALANCED', 5], [35, 'BALANCED', 5], [2, 'BOWLING', 10], [10, 'BALANCED', 5]].some(([s, p, o]) => m.seed === s && m.preset === p && m.oversLimit === o));
    const balls = await prisma.ball.findMany({ where: { matchId: { in: ids.map((m) => m.id) } } });
    const kinds = new Set(balls.map((b) => b.wicketType ?? b.extraType ?? `${b.batterRuns}`));
    for (const k of ['0', '1', '2', '3', '4', '6', 'WIDE', 'NO_BALL', 'BYE', 'LEG_BYE', 'BOWLED', 'CAUGHT', 'LBW', 'RUN_OUT', 'STUMPED']) expect(kinds, k).toContain(k);
    expect(balls.some((b) => b.isFreeHit)).toBe(true);
    const innings = await prisma.matchInnings.findMany({ where: { matchId: { in: ids.map((m) => m.id) } } });
    expect(innings.some((i) => i.wickets === 10)).toBe(true);
    const results = ids.map((m) => m.result ?? '');
    expect(results.some((r) => / won by \d+ runs?$/.test(r))).toBe(true);
    expect(results.some((r) => / won by \d+ wickets?$/.test(r))).toBe(true);
    expect(results).toContain('Match tied');
  });
});

// ───────────────────────── realtime ─────────────────────────
describe('simulated deliveries reach every kind of viewer', () => {
  it('native WebSocket and Socket.IO viewers (two each) get every ball once, in order, as stored; commentary and the result too; another match\'s viewers get nothing', async () => {
    const id = await newMatch({ overs: 1, intervalMs: 40 });
    const other = await newMatch({ overs: 1 });
    type Got = { balls: number[]; commentary: number; status: string[] };
    const viewers: { got: Got; close: () => void }[] = [];
    for (let i = 0; i < 2; i++) {
      const got: Got = { balls: [], commentary: 0, status: [] };
      const ws = new WebSocket(`${app.ws}/ws?matchId=${id}&since=0`);
      ws.on('message', (d) => { const e = JSON.parse(String(d)) as MatchEvent; if (e.type === 'ball') got.balls.push(e.seq); if (e.type === 'commentary') got.commentary++; if (e.type === 'status') got.status.push(e.status); });
      await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
      viewers.push({ got, close: () => ws.terminate() });
    }
    for (let i = 0; i < 2; i++) {
      const got: Got = { balls: [], commentary: 0, status: [] };
      const s: Socket = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false });
      s.on('ball', (e: { seq: number }) => got.balls.push(e.seq));
      s.on('commentary', () => { got.commentary++; });
      s.on('status', (e: { status: string }) => got.status.push(e.status));
      await new Promise((r) => s.on('connect', () => r(null)));
      await s.emitWithAck('match:join', { matchId: id, since: 0, viewerId: `a14-sio-${i}` });
      viewers.push({ got, close: () => s.disconnect() });
    }
    const bystander: MatchEvent[] = [];
    const sub = hub.subscribe(other, 0, (e) => bystander.push(e), null, 'a14-bystander');
    await simulate(id, 'start');
    await until(async () => (await status(id)) === 'COMPLETED', 20_000);
    const stored = await seqs(id);
    await until(() => viewers.every((v) => v.got.balls.length === stored.length && v.got.commentary === stored.length && v.got.status.includes('COMPLETED')), 20_000);
    for (const v of viewers) expect(v.got.balls).toEqual(stored);
    expect(bystander.filter((e) => e.type === 'ball' || e.type === 'commentary')).toEqual([]);
    viewers.forEach((v) => v.close());
    sub.close();
  }, 40_000);
  it('a viewer who drops mid-match and rejoins with its last number gets exactly the balls it missed', async () => {
    const id = await newMatch({ overs: 2, intervalMs: 40 });
    stopped.add(id);
    const first: number[] = [];
    const ws = new WebSocket(`${app.ws}/ws?matchId=${id}&since=0`);
    ws.on('message', (d) => { const e = JSON.parse(String(d)); if (e.type === 'ball') first.push(e.seq); });
    await new Promise((r) => ws.on('open', r));
    await simulate(id, 'start');
    await until(() => first.length >= 3);
    ws.terminate();
    const last = first.at(-1)!;
    await until(async () => (await seqs(id)).length >= last + 3);
    const second: number[] = [];
    const again = new WebSocket(`${app.ws}/ws?matchId=${id}&since=${last}`);
    again.on('message', (d) => { const e = JSON.parse(String(d)); if (e.type === 'ball') second.push(e.seq); });
    await new Promise((r) => again.on('open', r));
    await simulate(id, 'pause');
    const all = await seqs(id);
    await until(() => second.at(-1) === all.at(-1));
    again.terminate();
    expect([...first, ...second]).toEqual(all);
  }, 30_000);
});

describe('nothing is left behind when matches end without completing', () => {
  it('70 abandoned matches with commentary: the per-match commentary caches stay bounded', async () => {
    const { enqueueCommentary, historySize } = await import('../src/jobs/commentaryQueue');
    const { matchPeople, peopleSize } = await import('../src/services/ai/commentaryService');
    for (let i = 0; i < 70; i++) {
      const id = await newMatch({ overs: 1, live: true });
      const { events } = await play(id, [runs(1)]);
      enqueueCommentary(events[0]);
      await matchPeople(id);
      await (await import('../src/jobs/commentaryQueue')).drainCommentary();
      await sim.stopMatch(id);
    }
    expect(historySize()).toBeLessThanOrEqual(61);
    expect(peopleSize()).toBeLessThanOrEqual(61);
  }, 120_000);
});
