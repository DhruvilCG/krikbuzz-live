import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { MatchSummary } from '@krikbuzz/shared';
import { useLive } from '../../store/match';

/** In-stadium scoreboard. Shows the same revealed state as the page. */
export function BigScreen({ match }: { match: MatchSummary }) {
  const live = useLive();
  const { canvas, texture } = useMemo(() => {
    const c = document.createElement('canvas');
    c.width = 1024; c.height = 512;
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return { canvas: c, texture: t };
  }, []);
  useEffect(() => () => texture.dispose(), [texture]);

  useEffect(() => {
    const c = canvas.getContext('2d')!;
    const team = live && (live.battingTeamId === match.home.id ? match.home : match.away);
    c.fillStyle = '#050a14'; c.fillRect(0, 0, 1024, 512);
    c.fillStyle = team?.primary ?? '#17c98b'; c.fillRect(0, 0, 1024, 14);
    c.textBaseline = 'middle'; c.textAlign = 'left';
    const text = (s: string, x: number, y: number, size: number, color = '#fff', weight = 700, max = 960) => { c.font = `${weight} ${size}px "Archivo Variable", sans-serif`; c.fillStyle = color; c.fillText(s, x, y, max); };
    if (!live || !team) {
      text(match.title, 40, 200, 110, '#fff', 800); text('Match starting soon', 40, 320, 54, '#a9b7cc');
    } else {
      text(team.name, 40, 80, 56, '#dfe8f6');
      text(`${live.runs}/${live.wickets}`, 40, 205, 170, '#c6f432', 800, 560);
      c.textAlign = 'right'; text(`${live.overs} ov`, 984, 170, 74, '#fff', 700, 360); text(`RR ${live.runRate.toFixed(2)}`, 984, 245, 46, '#a9b7cc', 600, 360); c.textAlign = 'left';
      if (live.striker) text(`${live.striker.name}*  ${live.striker.runs} (${live.striker.balls})`, 40, 340, 44);
      if (live.nonStriker) text(`${live.nonStriker.name}  ${live.nonStriker.runs} (${live.nonStriker.balls})`, 40, 398, 44, '#c7d3e6');
      const line = live.result ?? (live.required ? `Need ${live.required.runs} from ${live.required.balls} balls` : live.bowler ? `${live.bowler.name}  ${live.bowler.wickets}/${live.bowler.runs}` : '');
      text(line, 40, 460, 42, '#5ff0bd');
    }
    texture.needsUpdate = true;
  }, [live, match, canvas, texture]);

  return (
    <group position={[-50.5, 21.6, 71.8]} rotation={[0.06, Math.atan2(52, -74), 0]}>
      <mesh position={[0, 0, -0.4]}><boxGeometry args={[31, 16, 0.7]} /><meshStandardMaterial color="#1a2335" /></mesh>
      <mesh><planeGeometry args={[30, 15]} /><meshBasicMaterial map={texture} toneMapped={false} /></mesh>
    </group>
  );
}
