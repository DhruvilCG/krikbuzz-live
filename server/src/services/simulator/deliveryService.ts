/**
 * Plays exactly one delivery inside one database transaction: over lock, ball, innings
 * totals, live state, prediction settlement and match result commit together or not at all.
 */
import type { BallEvent } from '@krikbuzz/shared';
import { DWELL_MS, type Preset } from '../../config/probabilities';
import { env } from '../../config/env';
import { chooseBowler, planDelivery } from '../../engine/generator';
import { rngFor } from '../../engine/rng';
import {
  applyDelivery, battingTeam, beginOver, bowlingTeam, nextInnings, replayDeliveries, toLiveState,
  type EngineState, type MatchSetup, type Outcome,
} from '../../engine/scoring';
import { Prisma, prisma } from '../../utils/prisma';
import { ballInclude, toBallEvent } from '../match/ballRepository';
import { loadSetup } from '../match/matchService';
import { settleOver } from '../prediction/predictionService';

/** In-memory copy of a match. Disposable: always rebuilt from stored deliveries. */
export interface LiveMatch { setup: MatchSetup; preset: Preset; seed: number; intervalMs: number; state: EngineState; lastSeq: number }

export async function loadLiveMatch(matchId: string): Promise<LiveMatch> {
  const base = await loadSetup(matchId);
  const balls = await prisma.ball.findMany({
    where: { matchId }, orderBy: { seq: 'asc' },
    select: { seq: true, innings: true, bowlerId: true, batterRuns: true, extras: true, extraType: true, runsRun: true, wicketType: true, dismissedId: true, fielderId: true, runOutCrossed: true },
  });
  return { ...base, state: replayDeliveries(base.setup, balls), lastSeq: balls[balls.length - 1]?.seq ?? 0 };
}

export interface PlayedBall { match: LiveMatch; event: BallEvent; startedOver: { innings: number; over: number } | null; settled: { innings: number; over: number; runs: number } | null; delayMs: number }
export type PlayResult = PlayedBall | { stopped: 'NOT_LIVE' | 'LEASE_LOST' | 'STALE' };

export function delayAfter(e: BallEvent, intervalMs: number): number {
  if (!env.BROADCAST_DWELL) return intervalMs;
  let extra = 0;
  if (e.isWicket) extra = DWELL_MS.wicket;
  else if (e.animation === 'SIX' || (e.animation === 'NO_BALL' && e.batterRuns === 6)) extra = DWELL_MS.six;
  else if (e.animation === 'FOUR') extra = DWELL_MS.four;
  // With the ceremony on, the innings break is its own phase.
  if (e.state.inningsComplete && !env.CEREMONY) extra += DWELL_MS.innings;
  else if (e.state.overComplete) extra += DWELL_MS.over;
  return intervalMs + extra;
}

/**
 * The pure part of a delivery: what the next ball will be. playDelivery commits it; preview
 * uses the very same function to look ahead, so the two can never disagree.
 */
export function stepDelivery(setup: MatchSetup, current: EngineState, seed: number, seq: number, preset: Preset, forced?: Outcome) {
  const rng = rngFor(seed, seq);
  let before = current;
  if (before.inningsComplete && before.innings === 1) before = nextInnings(setup, before);
  let startedOver: PlayedBall['startedOver'] = null;
  if (!before.bowlerId) {
    before = beginOver(setup, before, chooseBowler(setup, before, rng));
    startedOver = { innings: before.innings, over: Math.floor(before.legalBalls / 6) + 1 };
  }
  const plan = planDelivery(setup, before, preset, rng);
  const outcome = forced ?? plan.outcome;
  const { state, applied } = applyDelivery(setup, before, outcome);
  return { before, startedOver, plan, outcome, state, applied };
}

/**
 * The rest of the current over (or the whole next one), worked out in private. Nothing here
 * is stored or published: viewers only ever see a ball once it has been bowled.
 */
export function previewOver(live: LiveMatch, preset: Preset): BallEvent[] {
  const { setup, seed } = live;
  const players = new Map(setup.teams.flatMap((t) => t.players).map((p) => [p.id, { id: p.id, name: p.name, hand: p.hand }]));
  const ref = (id: string | null) => (id ? players.get(id)! : null);
  const out: BallEvent[] = [];
  let state = live.state;
  if (state.matchComplete) return out;
  for (let seq = live.lastSeq + 1; out.length < 14; seq++) {
    const step = stepDelivery(setup, state, seed, seq, preset);
    const a = step.applied;
    out.push({
      type: 'ball', seq, matchId: setup.matchId, innings: a.innings, over: a.over, ball: a.ball, overDisplay: a.overDisplay,
      striker: ref(a.strikerId)!, nonStriker: ref(a.nonStrikerId)!, bowler: ref(a.bowlerId)!,
      batterRuns: step.outcome.batterRuns, extras: step.outcome.extras, extraType: step.outcome.extraType, totalRuns: a.totalRuns, runsRun: step.outcome.runsRun,
      isLegal: a.isLegal, isWicket: !!step.outcome.wicketType, wicketType: step.outcome.wicketType, dismissed: ref(step.outcome.dismissedId), fielder: ref(step.outcome.fielderId),
      isFreeHit: a.isFreeHit, runOutCrossed: step.outcome.runOutCrossed ?? null, deliveryType: step.plan.deliveryType, shotType: step.plan.shotType, trajectory: step.plan.trajectory, animation: step.plan.animation,
      state: toLiveState(setup, step.state), createdAt: '',
    });
    state = step.state;
    if (a.overComplete || state.inningsComplete) break;
  }
  return out;
}

