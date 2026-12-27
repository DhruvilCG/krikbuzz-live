/**
 * Keeps the database small without losing anything. A live delivery needs indexes, foreign
 * keys and a state snapshot; a finished match only needs to be read back. An hour after the
 * result, its deliveries and commentary move into one compressed row, and the readers below
 * make that invisible to the rest of the application.
 */
import { promisify } from 'node:util';
import { brotliCompress, brotliDecompress, constants } from 'node:zlib';
import type { BallEvent } from '@krikbuzz/shared';
import { env } from '../../config/env';
import { chargedToBowler } from '../../engine/stats';
import { logger } from '../../utils/logger';
import { prisma } from '../../utils/prisma';
import { ballsFromTable } from './ballTable';

const compress = promisify(brotliCompress);
const decompress = promisify(brotliDecompress);
const NOTIFICATION_DAYS = 7;

export interface CommentaryLine { seq: number; text: string; source: string; extra?: unknown }
interface Payload { balls: BallEvent[]; commentary: CommentaryLine[] }

const cache = new Map<string, Promise<Payload | null>>();

/** Decoded archive, or null when the match has not been archived. */
export function readArchive(matchId: string): Promise<Payload | null> {
  let hit = cache.get(matchId);
  if (!hit) {
    hit = prisma.matchArchive.findUnique({ where: { matchId } }).then(async (row) => (row ? (JSON.parse((await decompress(row.payload)).toString()) as Payload) : null));
    cache.set(matchId, hit);
    // Only real archives are remembered: a miss may become a hit later.
    hit.then((p) => { if (!p) cache.delete(matchId); }, () => cache.delete(matchId));
    if (cache.size > 8) cache.delete(cache.keys().next().value!);
  }
  return hit;
}

export interface Totals { runs: number; faced: number; fours: number; sixes: number; outs: number; bowled: number; conceded: number; wickets: number; catches: number }
type TotalsBall = Pick<BallEvent, 'batterRuns' | 'extraType' | 'runsRun' | 'totalRuns' | 'isLegal' | 'isWicket' | 'wicketType'> & { strikerId: string; bowlerId: string; dismissedId: string | null; fielderId: string | null };

/** Batting, bowling and fielding totals per player. */
export function playerTotals(balls: TotalsBall[]): Map<string, Totals> {
  const all = new Map<string, Totals>();
  const of = (id: string) => {
    let t = all.get(id);
    if (!t) all.set(id, (t = { runs: 0, faced: 0, fours: 0, sixes: 0, outs: 0, bowled: 0, conceded: 0, wickets: 0, catches: 0 }));
    return t;
  };
  for (const b of balls) {
    const bat = of(b.strikerId);
    const bowl = of(b.bowlerId);
    bat.runs += b.batterRuns;
    if (b.extraType !== 'WIDE') bat.faced += 1;
    if (b.batterRuns === 4 && b.runsRun === 0) bat.fours += 1;
    if (b.batterRuns === 6 && b.runsRun === 0) bat.sixes += 1;
    if (b.isLegal) bowl.bowled += 1;
    bowl.conceded += chargedToBowler(b);
    if (b.isWicket && b.wicketType !== 'RUN_OUT') bowl.wickets += 1;
    if (b.dismissedId) of(b.dismissedId).outs += 1;
    if (b.fielderId && b.wicketType === 'CAUGHT') of(b.fielderId).catches += 1;
  }
  return all;
}

/** Moves one finished match into the archive. All or nothing, and safe to call twice. */
export async function archiveMatch(matchId: string): Promise<boolean> {
  const balls = await ballsFromTable(matchId);
  const commentary = await prisma.commentary.findMany({ where: { matchId }, orderBy: { seq: 'asc' }, select: { seq: true, text: true, source: true, extra: true } });
  const packed = await compress(JSON.stringify({ balls, commentary } satisfies Payload), { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } });
  // Prove that the copy reads back before the originals go.
  const check = JSON.parse((await decompress(packed)).toString()) as Payload;
  if (check.balls.length !== balls.length || check.commentary.length !== commentary.length) throw new Error('Archive verification failed');
  const totals = playerTotals(balls.map((b) => ({ ...b, strikerId: b.striker.id, bowlerId: b.bowler.id, dismissedId: b.dismissed?.id ?? null, fielderId: b.fielder?.id ?? null })));

  const moved = await prisma.$transaction(async (tx) => {
    const { count } = await tx.match.updateMany({ where: { id: matchId, status: { in: ['COMPLETED', 'ABANDONED'] }, archivedAt: null }, data: { archivedAt: new Date() } });
    if (!count) return false;
    if ((await tx.ball.count({ where: { matchId } })) !== balls.length) throw new Error('Deliveries changed while archiving');
    await tx.matchArchive.create({ data: { matchId, ballCount: balls.length, payload: new Uint8Array(packed) } });
    await tx.playerMatchStats.createMany({ data: [...totals].map(([playerId, t]) => ({ matchId, playerId, ...t })) });
    await tx.ball.deleteMany({ where: { matchId } }); // Commentary rows go with their balls.
    return true;
  }, { timeout: 20_000 });
  if (moved) logger.info({ matchId, balls: balls.length, bytes: packed.length }, 'match archived');
  return moved;
}

/** One match per call, so that housekeeping never competes with live play. */
export async function archiveNext(): Promise<void> {
  const cutoff = new Date(Date.now() - env.ARCHIVE_AFTER_MINUTES * 60_000);
  const next = await prisma.match.findFirst({ where: { status: { in: ['COMPLETED', 'ABANDONED'] }, archivedAt: null, completedAt: { lt: cutoff } }, orderBy: { completedAt: 'asc' }, select: { id: true } });
  if (next) await archiveMatch(next.id);
  await prisma.notification.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - NOTIFICATION_DAYS * 86_400_000) } } });
}
