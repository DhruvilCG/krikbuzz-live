/**
 * Delivery rollback under real database failures.
 *
 * playDelivery (services/simulator/deliveryService.ts) runs one interactive transaction:
 *   lock MatchState → read Match → [innings start] create MatchInnings → insert Ball → update MatchInnings totals
 *   → [over or innings end] insert PredictionScore → update MatchState (lastSeq, live, lease) → [match end] update Match.
 * Batter and bowler figures are not stored by it: they are derived from the Ball rows (scorecard) and, after archiving,
 * kept in PlayerMatchStats by a separate job.
 *
 * Failures are raised by PostgreSQL itself, from triggers that fire only for match ids registered in a control
 * table, so the real transaction path runs unchanged and other test files are unaffected. "at_commit" is a deferred
 * constraint trigger: it fires while the transaction commits, after every statement has succeeded.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outcome } from '../src/engine/scoring';
import { loadLiveMatch, playDelivery, type LiveMatch } from '../src/services/simulator/deliveryService';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch, outcome, play } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;

const DDL = [
  `CREATE TABLE IF NOT EXISTS "_TestFailPoint" (match_id text NOT NULL, point text NOT NULL, PRIMARY KEY (match_id, point))`,
  `CREATE OR REPLACE FUNCTION _test_fail_point() RETURNS trigger LANGUAGE plpgsql AS $$
   DECLARE j jsonb := to_jsonb(NEW); mid text;
   BEGIN
     mid := CASE TG_ARGV[1] WHEN 'id' THEN j->>'id'
                            WHEN 'prediction' THEN (SELECT "matchId" FROM "Prediction" WHERE id = j->>'predictionId')
                            ELSE j->>'matchId' END;
     IF EXISTS (SELECT 1 FROM "_TestFailPoint" WHERE match_id = mid AND point = TG_ARGV[0]) THEN
       RAISE EXCEPTION 'injected failure at %', TG_ARGV[0];
     END IF;
     RETURN NEW;
   END $$`,
];
const TRIGGERS: [name: string, sql: string][] = [
  ['_fail_before_ball', `BEFORE INSERT ON "Ball" FOR EACH ROW EXECUTE FUNCTION _test_fail_point('before_ball', 'matchId')`],
  ['_fail_after_ball', `AFTER INSERT ON "Ball" FOR EACH ROW EXECUTE FUNCTION _test_fail_point('after_ball', 'matchId')`],
  ['_fail_innings_created', `AFTER INSERT ON "MatchInnings" FOR EACH ROW EXECUTE FUNCTION _test_fail_point('after_innings_created', 'matchId')`],
  ['_fail_innings_totals', `AFTER UPDATE ON "MatchInnings" FOR EACH ROW EXECUTE FUNCTION _test_fail_point('after_innings_totals', 'matchId')`],
  ['_fail_prediction_score', `AFTER INSERT ON "PredictionScore" FOR EACH ROW EXECUTE FUNCTION _test_fail_point('after_prediction_score', 'prediction')`],
  ['_fail_match_state', `AFTER UPDATE ON "MatchState" FOR EACH ROW EXECUTE FUNCTION _test_fail_point('after_match_state', 'matchId')`],
  ['_fail_match_result', `AFTER UPDATE ON "Match" FOR EACH ROW EXECUTE FUNCTION _test_fail_point('after_match_result', 'id')`],
];
const TABLE_OF: Record<string, string> = { _fail_before_ball: 'Ball', _fail_after_ball: 'Ball', _fail_innings_created: 'MatchInnings', _fail_innings_totals: 'MatchInnings', _fail_prediction_score: 'PredictionScore', _fail_match_state: 'MatchState', _fail_match_result: 'Match', _fail_at_commit: 'MatchState' };

beforeAll(async () => {
  app = await boot();
  for (const sql of DDL) await prisma.$executeRawUnsafe(sql);
  for (const [name, sql] of TRIGGERS) {
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "${TABLE_OF[name]}"`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER ${name} ${sql}`);
  }
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS _fail_at_commit ON "MatchState"`);
  await prisma.$executeRawUnsafe(`CREATE CONSTRAINT TRIGGER _fail_at_commit AFTER UPDATE ON "MatchState" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION _test_fail_point('at_commit', 'matchId')`);
});
afterAll(async () => {
  for (const name of Object.keys(TABLE_OF)) await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "${TABLE_OF[name]}"`);
  await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS _test_fail_point()`);
  await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "_TestFailPoint"`);
  await app.close();
});

const failAt = (matchId: string, point: string) => prisma.$executeRaw`INSERT INTO "_TestFailPoint" (match_id, point) VALUES (${matchId}, ${point})`;
const clear = (matchId: string) => prisma.$executeRaw`DELETE FROM "_TestFailPoint" WHERE match_id = ${matchId}`;

/** Every stored row that belongs to the match, plus the scorecard the API derives from them. */
async function snapshot(matchId: string) {
  const [match, state, innings, balls, predictions, scores, commentary, stats, notifications, scorecard] = await Promise.all([
    prisma.match.findUnique({ where: { id: matchId } }),
    prisma.matchState.findUnique({ where: { matchId } }),
    prisma.matchInnings.findMany({ where: { matchId }, orderBy: { number: 'asc' } }),
    prisma.ball.findMany({ where: { matchId }, orderBy: { seq: 'asc' } }),
    prisma.prediction.findMany({ where: { matchId }, orderBy: { id: 'asc' } }),
    prisma.predictionScore.findMany({ where: { prediction: { matchId } }, orderBy: { id: 'asc' } }),
    prisma.commentary.findMany({ where: { matchId }, orderBy: { seq: 'asc' } }),
    prisma.playerMatchStats.findMany({ where: { matchId } }),
    prisma.notification.count({ where: { matchId } }),
    app.call('GET', `/api/matches/${matchId}/scorecard`).then((r) => r.body.scorecard),
  ]);
  return { match, state, innings, balls, predictions, scores, commentary, stats, notifications, scorecard };
}

