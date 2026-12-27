/**
 * Audit 6 reliability: memory and resource stability under sustained real-time load. Runs only when
 * SOAK_MINUTES is set (e.g. SOAK_MINUTES=6 NODE_OPTIONS=--expose-gc npx vitest run tests/soak.test.ts);
 * SOAK_REPORT=<file> receives the measurements. A finite run can show accumulation; it cannot prove its absence.
 */
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { io, type Socket } from 'socket.io-client';
import type { MatchEvent } from '@krikbuzz/shared';
import { eventBus, hub, presence } from '../src/services/realtime';
import { isRunning, startMatch, stopMatch } from '../src/services/simulator/simulatorService';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch, until } from './helpers';

const MINUTES = Number(process.env.SOAK_MINUTES ?? 0);
describe.skipIf(!MINUTES)('sustained real-time load', () => {
  let app: Awaited<ReturnType<typeof boot>>;
  beforeAll(async () => { app = await boot(); });
  afterAll(() => app.close());

  interface Client { kind: 'native' | 'sio'; matchId: string; received: number; paused: boolean; close(): void; switchTo?(m: string): Promise<void>; pause?(): void }
  const gc = (globalThis as { gc?: () => void }).gc;
  const heap = () => { gc?.(); gc?.(); return process.memoryUsage(); };
  const mb = (b: number) => +(b / 1e6).toFixed(1);
  const connections = () => new Promise<number>((r) => app.http.getConnections((_e, n) => r(n)));
  const listeners = () => (eventBus as unknown as { emitter: { listenerCount(n: string): number } }).emitter.listenerCount('event');
  const subscriptions = () => hub.activeMatches().reduce((n, m) => n + hub.viewers(m), 0);

  it(`runs ${MINUTES} minutes of matches, churn, switching and slow clients without accumulating`, async () => {
    let delivered = 0; let opened = 0; let closedCount = 0; let switches = 0; let chats = 0; let slowRotations = 0;
    const startBalls = await prisma.ball.count();
    const matches: string[] = [];
    const newLive = async () => { const id = await newMatch({ overs: 20, intervalMs: 25 }); await startMatch(id); matches.push(id); return id; };
    for (let i = 0; i < 3; i++) await newLive();
    const pick = () => matches.slice(-3)[Math.floor(Math.random() * 3)];

    const open = async (kind: Client['kind'], matchId: string): Promise<Client> => {
      opened++;
      if (kind === 'native') {
        const ws = new WebSocket(`${app.ws}/ws?matchId=${matchId}&since=0`);
        const c: Client = { kind, matchId, received: 0, paused: false, close: () => { ws.terminate(); closedCount++; }, pause: () => { c.paused = true; (ws as unknown as { _socket: { pause(): void } })._socket.pause(); } };
        ws.on('message', () => { c.received++; delivered++; });
        ws.on('error', () => {});
        await new Promise((r) => { ws.on('open', r); ws.on('close', r); });
        return c;
      }
      const s: Socket = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false });
      const c: Client = {
        kind, matchId, received: 0, paused: false, close: () => { s.disconnect(); closedCount++; },
        switchTo: async (m) => { c.matchId = m; switches++; await s.timeout(5000).emitWithAck('match:join', { matchId: m, since: 0 }).catch(() => undefined); },
      };
      s.onAny(() => { c.received++; delivered++; });
      await new Promise((r) => s.on('connect', () => r(null)));
      await s.timeout(5000).emitWithAck('match:join', { matchId, since: 0, viewerId: `soak-viewer-${opened}` }).catch(() => undefined);
      return c;
    };

    const clients: Client[] = [];
    for (let i = 0; i < 80; i++) clients.push(await open(i % 2 ? 'native' : 'sio', pick()));
    await new Promise((r) => setTimeout(r, 5000)); // warm-up
    const baseline = { heap: heap(), connections: await connections(), listeners: listeners() };
    const samples: { t: number; heapMB: number; rssMB: number; clients: number; subscriptions: number; delivered: number }[] = [];
    const gcCheckpoints: { minute: number; heapMB: number }[] = [{ minute: 0, heapMB: mb(baseline.heap.heapUsed) }];
    let peakHeap = baseline.heap.heapUsed; let peakRss = baseline.heap.rss;
    const t0 = Date.now(); const end = t0 + MINUTES * 60_000;
    let tick = 0;
    while (Date.now() < end) {
      tick++;
      // Replace finished matches so three are always live.
      for (const m of matches.slice(-3)) if (!isRunning(m) && (await prisma.match.findUniqueOrThrow({ where: { id: m } })).status !== 'LIVE') await newLive();
      // Churn: 8 out, 8 in, every second.
      for (let i = 0; i < 8; i++) { const k = Math.floor(Math.random() * clients.length); clients.splice(k, 1)[0].close(); }
      for (let i = 0; i < 8; i++) clients.push(await open(Math.random() < 0.5 ? 'native' : 'sio', pick()));
      // Subscription changes, every two seconds.
      if (tick % 2 === 0) for (const c of clients.filter((x) => x.switchTo).slice(0, 5)) await c.switchTo!(pick());
      // Two slow clients at a time, rotated every 20 seconds.
      if (tick % 20 === 1) {
        for (const c of clients.filter((x) => x.paused)) { clients.splice(clients.indexOf(c), 1); c.close(); }
        for (const c of clients.filter((x) => x.pause && !x.paused).slice(0, 2)) { c.pause!(); slowRotations++; }
      }
      // Some chat-sized traffic beside the balls.
      for (const m of matches.slice(-3)) { eventBus.publish({ type: 'chat', matchId: m, message: { id: `c${chats++}`, userId: 'u', name: 'Soak', text: 'x'.repeat(200), createdAt: new Date().toISOString() } } as MatchEvent); }
      const mem = process.memoryUsage();
      peakHeap = Math.max(peakHeap, mem.heapUsed); peakRss = Math.max(peakRss, mem.rss);
      if (tick % 5 === 0) samples.push({ t: Math.round((Date.now() - t0) / 1000), heapMB: mb(mem.heapUsed), rssMB: mb(mem.rss), clients: clients.length, subscriptions: subscriptions(), delivered });
      if (tick % 60 === 0) gcCheckpoints.push({ minute: tick / 60, heapMB: mb(heap().heapUsed) });
      await new Promise((r) => setTimeout(r, 1000));
    }
    const afterWorkload = heap();
    // Disconnect everyone and stop the matches.
    for (const c of clients.splice(0)) c.close();
    for (const m of matches) await stopMatch(m).catch(() => undefined);
    await until(() => subscriptions() === 0 && hub.activeMatches().length === 0, 20_000);
    await until(async () => (await connections()) <= baseline.connections, 20_000).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 6000)); // presence ticker and timers settle
    const afterDisconnect = heap();
    const balls = (await prisma.ball.count()) - startBalls;
    const result = {
      minutes: MINUTES, matchesPlayed: matches.length, ballsCommitted: balls, messagesDelivered: delivered, connectionsOpened: opened, connectionsClosed: closedCount,
      subscriptionSwitches: switches, slowClientRotations: slowRotations, chatEventsPublished: chats, gcAvailable: !!gc,
      heapMB: { baseline: mb(baseline.heap.heapUsed), peak: mb(peakHeap), afterWorkload: mb(afterWorkload.heapUsed), afterDisconnect: mb(afterDisconnect.heapUsed) },
      rssMB: { baseline: mb(baseline.heap.rss), peak: mb(peakRss), afterDisconnect: mb(afterDisconnect.rss) },
      gcCheckpoints,
      after: { openConnections: await connections(), baselineConnections: baseline.connections, hubSubscriptions: subscriptions(), activeRooms: hub.activeMatches().length, eventBusListeners: listeners(), baselineListeners: baseline.listeners, viewerCounts: matches.map((m) => presence.count(m)) },
      samples,
    };
    if (process.env.SOAK_REPORT) writeFileSync(process.env.SOAK_REPORT, JSON.stringify(result, null, 2));
    expect(result.after.hubSubscriptions).toBe(0);
    expect(result.after.activeRooms).toBe(0);
    expect(result.after.eventBusListeners).toBe(baseline.listeners);
    expect(result.after.openConnections).toBeLessThanOrEqual(baseline.connections);
    expect(result.after.viewerCounts.every((n) => n === 0)).toBe(true);
    // After everything has disconnected, the heap is back near where it started (well under one copy of the load).
    expect(afterDisconnect.heapUsed - baseline.heap.heapUsed).toBeLessThan(30e6);
  }, (MINUTES + 3) * 60_000);
});
