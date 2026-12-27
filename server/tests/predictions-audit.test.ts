/**
 * Audits 8 and 9: predictions and leaderboard, through the real HTTP API, delivery path, simulator and PostgreSQL.
 * Expected points come from the competition rules (exact bucket 10, adjacent 3, otherwise 0), computed here from the
 * stored balls, not from the code under test.
 */
import { fork } from 'node:child_process';
import jwt from 'jsonwebtoken';
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LeaderboardRow, MatchEvent } from '@krikbuzz/shared';
import { loadLiveMatch, playDelivery, type LiveMatch } from '../src/services/simulator/deliveryService';
import { settleOver } from '../src/services/prediction/predictionService';
import { startMatch, stopMatch } from '../src/services/simulator/simulatorService';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch, outcome, play, runs, until } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
beforeAll(async () => { app = await boot(); });
afterAll(() => app.close());

type Bucket = '0-5' | '6-10' | '11+';
const BUCKETS: Bucket[] = ['0-5', '6-10', '11+'];
/** The competition rule, written out independently. */
const bucketOf = (runs: number): Bucket => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');
const points = (predicted: Bucket, actual: Bucket) => (predicted === actual ? 10 : Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual)) === 1 ? 3 : 0);
const predict = (id: string, token: string | undefined, body: unknown) => app.call('POST', `/api/matches/${id}/predictions`, { token, body });
const board = async (id: string, token?: string) => (await app.call('GET', `/api/matches/${id}/leaderboard`, { token })).body.leaderboard as LeaderboardRow[];
/** Over totals (extras included) from the stored balls: the authoritative actual result. */
const overTotals = async (id: string) => {
  const t = new Map<string, number>();
  for (const b of await prisma.ball.findMany({ where: { matchId: id } })) t.set(`${b.innings}.${b.over}`, (t.get(`${b.innings}.${b.over}`) ?? 0) + b.totalRuns);
  return t;
};
const bowl = async (live: LiveMatch, o = outcome()) => { const r = await playDelivery(live, null, o); if ('stopped' in r) throw new Error(r.stopped); return r.match; };

