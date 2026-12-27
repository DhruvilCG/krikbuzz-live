import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup as renderStatic } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import type { BallEvent, LeaderboardRow, MatchDetail } from '@krikbuzz/shared';
import { createLeaderboardWatch } from '../src/services/leaderboardWatch';

// The auth store touches window and localStorage when imported.
vi.stubGlobal('window', { addEventListener: () => {} });
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
/**
 * Server rendering reads a zustand store's initial snapshot, never state set later, so the two store modules are
 * replaced by stores the test controls (same selector calls, same getState/setState). The components are real.
 */
type Store<T> = ((sel?: (s: T) => unknown) => unknown) & { getState(): T; setState(p: Partial<T>): void };
const controlled = <T extends object>(state: T): Store<T> => Object.assign((sel?: (s: T) => unknown) => (sel ? sel(state) : state), { getState: () => state, setState: (p: Partial<T>) => void Object.assign(state, p) });
const matchState: Record<string, unknown> = {};
const authState: Record<string, unknown> = {};
let useMatch: Store<Record<string, unknown>> & { getState(): { reset(id: string): void } & Record<string, unknown> };
let useAuth: Store<Record<string, unknown>>;
let LeaderboardPanel: typeof import('../src/components/match/LeaderboardPanel').LeaderboardPanel;
let PredictPanel: typeof import('../src/components/match/PredictPanel').PredictPanel;
beforeAll(async () => {
  const real = await import('../src/store/match');
  const empty = () => ({ ...real.useMatch.getInitialState(), matchId: 'm1' });
  Object.assign(matchState, empty(), { reset: () => { for (const k of Object.keys(matchState)) if (k !== 'reset') delete matchState[k]; Object.assign(matchState, empty()); } });
  Object.assign(authState, { user: null, token: null });
  vi.doMock('../src/store/match', () => ({ ...real, useMatch: controlled(matchState) }));
  vi.doMock('../src/store/auth', () => ({ useAuth: controlled(authState) }));
  useMatch = (await import('../src/store/match')).useMatch as never;
  useAuth = (await import('../src/store/auth')).useAuth as never;
  ({ LeaderboardPanel } = await import('../src/components/match/LeaderboardPanel'));
  ({ PredictPanel } = await import('../src/components/match/PredictPanel'));
});
/** Renders as the page would, inside the router the components expect. */
const renderToStaticMarkup = (el: ReactElement) => renderStatic(<MemoryRouter>{el}</MemoryRouter>);
afterEach(() => { (useMatch.getState() as { reset(id: string): void }).reset('m1'); useAuth.setState({ user: null, token: null }); });
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const row = (rank: number, name: string, points: number, extra: Partial<LeaderboardRow> = {}): LeaderboardRow => ({ rank, userId: `u-${name}`, name, points, correct: 0, predictions: 1, change: 0, ...extra });

describe('leaderboard panel', () => {
  it('loading: placeholder rows, not "no predictions"', () => {
    useMatch.setState({ matchId: 'm1', leaderboard: [], leaderboardStatus: 'loading' });
    const html = renderToStaticMarkup(<LeaderboardPanel />);
    expect(text(html)).toContain('Loading the leaderboard');
    expect(text(html)).not.toContain('No predictions yet');
  });
  it('error: a message with Try again, not "no predictions"', () => {
    useMatch.setState({ matchId: 'm1', leaderboard: [], leaderboardStatus: 'error' });
    const t = text(renderToStaticMarkup(<LeaderboardPanel />));
    expect(t).toContain('The leaderboard could not be loaded.');
    expect(t).toContain('Try again');
  });
  it('empty: the genuine empty state only once loaded', () => {
    useMatch.setState({ matchId: 'm1', leaderboard: [], leaderboardStatus: 'ready' });
    expect(text(renderToStaticMarkup(<LeaderboardPanel />))).toContain('No predictions yet');
  });
  it('rows: ranks as given (ties share a rank), names, exact/total and points; the signed-in fan is marked; no duplicates', () => {
    useAuth.setState({ user: { id: 'u-Ben', email: 'b@example.com', name: 'Ben', role: 'FAN' }, token: 't' });
    useMatch.setState({ matchId: 'm1', leaderboardStatus: 'ready', leaderboard: [row(1, 'Amy', 20, { correct: 2, predictions: 2 }), row(2, 'Ben', 13, { correct: 1, predictions: 2, change: -1 }), row(2, 'Cat', 13, { correct: 1, predictions: 2, change: 1 }), row(4, 'Dev', 10)], lastOver: { innings: 1, over: 2, runs: 8, bucket: '6-10' } });
    const html = renderToStaticMarkup(<LeaderboardPanel />);
    const t = text(html);
    expect(t).toContain('Over 2 went for 8 . Winning range: 6-10');
    const rows = [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].slice(1).map((m) => text(m[1]));
    // Movement is shown beside the rank (Ben fell one place, Cat rose one).
    expect(rows).toEqual(['1 Amy 2/2 20', '2 down 1 Ben (you) 1/2 13', '2 up 1 Cat 1/2 13', '4 Dev 0/1 10']);
    expect(html).not.toContain('email');
  });
});

