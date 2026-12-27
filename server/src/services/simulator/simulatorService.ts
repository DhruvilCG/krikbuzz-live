/**
 * Match lifecycle. One sequential async loop per live match: the next ball is only scheduled
 * after the previous one has committed, so deliveries can never overlap. The database status
 * is the control plane, and a lease keeps other API instances from running the same match.
 */
import { randomUUID } from 'node:crypto';
import type { MatchStatus } from '@krikbuzz/shared';
import { env } from '../../config/env';
import { conflict, notFound } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { isDatabaseUnavailable, isUniqueViolation, prisma } from '../../utils/prisma';
import { archiveNext } from '../match/archiveService';
import { pruneFollows } from '../notification/notificationService';
import { createMatch, publishStatus, requireMatch } from '../match/matchService';
import { leaderboard } from '../prediction/predictionService';
import { eventBus } from '../realtime/eventBus';
import { bucketFor } from '@krikbuzz/shared';
import { planAhead } from '../ai/overCommentary';
import { currentPhase, finishMatch, onPhase, runInningsBreak, runPreMatch } from './ceremonyService';
import { ensureDemoFixtures } from './demoFixtures';
import { loadLiveMatch, playDelivery, type LiveMatch, type PlayedBall } from './deliveryService';

const RUNNER_ID = randomUUID();

// Commentary for the next over is written while the players walk out, or during the break.
onPhase((matchId, phase) => {
  if (phase === 'WALKOUT' || phase === 'INNINGS_BREAK') loadLiveMatch(matchId).then(planAhead, () => undefined);
});
const START_DELAY_MS = 1500;
const ARCHIVE_EVERY_MS = 60_000;
let lastArchive = 0;

interface Runner { stopping: boolean; wake: () => void; done: Promise<void> }
const runners = new Map<string, Runner>();
let supervisor: NodeJS.Timeout | null = null;
let shuttingDown = false;

type BallListener = (played: PlayedBall) => void;
const ballListeners: BallListener[] = [];
/** Side effects (commentary, notifications) register here; they can never delay a ball. */
export const onBallPlayed = (l: BallListener) => { ballListeners.push(l); };

export const isRunning = (matchId: string) => runners.has(matchId);

async function claimLease(matchId: string): Promise<boolean> {
  const { count } = await prisma.matchState.updateMany({
    where: { matchId, OR: [{ runnerId: null }, { runnerId: RUNNER_ID }, { leaseUntil: null }, { leaseUntil: { lt: new Date() } }] },
    data: { runnerId: RUNNER_ID, leaseUntil: new Date(Date.now() + 20_000) },
  });
  return count === 1;
}

const releaseLease = (matchId: string) =>
  prisma.matchState.updateMany({ where: { matchId, runnerId: RUNNER_ID }, data: { runnerId: null, leaseUntil: null } });

function launch(matchId: string, firstDelayMs: number) {
  if (shuttingDown || runners.has(matchId)) return;
  const runner: Runner = { stopping: false, wake: () => {}, done: Promise.resolve() };
  runners.set(matchId, runner); // Registered synchronously: a second launch is a no-op.
  runner.done = loop(matchId, runner, firstDelayMs)
    .catch((err) => logger.error({ err, matchId }, 'match loop crashed; supervisor will restart it'))
    .finally(() => { runners.delete(matchId); });
}

const sleep = (runner: Runner, ms: number) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, ms);
  runner.wake = () => { clearTimeout(timer); resolve(); };
});