// =================================================================================================================
// AUDIT 8 — PREDICTIONS
// =================================================================================================================
describe('Audit 8: submission', () => {
  let id: string; let fan: { token: string; id: string };
  beforeAll(async () => { id = await newMatch({ overs: 5 }); fan = await app.fan('Predictor'); });

  it('a fan predicts an upcoming over: 201 with the stored prediction, unscored and unlocked', async () => {
    const r = await predict(id, fan.token, { innings: 1, over: 1, bucket: '6-10' });
    expect(r.status).toBe(201);
    expect(r.body.prediction).toEqual({ id: expect.any(String), innings: 1, over: 1, bucket: '6-10', createdAt: expect.any(String), points: null, actualRuns: null, locked: false });
    const row = await prisma.prediction.findUniqueOrThrow({ where: { id: r.body.prediction.id }, include: { score: true } });
    expect([row.userId, row.matchId, row.score]).toEqual([fan.id, id, null]);
  });
  it('an ADMIN may predict too (any signed-in user may; the role contract has no fan-only rule)', async () => {
    expect((await predict(id, await app.admin(), { innings: 1, over: 2, bucket: '0-5' })).status).toBe(201);
  });
  it('no token, an invalid token and an expired token: 401, and nothing is stored', async () => {
    const before = await prisma.prediction.count({ where: { matchId: id } });
    const expired = jwt.sign({ v: 0, role: 'FAN', exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET!, { algorithm: 'HS256', issuer: 'krikbuzz-live', subject: fan.id });
    for (const t of [undefined, 'not.a.jwt', expired]) expect((await predict(id, t, { innings: 1, over: 3, bucket: '0-5' })).status).toBe(401);
    expect(await prisma.prediction.count({ where: { matchId: id } })).toBe(before);
  });
  it('an unknown match: 404', async () => {
    expect((await predict('no-such-match', fan.token, { innings: 1, over: 1, bucket: '0-5' })).body.error).toEqual({ code: 'NOT_FOUND', message: 'Match not found.' });
  });
  it.each([
    ['innings 0', { innings: 0, over: 1, bucket: '0-5' }, 'innings must be 1 or 2.'], ['innings 3', { innings: 3, over: 1, bucket: '0-5' }, 'innings must be 1 or 2.'],
    ['innings as text', { innings: '1', over: 1, bucket: '0-5' }, 'innings must be 1 or 2.'], ['innings 1.5', { innings: 1.5, over: 1, bucket: '0-5' }, undefined],
    ['over 0', { innings: 1, over: 0, bucket: '0-5' }, 'over starts at 1.'], ['over 51', { innings: 1, over: 51, bucket: '0-5' }, undefined],
    ['over 1.5', { innings: 1, over: 1.5, bucket: '0-5' }, 'over must be a whole number.'], ['over as text', { innings: 1, over: 'two', bucket: '0-5' }, 'over must be a number.'],
    ['bucket "5-10"', { innings: 1, over: 4, bucket: '5-10' }, 'bucket must be one of 0-5, 6-10, 11+.'], ['an empty bucket', { innings: 1, over: 4, bucket: '' }, 'bucket must be one of 0-5, 6-10, 11+.'],
    ['a null bucket', { innings: 1, over: 4, bucket: null }, 'bucket must be one of 0-5, 6-10, 11+.'],
    ['no innings', { over: 4, bucket: '0-5' }, 'innings must be 1 or 2.'], ['no over', { innings: 1, bucket: '0-5' }, 'over must be a number.'], ['no bucket', { innings: 1, over: 4 }, 'bucket must be one of 0-5, 6-10, 11+.'],
    ['an array', [], undefined], ['nothing', undefined, undefined],
  ])('refuses %s with 400', async (_l, body, message) => {
    const r = await predict(id, fan.token, body);
    expect([r.status, r.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    if (message) expect(r.body.error.message).toBe(message);
  });
  it('an over beyond this match\'s overs: 400 INVALID_OVER', async () => {
    expect((await predict(id, fan.token, { innings: 1, over: 6, bucket: '0-5' })).body.error.code).toBe('INVALID_OVER');
  });
  it('malformed JSON: 400', async () => {
    expect((await app.call('POST', `/api/matches/${id}/predictions`, { token: fan.token, raw: '{"innings":' })).status).toBe(400);
  });
  it('unknown fields cannot set points, results or the owner: they are ignored', async () => {
    const other = await app.fan('Victim');
    const r = await predict(id, fan.token, { innings: 2, over: 1, bucket: '11+', points: 999, actualRuns: 40, userId: other.id, score: { points: 999 }, locked: true });
    expect(r.status).toBe(201);
    const row = await prisma.prediction.findUniqueOrThrow({ where: { id: r.body.prediction.id }, include: { score: true } });
    expect([row.userId, row.score]).toEqual([fan.id, null]);
    expect(await prisma.prediction.count({ where: { userId: other.id } })).toBe(0);
  });
  it('one prediction per fan per over: a second is 409, and a different bucket does not replace the first', async () => {
    const r = await predict(id, fan.token, { innings: 1, over: 1, bucket: '11+' });
    expect([r.status, r.body.error.code]).toEqual([409, 'PREDICTION_EXISTS']);
    expect((await prisma.prediction.findFirstOrThrow({ where: { userId: fan.id, matchId: id, innings: 1, over: 1 } })).bucket).toBe('6-10');
  });
  it('ten simultaneous submissions for one over: exactly one stored', async () => {
    const f = await app.fan('Racer');
    const res = await Promise.all(Array.from({ length: 10 }, (_, i) => predict(id, f.token, { innings: 1, over: 3, bucket: BUCKETS[i % 3] })));
    expect(res.map((r) => r.status).sort()).toEqual([201, ...Array(9).fill(409)]);
    expect(await prisma.prediction.count({ where: { userId: f.id, matchId: id, innings: 1, over: 3 } })).toBe(1);
  });
  it('the database itself refuses a duplicate (unique index), whatever the API does', async () => {
    await expect(prisma.prediction.create({ data: { userId: fan.id, matchId: id, innings: 1, over: 1, bucket: '0-5' } })).rejects.toThrow(/Unique constraint/);
  });
  it('a fan cannot change or delete a prediction: there is no such endpoint', async () => {
    const p = await prisma.prediction.findFirstOrThrow({ where: { userId: fan.id, matchId: id, innings: 1, over: 1 } });
    for (const m of ['PATCH', 'PUT', 'DELETE']) expect((await app.call(m, `/api/matches/${id}/predictions`, { token: fan.token, body: { innings: 1, over: 1, bucket: '11+' } })).status).toBe(404);
    expect((await app.call('PATCH', `/api/matches/${id}/predictions/${p.id}`, { token: fan.token, body: { bucket: '11+' } })).status).toBe(404);
    expect((await prisma.prediction.findUniqueOrThrow({ where: { id: p.id } })).bucket).toBe('6-10');
  });
  it('rate limited per fan: the 61st prediction request in a minute is 429', async () => {
    const f = await app.fan('Spammer');
    const m = await newMatch({ overs: 50 });
    const statuses: number[] = [];
    for (let i = 0; i < 61; i++) statuses.push((await predict(m, f.token, { innings: 1 + (i % 2), over: 1 + Math.floor(i / 2), bucket: '0-5' })).status);
    expect(statuses.slice(0, 60).every((s) => s === 201)).toBe(true);
    expect(statuses[60]).toBe(429);
  });
});

describe('Audit 8: locking', () => {
  it('open before the over, locked from its first ball (enforced by the server), next over still open', async () => {
    const id = await newMatch({ live: true });
    const f = await app.fan('Locker');
    expect((await predict(id, f.token, { innings: 1, over: 1, bucket: '0-5' })).status).toBe(201);
    await play(id, [runs(1)]); // over 1 has started
    const g = await app.fan('Late');
    const r = await predict(id, g.token, { innings: 1, over: 1, bucket: '0-5' });
    expect([r.status, r.body.error.code]).toEqual([409, 'PREDICTION_LOCKED']);
    expect((await predict(id, g.token, { innings: 1, over: 2, bucket: '0-5' })).status).toBe(201);
    // Second-innings overs are open during the first innings.
    expect((await predict(id, g.token, { innings: 2, over: 1, bucket: '6-10' })).status).toBe(201);
    const mine = (await app.call('GET', `/api/matches/${id}/predictions/me`, { token: g.token })).body.predictions;
    expect(mine.map((p: { innings: number; over: number; locked: boolean }) => [p.innings, p.over, p.locked])).toEqual([[2, 1, false], [1, 2, false]]);
  });
  it('at the over-start boundary: 30 fans racing the first ball of over 2 — every accepted prediction is scored, every refused one was too late', async () => {
    const id = await newMatch({ live: true });
    const { live } = await play(id, Array(6).fill(runs(1))); // over 1 complete; over 2 not started
    const fans = await Promise.all(Array.from({ length: 30 }, (_, i) => app.fan(`Boundary ${i}`)));
    const [res] = await Promise.all([
      Promise.all(fans.map((f, i) => new Promise((r) => setTimeout(r, i * 2)).then(() => predict(id, f.token, { innings: 1, over: 2, bucket: BUCKETS[i % 3] })))),
      new Promise((r) => setTimeout(r, 25)).then(() => play(id, [runs(2)])), // over 2 starts in the middle of the race
    ]);
    const accepted = res.filter((r) => r.status === 201).length;
    const refused = res.filter((r) => r.status === 409 && r.body.error.code === 'PREDICTION_LOCKED').length;
    expect(accepted + refused).toBe(30);
    // The ball committed once; a submission now is locked.
    expect((await predict(id, (await app.fan('After')).token, { innings: 1, over: 2, bucket: '0-5' })).body.error.code).toBe('PREDICTION_LOCKED');
    // Finish over 2: exactly the accepted predictions are scored.
    await play(id, Array(5).fill(runs(1)));
    const rows = await prisma.prediction.findMany({ where: { matchId: id, innings: 1, over: 2 }, include: { score: true } });
    expect(rows).toHaveLength(accepted);
    expect(rows.every((p) => p.score !== null)).toBe(true);
    void live;
  });
  it('the lock survives a server restart (a separate server process sees the same lock)', async () => {
    const id = await newMatch({ live: true });
    await play(id, [runs(1)]);
    const PORT = 4193;
    const other = fork('src/index.ts', { execArgv: ['--import', 'tsx'], env: { ...process.env, SERVER_PORT: String(PORT), SIMULATOR: 'false' }, stdio: 'ignore' });
    await until(() => fetch(`http://127.0.0.1:${PORT}/api/health`).then((r) => r.ok, () => false), 25_000);
    const f = await app.fan('Restart Fan');
    const post = (over: number) => fetch(`http://127.0.0.1:${PORT}/api/matches/${id}/predictions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${f.token}` }, body: JSON.stringify({ innings: 1, over, bucket: '0-5' }) });
    const [locked, open] = [await post(1), await post(2)];
    expect([locked.status, ((await locked.json()) as { error: { code: string } }).error.code, open.status]).toEqual([409, 'PREDICTION_LOCKED', 201]);
    const gone = new Promise((r) => other.on('exit', r)); other.kill(); await gone;
  }, 40_000);
  it('finished, abandoned and early-ended innings: locked; an upcoming match: open', async () => {
    const f = await app.fan('States');
    const upcoming = await newMatch();
    expect((await predict(upcoming, f.token, { innings: 1, over: 1, bucket: '0-5' })).status).toBe(201);
    const abandoned = await newMatch({ live: true });
    await stopMatch(abandoned);
    expect((await predict(abandoned, f.token, { innings: 2, over: 1, bucket: '0-5' })).body.error.code).toBe('MATCH_FINISHED');
    // First innings all out in over 1: its later overs can no longer be predicted; the second innings can.
    const early = await newMatch({ overs: 5, live: true });
    let l = await loadLiveMatch(early);
    for (let i = 0; i < 10; i++) l = await bowl(l, outcome({ wicketType: 'BOWLED', dismissedId: l.state.strikerId }));
    expect(l.state.inningsComplete).toBe(true);
    expect((await predict(early, f.token, { innings: 1, over: 4, bucket: '0-5' })).body.error.code).toBe('PREDICTION_LOCKED');
    expect((await predict(early, f.token, { innings: 2, over: 1, bucket: '0-5' })).status).toBe(201);
    const done = await newMatch({ overs: 1, live: true });
    await play(done, [...Array(6).fill(runs(0)), runs(1)]);
    expect((await prisma.match.findUniqueOrThrow({ where: { id: done } })).status).toBe('COMPLETED');
    expect((await predict(done, f.token, { innings: 2, over: 1, bucket: '0-5' })).body.error.code).toBe('MATCH_FINISHED');
  });
});

describe('Audit 8: scoring', () => {
  it('all nine combinations of actual and predicted bucket, from real overs (extras included in the total)', async () => {
    const id = await newMatch({ overs: 3, live: true });
    const fans = await Promise.all(BUCKETS.map((b) => app.fan(`Picks ${b}`)));
    for (const over of [1, 2, 3]) for (const [i, f] of fans.entries()) await predict(id, f.token, { innings: 1, over, bucket: BUCKETS[i] });
    let live = await loadLiveMatch(id);
    // Over 1: 3 runs (0-5). Over 2: 8 runs with a wide and a no-ball (6-10). Over 3: 14 runs with byes (11+).
    for (const o of [runs(1), runs(0), runs(0), runs(2), runs(0), runs(0)]) live = await bowl(live, o);
    for (const o of [outcome({ extraType: 'WIDE', extras: 1 }), outcome({ extraType: 'NO_BALL', extras: 1, batterRuns: 1, runsRun: 1 }), runs(1), runs(1), runs(1), runs(2), runs(0), runs(0)]) live = await bowl(live, o);
    for (const o of [runs(4), runs(4), outcome({ extraType: 'BYE', extras: 2, runsRun: 2 }), runs(4), runs(0), runs(0)]) live = await bowl(live, o);
    const totals = await overTotals(id);
    expect([totals.get('1.1'), totals.get('1.2'), totals.get('1.3')]).toEqual([3, 8, 14]);
    const scored = await prisma.prediction.findMany({ where: { matchId: id }, include: { score: true, user: { select: { name: true } } } });
    const table = scored.map((p) => [bucketOf(totals.get(`1.${p.over}`)!), p.bucket, p.score!.points, p.score!.actualRuns]).sort();
    const expected = [1, 2, 3].flatMap((over) => BUCKETS.map((b) => { const t = totals.get(`1.${over}`)!; return [bucketOf(t), b, points(b as Bucket, bucketOf(t)), t]; })).sort();
    expect(table).toEqual(expected);
    // Explicitly, the competition table.
    expect(expected.map(([a, p, pts]) => `${a}|${p}|${pts}`).sort()).toEqual(['0-5|0-5|10', '0-5|6-10|3', '0-5|11+|0', '6-10|0-5|3', '6-10|6-10|10', '6-10|11+|3', '11+|0-5|0', '11+|6-10|3', '11+|11+|10'].sort());
  });
  it('an over is scored only when complete; an innings ending mid-over is scored on the runs actually made', async () => {
    const id = await newMatch({ overs: 1, live: true });
    const f = await app.fan('Partial');
    await predict(id, f.token, { innings: 1, over: 1, bucket: '0-5' });
    await predict(id, f.token, { innings: 2, over: 1, bucket: '6-10' });
    let live = await loadLiveMatch(id);
    for (let i = 0; i < 5; i++) live = await bowl(live, runs(0));
    expect(await prisma.predictionScore.count({ where: { prediction: { matchId: id } } })).toBe(0); // over not complete
    live = await bowl(live, runs(1));
    const first = await prisma.prediction.findFirstOrThrow({ where: { matchId: id, innings: 1 }, include: { score: true } });
    expect([first.score!.actualRuns, first.score!.points]).toEqual([1, 10]);
    // The chase (target 2) ends on the first ball of innings 2: that over is scored on its 4 runs (0-5, against 6-10: 3).
    live = await bowl(live, runs(4));
    expect(live.state.matchComplete).toBe(true);
    const second = await prisma.prediction.findFirstOrThrow({ where: { matchId: id, innings: 2 }, include: { score: true } });
    expect([second.score!.actualRuns, second.score!.points]).toEqual([4, 3]);
  });
  it('never scored twice: settling the same over again writes nothing and changes no points', async () => {
    const id = await newMatch({ overs: 1, live: true });
    const f = await app.fan('Once');
    await predict(id, f.token, { innings: 1, over: 1, bucket: '0-5' });
    await play(id, Array(6).fill(runs(0)));
    const before = await board(id);
    const again = await prisma.$transaction((tx) => settleOver(tx, id, 1, 1, 30));
    expect(again).toBe(0);
    expect(await board(id)).toEqual(before);
    expect(await prisma.predictionScore.count({ where: { prediction: { matchId: id } } })).toBe(1);
  });
  it('an abandoned match leaves the interrupted over unscored; a rematch is a new match and does not touch old points', async () => {
    const id = await newMatch({ live: true });
    const f = await app.fan('Abandoned');
    await predict(id, f.token, { innings: 1, over: 1, bucket: '0-5' });
    await predict(id, f.token, { innings: 1, over: 2, bucket: '0-5' });
    await play(id, [...Array(6).fill(runs(0)), runs(1)]); // over 1 done, over 2 interrupted
    await stopMatch(id);
    const rows = await prisma.prediction.findMany({ where: { matchId: id }, include: { score: true }, orderBy: { over: 'asc' } });
    expect(rows.map((p) => [p.over, p.score?.points ?? null])).toEqual([[1, 10], [2, null]]);
    const pointsBefore = (await board(id))[0].points;
    const re = await app.call('POST', `/api/matches/${id}/simulate`, { token: await app.admin(), body: { action: 'restart' } });
    expect(re.status).toBe(200);
    expect(re.body.simulation.matchId).not.toBe(id);
    expect((await board(id))[0].points).toBe(pointsBefore);
    expect(await board(re.body.simulation.matchId)).toEqual([]);
    await stopMatch(re.body.simulation.matchId).catch(() => undefined);
  });
});

// =================================================================================================================
// AUDIT 9 — LEADERBOARD
// =================================================================================================================
describe('Audit 9: leaderboard API', () => {
  it('unknown or invalid match: 404; a match with no predictions: an empty list', async () => {
    for (const bad of ['no-such-match', 'x'.repeat(200)]) expect((await app.call('GET', `/api/matches/${bad}/leaderboard`)).status).toBe(404);
    expect(await app.call('GET', `/api/matches/${await newMatch()}/leaderboard`)).toMatchObject({ status: 200, body: { leaderboard: [] } });
  });
  it('public: the same answer with and without a token; each row has only rank, user id, name and figures', async () => {
    const id = await newMatch({ overs: 1, live: true });
    const f = await app.fan('Public Fan');
    await predict(id, f.token, { innings: 1, over: 1, bucket: '0-5' });
    await play(id, Array(6).fill(runs(0)));
    const anon = await board(id); const signed = await board(id, f.token);
    expect(signed).toEqual(anon);
    expect(anon).toEqual([{ rank: 1, userId: f.id, name: 'Public Fan', points: 10, correct: 1, predictions: 1, change: 0 }]);
    expect(JSON.stringify(anon)).not.toMatch(/@|email|passwordHash|role|tokenVersion/);
  });
});

describe('Audit 9: ranking, ties, accumulation', () => {
  /** Five fans whose predictions over two real overs give known totals. */
  const setup = async () => {
    const id = await newMatch({ overs: 2, live: true });
    const [a, b, c, d, e] = await Promise.all(['Amy', 'Ben', 'Cat', 'Dev', 'Eve'].map((n) => app.fan(n)));
    // Over 1 will be 2 runs (0-5); over 2 will be 8 runs (6-10).
    const plan: [typeof a, Bucket | null, Bucket | null][] = [
      [a, '0-5', '6-10'], // 10 + 10 = 20
      [b, '0-5', '0-5'],  // 10 + 3 = 13, 1 exact, 2 predictions
      [c, '6-10', '6-10'], // 3 + 10 = 13, 1 exact, 2 predictions
      [d, null, '6-10'],  // 10, 1 exact, 1 prediction
      [e, '11+', '0-5'],  // 0 + 3 = 3
    ];
    for (const [f, o1, o2] of plan) {
      if (o1) await predict(id, f.token, { innings: 1, over: 1, bucket: o1 });
      if (o2) await predict(id, f.token, { innings: 1, over: 2, bucket: o2 });
    }
    return { id, fans: { a, b, c, d, e } };
  };
  it('points accumulate over overs; ranks follow points; ties share a rank (1, 2, 2, 4, 5); movement is reported', async () => {
    const { id, fans } = await setup();
    let live = await loadLiveMatch(id);
    for (const o of [runs(2), ...Array(5).fill(runs(0))]) live = await bowl(live, o);
    // After over 1 (2 runs, 0-5): Amy 10 and Ben 10 tie for 1st; Cat 3 is 3rd; Dev and Eve (0) tie for 4th.
    // Within a tie: more exact hits, then fewer predictions (Dev 1 before Eve 2), then the earlier first prediction.
    const afterOne = await board(id);
    expect(afterOne.map((r) => [r.name, r.points, r.rank])).toEqual([['Amy', 10, 1], ['Ben', 10, 1], ['Cat', 3, 3], ['Dev', 0, 4], ['Eve', 0, 4]]);
    for (const o of [runs(4), runs(4), ...Array(4).fill(runs(0))]) live = await bowl(live, o);
    const rows = await board(id);
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
    expect(rows.map((r) => r.points)).toEqual([20, 13, 13, 10, 3]);
    expect([byName.Amy.rank, byName.Ben.rank, byName.Cat.rank, byName.Dev.rank, byName.Eve.rank]).toEqual([1, 2, 2, 4, 5]);
    expect([byName.Amy.correct, byName.Ben.correct, byName.Cat.correct, byName.Dev.correct, byName.Eve.correct]).toEqual([2, 1, 1, 1, 0]);
    expect([byName.Amy.predictions, byName.Dev.predictions]).toEqual([2, 1]);
    // Movement = rank before the latest over minus rank now: Amy 1→1, Ben 1→2, Cat 3→2, Dev 4→4, Eve 4→5.
    expect([byName.Amy.change, byName.Ben.change, byName.Cat.change, byName.Dev.change, byName.Eve.change]).toEqual([0, -1, 1, 0, -1]);
    expect(rows.map((r) => r.name)).toEqual(['Amy', 'Ben', 'Cat', 'Dev', 'Eve']); // Ben before Cat: same figures, earlier
    // Every point traces to a stored score; nothing counted twice.
    const total = (await prisma.predictionScore.aggregate({ where: { prediction: { matchId: id } }, _sum: { points: true } }))._sum.points;
    expect(rows.reduce((t, r) => t + r.points, 0)).toBe(total);
    void fans;
  });
  it('tied fans are listed in a documented, stable order: more exact hits, then fewer predictions, then earliest', async () => {
    const id = await newMatch({ overs: 1, live: true });
    const early = await app.fan('Early'); const late = await app.fan('Late');
    await predict(id, early.token, { innings: 1, over: 1, bucket: '0-5' });
    await new Promise((r) => setTimeout(r, 20));
    await predict(id, late.token, { innings: 1, over: 1, bucket: '0-5' });
    await play(id, Array(6).fill(runs(0)));
    const rows = await board(id);
    expect(rows.map((r) => [r.name, r.rank, r.points])).toEqual([['Early', 1, 10], ['Late', 1, 10]]);
    // Repeated requests return the same order.
    for (let i = 0; i < 5; i++) expect(await board(id)).toEqual(rows);
  });
  it('two matches scored at the same time keep separate, correct leaderboards', async () => {
    const [m1, m2] = await Promise.all([newMatch({ overs: 1, live: true }), newMatch({ overs: 1, live: true })]);
    const f = await app.fan('Both Matches');
    await predict(m1, f.token, { innings: 1, over: 1, bucket: '0-5' });
    await predict(m2, f.token, { innings: 1, over: 1, bucket: '11+' });
    await Promise.all([play(m1, Array(6).fill(runs(0))), play(m2, Array(6).fill(runs(0)))]);
    const [b1, b2] = await Promise.all([board(m1), board(m2)]);
    expect([b1[0].points, b2[0].points]).toEqual([10, 0]);
  });
});

describe('Audit 9: realtime updates', () => {
  it('after an over the leaderboard is pushed once to every viewer, equal to the API; another match\'s viewers get none', async () => {
    const id = await newMatch({ overs: 1, intervalMs: 60, seed: 3 });
    const other = await newMatch({ live: true });
    const f = await app.fan('Live Fan');
    await predict(id, f.token, { innings: 1, over: 1, bucket: '0-5' });
    const viewers = await Promise.all(Array.from({ length: 4 }, async () => {
      const got: MatchEvent[] = []; const ws = new WebSocket(`${app.ws}/ws?matchId=${id}`);
      ws.on('message', (d) => got.push(JSON.parse(String(d)))); await new Promise((r) => ws.on('open', r)); return { ws, got };
    }));
    const bystander: MatchEvent[] = []; const bws = new WebSocket(`${app.ws}/ws?matchId=${other}`);
    bws.on('message', (d) => bystander.push(JSON.parse(String(d)))); await new Promise((r) => bws.on('open', r));
    await startMatch(id);
    await until(async () => (await prisma.match.findUniqueOrThrow({ where: { id } })).status === 'COMPLETED', 30_000);
    await new Promise((r) => setTimeout(r, 800)); // the last over's leaderboard is published after its commit
    const api = await board(id);
    const totals = await overTotals(id);
    for (const v of viewers) {
      const lb = v.got.filter((e) => e.type === 'leaderboard') as { innings: number; over: number; overRuns: number; bucket: string; leaderboard: LeaderboardRow[] }[];
      // One push per scored over, each with that over's real total.
      expect(lb.map((e) => `${e.innings}.${e.over}`)).toEqual([...totals.keys()].sort());
      for (const e of lb) expect([e.overRuns, e.bucket]).toEqual([totals.get(`${e.innings}.${e.over}`), bucketOf(totals.get(`${e.innings}.${e.over}`)!)]);
      // The latest push equals what the API serves now; all viewers saw the same pushes.
      expect(lb.at(-1)!.leaderboard).toEqual(api);
      expect(lb).toEqual(viewers[0].got.filter((e) => e.type === 'leaderboard'));
    }
    expect(bystander.some((e) => e.type === 'leaderboard')).toBe(false);
    viewers.forEach((v) => v.ws.close()); bws.close();
  }, 40_000);
});

// =================================================================================================================
// COMBINED LIFECYCLE
// =================================================================================================================
describe('Audits 8 + 9: the whole lifecycle with the real simulator', () => {
  it('fans predict both innings, duplicates refused, locks follow the overs, points and leaderboard match the balls, viewers and a restarted server agree', async () => {
    const id = await newMatch({ overs: 2, intervalMs: 250, seed: 21 });
    const fans = await Promise.all(['Ravi', 'Sara', 'Tom', 'Uma'].map((n) => app.fan(n)));
    const picks = new Map<string, Bucket>();
    for (const [i, f] of fans.entries()) for (const innings of [1, 2]) for (const over of [1, 2]) {
      const b = BUCKETS[(i + innings + over) % 3];
      expect((await predict(id, f.token, { innings, over, bucket: b })).status).toBe(201);
      picks.set(`${f.id}:${innings}.${over}`, b);
    }
    expect((await predict(id, fans[0].token, { innings: 1, over: 1, bucket: '0-5' })).status).toBe(409); // duplicate
    // A viewer follows the match live.
    const got: MatchEvent[] = []; let ws = new WebSocket(`${app.ws}/ws?matchId=${id}`);
    ws.on('message', (d) => got.push(JSON.parse(String(d)))); await new Promise((r) => ws.on('open', r));
    const late = await app.fan('Too Late');
    await startMatch(id);
    await until(async () => (await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } })).lastSeq >= 1, 10_000);
    expect((await predict(id, late.token, { innings: 1, over: 1, bucket: '0-5' })).body.error.code).toBe('PREDICTION_LOCKED');
    // The viewer drops and reconnects mid-match; it then asks for the leaderboard like the web app does on rejoin.
    await until(() => got.some((e) => e.type === 'leaderboard'), 20_000);
    ws.terminate();
    await new Promise((r) => setTimeout(r, 800));
    ws = new WebSocket(`${app.ws}/ws?matchId=${id}&since=${(got.filter((e) => e.type === 'ball').at(-1) as { seq: number }).seq}`);
    ws.on('message', (d) => got.push(JSON.parse(String(d)))); await new Promise((r) => ws.on('open', r));
    await until(async () => (await prisma.match.findUniqueOrThrow({ where: { id } })).status === 'COMPLETED', 60_000);
    await new Promise((r) => setTimeout(r, 500));
    const totals = await overTotals(id);
    // Expected points per fan, from the stored balls and the competition rule. Overs that were never bowled score nothing.
    const expected = fans.map((f) => {
      let pts = 0; let exact = 0;
      for (const innings of [1, 2]) for (const over of [1, 2]) {
        const t = totals.get(`${innings}.${over}`);
        if (t === undefined) continue;
        const p = points(picks.get(`${f.id}:${innings}.${over}`)!, bucketOf(t)); pts += p; if (p === 10) exact++;
      }
      return { userId: f.id, points: pts, correct: exact };
    });
    const rows = await board(id);
    for (const e of expected) expect(rows.find((r) => r.userId === e.userId)).toMatchObject(e);
    const sorted = [...expected].sort((a, b) => b.points - a.points);
    expect(rows.map((r) => r.points)).toEqual(sorted.map((e) => e.points));
    // The last pushed leaderboard equals the database-derived one.
    const lastPushed = got.filter((e) => e.type === 'leaderboard').at(-1) as { leaderboard: LeaderboardRow[] };
    expect(lastPushed.leaderboard).toEqual(rows);
    // A freshly started server process returns the same persisted leaderboard.
    const PORT = 4194;
    const other = fork('src/index.ts', { execArgv: ['--import', 'tsx'], env: { ...process.env, SERVER_PORT: String(PORT), SIMULATOR: 'false' }, stdio: 'ignore' });
    await until(() => fetch(`http://127.0.0.1:${PORT}/api/health`).then((r) => r.ok, () => false), 25_000);
    const fromRestarted = ((await (await fetch(`http://127.0.0.1:${PORT}/api/matches/${id}/leaderboard`)).json()) as { leaderboard: LeaderboardRow[] }).leaderboard;
    expect(fromRestarted).toEqual(rows);
    const gone = new Promise((r) => other.on('exit', r)); other.kill(); await gone;
    ws.close();
  }, 120_000);
});
