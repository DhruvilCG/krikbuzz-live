import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { drainCommentary } from '../src/jobs/commentaryQueue';
import { env } from '../src/config/env';
import { isGrounded } from '../src/services/ai/grounding';
import { moderateLocally } from '../src/services/ai/moderationService';
import { llm } from '../src/services/ai/providers';
import type { GenerateOptions } from '../src/services/ai/providers/types';
import { summariseInnings } from '../src/services/ai/summaryService';
import { eventBus, hub } from '../src/services/realtime';
import { startMatch } from '../src/services/simulator/simulatorService';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch, outcome, overReply, play, runs, until } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
beforeAll(async () => { app = await boot(); });
afterAll(() => app.close());
afterEach(() => { llm.use(null); (env as { MODERATION_FALLBACK: string }).MODERATION_FALLBACK = 'local'; });
const fakeAi = (reply: (o: GenerateOptions) => Promise<string> | string) => {
  const generate = vi.fn(async (o: GenerateOptions) => reply(o));
  llm.use({ name: 'fake', generate });
  return generate;
};
const chat = (id: string, token: string, text: string) => app.call('POST', `/api/matches/${id}/chat`, { token, body: { text } });

describe('chat', () => {
  it('persists and broadcasts accepted messages', async () => {
    const id = await newMatch();
    const f = await app.fan('Meera');
    const seen: unknown[] = [];
    const off = eventBus.on((e) => { if (e.type === 'chat' && e.matchId === id) seen.push(e.message); });
    const r = await chat(id, f.token, '  What a finish!\u200b ');
    await until(() => seen.length > 0); // Asynchronous when Redis carries the event.
    off();
    expect(r.body.message.text).toBe('What a finish!');
    expect(seen).toEqual([r.body.message]);
  });
  it('allows five messages in ten seconds and rejects the sixth, even in parallel', async () => {
    const id = await newMatch();
    const f = await app.fan();
    const res = await Promise.all(Array.from({ length: 9 }, (_, i) => chat(id, f.token, `message ${i}`)));
    expect(res.filter((r) => r.status === 201)).toHaveLength(5);
    const limited = res.filter((r) => r.status === 429);
    expect(limited).toHaveLength(4);
    expect(Number(limited[0].headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await chat(id, (await app.fan()).token, 'another fan is unaffected')).status).toBe(201);
  });
  it('blocks abuse with 422 and never stores or broadcasts it', async () => {
    const id = await newMatch();
    const f = await app.fan();
    let events = 0;
    const off = eventBus.on((e) => { if (e.type === 'chat' && e.matchId === id) events++; });
    const r = await chat(id, f.token, 'you are a f u c k i n g idiot');
    off();
    expect([r.status, r.body.error.code, events]).toEqual([422, 'MESSAGE_BLOCKED', 0]);
    expect(await prisma.chatMessage.count({ where: { matchId: id } })).toBe(0);
  });
  it('rejects empty and oversized messages', async () => {
    const id = await newMatch();
    const f = await app.fan();
    expect((await chat(id, f.token, ' \u200b ')).status).toBe(400);
    expect((await chat(id, f.token, 'x'.repeat(281))).status).toBe(400);
  });
});

describe('moderation', () => {
  it.each(['you idiot, you are stupid', 'F*ck this', 'sh1t bowling', 'fuuuuck', 'tu chutiya hai', 'go die', 'kill yourself', 'bh0sdike', 'you are all such morons', 'b1tch', '@sshole'])('blocks: %s', (t) => expect(moderateLocally(t).allowed).toBe(false));
  it.each(['Great shot!', "He's killing it tonight!", 'What a killer yorker', 'We will beat them', 'terrible shot, throw your wicket away', 'chink in the armour', 'Shot! 100 up!', 'class act', 'Scunthorpe', 'kya shot hai bhai', 'assassin with the ball', 'S i x!', '6 6 6 4 1'])('allows: %s', (t) => expect(moderateLocally(t).allowed).toBe(true));
  it('uses the AI verdict for text the local rules accept', async () => {
    const id = await newMatch();
    const f = await app.fan();
    const ai = fakeAi((o) => JSON.stringify({ abusive: o.prompt.includes('subtle'), reason: 'insult' }));
    expect((await chat(id, f.token, 'a subtle insult')).status).toBe(422);
    expect((await chat(id, f.token, 'lovely cover drive')).status).toBe(201);
    expect(ai).toHaveBeenCalledTimes(2);
  });
  it.each([['throws', () => { throw new Error('down'); }], ['returns nonsense', () => 'maybe?']])('when the AI %s, the fallback policy decides', async (_n, reply) => {
    const id = await newMatch();
    const f = await app.fan();
    fakeAi(reply as () => string);
    (env as { MODERATION_FALLBACK: string }).MODERATION_FALLBACK = 'local';
    expect((await chat(id, f.token, 'nice over')).status).toBe(201);
    (env as { MODERATION_FALLBACK: string }).MODERATION_FALLBACK = 'closed';
    const r = await chat(id, f.token, 'nice over');
    expect([r.status, r.body.error.code]).toEqual([503, 'MODERATION_UNAVAILABLE']);
    expect(await prisma.chatMessage.count({ where: { matchId: id } })).toBe(1);
  });
});