async function loop(matchId: string, runner: Runner, firstDelayMs: number) {
  if (!(await claimLease(matchId))) return;
  logger.info({ matchId }, 'match loop started');
  let live: LiveMatch | null = null;
  let failures = 0;
  await sleep(runner, firstDelayMs);
  const stopped = () => runner.stopping;
  const nap = (ms: number) => sleep(runner, ms);
  if (!runner.stopping && !(await runPreMatch(matchId, nap, stopped).catch((err) => { logger.error({ err, matchId }, 'pre-match failed'); return true; }))) {
    await releaseLease(matchId).catch(() => undefined);
    return;
  }
  // A restart during the innings break carries on with the break.
  if ((await currentPhase(matchId)).phase === 'INNINGS_BREAK') await runInningsBreak(matchId, nap, stopped);
  // Normally planned during the walk-out; this covers a match started without the ceremony.
  if (!runner.stopping) await loadLiveMatch(matchId).then(planAhead, () => undefined);
  while (!runner.stopping) {
    try {
      live ??= await loadLiveMatch(matchId);
      const result = await playDelivery(live, RUNNER_ID);
      if ('stopped' in result) {
        if (result.stopped === 'STALE') { live = null; continue; }
        break;
      }
      failures = 0;
      live = result.match;
      announce(result);
      if (result.event.state.matchComplete) {
        await finishMatch(matchId).catch((err) => logger.error({ err, matchId }, 'result phase failed'));
        break;
      }
      await sleep(runner, result.delayMs);
      if (result.event.state.inningsComplete && result.event.innings === 1) await runInningsBreak(matchId, nap, stopped);
    } catch (err) {
      failures += 1;
      live = null;
      if (isDatabaseUnavailable(err)) logger.warn({ matchId, failures }, 'database unavailable; the match waits for it');
      else logger.error({ err, matchId, failures }, 'delivery failed; retrying');
      await claimLease(matchId).catch(() => false);
      await sleep(runner, Math.min(10_000, 500 * 2 ** failures));
    }
  }
  await releaseLease(matchId).catch(() => undefined);
  logger.info({ matchId }, 'match loop stopped');
}

function announce(p: PlayedBall) {
  const { matchId } = p.match.setup;
  planAhead(p.match);
  if (p.startedOver) eventBus.publish({ type: 'over_lock', matchId, ...p.startedOver });
  eventBus.publish({ ...p.event, nextInMs: p.delayMs, emittedAt: Date.now() });
  if (p.event.state.matchComplete) publishStatus(matchId, 'COMPLETED', p.event.state.result);
  if (p.settled) {
    const { innings, over, runs } = p.settled;
    leaderboard(matchId)
      .then((rows) => eventBus.publish({ type: 'leaderboard', matchId, innings, over, overRuns: runs, bucket: bucketFor(runs), leaderboard: rows }))
      .catch((err) => logger.error({ err, matchId }, 'leaderboard broadcast failed'));
  }
  for (const l of ballListeners) {
    try { l(p); } catch (err) { logger.error({ err }, 'ball listener failed'); }
  }
}

/**
 * Atomic status change. Returns false when another request got there first. It takes the same
 * match-state lock as a delivery, so a ball being saved finishes first (and a pause or stop then
 * sees its result), or sees the new status and is not saved: never a ball after a pause or stop.
 */
