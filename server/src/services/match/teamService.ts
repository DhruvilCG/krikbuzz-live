import { round2, runRate } from '@krikbuzz/shared';
import { notFound } from '../../utils/errors';
import { prisma } from '../../utils/prisma';
import { playerTotals, type Totals } from './archiveService';

const playerFields = { id: true, name: true, role: true, hand: true, bowlingStyle: true, battingOrder: true, teamId: true } as const;

export const listTeams = () =>
  prisma.team.findMany({ orderBy: { name: 'asc' }, include: { players: { select: playerFields, orderBy: { battingOrder: 'asc' } } } });

/** Player profile. Totals come from deliveries stored on this platform and nothing else. */
export async function playerProfile(id: string) {
  const player = await prisma.player.findUnique({ where: { id }, select: { ...playerFields, team: true } });
  if (!player) throw notFound('Player');
  const [rows, archived] = await Promise.all([
    prisma.ball.findMany({
      where: { OR: [{ strikerId: id }, { bowlerId: id }, { dismissedId: id }, { fielderId: id }] },
      select: { matchId: true, strikerId: true, bowlerId: true, dismissedId: true, fielderId: true, batterRuns: true, totalRuns: true, runsRun: true, extraType: true, isLegal: true, isWicket: true, wicketType: true },
    }),
    prisma.playerMatchStats.findMany({ where: { playerId: id } }),
  ]);
  const byMatch = new Map<string, typeof rows>();
  for (const r of rows) byMatch.set(r.matchId, [...(byMatch.get(r.matchId) ?? []), r]);
  const recent = [...byMatch.values()].map((balls) => playerTotals(balls).get(id)!);
  const matches: Totals[] = [...recent, ...archived];
  const sum = (k: keyof Totals) => matches.reduce((t, m) => t + m[k], 0);
  const runs = sum('runs');
  const balls = sum('faced');
  const outs = sum('outs');
  const legal = sum('bowled');
  const conceded = sum('conceded');
  return {
    ...player,
    stats: {
      matches: matches.length,
      batting: {
        runs, balls, outs, highest: Math.max(0, ...matches.map((m) => m.runs)),
        average: outs ? round2(runs / outs) : null, strikeRate: balls ? round2((runs * 100) / balls) : null, fours: sum('fours'), sixes: sum('sixes'),
      },
      bowling: { balls: legal, runs: conceded, wickets: sum('wickets'), economy: legal ? runRate(conceded, legal) : null },
      catches: sum('catches'),
    },
  };
}
