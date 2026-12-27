import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiProvider } from '../src/services/ai/providers/gemini';
import { OpenAiCompatibleProvider } from '../src/services/ai/providers/openai';
import { llm } from '../src/services/ai/providers';
import { ProviderError } from '../src/services/ai/providers/types';

afterEach(() => { vi.unstubAllGlobals(); llm.use(null); });
const stub = (status: number, body: unknown) => {
  const f = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', f);
  return f;
};
const ask = { system: 'SYS', prompt: 'PROMPT', json: true };

describe('AI providers', () => {
  it('Gemini: request format, key in a header rather than the URL, reasoning parts ignored', async () => {
    const f = stub(200, { candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text: ' Shot! ' }] } }] });
    expect(await new GeminiProvider('KEY', 'some-model').generate(ask)).toBe('Shot!');
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/some-model:generateContent');
    expect(init.headers).toMatchObject({ 'x-goog-api-key': 'KEY' });
    expect(JSON.parse(String(init.body))).toMatchObject({ systemInstruction: { parts: [{ text: 'SYS' }] }, contents: [{ role: 'user', parts: [{ text: 'PROMPT' }] }], generationConfig: { responseMimeType: 'application/json' } });
  });
  it('OpenAI-compatible: request format and parsing', async () => {
    const f = stub(200, { choices: [{ message: { content: 'Four!' } }] });
    expect(await new OpenAiCompatibleProvider('openai', 'KEY', 'http://localhost:9/v1/', 'm').generate(ask)).toBe('Four!');
    expect(f.mock.calls[0][0]).toBe('http://localhost:9/v1/chat/completions');
    expect(JSON.parse(String(f.mock.calls[0][1].body))).toMatchObject({ model: 'm', messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'PROMPT' }] });
  });
  it.each([[500, {}], [200, {}]])('fails clearly on status %i with an unusable body', async (status, body) => {
    stub(status, body);
    await expect(new GeminiProvider('K', 'm').generate(ask)).rejects.toBeInstanceOf(ProviderError);
  });
  it('moves to the next provider when one hits its daily limit, and reports it', async () => {
    const daily = vi.fn(async () => { throw new ProviderError('Quota exceeded: requests per day', 429); });
    const backup = vi.fn(async () => 'from the backup');
    llm.use([{ name: 'first', model: 'a', generate: daily }, { name: 'second', model: 'b', generate: backup }]);
    expect(await llm.generate(ask)).toBe('from the backup');
    expect(await llm.generate(ask)).toBe('from the backup');
    expect(daily).toHaveBeenCalledTimes(1); // Rested after its limit, not retried on every request.
    expect(llm.usage()).toMatchObject([{ name: 'first', status: 'limit', usedToday: 0, failedToday: 1 }, { name: 'second', status: 'ready', usedToday: 2 }]);
    expect(new Date(llm.usage()[0].availableAt!).getTime() - Date.now()).toBeGreaterThan(50 * 60_000);
  });
  it('a per-minute limit rests a provider briefly, honouring Retry-After', async () => {
    const busy = vi.fn(async () => { throw new ProviderError('Too many requests', 429, 7000); });
    llm.use([{ name: 'only', generate: busy }]);
    await expect(llm.generate(ask)).rejects.toThrow();
    const wait = new Date(llm.usage()[0].availableAt!).getTime() - Date.now();
    expect(wait).toBeGreaterThan(5000);
    expect(wait).toBeLessThan(8000);
    expect(llm.usage()[0].status).toBe('busy');
  });
  it('the circuit opens after a throttle, so an outage costs nothing per ball', async () => {
    const generate = vi.fn(async () => { throw new ProviderError('quota', 429); });
    llm.use({ name: 'fake', generate });
    await expect(llm.generate(ask)).rejects.toThrow('quota');
    expect(llm.available).toBe(false);
    await expect(llm.generate(ask)).rejects.toThrow('resting');
    expect(generate).toHaveBeenCalledTimes(1);
  });
});