/** Identifies what happened on a ball, to check a preview against the real thing. */
export const ballSignature = (b: BallEvent) =>
  [b.seq, b.innings, b.striker.id, b.bowler.id, b.batterRuns, b.extras, b.extraType, b.wicketType, b.dismissed?.id, b.shotType].join('|');

/** `forced` lets tests and fixtures dictate an outcome while keeping every other guarantee. */
export async function playDelivery(live: LiveMatch, runnerId: string | null, forced?: Outcome): Promise<PlayResult> {
  const { setup } = live;
  const { matchId } = setup;
  return prisma.$transaction(async (tx): Promise<PlayResult> => {
    const [row] = await tx.$queryRaw<{ lastSeq: number; runnerId: string | null }[]>`
      SELECT "lastSeq", "runnerId" FROM "MatchState" WHERE "matchId" = ${matchId} FOR UPDATE`;
    const match = await tx.match.findUniqueOrThrow({ where: { id: matchId }, select: { status: true, intervalMs: true, preset: true } });
    if (match.status !== 'LIVE') return { stopped: 'NOT_LIVE' };
    if (row.runnerId !== runnerId) return { stopped: 'LEASE_LOST' };
    if (row.lastSeq !== live.lastSeq) return { stopped: 'STALE' };

    const seq = row.lastSeq + 1;
    const { before: s, startedOver, plan, outcome, state, applied } = stepDelivery(live.setup, live.state, live.seed, seq, match.preset as Preset, forced);
    const liveState = toLiveState(setup, state) as unknown as Prisma.InputJsonValue;

    if (applied.innings > 0 && s.legalBalls === 0 && s.overBalls.length === 0) {
      await tx.matchInnings.upsert({
        where: { matchId_number: { matchId, number: s.innings } }, update: {},
        create: { matchId, number: s.innings, battingTeamId: battingTeam(setup, s.innings).id, bowlingTeamId: bowlingTeam(setup, s.innings).id, target: s.target },
      });
    }
    const ball = await tx.ball.create({
      data: {
        matchId, seq, innings: applied.innings, over: applied.over, ball: applied.ball,
        strikerId: applied.strikerId, nonStrikerId: applied.nonStrikerId, bowlerId: applied.bowlerId,
        batterRuns: outcome.batterRuns, extras: outcome.extras, extraType: outcome.extraType, totalRuns: applied.totalRuns,
        runsRun: outcome.runsRun, isLegal: applied.isLegal, isWicket: !!outcome.wicketType, wicketType: outcome.wicketType,
        dismissedId: outcome.dismissedId, fielderId: outcome.fielderId, runOutCrossed: outcome.runOutCrossed ?? null, isFreeHit: applied.isFreeHit,
        deliveryType: plan.deliveryType, shotType: plan.shotType, trajectory: plan.trajectory as unknown as Prisma.InputJsonValue,
        animation: plan.animation, stateAfter: liveState,
      },
      include: ballInclude,
    });
    await tx.matchInnings.update({
      where: { matchId_number: { matchId, number: state.innings } },
      data: { runs: state.runs, wickets: state.wickets, legalBalls: state.legalBalls, completed: state.inningsComplete, completedAt: state.inningsComplete ? new Date() : null },
    });

    const event = toBallEvent(ball);
    const delayMs = delayAfter(event, match.intervalMs);
    // An innings that ends mid-over settles that over on the runs actually scored in it.
    let settled: PlayedBall['settled'] = null;
    if (applied.overComplete || state.inningsComplete) {
      await settleOver(tx, matchId, applied.innings, applied.over, applied.overRuns);
      settled = { innings: applied.innings, over: applied.over, runs: applied.overRuns };
    }
    await tx.matchState.update({
      where: { matchId },
      data: {
        lastSeq: seq, live: liveState,
        ...(startedOver && { startedInnings: startedOver.innings, startedOver: startedOver.over }),
        ...(runnerId && { leaseUntil: new Date(Date.now() + delayMs + 15_000) }),
      },
    });
    if (state.matchComplete) {
      await tx.match.update({ where: { id: matchId }, data: { status: 'COMPLETED', result: state.result, winnerTeamId: state.winnerTeamId, completedAt: new Date() } });
    }
    return { match: { ...live, state, lastSeq: seq }, event, startedOver, settled, delayMs };
  }, { timeout: 15_000, maxWait: 10_000 });
}
