import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup as renderStatic } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import type { BallEvent, ChatMessage } from '@krikbuzz/shared';

// The stores and the speech/audio helpers touch these when imported.
vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {}, speechSynthesis: undefined });
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });

/** Server rendering reads a zustand store's initial snapshot, so the stores the components read are replaced by controlled ones. */
type Store<T> = ((sel?: (s: T) => unknown) => unknown) & { getState(): T; setState(p: Partial<T>): void };
const controlled = <T extends object>(state: T): Store<T> => Object.assign((sel?: (s: T) => unknown) => (sel ? sel(state) : state), { getState: () => state, setState: (p: Partial<T>) => void Object.assign(state, p) });
const matchState: Record<string, unknown> = {};
const authState: Record<string, unknown> = {};
let realStore: typeof import('../src/store/match');
let useMatch: Store<Record<string, unknown>>;
let useAuth: Store<Record<string, unknown>>;
let ChatPanel: typeof import('../src/components/match/ChatPanel').ChatPanel;
let Commentary: typeof import('../src/components/match/Commentary').Commentary;
let AskPanel: typeof import('../src/components/match/AskPanel').AskPanel;
let AskEntry: typeof import('../src/components/match/AskPanel').AskEntry;
let api: typeof import('../src/services/api');
const reset = () => { for (const k of Object.keys(matchState)) delete matchState[k]; Object.assign(matchState, { ...realStore.useMatch.getInitialState(), matchId: 'm1' }); };
beforeAll(async () => {
  realStore = await import('../src/store/match');
  api = await import('../src/services/api');
  reset();
  Object.assign(authState, { user: null, token: null });
  vi.doMock('../src/store/match', () => ({ ...realStore, useMatch: controlled(matchState) }));
  vi.doMock('../src/store/auth', () => ({ useAuth: controlled(authState) }));
  useMatch = (await import('../src/store/match')).useMatch as never;
  useAuth = (await import('../src/store/auth')).useAuth as never;
  ({ ChatPanel } = await import('../src/components/match/ChatPanel'));
  ({ Commentary } = await import('../src/components/match/Commentary'));
  ({ AskPanel, AskEntry } = await import('../src/components/match/AskPanel'));
});
afterEach(() => { reset(); useAuth.setState({ user: null, token: null }); vi.unstubAllGlobals(); vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} }); vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} }); });
const render = (el: ReactElement) => renderStatic(<MemoryRouter>{el}</MemoryRouter>);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const fan = { id: 'u1', email: 'fan@example.com', name: 'Asha Rao', role: 'FAN' };
const msg = (id: string, name: string, t: string, userId = `u-${id}`): ChatMessage => ({ id, userId, name, text: t, createdAt: '2026-12-27T10:00:00.000Z' });
const ball = (seq: number, o: Partial<BallEvent> = {}) => ({
  type: 'ball', matchId: 'm1', seq, innings: 1, over: 1, ball: seq, overDisplay: `0.${seq}`, batterRuns: 0, extras: 0, extraType: null, totalRuns: 0, isLegal: true, isWicket: false, wicketType: null,
  isFreeHit: false, striker: { id: 's', name: 'Advait Hegde' }, bowler: { id: 'b', name: 'Prem Chandran' }, dismissed: null, fielder: null,
  state: { overComplete: false, inningsComplete: false, matchComplete: false }, ...o,
}) as unknown as BallEvent;

describe('chat panel', () => {
  it('signed out: the messages are readable and a sign-in prompt replaces the box', () => {
    useMatch.setState({ connection: 'live', chat: [msg('1', 'Ravi', 'Great over')] });
    const t = text(render(<ChatPanel matchId="m1" />));
    expect(t).toContain('Great over');
    expect(t).toMatch(/sign in/i);
    expect(t).not.toContain('Say something');
  });
  it('loading: placeholders while connecting, the empty state once connected', () => {
    useMatch.setState({ connection: 'connecting', chat: [] });
    const loading = render(<ChatPanel matchId="m1" />);
    expect(loading).toContain('skeleton');
    expect(text(loading)).not.toContain('No messages yet');
    useMatch.setState({ connection: 'live' });
    expect(text(render(<ChatPanel matchId="m1" />))).toContain('No messages yet');
  });
  it('messages: in order, as text (markup is escaped), the fan\'s own name marked; an accessible box limited to 280 characters', () => {
    useAuth.setState({ user: fan, token: 't' });
    useMatch.setState({ connection: 'live', chat: [msg('1', 'Ravi', '<script>alert(1)</script>'), msg('2', 'Asha Rao', 'Come on!', 'u1'), msg('3', 'Meera', 'शानदार 🏏')] });
    const html = render(<ChatPanel matchId="m1" />);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    const t = text(html);
    expect(t.indexOf('Ravi')).toBeLessThan(t.indexOf('Come on!'));
    expect(t.indexOf('Come on!')).toBeLessThan(t.indexOf('शानदार 🏏'));
    expect(html).toMatch(/role="log" aria-label="Fan chat"/);
    expect(html).toMatch(/maxLength="280"[^>]*aria-label="Message"|aria-label="Message"[^>]*maxLength="280"/);
    expect(html).toMatch(/class="font-semibold text-lime">Asha Rao</);
    expect(html).toMatch(/role="status"/);
  });
});

