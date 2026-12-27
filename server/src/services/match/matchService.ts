import type { LiveState, MatchDetail, MatchPhase, PhaseData, MatchSummary, Scorecard, StatusEvent } from '@krikbuzz/shared';
import type { MatchSetup, SimPlayer } from '../../engine/scoring';
import { buildInnings } from '../../engine/stats';
import type { Preset } from '../../config/probabilities';
import { AppError, badRequest, conflict, notFound } from '../../utils/errors';
import { Prisma, prisma } from '../../utils/prisma';
import { eventBus } from '../realtime/eventBus';
import { viewerCount } from '../realtime';
import { ballsSince } from './ballRepository';

const summaryInclude = { homeTeam: true, awayTeam: true, state: true } satisfies Prisma.MatchInclude;
type SummaryRow = Prisma.MatchGetPayload<{ include: typeof summaryInclude }>;

export function toSummary(m: SummaryRow): MatchSummary {
  const toss = m.tossWinnerId ? (m.tossWinnerId === m.homeTeamId ? m.homeTeam : m.awayTeam) : null;
  return {
    id: m.id, title: m.title, venue: m.venue, status: m.status, isDemo: m.isDemo, home: m.homeTeam, away: m.awayTeam,
    oversLimit: m.oversLimit, intervalMs: m.intervalMs, preset: m.preset, scheduledAt: m.scheduledAt.toISOString(),
    startedAt: m.startedAt?.toISOString() ?? null, completedAt: m.completedAt?.toISOString() ?? null,
    tossText: toss ? `${toss.name} won the toss and chose to ${m.tossDecision}` : null,
    lastSeq: m.state?.lastSeq ?? 0, state: (m.state?.live as unknown as LiveState) ?? null,
    result: m.result, winnerTeamId: m.winnerTeamId,
  };
}

/** Live and paused matches first, then the soonest upcoming, then recent results. */
export async function listMatches(): Promise<MatchSummary[]> {
  const [active, upcoming, done] = await Promise.all([
    prisma.match.findMany({ where: { status: { in: ['LIVE', 'PAUSED'] } }, include: summaryInclude, orderBy: [{ status: 'asc' }, { startedAt: 'desc' }] }),
    prisma.match.findMany({ where: { status: 'UPCOMING' }, include: summaryInclude, orderBy: { scheduledAt: 'asc' }, take: 20 }),
    prisma.match.findMany({ where: { status: { in: ['COMPLETED', 'ABANDONED'] } }, include: summaryInclude, orderBy: { completedAt: 'desc' }, take: 20 }),
  ]);
  return [...active.map((m) => ({ ...toSummary(m), viewers: viewerCount(m.id) })), ...upcoming.map(toSummary), ...done.map(toSummary)];
}

export async function getMatch(id: string, viewers: number): Promise<MatchDetail> {
  const m = await prisma.match.findUnique({
    where: { id },
    include: {
      state: true, innings: { orderBy: { number: 'asc' } },
      homeTeam: { include: { players: { orderBy: { battingOrder: 'asc' } } } },
      awayTeam: { include: { players: { orderBy: { battingOrder: 'asc' } } } },
    },
  });
  if (!m) throw notFound('Match');
  const pom = [...m.homeTeam.players, ...m.awayTeam.players].find((p) => p.id === m.playerOfMatchId);
  const { players: hp, ...home } = m.homeTeam;
  const { players: ap, ...away } = m.awayTeam;
  // Simulation ratings are internal tuning values and are not exposed.
  const squad = (ps: typeof hp) => ps.map(({ battingSkill: _b, bowlingSkill: _w, ...p }) => p);
  return {
    ...toSummary({ ...m, homeTeam: home, awayTeam: away }),
    squads: { [home.id]: squad(hp), [away.id]: squad(ap) },
    summaries: m.innings.filter((i) => i.summary).map((i) => ({ innings: i.number, text: i.summary!, source: i.summarySource ?? 'template' })),
    viewers,
    phase: { phase: (m.state?.phase ?? 'PRE') as MatchPhase['phase'], endsAt: m.state?.phaseEndsAt?.toISOString() ?? null, data: (m.state?.phaseData as PhaseData | null) ?? {} },
    playerOfMatch: pom ? { id: pom.id, name: pom.name, teamId: pom.teamId } : null,
  };
}

export async function requireMatch(id: string) {
  const m = await prisma.match.findUnique({ where: { id } });
  if (!m) throw notFound('Match');
  return m;
}

