import { useEffect, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { AdaptiveDpr } from '@react-three/drei';
import type { MatchSummary, TeamInfo } from '@krikbuzz/shared';
import { useBroadcast } from '../store/broadcast';
import { useLive, useMatch } from '../store/match';
import { excitementAt } from './Animations/choreography';
import { Ball, Stumps } from './Ball/BallAndStumps';
import { CameraDirector } from './Cameras/CameraDirector';
import { Actors } from './Players/Actors';
import { BigScreen } from './Stadium/BigScreen';
import { Stadium } from './Stadium/Stadium';

function Energy({ energy }: { energy: React.RefObject<number> }) {
  useFrame(() => {
    const { current } = useBroadcast.getState();
    energy.current = excitementAt(current?.plan ?? null, current ? performance.now() - current.startedAt : 0);
  });
  return null;
}

/** The complete 3D broadcast. Loaded lazily; the page works without it. */
export default function BroadcastScene({ match, onLost }: { match: MatchSummary; onLost: () => void }) {
  const energy = useRef(0.08);
  const setScene = useBroadcast((s) => s.setScene);
  const camera = useBroadcast((s) => s.camera);
  const playing = useBroadcast((s) => s.current?.ball.state.battingTeamId);
  const live = useLive();
  const phase = useMatch((s) => s.match?.phase);
  useEffect(() => { setScene(true); return () => setScene(false); }, [setScene]);

  // While a ball plays, the kit colours belong to its innings, not to the state revealed so far.
  // Before the first ball the toss decides the kits; at the break, the chasing side bats.
  const battingId = playing ?? (phase?.phase === 'INNINGS_BREAK' || phase?.phase === 'WALKOUT' || phase?.phase === 'TOSS_RESULT' ? phase.data.battingTeamId : undefined) ?? live?.battingTeamId ?? match.home.id;
  const [batting, bowling]: [TeamInfo, TeamInfo] = battingId === match.home.id ? [match.home, match.away] : [match.away, match.home];
  const small = window.innerWidth < 768;

  return (
    <Canvas
      shadows="percentage" dpr={[1, small ? 1.4 : 1.75]} gl={{ antialias: true, powerPreference: 'high-performance' }} camera={{ near: 0.3, far: 420, fov: 40, position: [34, 21, -57] }}
      onCreated={({ gl }) => { gl.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); onLost(); }, { once: true }); }}
      aria-hidden
    >
      <Stadium home={match.home} away={match.away} energy={energy} density={small ? 0.45 : 1} />
      <BigScreen match={match} />
      <Actors batting={batting} bowling={bowling} tactical={camera === 'TACTICAL'} />
      <Ball />
      <Stumps end="striker" /><Stumps end="bowler" />
      <CameraDirector />
      <Energy energy={energy} />
      <AdaptiveDpr pixelated={false} />
    </Canvas>
  );
}
