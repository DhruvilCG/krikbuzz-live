// @vitest-environment happy-dom
/**
 * Audit 13 (closure): the 2D stage and its overlays, the broadcast timing that drives the 3D
 * scene, the in-stadium scoreboard, ceremonies (including late and repeated events through the
 * real match stream), and the animated score counter. Fake timers keep every timing test exact.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { MotionGlobalConfig } from 'framer-motion';
import type { BallEvent, MatchDetail, MatchPhase, PhaseData } from '@krikbuzz/shared';

// ── a stand-in Socket.IO connection, driven by the tests ──
class FakeSocket {
  handlers = new Map<string, ((...a: unknown[]) => void)[]>();
  connected = false;
  joins: unknown[] = [];
  on(name: string, f: (...a: unknown[]) => void) { this.handlers.set(name, [...(this.handlers.get(name) ?? []), f]); return this; }
  timeout() { return { emitWithAck: async (_n: string, payload: unknown) => { this.joins.push(payload); return { ok: true }; } }; }
  connect() { this.connected = true; this.fire('connect'); return this; }
  disconnect() { this.connected = false; return this; }
  fire(name: string, ...a: unknown[]) { for (const f of this.handlers.get(name) ?? []) f(...a); }
}
const sockets: FakeSocket[] = [];
vi.mock('socket.io-client', () => ({ io: () => { const s = new FakeSocket(); sockets.push(s); return s; } }));

const { Stage } = await import('../src/components/match/Stage');
const { CeremonyOverlay, phaseHeadline, untilPlay } = await import('../src/components/match/Ceremony');
const { Counter } = await import('../src/components/ui');
const { ScoreBar } = await import('../src/components/match/ScoreBar');
const { useMatch } = await import('../src/store/match');
const { useBroadcast, onLiveBall, flush } = await import('../src/store/broadcast');
const { useAudio } = await import('../src/services/audio');
const { useMatchStream } = await import('../src/hooks/useMatchStream');
const { stageOf } = await import('../src/three/Players/Actors');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// See ux.test.tsx: happy-dom's Element.animate rejects promises that browsers do not.
delete (Element.prototype as { animate?: unknown }).animate;

// ── a stand-in server ──
type Handler = (url: string) => unknown;
let routes: [RegExp, Handler][] = [];
const on = (path: RegExp, h: Handler) => routes.unshift([path, h]);
beforeEach(() => {
  routes = []; sockets.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const r = routes.find(([re]) => re.test(url));
    const out = r ? await r[1](url) : { error: { code: 'NOT_FOUND', message: 'no stand-in' } };
    return new Response(JSON.stringify(out), { status: r ? 200 : 404, headers: { 'content-type': 'application/json' } });
  }));
});

let roots: Root[] = [];
async function mount(el: ReactElement) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => { root.render(el); });
  return { host, unmount: () => act(async () => root.unmount()) };
}
afterEach(async () => {
  for (const r of roots) await act(async () => r.unmount());
  roots = [];
  document.body.innerHTML = '';
  flush();
  useBroadcast.setState({ sceneActive: false, current: null, camera: 'AUTO' });
  useMatch.getState().reset('none');
  useAudio.setState({ enabled: false });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  MotionGlobalConfig.skipAnimations = false;
});
const tick = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
const flushPromises = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

// ── data ──
const team = (id: string, name: string) => ({ id, name, short: name.slice(0, 3).toUpperCase(), city: name, primary: '#123456', secondary: '#abcdef' });
const HOME = team('home', 'Bengaluru Blazers');
const AWAY = team('away', 'Chennai Cyclones');
const person = (id: string, name: string) => ({ id, name, hand: 'RIGHT' as const });
function ball(seq: number, o: Partial<BallEvent> = {}, score: [number, number] = [0, 0]): BallEvent {
  return {
    type: 'ball', seq, matchId: 'm1', innings: 1, over: 1, ball: seq, overDisplay: `0.${seq}`, striker: person('s', 'Advait Hegde'), nonStriker: person('n', 'Manish Gowda'), bowler: person('b', 'Prem Chandran'),
    batterRuns: 0, extras: 0, extraType: null, totalRuns: 0, runsRun: 0, isLegal: true, isWicket: false, wicketType: null, dismissed: null, fielder: null, isFreeHit: false, runOutCrossed: null,
    deliveryType: 'GOOD_LENGTH', shotType: 'DRIVE', animation: 'RUNS', createdAt: '',
    trajectory: { line: 0.1, length: 7, arriveHeight: 0.7, speedKph: 135, angle: 40, distance: 30, apex: 0.5, zone: 'cover', fieldSetup: 'BALANCED', fielderIndex: 1 },
    state: { battingTeamId: 'home', runs: score[0], wickets: score[1], overs: `0.${seq}`, oversLimit: 5, legalBalls: seq, innings: 1, runRate: 6, required: null, target: null, firstInnings: null, striker: null, nonStriker: null, bowler: null, partnership: { runs: 0, balls: 0 }, thisOver: [], currentOver: 1, freeHit: false, result: null, overComplete: false, inningsComplete: false, matchComplete: false } as unknown as BallEvent['state'],
    ...o,
  } as BallEvent;
}
const phase = (p: MatchPhase['phase'], data: PhaseData = {}, endsAt: string | null = null): MatchPhase => ({ phase: p, endsAt, data });
const detail = (o: Partial<MatchDetail> = {}): MatchDetail => ({
  id: 'm1', title: 'Blazers v Cyclones', status: 'LIVE', home: HOME, away: AWAY, venue: 'Garden Arena', oversLimit: 5, intervalMs: 3000, viewers: 12, result: null, tossText: null,
  scheduledAt: new Date().toISOString(), startedAt: null, state: null, squads: {}, summaries: [], phase: phase('PLAY'), winnerTeamId: null, preset: 'BALANCED', lastSeq: 0, ...o,
} as unknown as MatchDetail);
const begin = (m: MatchDetail = detail()) => act(async () => { useMatch.getState().reset('m1'); useMatch.getState().load({ match: m, connection: 'live' }); });

// ───────────────────────── A. stage (2D in this environment) ─────────────────────────
describe('stage without WebGL', () => {
  it('falls back to the 2D field and says why; no 3D controls are offered', async () => {
    await begin();
    const { host } = await mount(<MemoryRouter><Stage match={detail()} /></MemoryRouter>);
    expect(host.textContent).toContain('This device cannot run the 3D view, so the 2D field is shown.');
    expect(host.querySelector('svg[aria-label^="Field view"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Switch to 3D view"]')).toBeNull();
    expect(host.querySelector('select')).toBeNull(); // camera picker is 3D only
    expect((host.querySelector('[aria-label="Replays"]') as HTMLButtonElement).disabled).toBe(true);
  });
  it('the field shows the last revealed ball only, and follows each reveal', async () => {
    await begin();
    await act(async () => { useMatch.getState().apply(ball(1, { batterRuns: 4, totalRuns: 4, animation: 'FOUR', trajectory: { ...ball(1).trajectory, zone: 'cover' } }, [4, 0])); useMatch.getState().reveal(1); });
    const { host } = await mount(<MemoryRouter><Stage match={detail()} /></MemoryRouter>);
    const label = () => host.querySelector('svg[aria-label^="Field view"]')!.getAttribute('aria-label');
    expect(label()).toBe('Field view. Last ball: FOUR towards cover.');
    await act(async () => useMatch.getState().apply(ball(2, { isWicket: true, wicketType: 'BOWLED', animation: 'BOWLED', dismissed: person('s', 'Advait Hegde'), trajectory: { ...ball(2).trajectory, zone: 'straight' } }, [4, 1])));
    expect(label()).toBe('Field view. Last ball: FOUR towards cover.'); // received, not yet revealed
    await act(async () => useMatch.getState().reveal(2));
    expect(label()).toBe('Field view. Last ball: WICKET, Bowled towards straight.');
  });
  it('before any ball: an empty field, no flash, no caption', async () => {
    await begin(detail({ status: 'UPCOMING', phase: phase('PRE') }));
    const { host } = await mount(<MemoryRouter><Stage match={detail({ status: 'UPCOMING', phase: phase('PRE') })} /></MemoryRouter>);
    expect(host.querySelector('svg[aria-label]')!.getAttribute('aria-label')).toMatch(/^Field view\. No ball/);
    expect(host.textContent).not.toMatch(/FOUR|SIX|WICKET/);
  });
  it('viewer count for live and paused matches only', async () => {
    for (const [status, shown] of [['LIVE', true], ['PAUSED', true], ['COMPLETED', false], ['UPCOMING', false]] as const) {
      await begin(detail({ status }));
      const { host, unmount } = await mount(<MemoryRouter><Stage match={detail({ status, viewers: 1234 })} /></MemoryRouter>);
      expect(!!host.querySelector('[aria-label="1234 people watching"]'), status).toBe(shown);
      await unmount();
    }
  });
  it('caption: the latest revealed line, never one for a ball not yet shown', async () => {
    await begin();
    await act(async () => {
      useMatch.getState().apply(ball(1, {}, [0, 0])); useMatch.getState().apply(ball(2, {}, [1, 0]));
      useMatch.getState().loadHistory([], [{ seq: 1, text: 'Defended back.', source: 'template' }, { seq: 2, text: 'Not yet shown.', source: 'template' }]);
      useMatch.getState().reveal(1);
    });
    const { host } = await mount(<MemoryRouter><Stage match={detail()} /></MemoryRouter>);
    expect(host.textContent).toContain('Defended back.');
    expect(host.textContent).not.toContain('Not yet shown.');
  });
  it('unmounting removes its listeners and leaves nothing playing', async () => {
    await begin();
    const added = vi.spyOn(document, 'addEventListener');
    const removed = vi.spyOn(document, 'removeEventListener');
    const { unmount } = await mount(<MemoryRouter><Stage match={detail()} /></MemoryRouter>);
    const mine = added.mock.calls.filter(([n]) => n === 'fullscreenchange');
    expect(mine).toHaveLength(1);
    await unmount();
    expect(removed.mock.calls.some(([n, f]) => n === 'fullscreenchange' && f === mine[0][1])).toBe(true);
  });
});

describe('broadcast timing (what the 3D scene plays)', () => {
  const live = (seq: number, o: Partial<BallEvent> = {}) => { const b = ball(seq, o); useMatch.getState().apply(b); return b; };
  beforeEach(async () => { vi.useFakeTimers(); await begin(); });
  it('scene running: a live ball plays, the score changes at its reveal moment, and the stage is clear at the end', async () => {
    useBroadcast.setState({ sceneActive: true });
    const b = live(1, { batterRuns: 4, totalRuns: 4, animation: 'FOUR' });
    onLiveBall(b, 3000);
    const { plan } = useBroadcast.getState().current!;
    expect(useBroadcast.getState().current).toMatchObject({ replay: false, ball: b });
    expect(useMatch.getState().revealed).toBe(0);
    await tick(plan.reveal - 1);
    expect(useMatch.getState().revealed).toBe(0);
    await tick(1);
    expect(useMatch.getState().revealed).toBe(1);
    await tick(plan.duration - plan.reveal + 1); // plan times are fractional
    expect(useBroadcast.getState().current).toBeNull();
  });
  it('no scene, a hidden tab, or history: revealed at once, nothing plays', async () => {
    onLiveBall(live(1), 3000);
    expect([useMatch.getState().revealed, useBroadcast.getState().current]).toEqual([1, null]);
    useBroadcast.setState({ sceneActive: true });
    onLiveBall(live(2, { replay: true }), 3000);
    expect([useMatch.getState().revealed, useBroadcast.getState().current]).toEqual([2, null]);
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    onLiveBall(live(3), 3000);
    expect([useMatch.getState().revealed, useBroadcast.getState().current]).toEqual([3, null]);
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
  });
  it('a new ball while one is playing: the first is shown at once, then the new one plays; no timer from the first fires later', async () => {
    useBroadcast.setState({ sceneActive: true });
    onLiveBall(live(1), 3000);
    onLiveBall(live(2), 3000);
    expect(useMatch.getState().revealed).toBe(1);
    expect(useBroadcast.getState().current!.ball.seq).toBe(2);
    await tick(20_000);
    expect([useMatch.getState().revealed, useBroadcast.getState().current]).toEqual([2, null]);
  });
  it('a replay keeps playing when live balls arrive (they are revealed at once); "back to live" ends it', async () => {
    useBroadcast.setState({ sceneActive: true });
    const six = live(1, { batterRuns: 6, totalRuns: 6, animation: 'SIX' });
    useMatch.getState().reveal(1);
    useBroadcast.getState().replay(six);
    expect(useBroadcast.getState().current).toMatchObject({ replay: true });
    onLiveBall(live(2), 3000);
    expect(useMatch.getState().revealed).toBe(2);
    expect(useBroadcast.getState().current!.replay).toBe(true);
    useBroadcast.getState().stopReplay();
    expect(useBroadcast.getState().current).toBeNull();
  });
  it('the scene closing (unmount, lost context) shows the playing ball\'s result at once', async () => {
    useBroadcast.setState({ sceneActive: true });
    onLiveBall(live(1), 3000);
    useBroadcast.getState().setScene(false);
    expect([useMatch.getState().revealed, useBroadcast.getState().current, useBroadcast.getState().sceneActive]).toEqual([1, null, false]);
    await tick(20_000);
    expect(useMatch.getState().revealed).toBe(1);
  });
});

describe('players on the field between deliveries', () => {
  it('pre-match empty, toss, walk out, play; the second innings walks out only in the last seconds of the break', () => {
    const now = Date.parse('2026-12-27T10:00:00Z');
    expect(['PRE', 'LINEUPS_HOME', 'LINEUPS_AWAY', 'TOSS', 'TOSS_RESULT', 'WALKOUT', 'PLAY', 'RESULT'].map((p) => stageOf(phase(p as MatchPhase['phase']), now))).toEqual(['empty', 'empty', 'empty', 'toss', 'toss', 'walkout', 'play', 'play']);
    expect(stageOf(phase('INNINGS_BREAK', {}, new Date(now + 60_000).toISOString()), now)).toBe('empty');
    expect(stageOf(phase('INNINGS_BREAK', {}, new Date(now + 5_000).toISOString()), now)).toBe('walkout');
    expect(stageOf(null, now)).toBe('play');
  });
});

describe('in-stadium scoreboard (3D)', () => {
  /** A 2D canvas that records what is written on it. */
  const writes: string[] = [];
  beforeEach(() => {
    writes.length = 0;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) => (kind === '2d' ? new Proxy({}, { get: (_t, k) => (k === 'fillText' ? (s: string) => writes.push(s) : k === 'measureText' ? () => ({ width: 10 }) : () => {}), set: () => true }) : null)) as never);
    vi.spyOn(console, 'error').mockImplementation(() => {}); // <mesh> is a three.js element, unknown to the DOM
  });
  it('before play: the title and "starting soon"; then the revealed score, updating with each reveal; the texture is freed on unmount', async () => {
    const { BigScreen } = await import('../src/three/Stadium/BigScreen');
    const THREE = await import('three');
    const dispose = vi.spyOn(THREE.CanvasTexture.prototype, 'dispose');
    await begin();
    const { unmount } = await mount(<BigScreen match={detail()} />);
    expect(writes).toContain('Match starting soon');
    await act(async () => { useMatch.getState().apply(ball(1, {}, [4, 0])); useMatch.getState().reveal(1); });
    expect(writes).toContain('4/0');
    await act(async () => { useMatch.getState().apply(ball(2, {}, [4, 1])); });
    expect(writes).not.toContain('4/1'); // not revealed yet
    await act(async () => useMatch.getState().reveal(2));
    expect(writes).toContain('4/1');
    await unmount();
    expect(dispose).toHaveBeenCalled();
  });
});

