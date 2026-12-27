/** Needs Redis: TEST_REDIS_URL=redis://127.0.0.1:6379 npm test -w server */
import { fork, type ChildProcess } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { MatchEvent } from '@krikbuzz/shared';
import { hit } from '../src/services/rateLimiter';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch, until } from './helpers';

describe.skipIf(!process.env.TEST_REDIS_URL)('two API instances sharing Redis', () => {
  let app: Awaited<ReturnType<typeof boot>>;
  let other: ChildProcess;
  const PORT = 4197;
  beforeAll(async () => {
    app = await boot();
    other = fork('src/index.ts', { execArgv: ['--import', 'tsx'], env: { ...process.env, SERVER_PORT: String(PORT), SIMULATOR: 'false' }, stdio: 'ignore' });
    await until(() => fetch(`http://127.0.0.1:${PORT}/api/health`).then((r) => r.ok, () => false), 25_000);
  }, 30_000);
  afterAll(async () => { other.kill(); await app.close(); });

  it('viewers of both instances see every ball once, and chat crosses over', async () => {
    const id = await newMatch({ overs: 2, intervalMs: 60 });
    const events: MatchEvent[][] = [[], []];
    const sockets = [app.ws, `ws://127.0.0.1:${PORT}`].map((base, i) => {
      const ws = new WebSocket(`${base}/ws?matchId=${id}&since=0`);
      ws.on('message', (d) => events[i].push(JSON.parse(String(d))));
      return ws;
    });
    await Promise.all(sockets.map((ws) => new Promise((r) => ws.on('open', r))));
    const [fan, admin] = await Promise.all([app.fan(), app.admin()]);
    await app.call('POST', `/api/matches/${id}/chat`, { token: fan.token, body: { text: 'hello from instance one' } });
    await app.call('POST', `/api/matches/${id}/simulate`, { token: admin });
    await until(async () => (await prisma.match.findUniqueOrThrow({ where: { id } })).status === 'COMPLETED', 15_000);
    const total = await prisma.ball.count({ where: { matchId: id } });
    const seqs = (i: number) => events[i].flatMap((e) => (e.type === 'ball' ? [e.seq] : []));
    await until(() => seqs(0).length >= total && seqs(1).length >= total);
    const expected = Array.from({ length: total }, (_, i) => i + 1);
    expect(seqs(0)).toEqual(expected);
    expect(seqs(1)).toEqual(expected);
    expect(events[1].some((e) => e.type === 'chat')).toBe(true);
    sockets.forEach((ws) => ws.close());
  });
  it('adds viewers on both instances into one count', async () => {
    const id = await newMatch({ live: true });
    const here = new WebSocket(`${app.ws}/ws?matchId=${id}&viewerId=viewer-one-111`);
    const there = new WebSocket(`ws://127.0.0.1:${PORT}/ws?matchId=${id}&viewerId=viewer-two-222`);
    const seen: number[] = [];
    here.on('message', (d) => { const e = JSON.parse(String(d)); if (e.type === 'viewers') seen.push(e.count); });
    await Promise.all([here, there].map((ws) => new Promise((r) => ws.on('open', r))));
    await until(() => seen.at(-1) === 2, 12_000);
    there.close();
    await until(() => seen.at(-1) === 1, 12_000);
    here.close();
  });
  it('the shared rate limiter is atomic', async () => {
    const key = `test:${Date.now()}`;
    const res = await Promise.all(Array.from({ length: 20 }, () => hit(key, 5, 10_000)));
    expect(res.filter((r) => r.allowed)).toHaveLength(5);
    expect(res.find((r) => !r.allowed)!.retryAfterMs).toBeGreaterThan(0);
  });
});
