import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { safeNext } from '../src/utils/redirect';

const KEY = 'krikbuzz.session';
const fan = { id: 'u1', email: 'fan@example.com', name: 'Fan One', role: 'FAN' as const };
let storage: Map<string, string>;
const reply = (status: number, body: unknown) => vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

/** A fresh page load: new storage, then the auth store module is evaluated again. */
async function load(saved?: unknown) {
  vi.resetModules();
  storage = new Map(saved ? [[KEY, JSON.stringify(saved)]] : []);
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) });
  vi.stubGlobal('window', { addEventListener: () => {} });
  vi.stubGlobal('navigator', { onLine: true });
  return (await import('../src/store/auth')).useAuth;
}
beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('session in the browser', () => {
  it('a refresh restores a saved session, unverified until the server confirms it', async () => {
    const useAuth = await load({ token: 't1', user: fan });
    expect(useAuth.getState()).toMatchObject({ token: 't1', user: fan, verified: false });
  });
  it('the server, not the browser, decides the role: an edited ADMIN is put back to FAN', async () => {
    const useAuth = await load({ token: 't1', user: { ...fan, role: 'ADMIN' } });
    const fetch = reply(200, { user: fan, stats: {} });
    vi.stubGlobal('fetch', fetch);
    await useAuth.getState().verify();
    expect(fetch.mock.calls[0][1]).toMatchObject({ headers: { authorization: 'Bearer t1' } });
    expect(useAuth.getState()).toMatchObject({ user: { role: 'FAN' }, verified: true });
    expect(JSON.parse(storage.get(KEY)!).user.role).toBe('FAN');
  });
  it('an expired or rejected token signs the user out and says why', async () => {
    const useAuth = await load({ token: 'old', user: fan });
    vi.stubGlobal('fetch', reply(401, { error: { code: 'INVALID_TOKEN', message: 'Your session is invalid or has expired.' } }));
    await useAuth.getState().verify();
    expect(useAuth.getState()).toMatchObject({ user: null, token: null, expired: true, verified: false });
    expect(storage.has(KEY)).toBe(false);
  });
  it('an outage does not sign anyone out, but does not count as verified either', async () => {
    const useAuth = await load({ token: 't1', user: fan });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await useAuth.getState().verify();
    expect(useAuth.getState()).toMatchObject({ user: fan, verified: false });
  });
  it('signing in stores the session, marks it verified and greets the user; signing out clears it', async () => {
    const useAuth = await load();
    useAuth.getState().accept({ token: 't2', user: fan }, 'Welcome back, Fan.');
    expect(useAuth.getState()).toMatchObject({ token: 't2', verified: true, welcome: 'Welcome back, Fan.' });
    expect(JSON.parse(storage.get(KEY)!).token).toBe('t2');
    useAuth.getState().logout();
    expect(useAuth.getState()).toMatchObject({ user: null, token: null, expired: false, welcome: null });
    expect(storage.has(KEY)).toBe(false);
  });
  it('after signing out, requests carry no token', async () => {
    const useAuth = await load({ token: 't1', user: fan });
    useAuth.getState().logout();
    const fetch = reply(200, { matches: [] });
    vi.stubGlobal('fetch', fetch);
    const { api } = await import('../src/services/api');
    await api.matches();
    expect(fetch.mock.calls[0][1]?.headers).not.toHaveProperty('authorization');
  });
  it('any API call answered "invalid token" signs the user out', async () => {
    const useAuth = await load({ token: 't1', user: fan });
    vi.stubGlobal('fetch', reply(401, { error: { code: 'INVALID_TOKEN', message: 'expired' } }));
    const { api } = await import('../src/services/api');
    await expect(api.notifications()).rejects.toThrow();
    expect(useAuth.getState().user).toBeNull();
  });
  it('a wrong password does not sign out a signed-in user', async () => {
    const useAuth = await load({ token: 't1', user: fan });
    vi.stubGlobal('fetch', reply(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Incorrect email or password.' } }));
    const { api } = await import('../src/services/api');
    await expect(api.login({ email: 'x@example.com', password: 'nope' })).rejects.toThrow('Incorrect email or password.');
    expect(useAuth.getState().user).toEqual(fan);
  });
});

describe('redirect after sign-in', () => {
  it.each([['/matches/abc', '/matches/abc'], ['/profile?tab=1', '/profile?tab=1'], [null, '/matches'], ['https://evil.example', '/matches'], ['//evil.example', '/matches'], ['/\\evil.example', '/matches'], ['javascript:alert(1)', '/matches']])('%s goes to %s', (next, to) => {
    expect(safeNext(next)).toBe(to);
  });
});