/** Fails the next delivery at `point`, proves nothing changed, then plays it for real and carries on. */
async function failThenRecover(matchId: string, live: LiveMatch, point: string, next: Outcome) {
  const before = await snapshot(matchId);
  await failAt(matchId, point);
  await expect(playDelivery(live, null, next)).rejects.toThrow(`injected failure at ${point}`);
  const after = await snapshot(matchId);
  expect(after).toEqual(before);
  // Rebuilding from the database gives exactly the pre-delivery engine state.
  const reloaded = await loadLiveMatch(matchId);
  expect([reloaded.lastSeq, reloaded.state]).toEqual([live.lastSeq, live.state]);
  await clear(matchId);

  // The same delivery now succeeds with the next sequence number, and the match continues.
  const ok = await playDelivery(live, null, next);
  if ('stopped' in ok) throw new Error(ok.stopped);
  expect(ok.event.seq).toBe(live.lastSeq + 1);
  const stored = await snapshot(matchId);
  expect(stored.balls.map((b) => b.seq)).toEqual(Array.from({ length: live.lastSeq + 1 }, (_, i) => i + 1));
  expect(stored.state!.lastSeq).toBe(live.lastSeq + 1);
  expect(stored.state!.live).toEqual(stored.balls.at(-1)!.stateAfter);
  const inn = stored.innings.find((i) => i.number === ok.match.state.innings)!;
  expect([inn.runs, inn.wickets, inn.legalBalls]).toEqual([ok.match.state.runs, ok.match.state.wickets, ok.match.state.legalBalls]);
  const card = stored.scorecard.innings.find((c: { innings: number }) => c.innings === ok.match.state.innings);
  expect([card.runs, card.wickets, card.legalBalls]).toEqual([inn.runs, inn.wickets, inn.legalBalls]);
  if (!ok.match.state.matchComplete) {
    const more = await playDelivery(ok.match, null, outcome({ batterRuns: 1, runsRun: 1 }));
    if ('stopped' in more) throw new Error(more.stopped);
    expect(more.event.seq).toBe(live.lastSeq + 2);
  }
  return { before, ok };
}

const runs = (n: number) => outcome({ batterRuns: n, runsRun: n >= 4 ? 0 : n });

describe('first ball of an innings (innings row is created in the same transaction)', () => {
  it.each(['after_innings_created', 'before_ball', 'after_ball', 'after_innings_totals', 'after_match_state', 'at_commit'])('fails %s: nothing is left behind, not even the innings row', async (point) => {
    const id = await newMatch({ live: true });
    const live = await loadLiveMatch(id);
    const { before } = await failThenRecover(id, live, point, runs(4));
    expect([before.innings.length, before.balls.length, before.state!.lastSeq]).toEqual([0, 0, 0]);
  });
});

describe('mid-innings ball, a wicket', () => {
  it.each(['before_ball', 'after_ball', 'after_innings_totals', 'after_match_state', 'at_commit'])('fails %s: score, wickets, legal balls and sequence are untouched', async (point) => {
    const id = await newMatch({ live: true });
    const { live } = await play(id, [runs(1), runs(2), outcome({ extraType: 'WIDE', extras: 1 })]);
    const { before, ok } = await failThenRecover(id, live, point, outcome({ wicketType: 'BOWLED', dismissedId: live.state.strikerId }));
    expect(before.innings[0]).toMatchObject({ runs: 4, wickets: 0, legalBalls: 2 });
    expect(before.balls).toHaveLength(3);
    expect(ok.match.state).toMatchObject({ runs: 4, wickets: 1, legalBalls: 3 });
  });
});

