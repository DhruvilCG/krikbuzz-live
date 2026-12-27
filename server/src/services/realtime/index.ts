import { logger } from '../../utils/logger';
import { prisma } from '../../utils/prisma';
import { ballsSince } from '../match/ballRepository';
import { eventBus } from './eventBus';
import { Presence } from './presence';
import { SubscriptionHub } from './subscriptionHub';

export const hub = new SubscriptionHub(ballsSince);
eventBus.on((e) => hub.dispatch(e));
eventBus.onReconnect(({ since, settled }) => {
  hub.resync();
  // Balls are replayed by sequence above. Chat and commentary have no sequence: once resubscribed, every match
  // watched here is sent what was written while Redis was away. Clients keep one copy per message id and ball.
  if (settled) for (const matchId of hub.activeMatches()) catchUp(matchId, since).catch((err) => logger.warn({ err, matchId }, 'chat and commentary catch-up failed'));
});

/** Chat and commentary written since `since`, sent to this instance's viewers of the match. */
export async function catchUp(matchId: string, since: Date) {
  const [lines, messages] = await Promise.all([
    prisma.commentary.findMany({ where: { matchId, createdAt: { gte: since } }, orderBy: { seq: 'asc' } }),
    prisma.chatMessage.findMany({ where: { matchId, createdAt: { gte: since } }, orderBy: { createdAt: 'asc' }, take: 200, include: { user: { select: { name: true } } } }),
  ]);
  for (const l of lines) hub.dispatch({ type: 'commentary', matchId, ballSeq: l.seq, text: l.text, source: l.source as 'ai' | 'template', extra: (l.extra ?? undefined) as never });
  for (const m of messages) hub.dispatch({ type: 'chat', matchId, message: { id: m.id, userId: m.userId, name: m.user.name, text: m.text, createdAt: m.createdAt.toISOString() } });
  return { lines: lines.length, messages: messages.length };
}
export const presence = new Presence(hub);
/** People watching a match right now, everywhere. */
export const viewerCount = (matchId: string) => presence.count(matchId);
export { eventBus };