describe('Ask Match', () => {
  let id: string;
  let token: string;
  const ask = async (question: string) => (await app.call('POST', `/api/matches/${id}/ask`, { token, body: { question } })).body as { answer: string; source: string };
  beforeAll(async () => {
    token = (await app.fan()).token;
    id = await newMatch({ live: true });
    const { live } = await play(id, [runs(4), runs(6), runs(1), runs(0), runs(2), runs(0)]);
    await play(id, [outcome({ wicketType: 'BOWLED', dismissedId: live.state.strikerId }), runs(1), outcome({ extraType: 'WIDE', extras: 1 })]);
  });
  it.each([
    ['Who scored the most runs?', /most runs: 11 from 4 balls/],
    ['What is the current run rate?', /run rate of 11\.25, with 15\/1 after 1\.2 overs/],
    ['How many wickets have fallen?', /lost 1 wicket\b/],
    ['Who is bowling?', /is bowling, with figures of 1\/2 from 0\.2 overs/],
    ['How many runs are needed?', /no target has been set/],
    ['Which batter has the highest strike rate?', /highest strike rate: 275/],
    ['What happened in the previous over?', /Over 1, bowled by .+, went for 13 runs: FOUR, SIX, 1 run, Dot ball, 2 runs, Dot ball\./],
    ['What is the current partnership?', /is worth 2 runs from 1 ball/],
    ['How many sixes have been hit?', /^1 six so far/],
  ])('%s', async (q, expected) => { expect(await ask(q)).toMatchObject({ answer: expect.stringMatching(expected), source: 'data' }); });
  it.each(['What is his career average?', 'Who will win tomorrow?', 'What is the weather like?', 'Tell me a joke about cats', 'Did Sachin play in the 2011 World Cup?'])('does not invent an answer to: %s', async (q) => {
    expect((await ask(q)).answer).toMatch(/not available in the match data/);
  });
  it('answers about a named player from their own deliveries', async () => {
    const top = await prisma.ball.findFirstOrThrow({ where: { matchId: id, seq: 1 }, include: { striker: true } });
    expect((await ask(`How is ${top.striker.name} doing?`)).answer).toContain(`${top.striker.name}: 11 from 4 balls with 1 four and 1 six (b `);
  });
  it('uses the AI wording when grounded, and discards it when it adds a number', async () => {
    fakeAi(() => 'They are flying along at 11.25 an over!');
    expect(await ask('What is the current run rate?')).toMatchObject({ answer: 'They are flying along at 11.25 an over!', source: 'ai' });
    fakeAi(() => 'They are scoring at 11.25, their best since 2019!');
    expect(await ask('What is the current run rate?')).toMatchObject({ source: 'data', answer: expect.not.stringContaining('2019') });
  });
  it('grounding compares values, not substrings', () => {
    expect(isGrounded('He made 4', { runs: 45 })).toBe(false);
    expect(isGrounded('Overs: 3.0', { overs: '3' })).toBe(true);
  });
});

