/**
 * Background commentary. Generation for a ball starts at once, but lines are stored and
 * published strictly in delivery order. Nothing here is awaited by the match loop.
 */
import type { BallEvent } from '@krikbuzz/shared';
import { forgetPeople, generateCommentary, type CommentaryLine } from '../services/ai/commentaryService';
import { plannedLine, forgetPlans } from '../services/ai/overCommentary';
import { forgetMatch, templateCommentary } from '../services/ai/commentaryTemplates';
import { ballsSince } from '../services/match/ballRepository';
import { eventBus } from '../services/realtime/eventBus';
import { logger } from '../utils/logger';
import { isUniqueViolation, prisma } from '../utils/prisma';

const tails = new Map<string, Promise<void>>();
const history = new Map<string, string[]>();
const MAX_MATCHES = 60;

export function enqueueCommentary(ball: BallEvent) {
  const { matchId } = ball;
  // An over's plan when there is one; otherwise one request for this ball, or the built-in line.
  const line = plannedLine(ball).then((planned) => (planned && planned !== 'none' ? planned : planned === 'none' ? { text: templateCommentary(ball), source: 'template' as const } : generateCommentary(ball, history.get(matchId) ?? [])));
  const job = (tails.get(matchId) ?? Promise.resolve())
    .then(async () => storeWithRetry(ball, await line))
    .catch((err) => logger.error({ err, matchId, seq: ball.seq }, 'commentary job failed'));
  tails.set(matchId, job);
  void job.then(() => {
    if (tails.get(matchId) !== job) return;
    tails.delete(matchId);
    if (ball.state.matchComplete) { history.delete(matchId); forgetMatch(matchId); forgetPlans(matchId); forgetPeople(matchId); }
  });
}

/** Delays between attempts to save a line; a database that stays away longer is covered by the recovery at the next start. */
export const STORE_RETRY_MS = [500, 2000, 5000];

async function storeWithRetry(ball: BallEvent, line: CommentaryLine) {
  for (let attempt = 0; ; attempt++) {
    try { return await store(ball, line); } catch (err) {
      if (attempt >= STORE_RETRY_MS.length) throw err;
      logger.warn({ err: (err as Error).message, matchId: ball.matchId, seq: ball.seq, attempt: attempt + 1 }, 'commentary not saved; retrying');
      await new Promise((r) => setTimeout(r, STORE_RETRY_MS[attempt]));
    }
  }
}

async function store(ball: BallEvent, line: CommentaryLine) {
  const { matchId, seq } = ball;
  history.set(matchId, [...(history.get(matchId) ?? []), ...line.text.split('\n').slice(0, 2)].slice(-12));
  // Bounded like the other per-match caches: a match that never completes (abandoned) would otherwise stay here.
  if (history.size > MAX_MATCHES) history.delete(history.keys().next().value!);
  const row = await prisma.ball.findUniqueOrThrow({ where: { matchId_seq: { matchId, seq } }, select: { id: true } });
  try {
    await prisma.commentary.create({ data: { matchId, ballId: row.id, seq, text: line.text, source: line.source, extra: (line.extra ?? undefined) as never } });
  } catch (err) {
    if (isUniqueViolation(err)) return;
    throw err;
  }
  eventBus.publish({ type: 'commentary', matchId, ballSeq: seq, ...line });
}

/**
 * At start-up: every match, finished or not, with a ball that has no commentary (its job was
 * lost to a restart or to a database that stayed away). The unique index on the ball keeps a
 * second instance doing the same from writing a line twice.
 */
export async function recoverCommentary(only?: string[]): Promise<string[]> {
  // `only` limits the scan to given matches (tests share one database); the server scans everything.
  const rows = only
    ? await prisma.$queryRaw<{ matchId: string }[]>`SELECT DISTINCT b."matchId" FROM "Ball" b LEFT JOIN "Commentary" c ON c."ballId" = b.id WHERE c.id IS NULL AND b."matchId" = ANY(${only})`
    : await prisma.$queryRaw<{ matchId: string }[]>`SELECT DISTINCT b."matchId" FROM "Ball" b LEFT JOIN "Commentary" c ON c."ballId" = b.id WHERE c.id IS NULL`;
  for (const { matchId } of rows) await backfillCommentary(matchId).catch((err) => logger.error({ err, matchId }, 'commentary backfill failed'));
  return rows.map((r) => r.matchId);
}

/** Fills commentary for balls whose job was lost to a restart. */
export async function backfillCommentary(matchId: string) {
  const missing = new Set((await prisma.ball.findMany({ where: { matchId, commentary: null }, select: { seq: true } })).map((b) => b.seq));
  if (!missing.size) return;
  for (const ball of await ballsSince(matchId)) if (missing.has(ball.seq)) await store(ball, { text: templateCommentary(ball), source: 'template' });
}

export const drainCommentary = async () => { await Promise.all(tails.values()); };

/** How many matches' commentary history is held (diagnostics and tests). */
export const historySize = () => history.size;
