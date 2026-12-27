import { BUCKETS, bucketFor, pointsFor, type Bucket, type LeaderboardRow, type PredictionView } from '@krikbuzz/shared';
import { badRequest, conflict, notFound } from '../../utils/errors';
import { isUniqueViolation, prisma, type Tx } from '../../utils/prisma';

export interface PredictionInput { innings: number; over: number; bucket: Bucket }
interface StateRow { startedInnings: number; startedOver: number }

export const isOverLocked = (s: StateRow, innings: number, over: number) =>
  innings < s.startedInnings || (innings === s.startedInnings && over <= s.startedOver);

/**
 * Records a prediction. The match-state row is locked FOR SHARE, and the simulator starts an
 * over by updating it under FOR UPDATE, so a prediction commits strictly before the over
 * starts or is rejected. The unique index guarantees one prediction per fan per over.
 */
export async function submitPrediction(userId: string, matchId: string, input: PredictionInput): Promise<PredictionView> {
  try {
    const row = await prisma.$transaction(async (tx) => {
      const [state] = await tx.$queryRaw<StateRow[]>`SELECT "startedInnings", "startedOver" FROM "MatchState" WHERE "matchId" = ${matchId} FOR SHARE`;
      const match = await tx.match.findUnique({ where: { id: matchId }, select: { status: true, oversLimit: true } });
      if (!match || !state) throw notFound('Match');
      if (match.status === 'COMPLETED' || match.status === 'ABANDONED') throw conflict('This match has finished.', 'MATCH_FINISHED');
      if (input.over > match.oversLimit) throw badRequest(`This match has ${match.oversLimit} overs per side.`, 'INVALID_OVER');
      if (isOverLocked(state, input.innings, input.over)) {
        throw conflict(`Over ${input.over} has already started. Predictions are locked.`, 'PREDICTION_LOCKED');
      }
      const done = await tx.matchInnings.findUnique({ where: { matchId_number: { matchId, number: input.innings } }, select: { completed: true } });
      if (done?.completed) throw conflict('That innings is over. Predictions are locked.', 'PREDICTION_LOCKED');
      return tx.prediction.create({ data: { userId, matchId, ...input } });
    });
    return { ...input, id: row.id, createdAt: row.createdAt.toISOString(), points: null, actualRuns: null, locked: false };
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict(`You have already predicted over ${input.over}.`, 'PREDICTION_EXISTS');
    throw err;
  }
}

export async function myPredictions(userId: string, matchId: string): Promise<PredictionView[]> {
  const [state, rows] = await Promise.all([
    prisma.matchState.findUnique({ where: { matchId } }),
    prisma.prediction.findMany({ where: { userId, matchId }, include: { score: true }, orderBy: [{ innings: 'desc' }, { over: 'desc' }] }),
  ]);
  if (!state) throw notFound('Match');
  return rows.map((p) => ({
    id: p.id, innings: p.innings, over: p.over, bucket: p.bucket as Bucket, createdAt: p.createdAt.toISOString(),
    points: p.score?.points ?? null, actualRuns: p.score?.actualRuns ?? null, locked: isOverLocked(state, p.innings, p.over),
  }));
}

/** Scores every prediction for a finished over. Safe to run twice: predictionId is unique. */
export async function settleOver(tx: Tx, matchId: string, innings: number, over: number, runs: number): Promise<number> {
  const actual = bucketFor(runs);
  let written = 0;
  for (const bucket of BUCKETS) {
    const open = await tx.prediction.findMany({ where: { matchId, innings, over, bucket, score: null }, select: { id: true } });
    if (!open.length) continue;
    const { count } = await tx.predictionScore.createMany({
      data: open.map((p) => ({ predictionId: p.id, points: pointsFor(bucket, actual), actualRuns: runs })), skipDuplicates: true,
    });
    written += count;
  }
  return written;
}

interface Aggregate { userId: string; name: string; points: number; correct: number; predictions: number; before: number }

const rankBy = (rows: Aggregate[], key: (r: Aggregate) => number) => {
  const values = rows.map(key).sort((a, b) => b - a);
  return new Map(rows.map((r) => [r.userId, values.indexOf(key(r)) + 1]));
};

export async function leaderboard(matchId: string): Promise<LeaderboardRow[]> {
  const rows = await prisma.$queryRaw<Aggregate[]>`
    WITH latest AS (
      SELECT p."innings", p."over" FROM "Prediction" p JOIN "PredictionScore" s ON s."predictionId" = p."id"
      WHERE p."matchId" = ${matchId} ORDER BY p."innings" DESC, p."over" DESC LIMIT 1
    )
    SELECT u."id" AS "userId", u."name",
      COALESCE(SUM(s."points"), 0)::int AS "points",
      COUNT(*) FILTER (WHERE s."points" = 10)::int AS "correct",
      COUNT(*)::int AS "predictions",
      COALESCE(SUM(s."points") FILTER (WHERE (p."innings", p."over") NOT IN (SELECT * FROM latest)), 0)::int AS "before"
    FROM "Prediction" p JOIN "User" u ON u."id" = p."userId" LEFT JOIN "PredictionScore" s ON s."predictionId" = p."id"
    WHERE p."matchId" = ${matchId}
    GROUP BY u."id", u."name"
    ORDER BY "points" DESC, "correct" DESC, "predictions" ASC, MIN(p."createdAt") ASC`;
  const now = rankBy(rows, (r) => r.points);
  const was = rankBy(rows, (r) => r.before);
  return rows.map(({ before: _before, ...r }) => ({ ...r, rank: now.get(r.userId)!, change: was.get(r.userId)! - now.get(r.userId)! }));
}