/**
 * Tosses the coin if nobody has yet: the visiting captain calls. Deterministic from the
 * match seed, and only ever written once.
 */
export async function ensureToss(matchId: string) {
  const m = await prisma.match.findUnique({ where: { id: matchId } });
  if (!m) throw notFound('Match');
  if (m.tossWinnerId) return m;
  const call = m.seed & 8 ? 'heads' : 'tails';
  const homeWins = m.seed % 2 === 1;
  await prisma.match.updateMany({
    where: { id: matchId, tossWinnerId: null },
    data: { tossWinnerId: homeWins ? m.homeTeamId : m.awayTeamId, tossDecision: m.seed % 5 < 3 ? 'bat' : 'bowl', tossCall: call },
  });
  return prisma.match.findUniqueOrThrow({ where: { id: matchId } });
}

/** Engine setup with teams ordered by who bats first, as fixed by the toss. */
export async function loadSetup(matchId: string): Promise<{ setup: MatchSetup; preset: Preset; seed: number; intervalMs: number }> {
  await ensureToss(matchId);
  const players = { players: { orderBy: { battingOrder: 'asc' as const } } };
  const m = await prisma.match.findUnique({ where: { id: matchId }, include: { homeTeam: { include: players }, awayTeam: { include: players } } });
  if (!m) throw notFound('Match');
  const homeFirst = (m.tossWinnerId === m.homeTeamId) === (m.tossDecision === 'bat');
  const side = (t: typeof m.homeTeam) => ({ id: t.id, name: t.name, players: t.players as SimPlayer[] });
  const [home, away] = [side(m.homeTeam), side(m.awayTeam)];
  return {
    setup: { matchId, oversLimit: m.oversLimit, teams: homeFirst ? [home, away] : [away, home] },
    preset: m.preset as Preset, seed: m.seed, intervalMs: m.intervalMs,
  };
}

const cards = new Map<string, Scorecard>();

export async function getScorecard(matchId: string): Promise<Scorecard> {
  const m = await prisma.match.findUnique({ where: { id: matchId }, include: { state: true } });
  if (!m) throw notFound('Match');
  const lastSeq = m.state?.lastSeq ?? 0;
  const cached = cards.get(matchId);
  // Completed deliveries never change, so (lastSeq, status) identifies a card exactly.
  if (cached && cached.lastSeq === lastSeq && cached.status === m.status) return cached;

  const balls = await ballsSince(matchId);
  const { setup } = await loadSetup(matchId);
  const innings = [1, 2].filter((n) => balls.some((b) => b.innings === n)).map((n) => {
    const team = setup.teams[n - 1];
    const target = balls.find((b) => b.innings === n)!.state.target;
    return buildInnings({ innings: n, teamId: team.id, teamName: team.name, target, squad: team.players }, balls);
  });
  const card: Scorecard = { matchId, lastSeq: balls[balls.length - 1]?.seq ?? 0, status: m.status, result: m.result, innings };
  cards.set(matchId, card);
  if (cards.size > 100) cards.delete(cards.keys().next().value!);
  return card;
}

export interface MatchInput {
  homeTeamId: string; awayTeamId: string; oversLimit: number; intervalMs: number; preset: Preset;
  venue?: string; scheduledAt?: Date; isDemo?: boolean; seed?: number;
  /** The finished match this one replays (unique: one rematch per match). */
  rematchOfId?: string;
  /** Refuse a duplicate fixture (admin requests). The scheduler and rematches plan their own. */
  rejectDuplicates?: boolean;
}

type Db = Prisma.TransactionClient | typeof prisma;

/** A team id in a request body that matches no team is a bad request, not a missing page. */
async function findTeams(db: Db, homeId: string, awayId: string) {
  const teams = await db.team.findMany({ where: { id: { in: [homeId, awayId] } }, include: { _count: { select: { players: true } } } });
  const missing = [['homeTeamId', homeId], ['awayTeamId', awayId]].filter(([, id]) => !teams.some((t) => t.id === id));
  if (missing.length) throw new AppError(400, 'UNKNOWN_TEAM', 'That team does not exist.', missing.map(([field]) => ({ field, message: 'That team does not exist.' })));
  return { home: teams.find((t) => t.id === homeId)!, away: teams.find((t) => t.id === awayId)! };
}