describe('user-controlled text never runs as HTML (XSS)', () => {
  const payloads = ['<script>alert(1)</script>', '<img src=x onerror=alert(2)>', '<svg onload=alert(3)>', '"><a href="javascript:alert(4)">x</a>'];
  const unsafe = (html: string) => /<script|<img[^>]*onerror|<svg[^>]*onload|href="javascript:/i.test(html);
  it.each(payloads)('chat: as a message and as a fan name: %s', (p) => {
    useMatch.setState({ connection: 'live', chat: [msg('x', p, p)] });
    const html = render(<ChatPanel matchId="m1" />);
    expect(unsafe(html)).toBe(false);
    // Shown to the reader, as escaped text.
    expect(html).toContain(p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));
  });
  it.each(payloads)('commentary line and player names: %s', (p) => {
    useMatch.setState({ balls: [ball(1, { striker: { id: 's', name: p }, bowler: { id: 'b', name: p } } as never)], revealed: 1, lines: { 1: { seq: 1, text: p, source: 'ai' } } });
    expect(unsafe(render(<Commentary />))).toBe(false);
  });
  it.each(payloads)('Ask Match question and answer: %s', (p) => {
    expect(unsafe(render(<AskEntry entry={{ id: 1, question: p, answer: p }} busy={false} onRetry={() => {}} />))).toBe(false);
  });
});

describe('chat feedback comes from the server', () => {
  const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })));
  it.each([
    [422, 'MESSAGE_BLOCKED', 'Your message was blocked by moderation. Keep the chat respectful.'],
    [429, 'RATE_LIMITED', 'You are sending messages too quickly. Wait a few seconds.'],
    [503, 'MODERATION_UNAVAILABLE', 'Chat moderation is temporarily unavailable, so your message was not sent. Try again in a moment.'],
  ])('%i %s: the fan sees the server\'s message', async (status, code, message) => {
    reply(status, { error: { code, message, details: { retryAfterMs: 4200 } } });
    const err = await api.api.sendChat('m1', 'hello').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(api.ApiError);
    expect([(err as InstanceType<typeof api.ApiError>).status, (err as InstanceType<typeof api.ApiError>).code, api.errorText(err)]).toEqual([status, code, message]);
    if (status === 429) expect((err as InstanceType<typeof api.ApiError>).details?.retryAfterMs).toBe(4200);
  });
  it('a network failure gives a readable message, not a crash', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const err = await api.api.sendChat('m1', 'hello').catch((e: unknown) => e);
    expect(typeof api.errorText(err)).toBe('string');
    expect(api.errorText(err).length).toBeGreaterThan(5);
  });
});

describe('match store: one copy of each message and line', () => {
  it('a chat message received twice (own post and broadcast, or a catch-up) is shown once', () => {
    const s = realStore.useMatch;
    s.getState().reset('a');
    const m = msg('x1', 'Ravi', 'Hello');
    s.getState().apply({ type: 'chat', matchId: 'a', message: m });
    s.getState().apply({ type: 'chat', matchId: 'a', message: m });
    expect(s.getState().chat).toEqual([m]);
  });
  it('commentary is kept per ball: a repeat replaces, never duplicates; history fills gaps without overwriting', () => {
    const s = realStore.useMatch;
    s.getState().reset('a');
    s.getState().apply({ type: 'commentary', matchId: 'a', ballSeq: 2, text: 'Two', source: 'template' });
    s.getState().apply({ type: 'commentary', matchId: 'a', ballSeq: 2, text: 'Two', source: 'template' });
    s.getState().loadHistory([], [{ seq: 1, text: 'One', source: 'ai' }, { seq: 2, text: 'Older two', source: 'template' }]);
    expect(Object.keys(s.getState().lines)).toEqual(['1', '2']);
    expect(s.getState().lines[2].text).toBe('Two');
  });
  it('switching matches clears chat and commentary', () => {
    const s = realStore.useMatch;
    s.getState().reset('a');
    s.getState().apply({ type: 'chat', matchId: 'a', message: msg('x2', 'Ravi', 'Match A only') });
    s.getState().apply({ type: 'commentary', matchId: 'a', ballSeq: 1, text: 'A', source: 'template' });
    s.getState().reset('b');
    expect([s.getState().chat, s.getState().lines]).toEqual([[], {}]);
  });
});

