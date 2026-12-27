import type { BallEvent } from '@krikbuzz/shared';
import { prisma } from '../../utils/prisma';
import { readArchive, type CommentaryLine } from './archiveService';
import { ballsFromTable } from './ballTable';

export { ballInclude, toBallEvent } from './ballTable';

/** Deliveries after `since`, ascending, wherever they are stored. */
export async function ballsSince(matchId: string, since = 0): Promise<BallEvent[]> {
  const rows = await ballsFromTable(matchId, since);
  if (rows.length) return rows;
  return (await readArchive(matchId))?.balls.filter((b) => b.seq > since) ?? [];
}

export async function commentarySince(matchId: string, since = 0): Promise<CommentaryLine[]> {
  const rows = await prisma.commentary.findMany({ where: { matchId, seq: { gt: since } }, orderBy: { seq: 'asc' }, select: { seq: true, text: true, source: true, extra: true } });
  if (rows.length) return rows;
  return (await readArchive(matchId))?.commentary.filter((c) => c.seq > since) ?? [];
}
