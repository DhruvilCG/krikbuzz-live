import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BallEvent } from '@krikbuzz/shared';
import { settleOver } from '../src/services/prediction/predictionService';
import { eventBus } from '../src/services/realtime';
import { startMatch } from '../src/services/simulator/simulatorService';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch, outcome, play, runs, until } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
beforeAll(async () => { app = await boot(); });
afterAll(() => app.close());
const predict = (id: string, token: string, over: number, bucket = '0-5', innings = 1) =>
  app.call('POST', `/api/matches/${id}/predictions`, { token, body: { innings, over, bucket } });
const board = async (id: string) => (await app.call('GET', `/api/matches/${id}/leaderboard`)).body.leaderboard;

describe('over lock', () => {
  it('accepts before the over, rejects from its first ball onwards', async () => {
    const id = await newMatch();
    const f = await app.fan();
    expect((await predict(id, f.token, 1)).status).toBe(201); // Before the match starts.
    await prisma.match.update({ where: { id }, data: { status: 'LIVE' } });
    await play(id, [runs(0)]);
    const g = await app.fan();
    const late = await predict(id, g.token, 1);
    expect([late.status, late.body.error.code]).toEqual([409, 'PREDICTION_LOCKED']);
    expect((await predict(id, g.token, 2)).status).toBe(201);
    await play(id, Array(6).fill(runs(0)));
    expect((await predict(id, g.token, 2, '11+')).body.error.code).toBe('PREDICTION_LOCKED');
    expect((await predict(id, g.token, 1, '0-5', 2)).status).toBe(201); // Second innings is still open.
  });
  it('locks everything once the match has finished', async () => {
    const id = await newMatch({ overs: 1, live: true });
    await play(id, [...Array(6).fill(runs(0)), runs(1)]);
    const f = await app.fan();
    expect((await predict(id, f.token, 1, '0-5', 2)).body.error.code).toBe('MATCH_FINISHED');
  });
});

describe('concurrency', () => {
  it('simultaneous requests from one fan: exactly one succeeds', async () => {
    const id = await newMatch({ live: true });
    const f = await app.fan();
    const res = await Promise.all(Array.from({ length: 8 }, (_, i) => predict(id, f.token, 3, ['0-5', '6-10', '11+'][i % 3])));
    expect(res.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409, 409, 409, 409]);
    expect(res.filter((r) => r.status === 409).every((r) => r.body.error.code === 'PREDICTION_EXISTS')).toBe(true);
    expect(await prisma.prediction.count({ where: { matchId: id } })).toBe(1);
  });
  it('a prediction arriving while the over is being started waits, then is rejected', async () => {
    const id = await newMatch({ live: true });
    const f = await app.fan();
    let pending!: ReturnType<typeof predict>;
    let settled = false;
    await prisma.$transaction(async (tx) => {
      // The same lock and write the delivery transaction performs.
      await tx.$queryRaw`SELECT 1 FROM "MatchState" WHERE "matchId" = ${id} FOR UPDATE`;
      pending = predict(id, f.token, 1);
      void pending.then(() => { settled = true; });
      await new Promise((r) => setTimeout(r, 300));
      expect(settled).toBe(false);
      await tx.matchState.update({ where: { matchId: id }, data: { startedInnings: 1, startedOver: 1 } });
    });
    expect((await pending).body.error.code).toBe('PREDICTION_LOCKED');
  });
  it('racing many fans against a live over start never scores a late prediction', async () => {
    const id = await newMatch({ live: true });
    await play(id, Array(6).fill(runs(0)));
    const fans = await Promise.all(Array.from({ length: 24 }, () => app.fan()));
    const requests = fans.map(async (f, i) => { await new Promise((r) => setTimeout(r, i * 2)); return predict(id, f.token, 2); });
    const [res] = await Promise.all([Promise.all(requests), new Promise((r) => setTimeout(r, 20)).then(() => play(id, [runs(0)]))]);
    const ok = res.filter((r) => r.status === 201).length;
    expect(res.every((r) => r.status === 201 || r.body.error.code === 'PREDICTION_LOCKED')).toBe(true);
    expect(await prisma.prediction.count({ where: { matchId: id, over: 2 } })).toBe(ok);
    expect((await predict(id, (await app.fan()).token, 2)).status).toBe(409);
  });
});

describe('scoring and leaderboard', () => {
  it('awards 10 / 3 / 0, ranks fans, tracks movement, and never scores twice', async () => {
    const id = await newMatch({ live: true });
    const [a, b, c] = await Promise.all(['Asha', 'Bilal', 'Chitra'].map((n) => app.fan(n)));
    await predict(id, a.token, 1, '6-10'); await predict(id, b.token, 1, '11+'); await predict(id, c.token, 1, '0-5');
    // 8 runs including a wide: extras count towards the over.
    await play(id, [runs(4), outcome({ extraType: 'WIDE', extras: 1 }), runs(1), runs(0), runs(2), runs(0)]);
    expect((await board(id)).every((r: { points: number }) => r.points === 0)).toBe(true); // Over not finished.
    await play(id, [runs(0)]);
    expect((await board(id)).map((r: { name: string; points: number; rank: number }) => [r.name, r.points, r.rank])).toEqual([['Asha', 10, 1], ['Bilal', 3, 2], ['Chitra', 3, 2]]);

    await predict(id, a.token, 2, '11+'); await predict(id, b.token, 2, '0-5'); await predict(id, c.token, 2, '0-5');
    await play(id, Array(6).fill(runs(0)));
    const rows = await board(id);
    expect(rows.map((r: { name: string; points: number; rank: number; correct: number; change: number }) => [r.name, r.points, r.rank, r.correct, r.change]))
      .toEqual([['Bilal', 13, 1, 1, 1], ['Chitra', 13, 1, 1, 1], ['Asha', 10, 3, 1, -2]]);

    expect(await prisma.$transaction((tx) => settleOver(tx, id, 1, 1, 30))).toBe(0);
    expect(await board(id)).toEqual(rows);
    const mine = (await app.call('GET', `/api/matches/${id}/predictions/me`, { token: a.token })).body.predictions;
    expect(mine).toMatchObject([{ over: 2, points: 0, actualRuns: 0, locked: true }, { over: 1, points: 10, actualRuns: 8, locked: true }]);
  });
  it('an innings that ends mid-over settles that over on the runs scored', async () => {
    const id = await newMatch({ overs: 1, live: true });
    const f = await app.fan();
    await predict(id, f.token, 1, '6-10', 2);
    await play(id, [runs(6), ...Array(5).fill(runs(0)), runs(4), runs(4)]);
    expect((await board(id))[0]).toMatchObject({ points: 10 });
  });
  it('broadcasts the leaderboard when an over completes', async () => {
    const id = await newMatch({ overs: 1, intervalMs: 20 });
    const f = await app.fan();
    await predict(id, f.token, 1, '6-10');
    const types: string[] = [];
    let update: unknown;
    let over = 0;
    const off = eventBus.on((e) => {
      if (e.matchId !== id) return;
      types.push(e.type);
      if (e.type === 'ball' && (e as BallEvent).innings === 1) over += e.totalRuns;
      if (e.type === 'leaderboard' && !update) update = e;
    });
    await startMatch(id);
    await until(() => !!update);
    off();
    expect(update).toMatchObject({ innings: 1, over: 1, overRuns: over, leaderboard: [{ userId: f.id }] });
    expect(types.indexOf('over_lock')).toBeLessThan(types.indexOf('ball'));
  });
});