describe('commentary list', () => {
  it('no balls: the empty state', () => {
    expect(text(render(<Commentary />))).toContain('No commentary yet');
  });
  it('latest first; each line under its own ball; a ball whose line is still coming shows a placeholder, not another ball\'s line', () => {
    useMatch.setState({
      balls: [ball(1), ball(2, { batterRuns: 4, totalRuns: 4 }), ball(3, { isWicket: true, wicketType: 'BOWLED' } as Partial<BallEvent>)], revealed: 3,
      lines: { 1: { seq: 1, text: 'Defended back.', source: 'template' }, 2: { seq: 2, text: 'Cracked through cover!', source: 'ai' } },
    });
    const html = render(<Commentary />);
    const items = [...html.matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1]);
    expect(items).toHaveLength(3);
    expect(text(items[0])).toContain('0.3');
    expect(items[0]).toContain('Commentary is being written');
    expect(text(items[1])).toContain('Cracked through cover!');
    expect(text(items[2])).toContain('Defended back.');
    expect(text(items[2])).not.toContain('Cracked');
  });
  it('a ball not yet revealed is not shown, nor is its line', () => {
    useMatch.setState({ balls: [ball(1), ball(2)], revealed: 1, lines: { 2: { seq: 2, text: 'Spoiler line', source: 'template' } } });
    expect(text(render(<Commentary />))).not.toContain('Spoiler line');
  });
});

describe('Ask Match', () => {
  it('signed out: a sign-in prompt; signed in: suggestions and a 300-character question box', () => {
    expect(text(render(<AskPanel matchId="m1" />))).toMatch(/sign in/i);
    useAuth.setState({ user: fan, token: 't' });
    const html = render(<AskPanel matchId="m1" />);
    expect(text(html)).toContain('Ask about this match');
    expect(text(html)).toContain('Who scored the most runs?');
    expect(html).toMatch(/maxLength="300"[^>]*aria-label="Question"|aria-label="Question"[^>]*maxLength="300"/);
    expect(html).toContain('aria-live="polite"');
  });
  it('an answer is shown with a read-aloud button', () => {
    const t = render(<AskEntry entry={{ id: 1, question: 'Who is bowling?', answer: 'Prem Chandran is bowling.' }} busy={false} onRetry={() => {}} />);
    expect(text(t)).toContain('Prem Chandran is bowling.');
    expect(t).toContain('Read answer aloud');
  });
  it('"not available" is shown as the answer, plainly', () => {
    const t = text(render(<AskEntry entry={{ id: 1, question: 'Who will win?', answer: 'That information is not available in the match data.' }} busy={false} onRetry={() => {}} />));
    expect(t).toContain('That information is not available in the match data.');
  });
  it('while waiting: a status placeholder', () => {
    expect(render(<AskEntry entry={{ id: 1, question: 'Score?' }} busy onRetry={() => {}} />)).toMatch(/role="status" aria-label="Looking through the match data"/);
  });
  it('a failure: an alert with the reason and a Try again button (disabled while another question is out)', () => {
    const html = render(<AskEntry entry={{ id: 1, question: 'Score?', error: 'Too many requests. Please slow down.' }} busy={false} onRetry={() => {}} />);
    expect(html).toContain('role="alert"');
    expect(text(html)).toContain('Too many requests. Please slow down.');
    expect(text(html)).toContain('Try again');
    expect(render(<AskEntry entry={{ id: 1, question: 'Score?', error: 'x' }} busy onRetry={() => {}} />)).toMatch(/<button[^>]*disabled[^>]*>[^]*Try again/);
  });
});
