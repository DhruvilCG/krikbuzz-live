/** Contract endpoint: ws://host/ws?matchId=<id>&since=<seq>. Plain WebSocket, JSON messages. */
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { authenticate } from '../services/auth/authService';
import { hub } from '../services/realtime';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';

const HEARTBEAT_MS = 30_000;
const MAX_BUFFERED = 2 * 1024 * 1024;

function refuse(socket: Duplex, status: string, message: string) {
  const body = JSON.stringify({ error: { message } });
  socket.end(`HTTP/1.1 ${status}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
}

export function attachNativeGateway(server: Server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const alive = new WeakSet<WebSocket>();

  const onUpgrade = async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') return; // Socket.IO handles its own path.
    const onEarlyError = () => socket.destroy();
    socket.on('error', onEarlyError);
    try {
      const matchId = url.searchParams.get('matchId');
      const rawSince = url.searchParams.get('since');
      const since = rawSince === null || rawSince === '' ? null : Number(rawSince);
      if (!matchId) return refuse(socket, '400 Bad Request', 'matchId is required.');
      if (since !== null && (!Number.isInteger(since) || since < 0)) return refuse(socket, '400 Bad Request', 'since must be a non-negative integer.');
      // Match data is public and this socket is read-only, so a token is optional. A token that
      // is supplied must be valid.
      let userId: string | null = null;
      const token = url.searchParams.get('token') ?? /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
      if (token) {
        try { userId = (await authenticate(token)).id; } catch { return refuse(socket, '401 Unauthorized', 'Invalid token.'); }
      }
      const state = await prisma.matchState.findUnique({ where: { matchId }, select: { lastSeq: true } });
      if (!state) return refuse(socket, '404 Not Found', 'Match not found.');
      if (socket.destroyed) return;
      socket.off('error', onEarlyError);
      wss.handleUpgrade(req, socket, head, (ws) => serve(ws, matchId, since ?? state.lastSeq, userId, /^[\w-]{8,64}$/.test(url.searchParams.get('viewerId') ?? '') ? url.searchParams.get('viewerId') : null));
    } catch (err) {
      logger.error({ err }, 'websocket upgrade failed');
      refuse(socket, '500 Internal Server Error', 'Could not open the stream.');
    }
  };
  server.on('upgrade', onUpgrade);

  function serve(ws: WebSocket, matchId: string, since: number, userId: string | null, viewerId: string | null) {
    alive.add(ws);
    const sub = hub.subscribe(matchId, since, (event) => {
      if (ws.readyState !== ws.OPEN) return;
      // A client this far behind is dropped; it reconnects with `since` and loses nothing.
      if (ws.bufferedAmount > MAX_BUFFERED) return ws.terminate();
      ws.send(JSON.stringify(event));
    }, userId, viewerId);
    ws.on('pong', () => alive.add(ws));
    ws.on('close', () => sub.close());
    ws.on('error', () => ws.terminate());
  }

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) { ws.terminate(); continue; }
      alive.delete(ws);
      ws.ping();
    }
  }, HEARTBEAT_MS);

  return {
    close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.close(1001, 'Server shutting down');
      wss.close();
    },
  };
}
