/**
 * Decides what the 3D scene plays. Live balls are animated one at a time; the scoreboard is
 * revealed at the moment the result is visible. If the viewer falls behind (hidden tab,
 * reconnect, a running replay) balls are revealed at once instead of being queued up.
 */
import { create } from 'zustand';
import type { BallEvent } from '@krikbuzz/shared';
import { buildPlan, type Plan } from '../three/Animations/choreography';
import { useMatch } from './match';

export const CAMERAS = ['AUTO', 'WIDE', 'BOWLER', 'BATTER', 'BALL', 'BOUNDARY', 'WICKET', 'TACTICAL', 'MANUAL'] as const;
export type CameraMode = (typeof CAMERAS)[number];
export const CAMERA_LABELS: Record<CameraMode, string> = {
  AUTO: 'Auto director', WIDE: 'Stadium wide', BOWLER: 'Bowler', BATTER: 'Batter', BALL: 'Ball tracking', BOUNDARY: 'Boundary', WICKET: 'Wicket close-up', TACTICAL: 'Tactical field', MANUAL: 'Manual orbit',
};

export interface Playback { ball: BallEvent; plan: Plan; startedAt: number; replay: boolean }
interface BroadcastStore {
  camera: CameraMode;
  /** The 3D scene is mounted and rendering. */
  sceneActive: boolean;
  current: Playback | null;
  setCamera: (c: CameraMode) => void;
  setScene: (active: boolean) => void;
  replay: (ball: BallEvent) => void;
  stopReplay: () => void;
}

let timers: ReturnType<typeof setTimeout>[] = [];
const clearTimers = () => { timers.forEach(clearTimeout); timers = []; };
const now = () => performance.now();
const reveal = (seq: number) => useMatch.getState().reveal(seq);

export const useBroadcast = create<BroadcastStore>((set, get) => ({
  camera: 'AUTO', sceneActive: false, current: null,
  setCamera: (camera) => set({ camera }),
  setScene: (sceneActive) => {
    if (!sceneActive) { flush(); }
    set({ sceneActive });
  },
  replay: (ball) => {
    flush();
    const plan = buildPlan(ball, { durationMs: 8000, pace: 2 });
    set({ current: { ball, plan, startedAt: now(), replay: true } });
    timers.push(setTimeout(() => set({ current: null }), plan.duration));
  },
  stopReplay: () => { if (get().current?.replay) { clearTimers(); set({ current: null }); } },
}));

/** Ends whatever is playing and shows its result. */
export function flush() {
  clearTimers();
  const { current } = useBroadcast.getState();
  if (current && !current.replay) reveal(current.ball.seq);
  if (current) useBroadcast.setState({ current: null });
}

/** How long a ball holds the screen when there is time to spare. The rest is players resetting. */
function screenTime(b: BallEvent): number {
  if (b.isWicket) return 10_500;
  if (b.batterRuns === 6) return 9000;
  if (b.batterRuns === 4) return 8300;
  return b.runsRun > 0 ? 7600 : 6200;
}

export function onLiveBall(ball: BallEvent, intervalMs: number) {
  const { sceneActive, current } = useBroadcast.getState();
  if (!sceneActive || ball.replay || document.hidden) {
    if (!current?.replay) flush();
    return reveal(ball.seq);
  }
  if (current?.replay) return reveal(ball.seq); // The viewer chose to watch the replay.
  flush();
  const plan = buildPlan(ball, { durationMs: Math.min((ball.nextInMs ?? intervalMs) - 120, screenTime(ball)), pace: Math.min(1.7, Math.max(0.6, intervalMs / 3000)) });
  useBroadcast.setState({ current: { ball, plan, startedAt: now(), replay: false } });
  timers.push(
    setTimeout(() => reveal(ball.seq), plan.reveal),
    setTimeout(() => { if (useBroadcast.getState().current?.ball === ball) useBroadcast.setState({ current: null }); }, plan.duration),
  );
}
