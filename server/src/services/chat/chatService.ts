import type { ChatMessage } from '@krikbuzz/shared';
import { AppError, tooMany } from '../../utils/errors';
import { prisma } from '../../utils/prisma';
import { moderate } from '../ai/moderationService';
import { requireMatch } from '../match/matchService';
import { hit } from '../rateLimiter';
import { eventBus } from '../realtime/eventBus';

export const CHAT_LIMIT = { messages: 5, windowMs: 10_000 };

/** Rate limit, then moderate, then persist, then broadcast. A rejected message goes no further. */
export async function postMessage(user: { id: string; name: string }, matchId: string, text: string): Promise<{ message: ChatMessage; remaining: number }> {
  await requireMatch(matchId);
  const limit = await hit(`chat:${user.id}`, CHAT_LIMIT.messages, CHAT_LIMIT.windowMs);
  if (!limit.allowed) throw tooMany('You are sending messages too quickly. Wait a few seconds.', limit.retryAfterMs);
  const verdict = await moderate(text);
  if (!verdict.allowed) throw new AppError(422, 'MESSAGE_BLOCKED', 'Your message was blocked by moderation. Keep the chat respectful.');
  const row = await prisma.chatMessage.create({ data: { matchId, userId: user.id, text } });
  const message: ChatMessage = { id: row.id, userId: user.id, name: user.name, text, createdAt: row.createdAt.toISOString() };
  eventBus.publish({ type: 'chat', matchId, message });
  return { message, remaining: limit.remaining };
}

export async function chatHistory(matchId: string, limit = 60): Promise<ChatMessage[]> {
  await requireMatch(matchId);
  const rows = await prisma.chatMessage.findMany({ where: { matchId }, orderBy: { createdAt: 'desc' }, take: limit, include: { user: { select: { name: true } } } });
  return rows.reverse().map((m) => ({ id: m.id, userId: m.userId, name: m.user.name, text: m.text, createdAt: m.createdAt.toISOString() }));
}
