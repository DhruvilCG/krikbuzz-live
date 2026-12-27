import { env } from '../../config/env';
import { prisma } from '../../utils/prisma';
import { createMatch } from '../match/matchService';

const UPCOMING_TARGET = 3;
const RESULT_LINGER_MS = 30_000;
const FIXTURE_LOCK = 748_201;

/**
 * Keeps the demo populated: one live match and a few upcoming ones. When nothing is live the
 * next fixture is brought forward; its start time is moved to now, so the schedule stays true.
 */
export async function ensureDemoFixtures() {
  const active = await prisma.match.findFirst({ where: { status: { in: ['LIVE', 'PAUSED'] } }, select: { id: true } });
  const upcoming = await prisma.match.count({ where: { status: 'UPCOMING' } });
  if (active && upcoming >= UPCOMING_TARGET) return;

  await prisma.$transaction(async (tx) => {
    // Only one API instance tops up fixtures at a time.
    const [lock] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(${FIXTURE_LOCK}) AS ok`;
    if (!lock.ok) return;
    const teams = await tx.team.findMany({ select: { id: true }, orderBy: { short: 'asc' } });
    if (teams.length < 2) return; // Not seeded.
    const last = await tx.match.findFirst({ where: { status: 'UPCOMING' }, orderBy: { scheduledAt: 'desc' } });
    let at = Math.max(Date.now(), last?.scheduledAt.getTime() ?? 0);
    const total = await tx.match.count();
    for (let i = upcoming; i < UPCOMING_TARGET; i++) {
      at += 90 * 60_000;
      const n = total + i;
      const home = teams[n % teams.length];
      const away = teams[(n + 1 + (Math.floor(n / teams.length) % (teams.length - 1))) % teams.length];
      await createMatch({
        homeTeamId: home.id, awayTeamId: away.id, oversLimit: env.DEMO_OVERS, intervalMs: env.DEMO_BALL_INTERVAL_MS,
        preset: 'BALANCED', isDemo: true, scheduledAt: new Date(at),
      });
    }
    if (!active) {
      const recent = await tx.match.findFirst({ where: { completedAt: { gt: new Date(Date.now() - RESULT_LINGER_MS) } }, select: { id: true } });
      if (recent) return; // Let viewers read the result first.
      const next = await tx.match.findFirst({ where: { status: 'UPCOMING', isDemo: true }, orderBy: { scheduledAt: 'asc' } });
      if (next) await tx.match.update({ where: { id: next.id }, data: { scheduledAt: new Date() } });
    }
  }, { timeout: 15_000 });
}
