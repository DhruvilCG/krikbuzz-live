// @vitest-environment happy-dom
/**
 * Audit 13 (closure): every form on the profile and control-room pages, driven like a user would:
 * typing, clicking, server success, server validation errors, outages, busy states and double
 * clicks. The real pages, stores and API client run; only fetch (the server) is a stand-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ProfilePage from '../src/pages/ProfilePage';
import AdminPage from '../src/pages/AdminPage';
import { AlertSettings } from '../src/components/AlertSettings';
import { useAuth } from '../src/store/auth';
import { toLocalInput } from '../src/utils/schedule';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};
delete (Element.prototype as { animate?: unknown }).animate; // see ux.test.tsx

// ── a stand-in server: routes answer immediately, or wait until released ──
type Handler = (url: string, body: unknown) => unknown;
let routes: [string, RegExp, Handler][] = [];
const calls: { method: string; url: string; body: unknown }[] = [];
const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const on = (method: string, path: RegExp, h: Handler) => { routes.unshift([method, path, h]); };
const held = () => { let release: (v: unknown) => void = () => {}; const p = new Promise((r) => { release = r; }); return { p, release: (v: unknown) => act(async () => { release(v); await p; }) }; };
beforeEach(() => {
  routes = []; calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const r = routes.find(([m, re]) => m === method && re.test(url));
    if (!r) return json(404, { error: { code: 'NOT_FOUND', message: `No stand-in for ${method} ${url}` } });
    const out = await r[2](url, body);
    return out instanceof Response ? out : json(200, out);
  }));
});
let roots: Root[] = [];
async function mount(el: ReactElement) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => { root.render(el); });
  return host;
}
afterEach(async () => {
  for (const r of roots) await act(async () => r.unmount());
  roots = [];
  document.body.innerHTML = '';
  useAuth.getState().logout();
  vi.unstubAllGlobals();
});
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const until = async (check: () => boolean) => { for (let i = 0; i < 100 && !check(); i++) await settle(); expect(check()).toBe(true); };
const type = (input: Element, value: string) => act(async () => {
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
});
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const btn = (root: ParentNode, text: string | RegExp) => [...root.querySelectorAll('button')].find((b) => (typeof text === 'string' ? b.textContent!.trim() === text : text.test(b.textContent!))) as HTMLButtonElement;
const posts = (re: RegExp) => calls.filter((c) => c.method !== 'GET' && re.test(c.url));

const fan = { id: 'u1', email: 'asha@example.com', name: 'Asha Rao', role: 'FAN' as const };
const admin = { ...fan, id: 'a1', name: 'Admin Person', role: 'ADMIN' as const };
const signIn = (user: typeof fan | typeof admin = fan) => act(async () => { useAuth.getState().accept({ token: 'tok', user }); });
const prefs = { TOSS: true, START: true, WICKET: false, MILESTONE: true, INNINGS: true, CLOSE: true, RESULT: true };

// ───────────────────────── profile ─────────────────────────
describe('profile page', () => {
  const page = async () => {
    await signIn();
    on('GET', /\/api\/auth\/me$/, () => ({ user: fan, stats: { predictions: 12, settled: 10, points: 47, exact: 3, messages: 8 } }));
    on('GET', /\/api\/notifications$/, () => ({ notifications: [], unread: 0, follows: { matches: [], teams: [] }, prefs }));
    const host = await mount(<MemoryRouter><ProfilePage /></MemoryRouter>);
    await settle();
    return host;
  };
  it('stats come from the server; if they cannot be loaded each says Unavailable', async () => {
    const host = await page();
    expect([...host.querySelectorAll('dl.card dd')].map((d) => d.textContent)).toEqual(['47', '12', '3', '8']);
    for (const r of roots) await act(async () => r.unmount());
    roots = [];
    on('GET', /\/api\/auth\/me$/, () => json(503, { error: { code: 'UNAVAILABLE', message: 'down' } }));
    const again = await mount(<MemoryRouter><ProfilePage /></MemoryRouter>);
    await settle();
    expect([...again.querySelectorAll('dl.card dd')].map((d) => d.textContent)).toEqual(['Unavailable', 'Unavailable', 'Unavailable', 'Unavailable']);
  });

  describe('display name', () => {
    it('Save is off while the name is unchanged or shorter than two characters', async () => {
      const host = await page();
      const save = btn(host, 'Save name');
      expect(save.disabled).toBe(true);
      await type(host.querySelector('#p-name')!, ' A ');
      expect(save.disabled).toBe(true);
      await type(host.querySelector('#p-name')!, ' Asha Rao ');
      expect(save.disabled).toBe(true); // same as now, once trimmed
      await type(host.querySelector('#p-name')!, 'Asha R');
      expect(save.disabled).toBe(false);
    });
    it('saves: busy while sending (a second click sends nothing), then a confirmation and the new name everywhere', async () => {
      const host = await page();
      const answer = held();
      on('PATCH', /\/api\/auth\/me$/, () => answer.p);
      await type(host.querySelector('#p-name')!, 'Asha R');
      await click(btn(host, 'Save name'));
      expect(btn(host, 'Save name').disabled).toBe(true);
      expect(btn(host, 'Save name').getAttribute('aria-busy')).toBe('true');
      await click(btn(host, 'Save name'));
      expect(posts(/auth\/me/)).toHaveLength(1);
      expect(posts(/auth\/me/)[0].body).toEqual({ name: 'Asha R' });
      await answer.release({ token: 'tok2', user: { ...fan, name: 'Asha R' } });
      await until(() => host.textContent!.includes('Name saved.'));
      expect(useAuth.getState().user!.name).toBe('Asha R');
      expect(host.querySelector('h1')!.textContent).toBe('Asha R');
    });
    it('a server validation error is shown, and the typed name is kept', async () => {
      const host = await page();
      on('PATCH', /\/api\/auth\/me$/, () => json(400, { error: { code: 'VALIDATION_ERROR', message: 'Name must be at most 60 characters.', details: [{ field: 'name', message: 'Name must be at most 60 characters.' }] } }));
      await type(host.querySelector('#p-name')!, 'Asha Rao Again');
      await click(btn(host, 'Save name'));
      await until(() => host.textContent!.includes('Name must be at most 60 characters.'));
      expect((host.querySelector('#p-name') as HTMLInputElement).value).toBe('Asha Rao Again');
      expect(useAuth.getState().user!.name).toBe('Asha Rao');
      expect(btn(host, 'Save name').disabled).toBe(false); // ready to try again
    });
    it('the server cannot be reached: a message, and Save works again', async () => {
      const host = await page();
      let up = false;
      on('PATCH', /\/api\/auth\/me$/, () => { if (!up) throw new TypeError('Failed to fetch'); return { token: 'tok', user: { ...fan, name: 'Asha R' } }; });
      await type(host.querySelector('#p-name')!, 'Asha R');
      await click(btn(host, 'Save name'));
      await until(() => host.textContent!.includes('Could not reach the server. Try again in a moment.'));
      up = true;
      await click(btn(host, 'Save name'));
      await until(() => host.textContent!.includes('Name saved.'));
    });
  });

  describe('password', () => {
    it('Change is off until the current password is entered and the new one has 8 characters', async () => {
      const host = await page();
      const change = btn(host, 'Change password');
      expect(change.disabled).toBe(true);
      await type(host.querySelector('#p-cur')!, 'oldpass12');
      expect(change.disabled).toBe(true);
      await type(host.querySelector('#p-new')!, 'short1');
      expect(change.disabled).toBe(true);
      await type(host.querySelector('#p-new')!, 'newpass123');
      expect(change.disabled).toBe(false);
    });
    it('a wrong current password: the server\'s message; nothing is cleared, so it can be corrected', async () => {
      const host = await page();
      on('PATCH', /\/api\/auth\/me$/, () => json(401, { error: { code: 'WRONG_PASSWORD', message: 'Your current password is not correct.' } }));
      await type(host.querySelector('#p-cur')!, 'wrongpass1');
      await type(host.querySelector('#p-new')!, 'newpass123');
      await click(btn(host, 'Change password'));
      await until(() => host.textContent!.includes('Your current password is not correct.'));
      expect((host.querySelector('#p-cur') as HTMLInputElement).value).toBe('wrongpass1');
      expect(useAuth.getState().user).not.toBeNull(); // a wrong password is not a session ending
    });
    it('a new password the server rejects (no number): its rule is shown', async () => {
      const host = await page();
      on('PATCH', /\/api\/auth\/me$/, () => json(400, { error: { code: 'VALIDATION_ERROR', message: 'Include at least one letter and one number.', details: [] } }));
      await type(host.querySelector('#p-cur')!, 'oldpass12');
      await type(host.querySelector('#p-new')!, 'onlyletters');
      await click(btn(host, 'Change password'));
      await until(() => host.textContent!.includes('Include at least one letter and one number.'));
    });
    it('changed: both fields are cleared, the new session is kept, and the confirmation says other devices were signed out', async () => {
      const host = await page();
      on('PATCH', /\/api\/auth\/me$/, () => ({ token: 'fresh-token', user: fan }));
      await type(host.querySelector('#p-cur')!, 'oldpass12');
      await type(host.querySelector('#p-new')!, 'newpass123');
      await click(btn(host, 'Change password'));
      await until(() => host.textContent!.includes('Password changed. Other devices were signed out.'));
      expect(posts(/auth\/me/)[0].body).toEqual({ currentPassword: 'oldpass12', newPassword: 'newpass123' });
      expect([(host.querySelector('#p-cur') as HTMLInputElement).value, (host.querySelector('#p-new') as HTMLInputElement).value]).toEqual(['', '']);
      expect(useAuth.getState().token).toBe('fresh-token');
    });
  });

  it('sign out other devices: busy, confirmed, and an outage reported', async () => {
    const host = await page();
    const answer = held();
    on('POST', /sign-out-everywhere$/, () => answer.p);
    await click(btn(host, 'Sign out other devices'));
    await click(btn(host, 'Sign out other devices'));
    expect(posts(/sign-out-everywhere/)).toHaveLength(1);
    await answer.release({ token: 'tok3', user: fan });
    await until(() => host.textContent!.includes('Every other device has been signed out.'));
    expect(useAuth.getState().token).toBe('tok3');
    on('POST', /sign-out-everywhere$/, () => json(500, { error: { code: 'INTERNAL', message: 'Something went wrong on our side.' } }));
    await click(btn(host, 'Sign out other devices'));
    await until(() => host.textContent!.includes('Something went wrong on our side.'));
  });
});

// ───────────────────────── alert settings ─────────────────────────
describe('alert settings', () => {
  const box = (host: HTMLElement, label: string) => [...host.querySelectorAll('label')].find((l) => l.textContent!.startsWith(label))!.querySelector('input') as HTMLInputElement;
  it('a toggle is saved; a failure puts it back and says why', async () => {
    await signIn();
    on('GET', /\/api\/notifications$/, () => ({ notifications: [], unread: 0, follows: { matches: [], teams: [] }, prefs }));
    let fail = false;
    on('PATCH', /prefs$/, (_u, body) => (fail ? json(500, { error: { code: 'INTERNAL', message: 'Something went wrong on our side.' } }) : { prefs: { ...prefs, ...(body as object) } }));
    const host = await mount(<AlertSettings />);
    await until(() => !!host.querySelector('fieldset'));
    expect(box(host, 'Wickets').checked).toBe(false);
    await click(box(host, 'Wickets'));
    await settle();
    expect(box(host, 'Wickets').checked).toBe(true);
    expect(posts(/prefs/)[0].body).toEqual({ WICKET: true });
    fail = true;
    await click(box(host, 'Toss'));
    await settle();
    expect(box(host, 'Toss').checked).toBe(true); // put back
    expect(host.textContent).toContain('Something went wrong on our side.');
  });
  it('rapid toggles: an older answer arriving last does not undo the newest choice', async () => {
    await signIn();
    on('GET', /\/api\/notifications$/, () => ({ notifications: [], unread: 0, follows: { matches: [], teams: [] }, prefs }));
    const answers: ReturnType<typeof held>[] = [];
    on('PATCH', /prefs$/, () => { const h = held(); answers.push(h); return h.p; });
    const host = await mount(<AlertSettings />);
    await until(() => !!host.querySelector('fieldset'));
    await click(box(host, 'Wickets')); // on
    await click(box(host, 'Wickets')); // off again
    expect(answers).toHaveLength(2);
    await answers[1].release({ prefs: { ...prefs, WICKET: false } }); // the newer answer first
    await answers[0].release({ prefs: { ...prefs, WICKET: true } }); // the older one last
    await settle();
    expect(box(host, 'Wickets').checked).toBe(false);
  });
  it('the settings cannot be loaded: the reason is shown', async () => {
    await signIn();
    on('GET', /\/api\/notifications$/, () => json(503, { error: { code: 'UNAVAILABLE', message: 'Alerts are unavailable right now.' } }));
    const host = await mount(<AlertSettings />);
    await until(() => host.textContent!.includes('Alerts are unavailable right now.'));
  });
});

// ───────────────────────── control room ─────────────────────────
describe('control room', () => {
  const t = (id: string, name: string) => ({ id, name, short: name.slice(0, 3).toUpperCase(), city: name.split(' ')[0], primary: '#123', secondary: '#456', players: [] });
  const teams = [t('t1', 'Bengaluru Blazers'), t('t2', 'Chennai Cyclones'), t('t3', 'Delhi Dynamos')];
  const summary = (id: string, status: string, o: object = {}) => ({ id, status, title: `Match ${id}`, home: teams[0], away: teams[1], oversLimit: 20, intervalMs: 10_000, preset: 'BALANCED', venue: 'Garden Arena', viewers: 0, result: null, scheduledAt: new Date(Date.now() + 86_400_000).toISOString(), startedAt: null, state: null, winnerTeamId: null, tossText: null, lastSeq: 0, ...o });
  let list: ReturnType<typeof summary>[] = [];
  const page = async () => {
    await signIn(admin);
    on('GET', /\/api\/matches$/, () => ({ matches: list }));
    on('GET', /\/api\/teams$/, () => ({ teams }));
    on('GET', /\/api\/ai\/usage$|\/api\/admin\/ai/, () => ({ providers: [], moderationUsesAi: false }));
    const host = await mount(<MemoryRouter><Routes><Route path="*" element={<AdminPage />} /></Routes></MemoryRouter>);
    await until(() => !!host.querySelector('form'));
    return host;
  };
  const note = (host: HTMLElement) => host.querySelector('h1 + p[role="status"]')!.textContent;
  const card = (host: HTMLElement, id: string) => host.querySelector(`article[aria-label="Match ${id}"]`) as HTMLElement;
  const create = (host: HTMLElement) => host.querySelector('section.card form') as HTMLFormElement;
  const field = (form: HTMLElement, label: string) => [...form.querySelectorAll('label')].find((l) => l.textContent!.startsWith(label))!.querySelector('input, select') as HTMLInputElement;
  beforeEach(() => { list = [summary('up', 'UPCOMING'), summary('live', 'LIVE'), summary('paused', 'PAUSED'), summary('done', 'COMPLETED', { result: 'Blazers won by 5 runs' })]; });

  it('each match offers only the actions its state allows', async () => {
    const host = await page();
    const names = (id: string) => [...card(host, id).querySelectorAll('button')].map((b) => b.textContent!.trim());
    expect(names('up')).toEqual(['Start', 'Settings', 'Stop']);
    expect(names('live')).toEqual(['Pause', 'Settings', 'Stop']);
    expect(names('paused')).toEqual(['Resume', 'Settings', 'Stop']);
    expect(names('done')).toEqual(['Play a rematch']);
  });
  it.each([['up', 'Start', 'start', 'Match up is live.'], ['live', 'Pause', 'pause', 'Match live is paused.'], ['paused', 'Resume', 'resume', 'Match paused has resumed.'], ['done', 'Play a rematch', 'restart', 'A rematch of Match done is live.']])('%s: %s sends "%s", confirms, and refreshes the list', async (id, label, action, text) => {
    const host = await page();
    on('POST', new RegExp(`/api/matches/${id}/simulate$`), () => ({ simulation: { matchId: id, status: 'LIVE', running: true, lastSeq: 0, intervalMs: 10_000 } }));
    const before = calls.filter((c) => c.method === 'GET' && /\/api\/matches$/.test(c.url)).length;
    await click(btn(card(host, id), label));
    await until(() => note(host) === text);
    expect(posts(/simulate/).map((c) => c.body)).toEqual([{ action }]);
    expect(calls.filter((c) => c.method === 'GET' && /\/api\/matches$/.test(c.url)).length).toBeGreaterThan(before);
  });
  it('Stop asks first: Keep cancels without a request; Abandon match sends "stop"', async () => {
    const host = await page();
    on('POST', /\/api\/matches\/live\/simulate$/, () => ({ simulation: {} }));
    await click(btn(card(host, 'live'), 'Stop'));
    await click(btn(card(host, 'live'), 'Keep'));
    expect(posts(/simulate/)).toHaveLength(0);
    expect(btn(card(host, 'live'), 'Stop')).toBeDefined();
    await click(btn(card(host, 'live'), 'Stop'));
    await click(btn(card(host, 'live'), 'Abandon match'));
    await until(() => note(host) === 'Match live was abandoned.');
    expect(posts(/simulate/).map((c) => c.body)).toEqual([{ action: 'stop' }]);
  });
  it('an action refused by the server (lost admin rights, or an invalid move) is reported; a double click sends once', async () => {
    const host = await page();
    const answer = held();
    on('POST', /\/api\/matches\/up\/simulate$/, () => answer.p);
    await click(btn(card(host, 'up'), 'Start'));
    await click(btn(card(host, 'up'), 'Start'));
    expect(posts(/simulate/)).toHaveLength(1);
    expect(btn(card(host, 'up'), 'Start').disabled).toBe(true);
    await answer.release(json(403, { error: { code: 'FORBIDDEN', message: 'Only administrators can do that.' } }));
    await until(() => note(host) === 'Only administrators can do that.');
    expect(btn(card(host, 'up'), 'Start').disabled).toBe(false);
  });

  describe('new match form', () => {
    it('defaults are valid: home and away differ, 20 overs, a start an hour ahead', async () => {
      const host = await page();
      const f = create(host);
      expect([field(f, 'Home team').value, field(f, 'Away team').value, field(f, 'Overs per side').value]).toEqual(['t1', 't2', '20']);
      expect((f.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(false);
    });
    it.each([
      ['the same team twice', 'Away team', 't1', 'Choose two different teams.'],
      ['0 overs', 'Overs per side', '0', null], ['51 overs', 'Overs per side', '51', null], ['2.5 overs', 'Overs per side', '2.5', null],
      ['0.5 seconds between balls', 'Seconds between balls', '0.5', null], ['31 seconds', 'Seconds between balls', '31', null],
    ])('invalid: %s keeps Create off', async (_n, label, value, message) => {
      const host = await page();
      const f = create(host);
      await type(field(f, label), value);
      expect((f.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);
      if (message) expect(f.textContent).toContain(message);
      await act(async () => { f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
      expect(posts(/\/api\/matches$/)).toHaveLength(0);
    });
    it('a venue of one character and a start in the past are explained once submitted, and nothing is sent', async () => {
      const host = await page();
      const f = create(host);
      await type(field(f, 'Venue'), 'X');
      await act(async () => { f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
      expect(f.textContent).toContain('The venue must be 2 to 80 characters.');
      expect(field(f, 'Venue').getAttribute('aria-invalid')).toBe('true');
      await type(field(f, 'Venue'), '');
      await type(field(f, 'Start time'), toLocalInput(new Date(Date.now() - 3_600_000)));
      await act(async () => { f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
      expect(f.textContent).toContain('The start time is in the past. Choose a later time.');
      expect(posts(/\/api\/matches$/)).toHaveLength(0);
    });
    it('valid: one request with exactly the chosen settings; busy meanwhile; confirmed', async () => {
      const host = await page();
      const answer = held();
      on('POST', /\/api\/matches$/, () => answer.p);
      const f = create(host);
      const start = toLocalInput(new Date(Date.now() + 2 * 3_600_000));
      await type(field(f, 'Away team'), 't3');
      await type(field(f, 'Overs per side'), '5');
      await type(field(f, 'Seconds between balls'), '2.5');
      await type(field(f, 'Venue'), '  Lake Ground ');
      await type(field(f, 'Start time'), start);
      await type(field(f, 'Conditions'), 'BATTING');
      await click(f.querySelector('button[type="submit"]')!);
      await click(f.querySelector('button[type="submit"]')!);
      expect(posts(/\/api\/matches$/)).toHaveLength(1);
      expect(posts(/\/api\/matches$/)[0].body).toEqual({ homeTeamId: 't1', awayTeamId: 't3', oversLimit: 5, intervalMs: 2500, preset: 'BATTING', venue: 'Lake Ground', scheduledAt: new Date(start).toISOString() });
      await answer.release({ match: summary('new', 'UPCOMING') });
      await until(() => note(host)!.startsWith('Match created for'));
    });
    it('the server refuses (its own validation): the message is shown and the form keeps its values', async () => {
      const host = await page();
      on('POST', /\/api\/matches$/, () => json(400, { error: { code: 'VALIDATION_ERROR', message: 'A match between these teams is already scheduled at that time.' } }));
      const f = create(host);
      await type(field(f, 'Overs per side'), '7');
      await click(f.querySelector('button[type="submit"]')!);
      await until(() => note(host) === 'A match between these teams is already scheduled at that time.');
      expect(field(create(host), 'Overs per side').value).toBe('7');
    });
    it('fewer than two teams: no form, and how to add them', async () => {
      await signIn(admin);
      on('GET', /\/api\/matches$/, () => ({ matches: [] }));
      on('GET', /\/api\/teams$/, () => ({ teams: [teams[0]] }));
      const host = await mount(<MemoryRouter><AdminPage /></MemoryRouter>);
      await until(() => host.textContent!.includes('Two teams are needed'));
      expect(host.querySelector('section.card form')).toBeNull();
      expect(host.textContent).toContain('No matches');
    });
  });

  describe('settings of an existing match', () => {
    it('upcoming: only the changed fields are sent', async () => {
      const host = await page();
      on('PATCH', /\/api\/matches\/up$/, () => ({ match: summary('up', 'UPCOMING') }));
      await click(btn(card(host, 'up'), 'Settings'));
      const f = card(host, 'up').querySelector('form')!;
      await type(field(f, 'Seconds between balls'), '4');
      await type(field(f, 'Venue'), 'River Park');
      await click(f.querySelector('button[type="submit"]')!);
      await until(() => note(host) === 'Settings saved.');
      expect(posts(/\/api\/matches\/up$/)[0].body).toEqual({ intervalMs: 4000, venue: 'River Park' });
      expect(card(host, 'up').querySelector('form')).toBeNull(); // closed after saving
    });
    it('started: teams, overs and start time are locked, and never sent', async () => {
      const host = await page();
      on('PATCH', /\/api\/matches\/live$/, () => ({ match: summary('live', 'LIVE') }));
      await click(btn(card(host, 'live'), 'Settings'));
      const f = card(host, 'live').querySelector('form')!;
      expect([field(f, 'Home team').disabled, field(f, 'Away team').disabled, field(f, 'Overs per side').disabled, field(f, 'Start time').disabled]).toEqual([true, true, true, true]);
      expect(f.textContent).toContain('Teams and overs are fixed once a match starts.');
      await type(field(f, 'Conditions'), 'BOWLING');
      await click(f.querySelector('button[type="submit"]')!);
      await until(() => note(host) === 'Settings saved.');
      expect(posts(/\/api\/matches\/live$/)[0].body).toEqual({ preset: 'BOWLING' });
    });
    it('an existing match must keep a venue', async () => {
      const host = await page();
      await click(btn(card(host, 'up'), 'Settings'));
      const f = card(host, 'up').querySelector('form')!;
      await type(field(f, 'Venue'), '   ');
      await act(async () => { f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
      expect(f.textContent).toContain('Enter a venue.');
      expect(posts(/\/api\/matches\/up$/)).toHaveLength(0);
    });
  });

  it('stale data: the list refreshes every 3 s, and the actions follow the state another admin (or the simulator) set', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const host = await page();
    expect(btn(card(host, 'live'), 'Pause')).toBeDefined();
    list = list.map((m) => (m.id === 'live' ? { ...m, status: 'PAUSED' } : m));
    await act(async () => { vi.advanceTimersByTime(3000); });
    await until(() => !!btn(card(host, 'live'), 'Resume'));
    expect(btn(card(host, 'live'), 'Pause')).toBeUndefined();
    vi.useRealTimers();
  });
  it('acting on a card that is out of date: the server\'s refusal is shown, and the next refresh shows the real state', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const host = await page();
    // The match has just finished, but the card still shows it live.
    list = list.map((m) => (m.id === 'live' ? { ...m, status: 'COMPLETED', result: 'Blazers won by 2 runs' } : m)) as typeof list;
    on('POST', /\/api\/matches\/live\/simulate$/, () => json(409, { error: { code: 'NOT_LIVE', message: 'Only a live match can be paused.' } }));
    await click(btn(card(host, 'live'), 'Pause'));
    await until(() => note(host) === 'Only a live match can be paused.');
    await act(async () => { vi.advanceTimersByTime(3000); });
    await until(() => !!btn(card(host, 'live'), 'Play a rematch'));
    vi.useRealTimers();
  });
  it('the list cannot be loaded: an error with Try again, which recovers', async () => {
    await signIn(admin);
    let fail = true;
    on('GET', /\/api\/matches$/, () => (fail ? json(500, { error: { code: 'INTERNAL', message: 'Something went wrong on our side.' } }) : { matches: list }));
    on('GET', /\/api\/teams$/, () => ({ teams }));
    const host = await mount(<MemoryRouter><AdminPage /></MemoryRouter>);
    await until(() => !!host.querySelector('[role="alert"]'));
    fail = false;
    await click(btn(host, /Try again/));
    await until(() => !!card(host, 'live'));
  });
});
