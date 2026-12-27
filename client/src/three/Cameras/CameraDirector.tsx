import { useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { GROUND } from '@krikbuzz/shared';
import { useBroadcast } from '../../store/broadcast';
import { ballAt, cueAt, type Plan, type Shot } from '../Animations/choreography';
import { useMatch } from '../../store/match';
import { stageOf } from '../Players/Actors';

interface Framing { pos: THREE.Vector3; look: THREE.Vector3; fov: number }
const BLEND_MS = 520;

/** Where a given shot puts the camera right now. */
function frame(shot: Shot, plan: Plan | null, ms: number, clock: number, out: Framing) {
  const ball = plan ? ballAt(plan, ms) : null;
  const m = plan?.mirror ?? 1;
  const drift = Math.sin(clock * 0.12);
  switch (shot) {
    case 'WIDE': out.pos.set(34 + drift * 7, 21, -57); out.look.set(0, 0, 4); out.fov = 44; break;
    case 'BOWLER': out.pos.set(0.55, 5.4, -33); out.look.set(0, 0.95, 9); out.fov = 17.5; break;
    case 'BATTER': out.pos.set(3.1 * m, 1.9, 15.4); out.look.set(-0.25 * m, 1.05, 2); out.fov = 42; break;
    case 'BALL': {
      const [x, y, z] = ball ?? [0, 1, 9];
      const d = Math.hypot(x, z);
      // Stay on the pitch side of the ball and rise as it travels.
      out.pos.set(x * 0.36, 5 + d * 0.13 + y * 0.35, z * 0.36 - 15 + d * 0.1); out.look.set(x, Math.max(0.8, y * 0.85), z); out.fov = 40; break;
    }
    case 'BOUNDARY': {
      const a = ((plan?.shotAngle ?? 40) + 13) * (Math.PI / 180);
      const r = GROUND.boundary + 2.5;
      const [x, y, z] = ball ?? [0, 1, 9];
      out.pos.set(Math.sin(a) * r, 4.2, -Math.cos(a) * r + 4); out.look.set(x, Math.max(1.4, y), z); out.fov = 46; break;
    }
    case 'WICKET': {
      const bowlerEnd = plan?.stumps?.end === 'bowler';
      out.pos.set(-4.4 * m, 1.5, bowlerEnd ? -6.4 : 5.6); out.look.set(0, 0.7, bowlerEnd ? GROUND.bowlerStumpsZ : GROUND.strikerStumpsZ); out.fov = 40; break;
    }
    case 'CELEBRATION': { const a = clock * 0.22; out.pos.set(-0.8 + Math.sin(a) * 8.5, 2.5, -6 + Math.cos(a) * 8.5); out.look.set(-0.6, 1.25, -7); out.fov = 42; break; }
    case 'TACTICAL': out.pos.set(0, 146, -0.1); out.look.set(0, 0, 0); out.fov = 52; break;
    case 'ORBIT': { const a = clock * 0.06; out.pos.set(Math.sin(a) * 62, 24, Math.cos(a) * 62); out.look.set(0, 2, 0); out.fov = 46; break; }
    case 'TOSS': out.pos.set(3.2 + drift * 0.3, 1.75, 4.6); out.look.set(-0.4, 0.95, 0.2); out.fov = 38; break;
  }
}

/** Cuts between shots with short eased moves. Manual mode hands the camera to the viewer. */
export function CameraDirector() {
  const mode = useBroadcast((s) => s.camera);
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const size = useThree((s) => s.size);
  const v = () => new THREE.Vector3();
  const st = useMemo(() => ({ want: { pos: v(), look: v(), fov: 40 }, from: { pos: v(), look: v(), fov: 40 }, now: { pos: v(), look: v(), fov: 40 } }), []);
  const shot = useRef<Shot | null>(null);
  const since = useRef(0);

  useFrame(({ clock }) => {
    if (mode === 'MANUAL') { shot.current = null; return; }
    const { current } = useBroadcast.getState();
    const now = performance.now();
    const ms = current ? now - current.startedAt : 0;
    const stage = stageOf(useMatch.getState().match?.phase, Date.now());
    const ceremony: Shot | null = stage === 'empty' || useMatch.getState().match?.phase.phase === 'RESULT' ? 'ORBIT' : stage === 'toss' ? 'TOSS' : stage === 'walkout' ? 'WIDE' : null;
    const next: Shot = mode !== 'AUTO' ? mode : current ? cueAt(current.plan.cues, ms) : ceremony ?? 'BOWLER';
    frame(next, current?.plan ?? null, ms, clock.elapsedTime, st.want);
    if (shot.current !== next) {
      if (shot.current === null) { st.from.pos.copy(st.want.pos); st.from.look.copy(st.want.look); st.from.fov = st.want.fov; }
      else { st.from.pos.copy(st.now.pos); st.from.look.copy(st.now.look); st.from.fov = st.now.fov; }
      shot.current = next;
      since.current = now;
    }
    const t = Math.min(1, (now - since.current) / BLEND_MS);
    const e = t * t * (3 - 2 * t);
    st.now.pos.lerpVectors(st.from.pos, st.want.pos, e);
    st.now.look.lerpVectors(st.from.look, st.want.look, e);
    st.now.fov = st.from.fov + (st.want.fov - st.from.fov) * e;
    camera.position.copy(st.now.pos);
    camera.up.set(0, 1, 0);
    camera.lookAt(st.now.look);
    // Portrait screens need a wider lens to keep the subject in frame.
    const aspect = size.width / size.height;
    camera.fov = st.now.fov * (aspect < 1.4 ? Math.min(1.7, 1.4 / aspect) : 1);
    camera.updateProjectionMatrix();
  });

  return mode === 'MANUAL' ? <OrbitControls target={[0, 1, 0]} minDistance={6} maxDistance={72} maxPolarAngle={1.5} enablePan={false} /> : null;
}