/** Two fixtures between the same teams this close together are treated as a duplicate. */
export const CLASH_WINDOW_MS = 2 * 3_600_000;
async function assertNoClash(db: Db, homeId: string, awayId: string, at: Date, exceptId?: string) {
  const clash = await db.match.findFirst({
    where: {
      id: exceptId ? { not: exceptId } : undefined, status: { in: ['UPCOMING', 'LIVE', 'PAUSED'] },
      OR: [{ homeTeamId: homeId, awayTeamId: awayId }, { homeTeamId: awayId, awayTeamId: homeId }],
      scheduledAt: { gte: new Date(at.getTime() - CLASH_WINDOW_MS), lte: new Date(at.getTime() + CLASH_WINDOW_MS) },
    },
    select: { id: true, title: true, status: true },
  });
  if (clash) throw new AppError(409, 'DUPLICATE_MATCH', `${clash.title} is already ${clash.status === 'UPCOMING' ? 'scheduled' : 'being played'} within two hours of that time. Choose another time or other teams.`, { matchId: clash.id });
}
/** Serialises fixture checks so two requests at the same moment cannot both pass them. */
const lockFixtures = (tx: Prisma.TransactionClient) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('krikbuzz:fixtures'))`;

export async function createMatch(input: MatchInput) {
  if (input.homeTeamId === input.awayTeamId) throw badRequest('Choose two different teams.');
  const scheduledAt = input.scheduledAt ?? new Date();
  return prisma.$transaction(async (tx) => {
    const { home, away } = await findTeams(tx, input.homeTeamId, input.awayTeamId);
    if (home._count.players !== 11 || away._count.players !== 11) throw badRequest('Both teams need exactly 11 players.');
    if (input.rejectDuplicates) { await lockFixtures(tx); await assertNoClash(tx, home.id, away.id, scheduledAt); }
    return createRow(tx, input, home, away, scheduledAt);
  });
}

function createRow(db: Db, input: MatchInput, home: { id: string; short: string; city: string }, away: { id: string; short: string }, scheduledAt: Date) {
  const seed = input.seed ?? Math.floor(Math.random() * 2 ** 31);
  return db.match.create({
    data: {
      title: `${home.short} vs ${away.short}`, venue: input.venue || `${home.city} Arena`, homeTeamId: home.id, awayTeamId: away.id,
      oversLimit: input.oversLimit, intervalMs: input.intervalMs, preset: input.preset, seed, isDemo: input.isDemo ?? false, rematchOfId: input.rematchOfId,
      scheduledAt,
      state: { create: {} },
    },
  });
}

export async function updateMatchSettings(id: string, patch: Partial<Pick<MatchInput, 'oversLimit' | 'intervalMs' | 'preset' | 'homeTeamId' | 'awayTeamId' | 'venue' | 'scheduledAt'>>) {
  const m = await requireMatch(id);
  if (m.status === 'COMPLETED' || m.status === 'ABANDONED') throw conflict('This match has finished.', 'MATCH_FINISHED');
  const structural = patch.oversLimit !== undefined || patch.homeTeamId !== undefined || patch.awayTeamId !== undefined || patch.scheduledAt !== undefined;
  if (structural && m.status !== 'UPCOMING') throw conflict('Teams, overs and the start time can only change before the match starts.', 'MATCH_STARTED');
  const homeId = patch.homeTeamId ?? m.homeTeamId;
  const awayId = patch.awayTeamId ?? m.awayTeamId;
  if (homeId === awayId) throw badRequest('Choose two different teams.');
  const data: Prisma.MatchUncheckedUpdateInput = { ...patch };
  await prisma.$transaction(async (tx) => {
    if (patch.homeTeamId || patch.awayTeamId) {
      const { home, away } = await findTeams(tx, homeId, awayId);
      data.title = `${home.short} vs ${away.short}`;
    }
    if (patch.homeTeamId || patch.awayTeamId || patch.scheduledAt) {
      await lockFixtures(tx);
      await assertNoClash(tx, homeId, awayId, patch.scheduledAt ?? m.scheduledAt, id);
    }
    // Conditional write: a match that starts while the form is open keeps its original teams, overs and time.
    const { count } = await tx.match.updateMany({ where: { id, status: structural ? 'UPCOMING' : m.status }, data });
    if (!count) throw conflict('The match changed state. Reload and try again.', 'MATCH_STATE_CHANGED');
  });
  return requireMatch(id);
}

export function publishStatus(matchId: string, status: StatusEvent['status'], result: string | null = null) {
  eventBus.publish({ type: 'status', matchId, status, result });
}
