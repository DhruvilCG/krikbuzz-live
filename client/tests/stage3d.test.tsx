// @vitest-environment happy-dom
/**
 * Audit 13 (closure): the 3D stage with WebGL reported as available. The real Stage, the real
 * BroadcastScene and the real stores run; only the drawing layers (three.js meshes, which need a
 * GPU) are replaced by recorders. Visual quality and real WebGL stay with browser testing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useEffect, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import type { BallEvent, MatchDetail, MatchPhase, TeamInfo } from '@krikbuzz/shared';

const lost = new EventTarget();
const actors: { batting: string; bowling: string; tactical: boolean }[] = [];
const crash = { now: false };
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated }: { children: ReactNode; onCreated?: (s: { gl: { domElement: EventTarget } }) => void }) => {
    useEffect(() => { onCreated?.({ gl: { domElement: lost } }); }, [onCreated]);
    return <div data-testid="canvas">{children}</div>;
  },
  useFrame: () => {},
}));
vi.mock('@react-three/drei', () => ({ AdaptiveDpr: () => null }));
vi.mock('../src/three/Stadium/Stadium', () => ({ Stadium: () => null }));
vi.mock('../src/three/Stadium/BigScreen', () => ({ BigScreen: () => null }));
vi.mock('../src/three/Ball/BallAndStumps', () => ({ Ball: () => null, Stumps: () => null }));
vi.mock('../src/three/Cameras/CameraDirector', () => ({ CameraDirector: () => null }));
vi.mock('../src/three/Players/Actors', () => ({
  Actors: ({ batting, bowling, tactical }: { batting: TeamInfo; bowling: TeamInfo; tactical: boolean }) => {
    if (crash.now) throw new Error('scene crashed');
    actors.push({ batting: batting.id, bowling: bowling.id, tactical });
    return null;
  },
}));
// WebGL is reported as available (decided once, when the stage first asks).
vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) => (kind === 'webgl2' ? { getExtension: () => null } : null)) as never);

const { Stage } = await import('../src/components/match/Stage');
const { useMatch } = await import('../src/store/match');
const { useBroadcast, onLiveBall, flush } = await import('../src/store/broadcast');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
delete (Element.prototype as { animate?: unknown }).animate; // see ux.test.tsx

let roots: Root[] = [];
async function mount(el: ReactElement) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => { root.render(el); });
  return { host, unmount: () => act(async () => root.unmount()) };
}
beforeEach(() => { actors.length = 0; crash.now = false; localStorage.clear(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(async () => {
  for (const r of roots) await act(async () => r.unmount());
  roots = [];
  document.body.innerHTML = '';
  flush();
  useBroadcast.setState({ sceneActive: false, current: null, camera: 'AUTO' });
  useMatch.getState().reset('none');
  vi.useRealTimers();
});
const until = async (check: () => boolean) => { for (let i = 0; i < 100 && !check(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); expect(check()).toBe(true); };
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });

const team = (id: string, name: string) => ({ id, name, short: name.slice(0, 3).toUpperCase(), city: name, primary: '#123456', secondary: '#abcdef' });
const person = (id: string, name: string) => ({ id, name, hand: 'RIGHT' as const });
const phase = (p: MatchPhase['phase'], data = {}): MatchPhase => ({ phase: p, endsAt: null, data });
const detail = (o: Partial<MatchDetail> = {}) => ({ id: 'm1', title: 'Blazers v Cyclones', status: 'LIVE', home: team('home', 'Blazers'), away: team('away', 'Cyclones'), venue: 'Arena', oversLimit: 5, intervalMs: 3000, viewers: 3, result: null, tossText: null, scheduledAt: new Date().toISOString(), state: null, squads: {}, summaries: [], phase: phase('PLAY'), ...o }) as unknown as MatchDetail;
function ball(seq: number, o: Partial<BallEvent> = {}, batting = 'home'): BallEvent {
  return {
    type: 'ball', seq, matchId: 'm1', innings: 1, over: 1, ball: seq, overDisplay: `0.${seq}`, striker: person('s', 'Advait Hegde'), nonStriker: person('n', 'Manish Gowda'), bowler: person('b', 'Prem Chandran'),
    batterRuns: 0, extras: 0, extraType: null, totalRuns: 0, runsRun: 0, isLegal: true, isWicket: false, wicketType: null, dismissed: null, fielder: null, isFreeHit: false, runOutCrossed: null,
    deliveryType: 'GOOD_LENGTH', shotType: 'DRIVE', animation: 'RUNS', createdAt: '',
    trajectory: { line: 0.1, length: 7, arriveHeight: 0.7, speedKph: 135, angle: 40, distance: 30, apex: 0.5, zone: 'cover', fieldSetup: 'BALANCED', fielderIndex: 1 },
    state: { battingTeamId: batting, runs: 0, wickets: 0, overs: '0.1', innings: 1, runRate: 0, partnership: { runs: 0, balls: 0 }, thisOver: [], result: null, overComplete: false, inningsComplete: false, matchComplete: false } as unknown as BallEvent['state'],
    ...o,
  } as BallEvent;
}
const begin = (m = detail()) => act(async () => { useMatch.getState().reset('m1'); useMatch.getState().load({ match: m, connection: 'live' }); });
const open = async (m = detail()) => { await begin(m); const r = await mount(<MemoryRouter><Stage match={m} /></MemoryRouter>); await until(() => !!r.host.querySelector('[data-testid="canvas"]')); return r; };

describe('3D stage', () => {
  it('starts in 3D: the scene mounts and reports itself running; cameras can be chosen', async () => {
    const { host } = await open();
    expect(useBroadcast.getState().sceneActive).toBe(true);
    const camera = host.querySelector('select') as HTMLSelectElement;
    expect([...camera.options].map((o) => o.value)).toEqual(['AUTO', 'WIDE', 'BOWLER', 'BATTER', 'BALL', 'BOUNDARY', 'WICKET', 'TACTICAL', 'MANUAL']);
    await act(async () => { camera.value = 'TACTICAL'; camera.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(useBroadcast.getState().camera).toBe('TACTICAL');
    expect(actors.at(-1)!.tactical).toBe(true);
  });
  it('2D and back: the choice is remembered, and the scene stops (and reports it) while hidden', async () => {
    const { host } = await open();
    await click(host.querySelector('[aria-label="Switch to 2D view"]')!);
    expect(host.querySelector('[data-testid="canvas"]')).toBeNull();
    expect(host.querySelector('svg[aria-label^="Field view"]')).not.toBeNull();
    expect(useBroadcast.getState().sceneActive).toBe(false);
    expect(localStorage.getItem('krikbuzz.view')).toBe('2d');
    await click(host.querySelector('[aria-label="Switch to 3D view"]')!);
    await until(() => useBroadcast.getState().sceneActive);
    expect(localStorage.getItem('krikbuzz.view')).toBe('3d');
  });
  it('a saved 2D choice is honoured on arrival', async () => {
    localStorage.setItem('krikbuzz.view', '2d');
    await begin();
    const { host } = await mount(<MemoryRouter><Stage match={detail()} /></MemoryRouter>);
    expect(host.querySelector('[data-testid="canvas"]')).toBeNull();
    expect(host.querySelector('[aria-label="Switch to 3D view"]')).not.toBeNull();
  });
  it('kits follow the right side: the toss before play, the ball being played, then the revealed state', async () => {
    await open(detail({ status: 'UPCOMING', phase: phase('TOSS_RESULT', { battingTeamId: 'away' }) }));
    expect(actors.at(-1)).toMatchObject({ batting: 'away', bowling: 'home' });
    await act(async () => { useMatch.getState().load({ match: detail() }); useMatch.getState().apply(ball(1)); useMatch.getState().reveal(1); });
    expect(actors.at(-1)).toMatchObject({ batting: 'home', bowling: 'away' });
    // A second-innings ball plays before its result is revealed: the kits already belong to its innings.
    await act(async () => { const b = ball(2, { innings: 2 }, 'away'); useMatch.getState().apply(b); onLiveBall(b, 3000); });
    expect(actors.at(-1)).toMatchObject({ batting: 'away', bowling: 'home' });
  });
  it('the scene failing while drawing: the 2D field takes over, with a note; replays are then unavailable', async () => {
    const { host } = await open();
    crash.now = true;
    await act(async () => useBroadcast.getState().setCamera('WIDE'));
    await until(() => !host.querySelector('[data-testid="canvas"]'));
    expect(host.textContent).toContain('The 3D view stopped working, so the 2D field is shown.');
    expect((host.querySelector('[aria-label="Replays"]') as HTMLButtonElement).disabled).toBe(true);
    expect(useBroadcast.getState().sceneActive).toBe(false);
  });
  it('the graphics context lost: the same fallback', async () => {
    const { host } = await open();
    await act(async () => { lost.dispatchEvent(new Event('webglcontextlost', { cancelable: true })); });
    expect(host.querySelector('[data-testid="canvas"]')).toBeNull();
    expect(host.textContent).toContain('The 3D view stopped working, so the 2D field is shown.');
  });
  it('leaving the page while a ball plays: its result is shown and nothing keeps running', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { unmount } = await open();
    await act(async () => { const b = ball(1, { batterRuns: 4, totalRuns: 4, animation: 'FOUR' }); useMatch.getState().apply(b); onLiveBall(b, 3000); });
    expect(useMatch.getState().revealed).toBe(0);
    await unmount();
    expect([useBroadcast.getState().sceneActive, useBroadcast.getState().current, useMatch.getState().revealed]).toEqual([false, null, 1]);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('FOUR / SIX / WICKET graphic: shown with the live ball that is playing, not during a replay', async () => {
    const { host } = await open();
    const four = ball(1, { batterRuns: 4, totalRuns: 4, animation: 'FOUR' });
    await act(async () => { useMatch.getState().apply(four); useMatch.getState().reveal(1); useBroadcast.setState({ current: { ball: four, plan: { duration: 1e9, reveal: 0 } as never, startedAt: 0, replay: false } }); });
    expect(host.textContent).toContain('FOUR');
    await act(async () => useBroadcast.setState({ current: { ball: four, plan: { duration: 1e9 } as never, startedAt: 0, replay: true } }));
    await until(() => !host.textContent!.includes('FOUR'));
  });
  describe('replays', () => {
    const setup = async () => {
      const r = await open();
      await act(async () => {
        for (const b of [ball(1, { batterRuns: 4, totalRuns: 4, animation: 'FOUR' }), ball(2), ball(3, { batterRuns: 6, totalRuns: 6, animation: 'SIX' }), ball(4, { isWicket: true, wicketType: 'RUN_OUT', animation: 'RUN_OUT', dismissed: person('n', 'Manish Gowda') }), ball(5, { batterRuns: 6, totalRuns: 6, animation: 'SIX' })]) useMatch.getState().apply(b);
        useMatch.getState().reveal(4); // ball 5 has not been shown yet
      });
      const replays = r.host.querySelector('[aria-label="Replays"]') as HTMLButtonElement;
      return { ...r, replays };
    };
    it('lists revealed key moments only, newest first; filters narrow the list', async () => {
      const { host, replays } = await setup();
      await click(replays);
      const items = () => [...host.querySelectorAll('ul button')].map((b) => b.textContent!.slice(0, 3));
      expect(items()).toEqual(['0.4', '0.3', '0.1']);
      const filter = (name: string) => [...host.querySelectorAll('button[aria-pressed]')].find((b) => b.textContent!.toUpperCase().replace(/\W/g, '').startsWith(name))!;
      await click(filter('SIX'));
      expect(items()).toEqual(['0.3']);
      expect(filter('SIX').getAttribute('aria-pressed')).toBe('true');
      await click(filter('RUN'));
      expect(items()).toEqual(['0.4']);
    });
    it('choosing one plays it; "Back to live" ends it', async () => {
      const { host, replays } = await setup();
      await click(replays);
      await click(host.querySelector('ul button')!);
      expect(useBroadcast.getState().current).toMatchObject({ replay: true, ball: { seq: 4 } });
      await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Back to live')!);
      expect(useBroadcast.getState().current).toBeNull();
    });
    it('Escape closes the menu and puts focus back on its button', async () => {
      const { host, replays } = await setup();
      await click(replays);
      (host.querySelector('ul button') as HTMLElement).focus();
      await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      expect(host.querySelector('ul')).toBeNull();
      expect(document.activeElement).toBe(replays);
    });
  });
});
