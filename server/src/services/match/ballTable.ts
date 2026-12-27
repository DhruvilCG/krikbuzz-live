import type { BallEvent, LiveState, Trajectory } from '@krikbuzz/shared';
import { Prisma, prisma } from '../../utils/prisma';

const player = { select: { id: true, name: true, hand: true } } as const;
export const ballInclude = { striker: player, nonStriker: player, bowler: player, dismissed: player, fielder: player } satisfies Prisma.BallInclude;
type BallRow = Prisma.BallGetPayload<{ include: typeof ballInclude }>;

export function toBallEvent(b: BallRow): BallEvent {
  return {
    type: 'ball', seq: b.seq, matchId: b.matchId, innings: b.innings, over: b.over, ball: b.ball,
    overDisplay: `${b.over - 1}.${b.ball}`,
    striker: b.striker, nonStriker: b.nonStriker, bowler: b.bowler,
    batterRuns: b.batterRuns, extras: b.extras, extraType: b.extraType, totalRuns: b.totalRuns, runsRun: b.runsRun,
    isLegal: b.isLegal, isWicket: b.isWicket, wicketType: b.wicketType, dismissed: b.dismissed, fielder: b.fielder,
    isFreeHit: b.isFreeHit, runOutCrossed: b.runOutCrossed,
    deliveryType: b.deliveryType as BallEvent['deliveryType'], shotType: b.shotType as BallEvent['shotType'],
    trajectory: b.trajectory as unknown as Trajectory, animation: b.animation as BallEvent['animation'],
    state: b.stateAfter as unknown as LiveState, createdAt: b.createdAt.toISOString(),
  };
}

/** Deliveries after `since` from the live table, ascending. Most callers want ballsSince. */
export async function ballsFromTable(matchId: string, since = 0): Promise<BallEvent[]> {
  const rows = await prisma.ball.findMany({ where: { matchId, seq: { gt: since } }, orderBy: { seq: 'asc' }, include: ballInclude });
  return rows.map(toBallEvent);
}