describe('prediction panel', () => {
  const match = (over: Partial<MatchDetail> = {}) => ({ id: 'm1', status: 'LIVE', state: null, ...over }) as unknown as MatchDetail;
  it('signed out: the three buckets for over 1, disabled, with a sign-in prompt', () => {
    const t = text(renderToStaticMarkup(<PredictPanel match={match()} />));
    expect(t).toContain('Over 1');
    for (const b of ['0–5', '6–10', '11+']) expect(t).toContain(b);
    expect(t).toMatch(/sign in|Sign in/);
  });
  it('signed in: says it is loading your predictions and keeps the submit button disabled until they are known', () => {
    useAuth.setState({ user: { id: 'u1', email: 'f@example.com', name: 'Fan', role: 'FAN' }, token: 't' });
    const html = renderToStaticMarkup(<PredictPanel match={match()} />);
    expect(text(html)).toContain('Loading your predictions');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>[^]*Lock in prediction/);
  });
  it('a finished match: predictions are closed', () => {
    const t = text(renderToStaticMarkup(<PredictPanel match={match({ status: 'COMPLETED' })} />));
    expect(t).toContain('Predictions are closed');
    expect(t).toContain('This match has finished.');
  });
  it('during an over the next over is offered (the current one is locked)', () => {
    useMatch.setState({ matchId: 'm1', balls: [{ seq: 3, matchId: 'm1', state: { nextOver: { innings: 1, over: 4 }, legalBalls: 20, overComplete: false, inningsComplete: false } } as unknown as BallEvent] });
    expect(text(renderToStaticMarkup(<PredictPanel match={match()} />))).toContain('Over 4');
  });
});

describe('leaderboard watch (missed pushes are fetched)', () => {
  const ball = (o: { innings?: number; over?: number; overComplete?: boolean; inningsComplete?: boolean; replay?: boolean }) =>
    ({ type: 'ball', matchId: 'm', seq: 1, innings: o.innings ?? 1, over: o.over ?? 1, replay: o.replay, state: { overComplete: !!o.overComplete, inningsComplete: !!o.inningsComplete } }) as unknown as BallEvent;
  const setup = () => {
    const loads: LeaderboardRow[][] = []; let fetches = 0;
    const w = createLeaderboardWatch({ graceMs: 40, alive: () => true, load: (r) => loads.push(r), fetch: async () => { fetches++; return [row(1, 'Amy', 10)]; } });
    return { w, loads, count: () => fetches };
  };
  it('an over ends and no leaderboard push follows: the leaderboard is fetched', async () => {
    const s = setup();
    s.w.onBall(ball({ over: 3, overComplete: true }));
    await new Promise((r) => setTimeout(r, 100));
    expect([s.count(), s.loads.length]).toEqual([1, 1]);
  });
  it('the push arrives in time: nothing is fetched', async () => {
    const s = setup();
    s.w.onBall(ball({ over: 3, overComplete: true }));
    s.w.onLeaderboard({ innings: 1, over: 3 });
    await new Promise((r) => setTimeout(r, 100));
    expect(s.count()).toBe(0);
  });
  it('mid-over balls and replayed history start no fetch; an innings ending mid-over does', async () => {
    const s = setup();
    s.w.onBall(ball({ over: 2 }));
    s.w.onBall(ball({ over: 1, overComplete: true, replay: true }));
    await new Promise((r) => setTimeout(r, 100));
    expect(s.count()).toBe(0);
    s.w.onBall(ball({ innings: 2, over: 5, inningsComplete: true }));
    await new Promise((r) => setTimeout(r, 100));
    expect(s.count()).toBe(1);
  });
  it('leaving the match cancels pending checks', async () => {
    const s = setup();
    s.w.onBall(ball({ over: 4, overComplete: true }));
    s.w.dispose();
    await new Promise((r) => setTimeout(r, 100));
    expect(s.count()).toBe(0);
  });
});
