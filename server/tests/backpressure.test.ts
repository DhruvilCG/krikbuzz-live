/**
 * Audit 6 reliability: the native /ws slow-client cutoff (nativeGateway.ts: before each send, a socket whose
 * bufferedAmount is above 2 MiB = 2,097,152 bytes is terminated instead of sent to).
 *
 * Real transport connections and the real event bus and hub. To read the server side's own byte counts, the `ws`
 * library's send and terminate are wrapped (the real ones still run) for server-side sockets only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { io, type Socket } from 'socket.io-client';
import type { MatchEvent } from '@krikbuzz/shared';
import { eventBus, hub } from '../src/services/realtime';
import { boot, newMatch, until } from './helpers';

const LIMIT = 2 * 1024 * 1024;
let app: Awaited<ReturnType<typeof boot>>;
type ServerWs = WebSocket & { _isServer: boolean; __id?: number };
const sends: { id: number; buffered: number }[] = [];
const terminations: { id: number; buffered: number }[] = [];
/** Server-side sockets by id, to read how much each has queued right now. */
const serverSockets = new Map<number, ServerWs>();
let nextId = 0;
const proto = WebSocket.prototype as unknown as { send: (...a: unknown[]) => void; terminate: () => void };
const realSend = proto.send;
const realTerminate = proto.terminate;
beforeAll(async () => {
  proto.send = function (this: ServerWs, ...args: unknown[]) {
    if (this._isServer) { this.__id ??= ++nextId; serverSockets.set(this.__id, this); sends.push({ id: this.__id, buffered: this.bufferedAmount }); }
    return realSend.apply(this, args);
  };
  proto.terminate = function (this: ServerWs) {
    if (this._isServer) { this.__id ??= ++nextId; terminations.push({ id: this.__id, buffered: this.bufferedAmount }); }
    return realTerminate.apply(this);
  };
  app = await boot();
});
afterAll(async () => { proto.send = realSend; proto.terminate = realTerminate; await app.close(); });

interface Native { ws: WebSocket; got: MatchEvent[]; closed: boolean; pause(): void; resume(): void }
async function native(matchId: string): Promise<Native> {
  const ws = new WebSocket(`${app.ws}/ws?matchId=${matchId}`);
  const c: Native = {
    ws, got: [], closed: false,
    pause: () => (ws as unknown as { _socket: { pause(): void } })._socket.pause(),
    resume: () => (ws as unknown as { _socket: { resume(): void } })._socket.resume(),
  };
  ws.on('message', (d) => c.got.push(JSON.parse(String(d))));
  ws.on('close', () => { c.closed = true; });
  ws.on('error', () => {});
  await new Promise((r, j) => { ws.on('open', r); ws.once('error', j); });
  return c;
}
/** A 32 KB chat event: big enough to fill buffers quickly, a normal event type. */
const chat = (matchId: string, n: number): MatchEvent => ({ type: 'chat', matchId, message: { id: `m${n}`, userId: 'u', name: 'Load', text: `${n}:`.padEnd(32 * 1024, 'x'), createdAt: new Date().toISOString() } });