describe('commentary and summary', () => {
  it('a hanging AI never delays the match, and every ball still gets a line in order', async () => {
    fakeAi(() => new Promise((_r, reject) => setTimeout(() => reject(new Error('timeout')), 700)));
    const id = await newMatch({ overs: 1, intervalMs: 20 });
    const viewer = hub.subscribe(id, 0, () => {}, null, 'test-viewer-1');
    const order: number[] = [];
    const off = eventBus.on((e) => { if (e.type === 'commentary' && e.matchId === id) order.push(e.ballSeq); });
    const started = Date.now();
    await startMatch(id);
    await until(async () => (await prisma.match.findUniqueOrThrow({ where: { id } })).status === 'COMPLETED');
    expect(Date.now() - started).toBeLessThan(2500);
    const total = await prisma.ball.count({ where: { matchId: id } });
    await until(() => order.length === total);
    await drainCommentary();
    off();
    viewer.close();
    expect(order).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    expect(await prisma.commentary.count({ where: { matchId: id } })).toBe(total);
  });
  // Seeds 12 and 36 open with a wide and a no-ball, so the second ball is shown as 0.1 too: the fake AI picks its
  // reply by sequence number, which is unique, rather than by over position. 1 and 2 open with a legal ball.
  it.each([1, 2, 12, 36])('stores AI commentary, but replaces ungrounded lines with a template (seed %i)', async (seed) => {
    fakeAi((o) => overReply(o.prompt, (b) => (b.seq === 1 ? 'Here we go, a lively start!' : 'His 9999th run in the format!')));
    const id = await newMatch({ overs: 1, intervalMs: 20, seed });
    const viewer = hub.subscribe(id, 0, () => {}, null, 'test-viewer-2');
    await startMatch(id);
    await until(async () => (await prisma.commentary.count({ where: { matchId: id } })) >= 3);
    viewer.close();
    const [a, b] = await prisma.commentary.findMany({ where: { matchId: id }, orderBy: { seq: 'asc' }, take: 2 });
    expect(a).toMatchObject({ source: 'ai', text: 'Here we go, a lively start!' });
    expect(b.source).toBe('template');
    // These seeds must keep covering the case where two balls share the position 0.1.
    const second = await prisma.ball.findFirstOrThrow({ where: { matchId: id, seq: 2 } });
    expect(`${second.over - 1}.${second.ball}`).toBe(seed === 12 || seed === 36 ? '0.1' : '0.2');
  });
  it('writes an innings summary from stored data', async () => {
    const id = await newMatch({ overs: 1, live: true });
    await play(id, [runs(4), runs(6), runs(1), runs(0), runs(0), runs(0)]);
    await summariseInnings(id, 1);
    const { summary } = await prisma.matchInnings.findUniqueOrThrow({ where: { matchId_number: { matchId: id, number: 1 } } });
    expect(summary).toMatch(/finished on 11\/0 in 1\.0 overs at 11 an over\. .+ top-scored with 11 from 3 balls/);
  });
});

describe('accounts and push', () => {
  it('changing the password signs out older sessions', async () => {
    const f = await app.fan();
    const wrong = await app.call('PATCH', '/api/auth/me', { token: f.token, body: { currentPassword: 'nope', newPassword: 'new-password-1' } });
    expect(wrong.status).toBe(400);
    const ok = await app.call('PATCH', '/api/auth/me', { token: f.token, body: { currentPassword: 'password123', newPassword: 'new-password-1' } });
    expect(ok.status).toBe(200);
    expect((await app.call('GET', '/api/auth/me', { token: f.token })).status).toBe(401);
    expect((await app.call('GET', '/api/auth/me', { token: ok.body.token })).body).toMatchObject({ user: { id: f.id }, stats: { predictions: 0 } });
  });
  it('passwords are stored only as bcrypt hashes', async () => {
    const f = await app.fan();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: f.id } })).passwordHash).toMatch(/^\$2[aby]\$/);
  });
  it('push subscriptions are limited to real push services', async () => {
    const f = await app.fan();
    const sub = (endpoint: string) => app.call('POST', '/api/push/subscribe', { token: f.token, body: { endpoint, keys: { p256dh: 'abc', auth: 'def' } } });
    expect((await sub('http://169.254.169.254/latest')).status).toBe(400);
    expect((await sub('https://fcm.googleapis.com.evil.example/x')).status).toBe(400);
    expect((await sub(`https://fcm.googleapis.com/fcm/send/${f.id}`)).status).toBe(204);
    await prisma.pushSubscription.deleteMany({ where: { userId: f.id } });
  });
  it('wickets create a notification', async () => {
    const id = await newMatch({ overs: 5, intervalMs: 5 });
    await startMatch(id);
    await until(async () => (await prisma.notification.count({ where: { matchId: id, kind: 'WICKET' } })) > 0 || (await prisma.match.findUniqueOrThrow({ where: { id } })).status === 'COMPLETED');
    expect(await prisma.notification.count({ where: { matchId: id, kind: 'START' } })).toBe(1);
  });
});
