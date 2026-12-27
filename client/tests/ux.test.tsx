// @vitest-environment happy-dom
/**
 * Audit 13: interaction tests in a DOM. Real components, real stores and the real API client;
 * only `fetch` (the server) is a stand-in, answering per route.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useState, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import type { BallEvent, MatchDetail, MatchSummary } from '@krikbuzz/shared';
import { AppLayout } from '../src/layouts/AppLayout';
import { AskPanel } from '../src/components/match/AskPanel';
import { BallAnnouncer } from '../src/components/match/BallAnnouncer';
import { ChatPanel } from '../src/components/match/ChatPanel';
import { PredictPanel } from '../src/components/match/PredictPanel';
import { Notifications } from '../src/components/Notifications';
import { Tabs } from '../src/components/ui';
import { useAuth } from '../src/store/auth';
import { useMatch } from '../src/store/match';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};
// happy-dom rejects an animation's "finished" promise as soon as framer-motion cancels it, which browsers do not (the
// promise is created only when read). Without Element.animate, framer-motion uses its JavaScript animations instead.
delete (Element.prototype as { animate?: unknown }).animate;

// ── a stand-in server ──
type Handler = (url: string, init: RequestInit) => unknown;
let routes: [string, RegExp, Handler][] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const on = (method: string, path: RegExp, h: Handler) => { routes.unshift([method, path, h]); };
const calls: { method: string; url: string; body: unknown }[] = [];
beforeEach(() => {
  routes = []; calls.length = 0;
  on('GET', /\/api\/notifications$/, () => ({ notifications: [], unread: 0, follows: { matches: [], teams: [] }, prefs: {} }));
  on('GET', /\/api\/config$/, () => ({ ai: null, tts: 'browser', vapidPublicKey: null, demo: false }));
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const r = routes.find(([m, re]) => m === method && re.test(url));
    if (!r) return json(404, { error: { code: 'NOT_FOUND', message: `No stand-in for ${method} ${url}` } });
    const out = await r[2](url, init);
    return out instanceof Response ? out : json(200, out);
  }));
});

// ── rendering and interaction helpers ──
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
  useMatch.getState().reset('none');
  vi.unstubAllGlobals();
});
const wait = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const until = async (check: () => boolean, ms = 3000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('timed out'); await wait(20); } };
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const press = (el: Element | Document, key: string) => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
const submit = (form: HTMLFormElement) => act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
const button = (root: ParentNode, name: string | RegExp) => [...root.querySelectorAll('button, a')].find((e) => (typeof name === 'string' ? (e.getAttribute('aria-label') ?? e.textContent ?? '').trim() === name : name.test(e.getAttribute('aria-label') ?? e.textContent ?? ''))) as HTMLElement | undefined;
const fan = { id: 'u1', email: 'fan@example.com', name: 'Asha Rao', role: 'FAN' as const };
const signIn = (user = fan) => act(async () => { useAuth.getState().accept({ token: 'tok', user }); });

const team = (id: string, name: string) => ({ id, name, short: name.slice(0, 3).toUpperCase(), city: name, primary: '#123456', secondary: '#abcdef' });
const ball = (seq: number, o: Partial<BallEvent> & { score?: [number, number] } = {}) => ({
  type: 'ball', matchId: 'm1', seq, innings: 1, over: 1, ball: seq, overDisplay: `0.${seq}`, batterRuns: 0, extras: 0, extraType: null, totalRuns: 0, isLegal: true, isWicket: false, wicketType: null,
  isFreeHit: false, striker: { id: 's', name: 'Advait Hegde' }, bowler: { id: 'b', name: 'Prem Chandran' }, dismissed: null, fielder: null,
  state: { runs: o.score?.[0] ?? 0, wickets: o.score?.[1] ?? 0, result: null, overComplete: false, inningsComplete: false, matchComplete: false }, ...o,
}) as unknown as BallEvent;

// ───────────────────────── match switching ─────────────────────────
describe('switching matches resets the page beneath the layout', () => {
  it('Ask Match answers belong to their match: gone after a switch, and a late answer does not land in the new match', async () => {
    await signIn();
    let release: (v: unknown) => void = () => {};
    on('POST', /\/api\/matches\/a\/ask$/, (_u, init) => (JSON.parse(String(init.body)).question === 'slow one?' ? new Promise((r) => { release = r; }) : { answer: 'Answer about match A.', source: 'data' }));
    let go: (p: string) => void = () => {};
    const Nav = () => { go = useNavigate(); return null; };
    const AskRoute = () => <AskPanel matchId={useParams().id!} />; // no key: the layout alone must reset it
    const host = await mount(<MemoryRouter initialEntries={['/matches/a']}><Nav /><Routes><Route element={<AppLayout />}><Route path="matches/:id" element={<AskRoute />} /></Route></Routes></MemoryRouter>);
    const box = () => host.querySelector('input[aria-label="Question"]') as HTMLInputElement;
    await type(box(), 'Who is bowling?');
    await submit(box().form!);
    await until(() => host.textContent!.includes('Answer about match A.'));
    await type(box(), 'slow one?');
    await submit(box().form!);
    await act(async () => go('/matches/b'));
    expect(host.textContent).not.toContain('Answer about match A.');
    expect(host.textContent).not.toContain('slow one?');
    await act(async () => release({ answer: 'Late answer for A.', source: 'data' }));
    await wait(50);
    expect(host.textContent).not.toContain('Late answer for A.');
    expect(host.textContent).toContain('Ask about this match');
  });
});

// ───────────────────────── keyboard ─────────────────────────
describe('keyboard', () => {
  it('tabs: arrows, Home and End move selection and focus, wrapping at the ends', async () => {
    const Harness = () => { const [v, set] = useState<'a' | 'b' | 'c'>('a'); return <Tabs tabs={[{ id: 'a', label: 'One' }, { id: 'b', label: 'Two' }, { id: 'c', label: 'Three' }]} value={v} onChange={set} label="Demo" idBase="demo" />; };
    const host = await mount(<Harness />);
    const tab = (id: string) => host.querySelector(`#demo-tab-${id}`) as HTMLElement;
    const selected = () => [...host.querySelectorAll('[role="tab"]')].filter((t) => t.getAttribute('aria-selected') === 'true').map((t) => t.textContent);
    tab('a').focus();
    for (const [k, want] of [['ArrowRight', 'Two'], ['End', 'Three'], ['ArrowRight', 'One'], ['ArrowLeft', 'Three'], ['Home', 'One']] as const) {
      await press(document.activeElement!, k);
      expect(selected(), k).toEqual([want]);
      expect(document.activeElement?.textContent).toBe(want);
    }
    expect([...host.querySelectorAll('[role="tab"]')].map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
  });
  it('notifications: Escape closes the panel and puts focus back on the bell', async () => {
    await signIn();
    on('GET', /\/api\/notifications$/, () => ({ notifications: [{ id: 'n1', title: 'Wicket!', body: 'Gone', matchId: 'm1', createdAt: new Date().toISOString(), read: false }], unread: 1, follows: { matches: [], teams: [] }, prefs: {} }));
    on('POST', /\/api\/notifications\/read$/, () => new Response(null, { status: 204 }));
    const host = await mount(<MemoryRouter><Notifications /></MemoryRouter>);
    await wait(30);
    const bell = button(host, /^Notifications/)!;
    await click(bell);
    await until(() => host.textContent!.includes('Wicket!'));
    (host.querySelector('a[href="/matches/m1"]') as HTMLElement).focus();
    await press(document.activeElement!, 'Escape');
    expect(host.textContent).not.toContain('Wicket!');
    expect(document.activeElement).toBe(bell);
  });
  it('mobile menu: Escape closes it and puts focus back on its button', async () => {
    const host = await mount(<MemoryRouter><Routes><Route element={<AppLayout />}><Route index element={<p>Home</p>} /></Route></Routes></MemoryRouter>);
    const toggle = host.querySelector('#menu-toggle') as HTMLElement;
    await click(toggle);
    expect(host.querySelector('#mobile-menu')).not.toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await press(document, 'Escape');
    expect(host.querySelector('#mobile-menu')).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });
});

// ───────────────────────── chat ─────────────────────────
describe('chat interactions', () => {
  const setup = async () => {
    await signIn();
    await act(async () => { useMatch.getState().reset('m1'); useMatch.getState().load({ connection: 'live' }); });
    const host = await mount(<MemoryRouter><ChatPanel matchId="m1" /></MemoryRouter>);
    const input = host.querySelector('input[aria-label="Message"]') as HTMLInputElement;
    const send = async (t: string) => { await type(input, t); await submit(input.form!); await wait(10); };
    const status = () => host.querySelector('form [role="status"]')!.textContent!;
    return { host, input, send, status };
  };
  it('a sent message appears once in the log, trimmed, and the box is cleared', async () => {
    let n = 0;
    on('POST', /\/api\/matches\/m1\/chat$/, (_u, init) => ({ remaining: 4, message: { id: `c${++n}`, userId: 'u1', name: 'Asha Rao', text: JSON.parse(String(init.body)).text, createdAt: new Date().toISOString() } }));
    const { host, input, send } = await setup();
    await send('  Great shot!  ');
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ text: 'Great shot!' });
    expect(input.value).toBe('');
    // The broadcast of the same message must not add a second copy.
    await act(async () => useMatch.getState().apply({ type: 'chat', matchId: 'm1', message: useMatch.getState().chat[0] }));
    expect(host.querySelector('[role="log"]')!.textContent!.match(/Great shot!/g)).toHaveLength(1);
  });
  it.each([
    [422, 'MESSAGE_BLOCKED', 'Your message was blocked by moderation. Keep the chat respectful.'],
    [503, 'MODERATION_UNAVAILABLE', 'Chat moderation is temporarily unavailable, so your message was not sent. Try again in a moment.'],
  ])('%i: the reason is shown, nothing is added, the text is kept to edit', async (status, code, message) => {
    on('POST', /\/api\/matches\/m1\/chat$/, () => json(status, { error: { code, message } }));
    const { host, input, send, status: line } = await setup();
    await send('some text');
    expect(line()).toBe(message);
    expect(host.querySelector('[role="log"]')!.textContent).not.toContain('some text');
    expect(input.value).toBe('some text');
  });
  it('429: the reason, a countdown, and the send button disabled until it ends', async () => {
    on('POST', /\/api\/matches\/m1\/chat$/, () => json(429, { error: { code: 'RATE_LIMITED', message: 'You are sending messages too quickly. Wait a few seconds.', details: { retryAfterMs: 3000 } } }));
    const { host, send, status } = await setup();
    await send('again');
    expect(status()).toContain('You are sending messages too quickly.');
    expect(status()).toContain('You can post again in 3 s.');
    expect((host.querySelector('form button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);
  });
  it('after five messages in ten seconds the panel says so before the server has to refuse', async () => {
    let n = 0;
    on('POST', /\/api\/matches\/m1\/chat$/, () => ({ remaining: 0, message: { id: `c${++n}`, userId: 'u1', name: 'Asha Rao', text: `m${n}`, createdAt: new Date().toISOString() } }));
    const { send, status } = await setup();
    for (let i = 0; i < 5; i++) await send(`msg ${i}`);
    expect(status()).toContain('You have reached 5 messages in 10 seconds.');
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(5);
  });
});

// ───────────────────────── Ask Match ─────────────────────────
describe('Ask Match interactions', () => {
  it('waiting placeholder, then the answer; a failure offers Try again, which asks the same question once more', async () => {
    await signIn();
    let attempt = 0;
    let release: (v: unknown) => void = () => {};
    on('POST', /\/api\/matches\/m1\/ask$/, () => (++attempt === 1 ? json(429, { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please slow down.' } }) : new Promise((r) => { release = r; })));
    const host = await mount(<MemoryRouter><AskPanel matchId="m1" /></MemoryRouter>);
    const box = host.querySelector('input[aria-label="Question"]') as HTMLInputElement;
    await type(box, 'Who is bowling?');
    await submit(box.form!);
    await until(() => !!host.querySelector('[role="alert"]'));
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Too many requests. Please slow down.');
    await click(button(host, 'Try again')!);
    expect(host.querySelector('[aria-label="Looking through the match data"]')).not.toBeNull();
    await act(async () => release({ answer: 'Prem Chandran is bowling.', source: 'data' }));
    await until(() => host.textContent!.includes('Prem Chandran is bowling.'));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent!.match(/Who is bowling\?/g)).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([{ question: 'Who is bowling?' }, { question: 'Who is bowling?' }]);
  });
  it('a question shorter than two characters is not sent', async () => {
    await signIn();
    const host = await mount(<MemoryRouter><AskPanel matchId="m1" /></MemoryRouter>);
    const box = host.querySelector('input[aria-label="Question"]') as HTMLInputElement;
    await type(box, 'x');
    expect((host.querySelector('button[aria-label="Ask"]') as HTMLButtonElement).disabled).toBe(true);
    await submit(box.form!);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });
});

// ───────────────────────── predictions ─────────────────────────
describe('prediction interactions', () => {
  const match = { id: 'm1', status: 'LIVE', state: null, oversLimit: 5 } as unknown as MatchDetail;
  it('pick a range, lock it in: the request carries the next over and the choice; the panel confirms', async () => {
    await signIn();
    on('GET', /predictions\/me$/, () => ({ predictions: [] }));
    on('POST', /\/api\/matches\/m1\/predictions$/, (_u, init) => ({ prediction: { id: 'p1', ...JSON.parse(String(init.body)), points: null, actualRuns: null, locked: false, createdAt: new Date().toISOString() } }));
    const host = await mount(<MemoryRouter><PredictPanel match={match} /></MemoryRouter>);
    await until(() => !host.textContent!.includes('Loading your predictions'));
    await click(host.querySelector('input[value="6-10"]')!);
    await click(button(host, /Lock in prediction/)!);
    await until(() => host.textContent!.includes('You predicted'));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ innings: 1, over: 1, bucket: '6-10' });
    expect((host.querySelector('fieldset') as HTMLFieldSetElement).disabled).toBe(true);
  });
  it('409 (already predicted elsewhere): the message, and the fan\'s predictions are reloaded', async () => {
    await signIn();
    let loads = 0;
    on('GET', /predictions\/me$/, () => { loads++; return { predictions: [] }; });
    on('POST', /\/api\/matches\/m1\/predictions$/, () => json(409, { error: { code: 'ALREADY_PREDICTED', message: 'You have already predicted this over.' } }));
    const host = await mount(<MemoryRouter><PredictPanel match={match} /></MemoryRouter>);
    await until(() => loads === 1 && !host.textContent!.includes('Loading your predictions'));
    await click(host.querySelector('input[value="11+"]')!);
    await click(button(host, /Lock in prediction/)!);
    await until(() => host.textContent!.includes('You have already predicted this over.'));
    await until(() => loads === 2);
  });
});

// ───────────────────────── live announcements ─────────────────────────
describe('screen-reader announcement of each ball', () => {
  it('silent for history and catch-up; reads each ball revealed live, with the score', async () => {
    await act(async () => { useMatch.getState().reset('m1'); useMatch.getState().loadHistory([ball(1), ball(2), ball(3, { batterRuns: 1, totalRuns: 1, score: [1, 0] })], []); });
    const host = await mount(<BallAnnouncer />);
    const said = () => host.querySelector('[role="status"]')!.textContent;
    expect(host.querySelector('[role="status"]')!.getAttribute('aria-live')).toBe('polite');
    expect(said()).toBe('');
    await act(async () => useMatch.getState().load({ connection: 'live' }));
    expect(said()).toBe('');
    await act(async () => { useMatch.getState().apply(ball(4, { batterRuns: 4, totalRuns: 4, score: [5, 0] })); useMatch.getState().reveal(4); });
    expect(said()).toBe('0.4: Prem Chandran to Advait Hegde, FOUR. 5 for 0.');
    // A burst after a reconnect is not read out ball by ball.
    await act(async () => { for (const s of [5, 6, 7]) useMatch.getState().apply(ball(s, { score: [5, 0] })); useMatch.getState().reveal(7); });
    expect(said()).toBe('0.4: Prem Chandran to Advait Hegde, FOUR. 5 for 0.');
    await act(async () => { useMatch.getState().apply(ball(8, { isWicket: true, wicketType: 'BOWLED', score: [5, 1] } as never)); useMatch.getState().reveal(8); });
    expect(said()).toBe('0.8: Prem Chandran to Advait Hegde, WICKET, Bowled. 5 for 1.');
  });
});

// ───────────────────────── stale data ─────────────────────────
describe('scorecard refresh', () => {
  it('an older response that arrives last does not replace a newer scorecard', async () => {
    const { useScorecard } = await import('../src/pages/MatchPage');
    await act(async () => useMatch.getState().reset('m1'));
    let n = 0;
    on('GET', /\/api\/matches\/m1\/scorecard$/, async () => {
      const mine = ++n;
      await new Promise((r) => setTimeout(r, mine === 1 ? 400 : 10)); // the first answer is slow
      return { scorecard: { innings: [], version: mine } };
    });
    let set: (n: number) => void = () => {};
    const Probe = () => { const [r, setR] = useState(1); set = setR; useScorecard('m1', r); return null; };
    await mount(<Probe />);
    await wait(200); // first request sent (after its 150 ms pause)
    await act(async () => set(2));
    await wait(300); // second request sent and answered
    await wait(300); // the first, older answer arrives
    expect(n).toBe(2);
    expect((useMatch.getState().scorecard as unknown as { version: number }).version).toBe(2);
  });
});

// ───────────────────────── connection state ─────────────────────────
describe('connection badge', () => {
  it.each(['LIVE', 'PAUSED', 'UPCOMING'])('%s match: a lost connection is shown', async (status) => {
    const { Stage } = await import('../src/components/match/Stage');
    await act(async () => { useMatch.getState().reset('m1'); useMatch.getState().load({ connection: 'reconnecting' }); });
    const m = { id: 'm1', status, viewers: 3, home: team('h', 'Home'), away: team('a', 'Away'), phase: { phase: 'PRE', endsAt: null, data: {} }, state: null, squads: {}, oversLimit: 5 } as unknown as MatchDetail;
    const host = await mount(<MemoryRouter><Stage match={m} /></MemoryRouter>);
    expect([...host.querySelectorAll('[role="status"]')].map((e) => e.textContent)).toContain('Reconnecting');
    await act(async () => useMatch.getState().load({ connection: 'live' }));
    expect([...host.querySelectorAll('[role="status"]')].map((e) => e.textContent)).not.toContain('Reconnecting');
  });
});

// ───────────────────────── pages ─────────────────────────
describe('match list', () => {
  const m = (id: string, status: string): MatchSummary => ({ id, status, title: `${id} match`, home: team(`${id}h`, `${id} Home`), away: team(`${id}a`, `${id} Away`), oversLimit: 5, venue: 'Arena', viewers: 0, result: status === 'COMPLETED' ? 'Home won by 5 runs' : null, scheduledAt: new Date().toISOString(), startedAt: null, state: null, winnerTeamId: null, tossText: null, intervalMs: 1000, preset: 'BALANCED', lastSeq: 0 } as unknown as MatchSummary);
  it('filters by status (pressed state follows), shows an empty state for a filter with nothing, and recovers from an error with Try again', async () => {
    const MatchesPage = (await import('../src/pages/MatchesPage')).default;
    let fail = true;
    on('GET', /\/api\/matches$/, () => (fail ? json(500, { error: { code: 'INTERNAL', message: 'Something went wrong on our side.' } }) : { matches: [m('l', 'LIVE'), m('u', 'UPCOMING'), m('c', 'COMPLETED')] }));
    const host = await mount(<MemoryRouter><MatchesPage /></MemoryRouter>);
    await until(() => !!host.querySelector('[role="alert"]'));
    expect(host.textContent).toContain('Something went wrong on our side.');
    fail = false;
    await click(button(host, /Try again/)!);
    await until(() => host.querySelectorAll('a[href^="/matches/"]').length === 3);
    await click(button(host, /^Live/)!);
    expect([...host.querySelectorAll('a[href^="/matches/"]')].map((a) => a.getAttribute('href'))).toEqual(['/matches/l']);
    expect(button(host, /^Live/)!.getAttribute('aria-pressed')).toBe('true');
    expect(button(host, /^All/)!.getAttribute('aria-pressed')).toBe('false');
    await act(async () => { routes = routes.filter(([, re]) => !re.test('/api/matches')); on('GET', /\/api\/matches$/, () => ({ matches: [m('c', 'COMPLETED')] })); });
    await click(button(host, /^Upcoming/)!);
    await wait(4100); // the page refreshes itself every 4 s
    await until(() => host.textContent!.includes('No upcoming matches'));
  }, 10_000);
});

describe('sign-in form', () => {
  it('empty submit: each field says what is wrong, is marked invalid, and focus goes to the first one', async () => {
    const AuthPage = (await import('../src/pages/AuthPage')).default;
    const host = await mount(<MemoryRouter><AuthPage mode="login" /></MemoryRouter>);
    await submit(host.querySelector('form')!);
    const email = host.querySelector('#auth-email') as HTMLInputElement;
    expect(email.getAttribute('aria-invalid')).toBe('true');
    expect(host.querySelector('#auth-email-note')!.textContent).toBe('Enter a valid email address.');
    expect(host.querySelector('#auth-password-note')!.textContent).toBe('Enter your password.');
    expect(email.getAttribute('aria-describedby')).toBe('auth-email-note');
    expect(document.activeElement).toBe(email);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });
  it('wrong password: the server\'s message in an alert; the fan stays on the form', async () => {
    const AuthPage = (await import('../src/pages/AuthPage')).default;
    on('POST', /\/api\/auth\/login$/, () => json(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' } }));
    const host = await mount(<MemoryRouter><AuthPage mode="login" /></MemoryRouter>);
    await type(host.querySelector('#auth-email') as HTMLInputElement, 'fan@example.com');
    await type(host.querySelector('#auth-password') as HTMLInputElement, 'wrongpass1');
    await submit(host.querySelector('form')!);
    await until(() => !!host.querySelector('[role="alert"]'));
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Email or password is incorrect.');
    expect(useAuth.getState().user).toBeNull();
  });
});

describe('welcome tour on first sign-in', () => {
  const Tour = async () => (await import('../src/components/WelcomeTour')).WelcomeTour;
  const title = (host: HTMLElement) => host.querySelector('#tour-title')?.textContent ?? null;
  beforeEach(() => localStorage.clear());
  it('not shown when signed out; shown the first time someone signs in, with plain steps, Back and Next', async () => {
    const WelcomeTour = await Tour();
    const host = await mount(<MemoryRouter><WelcomeTour /></MemoryRouter>);
    expect(title(host)).toBeNull();
    await signIn();
    expect(host.querySelector('[role="dialog"]')!.getAttribute('aria-modal')).toBe('true');
    expect(title(host)).toBe('Welcome to Krikbuzz Live');
    expect(host.textContent).toContain('Step 1 of 5');
    expect(document.activeElement?.textContent).toBe('Skip');
    await click(button(host, 'Next')!);
    expect(title(host)).toBe('Watch a match');
    await click(button(host, 'Back')!);
    expect(title(host)).toBe('Welcome to Krikbuzz Live');
    for (let i = 0; i < 4; i++) await click(button(host, 'Next')!);
    expect(host.textContent).toContain('Step 5 of 5');
    expect(button(host, 'Next')).toBeUndefined();
    expect(host.querySelector('a[href="/matches?show=live"]')!.textContent).toContain('Start watching');
  });
  it('Skip ends it for good on this device; it does not come back on the next sign-in', async () => {
    const WelcomeTour = await Tour();
    const host = await mount(<MemoryRouter><WelcomeTour /></MemoryRouter>);
    await signIn();
    await click(button(host, 'Skip')!);
    expect(title(host)).toBeNull();
    await act(async () => useAuth.getState().logout());
    await signIn();
    expect(title(host)).toBeNull();
  });
  it('Escape skips it; a different account still gets its own first tour', async () => {
    const WelcomeTour = await Tour();
    const host = await mount(<MemoryRouter><WelcomeTour /></MemoryRouter>);
    await signIn();
    await press(document, 'Escape');
    expect(title(host)).toBeNull();
    await act(async () => useAuth.getState().logout());
    await signIn({ ...fan, id: 'someone-else' });
    expect(title(host)).toBe('Welcome to Krikbuzz Live');
  });
  it('admins get one more step, about the control room', async () => {
    const WelcomeTour = await Tour();
    const host = await mount(<MemoryRouter><WelcomeTour /></MemoryRouter>);
    await signIn({ ...fan, id: 'admin-1', role: 'ADMIN' as never });
    expect(host.textContent).toContain('Step 1 of 6');
    for (let i = 0; i < 5; i++) await click(button(host, 'Next')!);
    expect(title(host)).toBe('You are an admin');
  });
});

describe('demo accounts on the sign-in page', () => {
  it('demo mode: both logins are listed with their details, and one click signs in as the admin', async () => {
    const AuthPage = (await import('../src/pages/AuthPage')).default;
    on('GET', /\/api\/config$/, () => ({ ai: null, tts: 'browser', vapidPublicKey: null, demo: true }));
    on('POST', /\/api\/auth\/login$/, (_u, init) => { const b = JSON.parse(String(init.body)); return { token: 't', user: { id: 'a', email: b.email, name: 'Demo Admin', role: 'ADMIN' } }; });
    const host = await mount(<MemoryRouter><AuthPage mode="login" /></MemoryRouter>);
    await until(() => !!host.querySelector('#demo-title'));
    const box = host.querySelector('section[aria-labelledby="demo-title"]')!;
    for (const t of ['Demo Fan', 'demo.fan@example.com', 'DemoFan2026', 'Demo Admin', 'demo.admin@example.com', 'DemoAdmin2026']) expect(box.textContent).toContain(t);
    await click(button(box, 'Sign in as admin')!);
    await until(() => useAuth.getState().user !== null);
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ email: 'demo.admin@example.com', password: 'DemoAdmin2026' });
    expect(useAuth.getState().user!.role).toBe('ADMIN');
  });
  it('not in demo mode (or the config cannot be read): no demo logins are shown', async () => {
    const AuthPage = (await import('../src/pages/AuthPage')).default;
    on('GET', /\/api\/config$/, () => ({ ai: null, tts: 'browser', vapidPublicKey: null, demo: false }));
    const host = await mount(<MemoryRouter><AuthPage mode="login" /></MemoryRouter>);
    await wait(50);
    expect(host.querySelector('#demo-title')).toBeNull();
    expect(host.textContent).not.toContain('DemoAdmin2026');
  });
});

describe('role-based routes (the real App)', () => {
  const app = async (path: string) => {
    window.history.pushState({}, '', path);
    const { App } = await import('../src/App');
    return mount(<App />);
  };
  it('signed out, /admin: sent to sign in, keeping where they were going', async () => {
    const host = await app('/admin');
    await until(() => host.textContent!.includes('Welcome back'));
    expect(window.location.pathname).toBe('/login');
    expect(new URLSearchParams(window.location.search).get('next')).toBe('/admin');
  });
  it('a fan whose stored role says ADMIN: the server\'s answer wins, and the control room stays closed', async () => {
    await signIn({ ...fan, role: 'ADMIN' as never });
    on('GET', /\/api\/auth\/me$/, () => ({ user: fan, stats: {} }));
    const host = await app('/admin');
    await until(() => host.textContent!.includes('Administrators only'));
    expect(host.textContent).not.toContain('Control room');
  });
  it('an unknown address: the not-found page with a way back', async () => {
    const host = await app('/no-such-page');
    await until(() => host.textContent!.includes('That page is out of bounds'));
    expect(host.querySelector('a[href="/"]')).not.toBeNull();
  });
});