// ───────────────────────── B. ceremonies ─────────────────────────
describe('ceremony overlays', () => {
  const lineup = [{ id: 'p1', name: 'Advait Hegde', role: 'BATTER', isCaptain: true }, { id: 'p2', name: 'Kiran Rao', role: 'WICKET_KEEPER', isCaptain: false }];
  const show = async (p: MatchPhase, m = detail()) => { await begin({ ...m, phase: p }); return mount(<CeremonyOverlay match={{ ...m, phase: p }} />); };
  it.each([
    ['LINEUPS_HOME', phase('LINEUPS_HOME', { teamId: 'home', lineup } as never), 'Bengaluru Blazers playing eleven', ['Playing XI', 'Advait Hegde', 'C', 'Kiran Rao', 'Wicketkeeper']],
    ['LINEUPS_AWAY', phase('LINEUPS_AWAY', { teamId: 'away', lineup } as never), 'Chennai Cyclones playing eleven', ['Chennai Cyclones']],
    ['TOSS', phase('TOSS', { caller: 'Chennai Cyclones' } as never), 'The toss', ['The toss']],
    ['TOSS_RESULT', phase('TOSS_RESULT', { winnerTeamId: 'away', coin: 'heads', call: 'heads', decision: 'bowl' } as never), 'The toss', ['The call was heads.', "It's heads!", 'Chennai Cyclones', 'win the toss and will bowl first.']],
    ['WALKOUT', phase('WALKOUT', { battingTeamId: 'home', openers: ['Advait Hegde', 'Manish Gowda'] } as never), 'Players walking out', ['The players are walking out', 'Opening for Bengaluru Blazers: Advait Hegde and Manish Gowda']],
    ['INNINGS_BREAK', phase('INNINGS_BREAK', { firstInnings: { teamId: 'home', runs: 152, wickets: 6, overs: '20' }, battingTeamId: 'away', target: 153, topBatter: { name: 'Advait Hegde', runs: 61, balls: 40 }, bestBowler: { name: 'Prem Chandran', wickets: 3, runs: 24 } } as never), 'Innings break', ['152/6', '20 overs', 'Advait Hegde 61 (40)', 'Prem Chandran 3/24', 'Chennai Cyclones need 153 to win']],
    ['RESULT', phase('RESULT', { result: 'Chennai Cyclones won by 4 wickets', playerOfMatch: { name: 'Prem Chandran', summary: '3 for 24' } } as never), 'Result', ['Chennai Cyclones won by 4 wickets', 'Player of the match', 'Prem Chandran', '3 for 24']],
  ])('%s', async (_n, p, label, texts) => {
    const { host } = await show(p);
    const section = host.querySelector(`section[aria-label="${label}"]`)!;
    expect(section, label).not.toBeNull();
    for (const t of texts) expect(section.textContent, t).toContain(t);
    expect(host.querySelectorAll('section')).toHaveLength(1);
  });
  it.each(['PLAY', 'PRE'] as const)('%s: no overlay', async (name) => {
    const { host } = await show(phase(name));
    expect(host.innerHTML).toBe('');
  });
  it('a break without its data, or a result without one, shows nothing rather than a broken card', async () => {
    expect((await show(phase('INNINGS_BREAK'))).host.querySelector('section')).toBeNull();
    expect((await show(phase('RESULT'))).host.querySelector('section')).toBeNull();
  });
  it('countdown to the first ball counts the phases still to come, and ticks each second', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-27T10:00:00Z') });
    const endsAt = new Date(Date.now() + 10_000).toISOString();
    const p = phase('TOSS', { caller: 'x' } as never, endsAt);
    const expected = untilPlay(p, Date.now())!;
    expect(expected).toBeGreaterThan(10_000); // the toss result and the walk-out are still to come
    const { host } = await show(p);
    const timer = () => host.querySelector('[role="timer"]')!.textContent!;
    const clock = (ms: number) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
    expect(timer()).toBe(`First ball in ${clock(expected)}`);
    await tick(1000);
    expect(timer()).toBe(`First ball in ${clock(expected - 1000)}`);
    expect(untilPlay(phase('INNINGS_BREAK', {}, endsAt), Date.now())).toBe(9000);
    expect(untilPlay(phase('PLAY', {}, endsAt), Date.now())).toBeNull();
  });
  it('the countdown stops ticking when the overlay goes (no timer left behind)', async () => {
    vi.useFakeTimers();
    const { unmount } = await show(phase('TOSS', { caller: 'x' } as never, new Date(Date.now() + 5000).toISOString()));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('headlines for the score area', () => {
    const m = detail({ tossText: 'Chennai Cyclones won the toss and chose to bowl' });
    expect(phaseHeadline(m, phase('LINEUPS_HOME'))).toBe('Team line-ups. The toss is next.');
    expect(phaseHeadline(m, phase('TOSS', { caller: 'Bengaluru Blazers' } as never))).toBe('The toss: Bengaluru Blazers calls.');
    expect(phaseHeadline(m, phase('WALKOUT', { winnerTeamId: 'away' } as never))).toBe('Chennai Cyclones won the toss and chose to bowl. The players are walking out.');
    expect(phaseHeadline(m, phase('INNINGS_BREAK', { target: 120, battingTeamId: 'away' } as never))).toBe('Innings break. Chennai Cyclones need 120 to win.');
    expect(phaseHeadline(m, phase('PLAY'))).toBeNull();
    expect(phaseHeadline(m, null)).toBeNull();
  });
  it('switching matches removes the overlay', async () => {
    const { host } = await show(phase('TOSS', { caller: 'x' } as never));
    expect(host.querySelector('section')).not.toBeNull();
    await act(async () => useMatch.getState().reset('m2'));
    const { host: other } = await mount(<CeremonyOverlay match={detail({ id: 'm2' })} />);
    expect(other.innerHTML).toBe('');
  });
});

describe('ceremonies through the real match stream: late, out-of-order and repeated events', () => {
  let release: (v: unknown) => void = () => {};
  const Stream = () => { useMatchStream('m1'); return null; };
  /** Opens the match: the first snapshot is served at once, the refresh after joining waits for `release`. */
  const open = async (first: Partial<MatchDetail>) => {
    let snapshots = 0;
    on(/\/api\/matches\/m1$/, () => (++snapshots === 1 ? { match: detail(first) } : new Promise((r) => { release = r; })));
    on(/\/api\/matches\/m1\/balls/, () => ({ balls: [] }));
    on(/\/api\/matches\/m1\/commentary/, () => ({ commentary: [] }));
    on(/\/api\/matches\/m1\/chat/, () => ({ messages: [] }));
    on(/\/api\/matches\/m1\/leaderboard/, () => ({ leaderboard: [] }));
    await mount(<Stream />);
    for (let i = 0; i < 20 && !sockets[0]?.joins.length; i++) await flushPromises();
    expect(sockets[0].joins).toHaveLength(1);
  };
  const socket = () => sockets[0];
  const send = (name: string, e: object) => act(async () => socket().fire(name, { matchId: 'm1', ...e }));
  const current = () => useMatch.getState().match?.phase.phase;

  it('a refreshed snapshot that is older than a live phase does not move the ceremony back', async () => {
    await open({ status: 'UPCOMING', phase: phase('TOSS', { caller: 'x' } as never) });
    await send('phase', { type: 'phase', phase: 'TOSS_RESULT', endsAt: null, data: { winnerTeamId: 'away', coin: 'heads', decision: 'bowl' } });
    expect(current()).toBe('TOSS_RESULT');
    await act(async () => release({ match: detail({ status: 'UPCOMING', phase: phase('TOSS', { caller: 'x' } as never) }) })); // taken before the toss result
    await flushPromises();
    expect(current()).toBe('TOSS_RESULT');
  });
  it('a refreshed snapshot taken before the end does not bring a finished match back to life', async () => {
    await open({ status: 'LIVE', phase: phase('PLAY') });
    await send('status', { type: 'status', status: 'COMPLETED', result: 'Chennai Cyclones won by 4 wickets' });
    await send('phase', { type: 'phase', phase: 'RESULT', endsAt: null, data: { result: 'Chennai Cyclones won by 4 wickets' } });
    await act(async () => release({ match: detail({ status: 'LIVE', phase: phase('PLAY') }) }));
    await flushPromises();
    expect([useMatch.getState().match?.status, useMatch.getState().match?.result, current()]).toEqual(['COMPLETED', 'Chennai Cyclones won by 4 wickets', 'RESULT']);
  });
  it('a newer snapshot is taken as it is (the refresh still updates everything else)', async () => {
    await open({ status: 'UPCOMING', phase: phase('TOSS', { caller: 'x' } as never) });
    await act(async () => release({ match: detail({ status: 'LIVE', phase: phase('PLAY'), viewers: 40, tossText: 'Chennai Cyclones won the toss and chose to bowl' }) }));
    await flushPromises();
    expect([useMatch.getState().match?.status, current(), useMatch.getState().match?.tossText]).toEqual(['LIVE', 'PLAY', 'Chennai Cyclones won the toss and chose to bowl']);
  });
  it('phases arriving out of order: a late earlier phase is ignored; the full sequence, both innings, is followed', async () => {
    await open({ status: 'UPCOMING', phase: phase('LINEUPS_HOME') });
    const seen: string[] = [];
    for (const p of ['LINEUPS_AWAY', 'TOSS', 'TOSS_RESULT', 'TOSS', 'WALKOUT', 'LINEUPS_HOME', 'PLAY', 'INNINGS_BREAK', 'WALKOUT', 'PLAY', 'INNINGS_BREAK', 'RESULT', 'PLAY']) {
      await send('phase', { type: 'phase', phase: p, endsAt: null, data: { result: 'done', firstInnings: { teamId: 'home', runs: 1, wickets: 0, overs: '1' }, battingTeamId: 'away', target: 2 } });
      seen.push(current()!);
    }
    expect(seen).toEqual(['LINEUPS_AWAY', 'TOSS', 'TOSS_RESULT', 'TOSS_RESULT', 'WALKOUT', 'WALKOUT', 'PLAY', 'INNINGS_BREAK', 'INNINGS_BREAK', 'PLAY', 'PLAY', 'RESULT', 'RESULT']);
  });
  it('the same announcement delivered twice is spoken once', async () => {
    const spoken: string[] = [];
    vi.stubGlobal('SpeechSynthesisUtterance', class { text: string; onend?: () => void; onerror?: () => void; onstart?: () => void; constructor(t: string) { this.text = t; } });
    vi.stubGlobal('speechSynthesis', { speak: (u: { text: string; onstart?: () => void; onend?: () => void }) => { spoken.push(u.text); u.onstart?.(); setTimeout(() => u.onend?.(), 0); }, cancel: () => {}, getVoices: () => [], speaking: false, pending: false });
    await open({ status: 'UPCOMING', phase: phase('TOSS', { caller: 'x' } as never) });
    useAudio.setState({ enabled: true, muted: false, mode: 'browser' } as never);
    const e = { type: 'phase', phase: 'TOSS_RESULT', endsAt: '2026-12-27T10:01:00.000Z', data: { winnerTeamId: 'away', lines: ['Heads it is!', 'The Cyclones will bowl.'] } };
    await send('phase', e);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    await send('phase', e); // delivered again after the first has finished
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(spoken.filter((t) => t)).toEqual(['Heads it is!', 'The Cyclones will bowl.']);
  });
});

// ───────────────────────── D. animated score counter ─────────────────────────
describe('animated counter', () => {
  const visible = (host: HTMLElement) => host.querySelector('[aria-hidden]')!.textContent;
  const spoken = (host: HTMLElement) => host.querySelector('.sr-only')!.textContent;
  const Harness = ({ v }: { v: number }) => <Counter value={v} />;
  it('starts at its value; screen readers always get the exact current value at once', async () => {
    const { host } = await mount(<Harness v={42} />);
    expect([visible(host), spoken(host)]).toEqual(['42', '42']);
  });
  it('rapid updates end on the last value, never a stale one (animations completed instantly and deterministically)', async () => {
    MotionGlobalConfig.skipAnimations = true;
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host); roots.push(root);
    await act(async () => root.render(<Harness v={0} />));
    for (const v of [4, 10, 16, 15, 22]) {
      await act(async () => root.render(<Harness v={v} />));
      expect(spoken(host)).toBe(String(v));
    }
    await act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))); });
    expect(visible(host)).toBe('22');
  });
  it('with animation: counts through intermediate values and settles on the final one; an update mid-count retargets', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout', 'Date'] });
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host); roots.push(root);
    await act(async () => root.render(<Harness v={0} />));
    await act(async () => root.render(<Harness v={100} />));
    const seen = new Set<string>();
    for (let t = 0; t < 250; t += 16) { await tick(16); seen.add(visible(host)!); }
    expect([...seen].some((s) => Number(s) > 0 && Number(s) < 100)).toBe(true); // it counted, not jumped
    await act(async () => root.render(<Harness v={60} />)); // the score is corrected mid-count
    for (let t = 0; t < 1000; t += 16) await tick(16);
    expect([visible(host), spoken(host)]).toEqual(['60', '60']);
  });
  it('unmounting mid-count stops the animation: no timers or frames left, no errors', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout', 'Date'] });
    const errors = vi.spyOn(console, 'error');
    const host = document.createElement('div'); document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<Harness v={0} />));
    await act(async () => root.render(<Harness v={250} />));
    await tick(50);
    await act(async () => root.unmount());
    await tick(2000);
    expect(errors).not.toHaveBeenCalled();
  });
  it('the score bar shows the revealed score; switching matches starts from the new match\'s score', async () => {
    MotionGlobalConfig.skipAnimations = true;
    await begin();
    await act(async () => { useMatch.getState().apply(ball(1, {}, [37, 2])); useMatch.getState().reveal(1); });
    const { host } = await mount(<ScoreBar match={detail()} />);
    expect(host.querySelector('section[aria-label="Score"] .sr-only')!.textContent).toBe('37');
    expect(host.textContent).toContain('/2');
    await act(async () => { useMatch.getState().reset('m2'); useMatch.getState().load({ match: detail({ id: 'm2' }) }); useMatch.getState().apply({ ...ball(1, {}, [5, 0]), matchId: 'm2' }); useMatch.getState().reveal(1); });
    expect(host.querySelector('section[aria-label="Score"] .sr-only')!.textContent).toBe('5');
    expect(host.textContent).not.toContain('37');
  });
});
