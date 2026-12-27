import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { GenerateOptions } from '../src/services/ai/providers/types';
import { llm } from '../src/services/ai/providers';
import { hub } from '../src/services/realtime';
import { ballSignature, loadLiveMatch, previewOver } from '../src/services/simulator/deliveryService';
import { startMatch } from '../src/services/simulator/simulatorService';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch, play, until } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
beforeAll(async () => { app = await boot(); });
afterAll(() => app.close());
afterEach(() => llm.use(null));

describe('looking ahead', () => {
  it('the private preview of an over is exactly what is then bowled', async () => {
    for (const seed of [3, 41, 977]) {
      const id = await newMatch({ overs: 4, live: true, seed });
      for (let over = 0; over < 8; over++) {
        const live = await loadLiveMatch(id);
        if (live.state.matchComplete) break;
        const preview = previewOver(live, 'BALANCED');
        const { events } = await play(id, preview.map(() => null));
        expect(events.map(ballSignature)).toEqual(preview.map(ballSignature));
        expect(events.map((e) => e.state)).toEqual(preview.map((p) => p.state));
      }
    }
  });
});

describe('one AI request per over', () => {
  it('writes the whole over at once, releases each line with its ball, and answers fan questions at the end', async () => {
    {
      const prompts: string[] = [];
      llm.use({ name: 'fake', generate: vi.fn(async (o: GenerateOptions) => {
        prompts.push(o.prompt);
        const input = JSON.parse(o.prompt) as { balls: { seq: number }[]; questions: { id: string; from: string }[] };
        return JSON.stringify({
          balls: input.balls.map((b) => ({ seq: b.seq, call: `Ball ${b.seq} is in the books.`, joke: b.seq % 2 ? 'The pigeons approve.' : null })),
          answers: input.questions.map((q) => ({ id: q.id, answer: `Great question, ${q.from}. Ask me again after the tea.` })),
        });
      }) });
      const id = await newMatch({ overs: 2, intervalMs: 120 });
      const fan = await app.fan('Priya Shah');
      const viewer = hub.subscribe(id, 0, () => {}, null, 'viewer-planner-1');
      await app.call('POST', `/api/matches/${id}/chat`, { token: fan.token, body: { text: 'Who will be player of the match?' } });
      await app.call('POST', `/api/matches/${id}/chat`, { token: fan.token, body: { text: 'nice shot' } });
      await startMatch(id);
      await until(async () => (await prisma.match.findUniqueOrThrow({ where: { id } })).status === 'COMPLETED', 20_000);
      const balls = await prisma.ball.count({ where: { matchId: id } });
      await until(async () => (await prisma.commentary.count({ where: { matchId: id } })) === balls, 10_000);
      viewer.close();
      const rows = await prisma.commentary.findMany({ where: { matchId: id }, orderBy: { seq: 'asc' } });
      const overs = new Set((await prisma.ball.findMany({ where: { matchId: id }, select: { innings: true, over: true } })).map((b) => `${b.innings}:${b.over}`)).size;
      // Chat moderation and innings reports make their own requests; commentary makes one per over.
      const overRequests = prompts.filter((p) => p.startsWith('{') && 'balls' in JSON.parse(p));
      const singleBall = prompts.filter((p) => p.includes('Previous lines (do not repeat)'));
      expect(overRequests).toHaveLength(overs);
      expect(singleBall).toHaveLength(0);
      expect(rows.filter((r) => r.source === 'ai').length).toBeGreaterThan(balls * 0.8);
      expect(rows.find((r) => r.source === 'ai')!.text).toMatch(/^Ball \d+ is in the books\./);
      const answered = rows.filter((r) => (r.extra as { fans?: unknown[] } | null)?.fans?.length);
      expect(answered).toHaveLength(1); // One question, answered once, at an over's end.
      expect(answered[0].text).toContain('Priya asks: Who will be player of the match?');
      expect(answered[0].text).toContain('Great question, Priya.');
      const last = await prisma.ball.findUniqueOrThrow({ where: { matchId_seq: { matchId: id, seq: answered[0].seq } } });
      expect(last.isLegal && last.ball === 6 || (last.stateAfter as { inningsComplete: boolean }).inningsComplete).toBe(true);
      // Every request sees only the over it writes.
      for (const p of overRequests) expect(JSON.parse(p).balls.length).toBeLessThanOrEqual(14);
    }
  });
  it('discards a line that uses a number from a later ball', async () => {
    llm.use({ name: 'fake', generate: async (o: GenerateOptions) => {
      const input = JSON.parse(o.prompt) as { balls: { seq: number }[] };
      return JSON.stringify({ balls: input.balls.map((b) => ({ seq: b.seq, call: 'He will be out for 987654 in a minute.' })), answers: [] });
    } });
    const id = await newMatch({ overs: 1, intervalMs: 60 });
    const viewer = hub.subscribe(id, 0, () => {}, null, 'viewer-planner-2');
    await startMatch(id);
    await until(async () => (await prisma.match.findUniqueOrThrow({ where: { id } })).status === 'COMPLETED', 15_000);
    await until(async () => (await prisma.commentary.count({ where: { matchId: id } })) === (await prisma.ball.count({ where: { matchId: id } })));
    viewer.close();
    expect(await prisma.commentary.count({ where: { matchId: id, source: 'ai' } })).toBe(0);
  });
});

describe('control room meter', () => {
  it('shows each provider and how much it has been used, to admins only', async () => {
    llm.use([{ name: 'gemini', model: 'flash-lite', generate: async () => '{"ok":true}' }, { name: 'groq', model: 'some-model', generate: async () => 'x' }]);
    // Background jobs from earlier tests may also use the AI; count from here.
    const before = llm.usage()[0].usedToday;
    await llm.generate({ system: 's', prompt: 'p' });
    const fan = await app.fan();
    expect((await app.call('GET', '/api/admin/ai', { token: fan.token })).status).toBe(403);
    const r = await app.call('GET', '/api/admin/ai', { token: await app.admin() });
    expect(r.body.providers).toMatchObject([{ name: 'gemini', model: 'flash-lite', status: 'ready' }, { name: 'groq', model: 'some-model', status: 'ready', usedToday: 0 }]);
    expect(r.body.providers[0].usedToday).toBeGreaterThanOrEqual(before + 1);
  });
});