describe('native /ws slow-client cutoff', () => {
  it('below, near and over 2 MiB: only the slow client is cut, at the first send above the limit; the others get everything', async () => {
    const id = await newMatch({ live: true });
    const slow = await native(id);
    const healthy = await Promise.all([native(id), native(id), native(id)]);
    const sio: Socket = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false });
    const sioGot: MatchEvent[] = [];
    sio.onAny((_n, e) => sioGot.push(e));
    await new Promise((r) => sio.on('connect', () => r(null)));
    await sio.emitWithAck('match:join', { matchId: id, viewerId: 'backpressure-sio-viewer' });
    await until(() => hub.viewers(id) === 5);
    // Every chat published in this test, in order: healthy clients must receive exactly these.
    const sent: string[] = [];
    const send = (k: number) => { sent.push(`m${k}`); eventBus.publish(chat(id, k)); };
    // Which server-side socket serves the slow client: the first one that sends to it after it stops reading.
    slow.pause();
    const slowServerId = await (async () => {
      const before = sends.length;
      send(0);
      await until(() => sends.length >= before + 4);
      // The healthy clients drain; the slow one is the socket whose buffer grows. Send until one stands out.
      let n = 1;
      for (; n < 400; n++) {
        send(n);
        const grown = sends.filter((s) => s.buffered > 256 * 1024);
        if (grown.length) return grown[0].id;
        await new Promise((r) => setTimeout(r, 2));
      }
      throw new Error('no server socket backed up');
    })();
    const slowSends = () => sends.filter((s) => s.id === slowServerId);
    const lastBuffered = () => slowSends().at(-1)!.buffered;
    let n = 1000;
    const pump = async (until: (b: number) => boolean) => {
      while (!until(lastBuffered()) && !terminations.some((t) => t.id === slowServerId)) { send(n++); await new Promise((r) => setImmediate(r)); }
    };
    // Below the limit: about 1 MiB queued, the client is still connected.
    await pump((b) => b > 1024 * 1024);
    expect(terminations.filter((t) => t.id === slowServerId)).toEqual([]);
    const belowAt = lastBuffered();
    // Approaching: within one message of the limit, still connected. The phase stops before a send would take the queue
    // past the limit, reading what is queued now: other events (the viewer count every few seconds) can reach this
    // client at any moment, and must not find more than the limit queued, or they would rightly cut it early.
    const message = Buffer.byteLength(JSON.stringify(chat(id, n))) + 14; // a frame header is at most 14 bytes
    const queued = () => serverSockets.get(slowServerId)!.bufferedAmount;
    await pump(() => queued() + message > LIMIT);
    expect(terminations.filter((t) => t.id === slowServerId)).toEqual([]);
    const nearAt = queued();
    expect(nearAt).toBeLessThanOrEqual(LIMIT);
    expect(nearAt).toBeGreaterThan(LIMIT - 2 * message);
    // Over: the next send finds more than 2 MiB queued and terminates instead.
    await pump(() => false);
    const cut = terminations.filter((t) => t.id === slowServerId);
    expect(cut).toHaveLength(1);
    expect(cut[0].buffered).toBeGreaterThan(LIMIT);
    // Every send to it before the cut happened with at most 2 MiB queued.
    expect(Math.max(...slowSends().map((s) => s.buffered))).toBeLessThanOrEqual(LIMIT);
    // Cleaned up: one subscription fewer; the others carry on and got every event, in order.
    await until(() => hub.viewers(id) === 4);
    const published = n - 1000 + /* the probe phase */ 0;
    const lastChat = n - 1;
    send(n); // one more after the cut
    // Received at all (other event types, such as viewer counts, may arrive after it).
    const has = (got: MatchEvent[], mid: string) => got.some((e) => e.type === 'chat' && (e as { message: { id: string } }).message.id === mid);
    for (const h of healthy) await until(() => has(h.got, `m${n}`), 15_000);
    await until(() => has(sioGot, `m${n}`), 15_000);
    // Longer than presence's 600 ms recount after the cut, so a viewer-count update that follows has arrived too.
    await new Promise((r) => setTimeout(r, 1500));
    const following: string[][] = [];
    for (const h of [...healthy.map((h) => h.got), sioGot]) {
      const ids = h.filter((e) => e.type === 'chat').map((e) => (e as { message: { id: string } }).message.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.at(-1)).toBe(`m${n}`);
      expect(ids.includes(`m${lastChat}`)).toBe(true);
      // Every chat published, none missing, none extra, in the order sent.
      expect(ids).toEqual(sent);
      // After the last chat, only the viewer-count update for this match may arrive (the hub sends non-ball events
      // at once; presence recounts after the cut). Anything else there would be a real ordering problem.
      const after = h.slice(h.findIndex((e) => e.type === 'chat' && (e as { message: { id: string } }).message.id === `m${n}`) + 1);
      for (const e of after) expect([e.type, e.matchId]).toEqual(['viewers', id]);
      following.push(after.map((e) => `${e.type}:${(e as { count?: number }).count}`));
    }
    // The slow client sees the connection end once it reads again, and can connect again.
    slow.resume();
    await until(() => slow.closed, 15_000);
    const again = await native(id);
    await until(() => hub.viewers(id) === 5);
    eventBus.publish(chat(id, n + 1));
    await until(() => again.got.some((e) => (e as { message?: { id: string } }).message?.id === `m${n + 1}`));
    (globalThis as { __backpressure?: unknown }).__backpressure = { belowAt, nearAt, cutAt: cut[0].buffered, published };
    if (process.env.BACKPRESSURE_REPORT) {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(process.env.BACKPRESSURE_REPORT, JSON.stringify({ chatsPublished: sent.length, eventsAfterLastChat: following, limit: LIMIT, belowAt, nearAt, cutAt: cut[0].buffered, maxBeforeCut: Math.max(...slowSends().map((s) => s.buffered)), eventsSentToSlowClient: slowSends().length, eventBytes: JSON.stringify(chat(id, 1)).length }, null, 2));
    }
    [again, ...healthy].forEach((c) => c.ws.terminate());
    sio.disconnect();
    await until(() => hub.viewers(id) === 0);
  }, 120_000);
});

