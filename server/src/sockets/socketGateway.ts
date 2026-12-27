/** Socket.IO transport used by the web client. Same hub, same events, same replay as /ws. */
import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { z } from 'zod';
import { allowedOrigins } from '../config/env';
import { authenticate, type PublicUser } from '../services/auth/authService';
import { hub, viewerCount } from '../services/realtime';
import type { Subscription } from '../services/realtime/subscriptionHub';
import { prisma } from '../utils/prisma';

const joinPayload = z.object({ matchId: z.string().min(1).max(64), since: z.number().int().min(0).nullish(), viewerId: z.string().regex(/^[\w-]{8,64}$/).nullish() });
type Ack = (r: { ok: boolean; error?: string; lastSeq?: number }) => void;
/** Joins allowed per connection in a window: each one reads the database, so a flood is refused before that. */
const JOINS = { limit: 20, windowMs: 10_000 };

export function attachSocketGateway(server: HttpServer) {
  const io = new Server(server, { cors: { origin: allowedOrigins }, maxHttpBufferSize: 10_000, destroyUpgrade: false });

  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) return next(); // Guests may watch.
    try {
      socket.data.user = (await authenticate(String(token))) as PublicUser;
      next();
    } catch {
      next(new Error('INVALID_TOKEN'));
    }
  });

  io.on('connection', (socket) => {
    let current: Subscription | null = null;
    let joins = 0;
    let recent: number[] = [];

    socket.on('match:join', async (payload: unknown, ack?: Ack) => {
      const reply: Ack = typeof ack === 'function' ? ack : () => {};
      const now = Date.now();
      recent = recent.filter((t) => t > now - JOINS.windowMs);
      if (recent.length >= JOINS.limit) return reply({ ok: false, error: 'RATE_LIMITED' });
      recent.push(now);
      const parsed = joinPayload.safeParse(payload);
      if (!parsed.success) return reply({ ok: false, error: 'INVALID_PAYLOAD' });
      const { matchId, since, viewerId } = parsed.data;
      const ticket = ++joins;
      current?.close();
      current = null;
      const state = await prisma.matchState.findUnique({ where: { matchId }, select: { lastSeq: true } }).catch(() => null);
      if (!state) return reply({ ok: false, error: 'MATCH_NOT_FOUND' });
      // A newer join, a leave or a disconnect may have happened while we waited.
      if (ticket !== joins || !socket.connected) return reply({ ok: false, error: 'SUPERSEDED' });
      current = hub.subscribe(matchId, since ?? state.lastSeq, (event) => { socket.emit(event.type, event); }, (socket.data.user as PublicUser | undefined)?.id ?? null, viewerId ?? null);
      socket.emit('viewers', { type: 'viewers', matchId, count: Math.max(1, viewerCount(matchId)) });
      reply({ ok: true, lastSeq: state.lastSeq });
    });
    const leave = () => { joins += 1; current?.close(); current = null; };
    socket.on('match:leave', leave);
    socket.on('disconnect', leave);
  });

  return io;
}
