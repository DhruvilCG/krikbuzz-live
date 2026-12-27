import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, freshness } from '../src/services/api';

afterEach(() => vi.unstubAllGlobals());
const reply = (cached: boolean) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ matches: [] }), { status: 200, headers: cached ? { 'x-from-cache': '1' } : {} })));

describe('saved data is never passed off as live', () => {
  it('flags data served from the offline cache, and clears the flag when the server answers again', async () => {
    const seen: boolean[] = [];
    freshness.listeners.add((s) => seen.push(s));
    reply(true);
    expect((await api.matches()).cached).toBe(true);
    expect(freshness.stale).toBe(true);
    reply(false);
    await api.matches();
    expect(freshness.stale).toBe(false);
    expect(seen).toEqual([true, false]);
  });
});