describe('Socket.IO slow client (it has no byte cutoff)', () => {
  it('a client that stops reading is dropped by the heartbeat; until then the server holds its backlog', async () => {
    const id = await newMatch({ live: true });
    const healthy = await native(id);
    const slow: Socket = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false });
    await new Promise((r) => slow.on('connect', () => r(null)));
    await slow.emitWithAck('match:join', { matchId: id, viewerId: 'stalled-sio-viewer' });
    await until(() => hub.viewers(id) === 2);
    (slow.io.engine.transport as unknown as { ws: { _socket: { pause(): void } } }).ws._socket.pause();
    const gc = (globalThis as { gc?: () => void }).gc;
    gc?.();
    const heapBefore = process.memoryUsage().heapUsed;
    const t0 = Date.now();
    let n = 0; let peak = heapBefore;
    // 10 events a second, 32 KB each, until the server drops the stalled client.
    while (hub.viewers(id) === 2 && Date.now() - t0 < 90_000) {
      eventBus.publish(chat(id, n++));
      peak = Math.max(peak, process.memoryUsage().heapUsed);
      await new Promise((r) => setTimeout(r, 100));
    }
    const droppedAfterMs = Date.now() - t0;
    gc?.();
    const heapAfter = process.memoryUsage().heapUsed;
    expect(hub.viewers(id)).toBe(1); // dropped, and removed from the hub
    expect(droppedAfterMs).toBeLessThan(60_000); // pingInterval 25 s + pingTimeout 20 s
    eventBus.publish(chat(id, n));
    await until(() => healthy.got.some((e) => e.type === 'chat' && (e as { message: { id: string } }).message.id === `m${n}`));
    expect(healthy.got.filter((e) => e.type === 'chat')).toHaveLength(n + 1);
    // Every chat, in the order sent (m0 .. mN), and after the last one only a viewer-count update may follow.
    await new Promise((r) => setTimeout(r, 1500));
    const ids = healthy.got.filter((e) => e.type === 'chat').map((e) => (e as { message: { id: string } }).message.id);
    expect(ids).toEqual(Array.from({ length: n + 1 }, (_, i) => `m${i}`));
    const afterLast = healthy.got.slice(healthy.got.findIndex((e) => e.type === 'chat' && (e as { message: { id: string } }).message.id === `m${n}`) + 1);
    for (const e of afterLast) expect([e.type, e.matchId]).toEqual(['viewers', id]);
    if (process.env.BACKPRESSURE_REPORT) {
      const { readFileSync, writeFileSync } = await import('node:fs');
      const prev = JSON.parse(readFileSync(process.env.BACKPRESSURE_REPORT, 'utf8'));
      writeFileSync(process.env.BACKPRESSURE_REPORT, JSON.stringify({ ...prev, socketIo: { eventsAfterLastChat: afterLast.map((e) => `${e.type}:${(e as { count?: number }).count}`), droppedAfterMs, eventsWhileStalled: n, backlogBytes: n * JSON.stringify(chat(id, 1)).length, heapBeforeMB: +(heapBefore / 1e6).toFixed(1), heapPeakMB: +(peak / 1e6).toFixed(1), heapAfterDropMB: +(heapAfter / 1e6).toFixed(1), gcAvailable: !!gc } }, null, 2));
    }
    healthy.ws.terminate();
    slow.disconnect();
  }, 120_000);
});

