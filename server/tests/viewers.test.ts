import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { io } from 'socket.io-client';
import WebSocket from 'ws';
import { llm } from '../src/services/ai/providers';
import type { GenerateOptions } from '../src/services/ai/providers/types';
import { hub, viewerCount } from '../src/services/realtime';
import { startMatch } from '../src/services/simulator/simulatorService';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch, overReply, until } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
beforeAll(async () => { app = await boot(); });
afterAll(() => app.close());

describe('viewer count', () => {
  it('counts people, not tabs, and updates everyone live as they come and go', async () => {
    const id = await newMatch({ live: true });
    const counts: number[] = [];
    const a = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false });
    a.on('viewers', (e: { count: number }) => counts.push(e.count));
    await new Promise((r) => a.on('connect', () => r(null)));
    await a.emitWithAck('match:join', { matchId: id, since: 0, viewerId: 'browser-aaaaaaaa' });
    await until(() => counts.at(-1) === 1);
    // A second tab of the same browser does not add a viewer; another person does.
    const tab = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false });
    await new Promise((r) => tab.on('connect', () => r(null)));
    await tab.emitWithAck('match:join', { matchId: id, since: 0, viewerId: 'browser-aaaaaaaa' });
    const other = new WebSocket(`${app.ws}/ws?matchId=${id}&since=0&viewerId=browser-bbbbbbbb`);
    await new Promise((r) => other.on('open', r));
    await until(() => counts.at(-1) === 2);
    expect(viewerCount(id)).toBe(2);
    expect((await app.call('GET', `/api/matches/${id}`)).body.match.viewers).toBe(2);
    expect((await app.call('GET', '/api/matches')).body.matches.find((m: { id: string }) => m.id === id).viewers).toBe(2);
    other.close();
    await until(() => counts.at(-1) === 1);
    a.disconnect(); tab.disconnect();
    await until(() => viewerCount(id) === 0);
  });
});

describe('commentary needs an audience', () => {
  it('makes no AI request while nobody watches, but still records every ball', async () => {
    const generate = vi.fn(async (o: GenerateOptions) => overReply(o.prompt, () => 'What a start!'));
    llm.use({ name: 'fake', generate });
    try {
      const id = await newMatch({ overs: 1, intervalMs: 20 });
      await startMatch(id);
      await until(async () => (await prisma.match.findUniqueOrThrow({ where: { id } })).status === 'COMPLETED', 15_000);
      const balls = await prisma.ball.count({ where: { matchId: id } });
      await until(async () => (await prisma.commentary.count({ where: { matchId: id } })) === balls);
      expect(generate).not.toHaveBeenCalled();
      expect(await prisma.commentary.count({ where: { matchId: id, source: 'ai' } })).toBe(0);

      const watched = await newMatch({ overs: 1, intervalMs: 20 });
      const viewer = hub.subscribe(watched, 0, () => {}, null, 'browser-cccccccc');
      await startMatch(watched);
      await until(async () => (await prisma.commentary.count({ where: { matchId: watched, source: 'ai' } })) > 0, 15_000);
      viewer.close();
      expect(generate).toHaveBeenCalled();
    } finally { llm.use(null); }
  });
});
