import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from './app';
import { drainCommentary, enqueueCommentary, recoverCommentary } from './jobs/commentaryQueue';
import { localVoice } from './services/ai/localVoice';
import { summariseInnings } from './services/ai/summaryService';
import { initPush, notifyBall, notifyToss } from './services/notification/notificationService';
import { eventBus, presence } from './services/realtime';
import { onPhase } from './services/simulator/ceremonyService';
import { onBallPlayed, startSupervisor, stopSimulator } from './services/simulator/simulatorService';
import { attachSocketGateway } from './sockets/socketGateway';
import { attachNativeGateway } from './websocket/nativeGateway';
import { logger } from './utils/logger';
import { prisma } from './utils/prisma';
import { redis } from './utils/redis';

const report = (what: string) => (err: unknown) => logger.error({ err }, `${what} failed`);

// Everything that reacts to a ball is wired here, outside the engine and the transports.
onBallPlayed(({ event }) => {
  enqueueCommentary(event);
  notifyBall(event).catch(report('notification'));
  if (event.state.inningsComplete) summariseInnings(event.matchId, event.innings).catch(report('innings summary'));
});
// The toss is announced by the one process running the match, when the broadcast reaches it.
onPhase((matchId, phase, data) => { if (phase === 'TOSS_RESULT' && data.lines) notifyToss(matchId, data.lines[0]).catch(report('notification')); });

export async function startServer({ port, supervise = true }: { port: number; supervise?: boolean }) {
  await prisma.$connect();
  await initPush();
  const http = createServer(createApp());
  const native = attachNativeGateway(http);
  const io = attachSocketGateway(http);
  await new Promise<void>((resolve, reject) => { http.once('error', reject); http.listen(port, resolve); });
  const actual = (http.address() as AddressInfo).port;
  if (supervise) {
    startSupervisor();
    // Any match with a ball left without commentary, including one that finished just before a restart.
    recoverCommentary().catch(report('commentary recovery'));
  }
  logger.info({ port: actual }, 'Krikbuzz Live API ready');

  /** Stop producing, finish background work, then close connections. */
  const close = async () => {
    await stopSimulator();
    localVoice.stop();
    await Promise.race([drainCommentary(), new Promise((r) => setTimeout(r, 4000))]);
    presence.stop();
    native.close();
    await io.close(); // Also closes the HTTP server.
    await eventBus.close();
    redis?.disconnect();
    await prisma.$disconnect();
  };
  return { http, port: actual, close };
}