describe('last ball of an over with an open prediction (prediction scores are written too)', () => {
  it.each(['after_prediction_score', 'after_match_state', 'at_commit'])('fails %s: no prediction score survives', async (point) => {
    const id = await newMatch({ live: true });
    const user = await prisma.user.create({ data: { email: `rollback-${id}@example.com`, name: 'Rollback Fan', passwordHash: 'x' } });
    await prisma.prediction.create({ data: { userId: user.id, matchId: id, innings: 1, over: 1, bucket: '0-5' } });
    const { live } = await play(id, Array(5).fill(runs(0)));
    const { before, ok } = await failThenRecover(id, live, point, runs(1));
    expect(before.scores).toHaveLength(0);
    const after = await prisma.predictionScore.findMany({ where: { prediction: { matchId: id } } });
    expect(after.map((s) => [s.points, s.actualRuns])).toEqual([[10, 1]]);
    expect(ok.settled).toEqual({ innings: 1, over: 1, runs: 1 });
  });
});

describe('the ball that ends the match (the match result is written too)', () => {
  it.each(['after_match_result', 'after_match_state', 'at_commit'])('fails %s: the match stays LIVE with no result', async (point) => {
    const id = await newMatch({ overs: 1, live: true });
    // First innings 6 dots (target 1), then the winning single.
    const { live } = await play(id, Array(6).fill(runs(0)));
    const { before, ok } = await failThenRecover(id, live, point, runs(1));
    expect([before.match!.status, before.match!.result, before.match!.completedAt]).toEqual(['LIVE', null, null]);
    expect(ok.match.state.matchComplete).toBe(true);
    const match = await prisma.match.findUniqueOrThrow({ where: { id } });
    expect([match.status, match.result, match.winnerTeamId]).toEqual(['COMPLETED', ok.match.state.result, ok.match.state.winnerTeamId]);
  });
});

describe('concurrency', () => {
  it('five simultaneous requests while every attempt fails at commit: none is stored, the sequence is not consumed', async () => {
    const id = await newMatch({ live: true });
    const { live } = await play(id, [runs(1)]);
    const before = await snapshot(id);
    await failAt(id, 'at_commit');
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => playDelivery(live, null, runs(2))));
    expect(results.every((r) => r.status === 'rejected' && /injected failure at at_commit/.test(String(r.reason)))).toBe(true);
    expect(await snapshot(id)).toEqual(before);
    await clear(id);
    const played = await Promise.all(Array.from({ length: 5 }, () => playDelivery(live, null, runs(2))));
    expect(played.map((r) => ('stopped' in r ? r.stopped : 'played')).sort()).toEqual(['STALE', 'STALE', 'STALE', 'STALE', 'played']);
    const balls = await prisma.ball.findMany({ where: { matchId: id }, orderBy: { seq: 'asc' } });
    expect(balls.map((b) => [b.seq, b.totalRuns])).toEqual([[1, 1], [2, 2]]);
  });
  it('a failing delivery does not hold the match: a fresh delivery right after it succeeds', async () => {
    const id = await newMatch({ live: true });
    const live = await loadLiveMatch(id);
    await failAt(id, 'after_ball');
    const failing = playDelivery(live, null, runs(6));
    await expect(failing).rejects.toThrow('injected failure at after_ball');
    await clear(id);
    const ok = await playDelivery(live, null, runs(6));
    expect('stopped' in ok ? ok.stopped : ok.event.seq).toBe(1);
  });
});

describe('controls: the harness can see partial writes, and at_commit really fires at commit', () => {
  it('the same failure without a transaction leaves a partial write, and the snapshot comparison catches it', async () => {
    const id = await newMatch({ live: true });
    const { live } = await play(id, [runs(1)]);
    const before = await snapshot(id);
    const ball = await prisma.ball.findFirstOrThrow({ where: { matchId: id, seq: 1 } });
    await failAt(id, 'after_innings_totals');
    // Two separate auto-committed writes, as code without a transaction would do: the first one stays.
    const { id: _drop, createdAt: _c, ...copy } = ball;
    await prisma.ball.create({ data: { ...copy, seq: 2 } as never });
    await expect(prisma.matchInnings.update({ where: { matchId_number: { matchId: id, number: 1 } }, data: { runs: 99 } })).rejects.toThrow('injected failure at after_innings_totals');
    const after = await snapshot(id);
    expect(after).not.toEqual(before);
    expect([after.balls.length, after.innings[0].runs, after.state!.lastSeq]).toEqual([2, 1, 1]);
    await clear(id);
    expect(live.lastSeq).toBe(1);
  });
  it('at_commit fires only after every statement of the transaction has succeeded', async () => {
    const id = await newMatch({ live: true });
    await failAt(id, 'at_commit');
    const reached: string[] = [];
    await expect(prisma.$transaction(async (tx) => {
      await tx.matchState.update({ where: { matchId: id }, data: { lastSeq: 77 } });
      reached.push('update done');
      await tx.ball.count({ where: { matchId: id } });
      reached.push('last statement done');
    })).rejects.toThrow('injected failure at at_commit');
    expect(reached).toEqual(['update done', 'last statement done']);
    expect((await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } })).lastSeq).toBe(0);
    await clear(id);
  });
});