async function transition(id: string, from: MatchStatus[], to: MatchStatus, extra = {}) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "MatchState" WHERE "matchId" = ${id} FOR UPDATE`;
    const { count } = await tx.match.updateMany({ where: { id, status: { in: from } }, data: { status: to, ...extra } });
    return count === 1;
  });
}

export async function startMatch(id: string) {
  await requireMatch(id);
  if (await transition(id, ['UPCOMING'], 'LIVE', { startedAt: new Date() })) {
    publishStatus(id, 'LIVE');
    launch(id, Math.min(START_DELAY_MS, (await requireMatch(id)).intervalMs));
  } else if (await transition(id, ['PAUSED'], 'LIVE')) {
    publishStatus(id, 'LIVE');
    launch(id, 500);
  } else {
    const { status } = await requireMatch(id);
    if (status !== 'LIVE') throw conflict('This match has finished. Restart it to play a rematch.', 'MATCH_FINISHED');
    launch(id, 500); // Already live: idempotent.
  }
}

export async function pauseMatch(id: string) {
  const m = await requireMatch(id);
  if (await transition(id, ['LIVE'], 'PAUSED')) {
    publishStatus(id, 'PAUSED');
    // Wait for the loop to end so a quick resume starts a fresh one.
    const r = runners.get(id);
    if (r) { r.stopping = true; r.wake(); await r.done; }
  } else if (m.status !== 'PAUSED') throw conflict('Only a live match can be paused.', 'NOT_LIVE');
}

export async function stopMatch(id: string) {
  await requireMatch(id);
  if (!(await transition(id, ['LIVE', 'PAUSED', 'UPCOMING'], 'ABANDONED', { completedAt: new Date(), result: 'Match abandoned' }))) {
    throw conflict('This match has already finished.', 'MATCH_FINISHED');
  }
  publishStatus(id, 'ABANDONED', 'Match abandoned');
  await finishMatch(id).catch(() => undefined);
  const r = runners.get(id);
  if (r) { r.stopping = true; r.wake(); await r.done; }
}

/**
 * A restart is a rematch: a new match with the same settings. Delivery history, predictions
 * and points of the original stay intact, and sequence numbers are never reused.
 *
 * A match has at most one rematch (a unique link in the database), so a repeated or simultaneous
 * request gets the same rematch rather than another one.
 */
export async function restartMatch(id: string) {
  const m = await requireMatch(id);
  if (m.status === 'LIVE' || m.status === 'PAUSED') throw conflict('Stop the match before restarting it.', 'MATCH_IN_PROGRESS');
  if (m.status === 'UPCOMING') throw conflict('This match has not started yet.', 'NOT_STARTED');
  const existing = async () => {
    const r = await prisma.match.findUniqueOrThrow({ where: { rematchOfId: id }, select: { id: true, status: true } });
    if (r.status === 'UPCOMING') await startMatch(r.id); // created by a request that has not started it yet
    return r.id;
  };
  if (await prisma.match.count({ where: { rematchOfId: id } })) return existing();
  try {
    const next = await createMatch({
      homeTeamId: m.homeTeamId, awayTeamId: m.awayTeamId, oversLimit: m.oversLimit, intervalMs: m.intervalMs,
      preset: m.preset as never, venue: m.venue, isDemo: m.isDemo, rematchOfId: id,
    });
    await startMatch(next.id);
    return next.id;
  } catch (err) {
    if (isUniqueViolation(err)) return existing(); // another request created it a moment ago
    throw err;
  }
}

/** Restarts orphaned live matches, starts fixtures that are due, and keeps the demo running. */
async function supervise() {
  const now = new Date();
  const orphans = await prisma.match.findMany({
    where: { status: 'LIVE', state: { OR: [{ runnerId: null }, { runnerId: RUNNER_ID }, { leaseUntil: { lt: now } }] } }, select: { id: true },
  });
  for (const { id } of orphans) launch(id, 1000);
  // Fixtures wait their turn when enough matches are live. An admin can always start one.
  const slots = env.MAX_LIVE_MATCHES - (await prisma.match.count({ where: { status: 'LIVE' } }));
  const due = slots > 0 ? await prisma.match.findMany({ where: { status: 'UPCOMING', scheduledAt: { lte: now } }, orderBy: { scheduledAt: 'asc' }, take: slots, select: { id: true } }) : [];
  for (const { id } of due) await startMatch(id);
  if (env.DEMO_MODE) await ensureDemoFixtures();
  if (now.getTime() - lastArchive > ARCHIVE_EVERY_MS) { lastArchive = now.getTime(); await archiveNext(); await pruneFollows(); }
}

export function startSupervisor() {
  shuttingDown = false;
  const tick = async () => {
    try { await supervise(); } catch (err) {
      if (isDatabaseUnavailable(err)) logger.warn('database unavailable; scheduling paused');
      else logger.error({ err }, 'supervisor tick failed');
    }
    if (!shuttingDown) supervisor = setTimeout(tick, 3000);
  };
  void tick();
}

export async function stopSimulator() {
  shuttingDown = true;
  if (supervisor) clearTimeout(supervisor);
  const active = [...runners.values()];
  for (const r of active) { r.stopping = true; r.wake(); }
  await Promise.all(active.map((r) => r.done));
}

export async function simulationStatus(id: string) {
  const m = await prisma.match.findUnique({ where: { id }, include: { state: true } });
  if (!m) throw notFound('Match');
  const lease = m.state?.leaseUntil;
  return { matchId: id, status: m.status, running: m.status === 'LIVE' && (isRunning(id) || (!!lease && lease > new Date())), lastSeq: m.state?.lastSeq ?? 0, intervalMs: m.intervalMs };
}
