import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { GROUND } from '@krikbuzz/shared';
import { useBroadcast } from '../../store/broadcast';
import { ballAt } from '../Animations/choreography';
import { glowTexture } from '../Stadium/textures';

const TRAIL = 26;

/** White ball with a short fading trail so that it can be followed at broadcast distance. */
export function Ball() {
  const ball = useRef<THREE.Mesh>(null);
  const halo = useRef<THREE.Mesh>(null);
  const glow = useMemo(glowTexture, []);
  useEffect(() => () => glow.dispose(), [glow]);
  const trail = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(TRAIL * 3), 3));
    const line = new THREE.Line(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false }));
    line.frustumCulled = false;
    return line;
  }, []);

  useFrame(({ camera }) => {
    const { current } = useBroadcast.getState();
    const ms = current ? performance.now() - current.startedAt : 0;
    const p = current && ballAt(current.plan, ms);
    const visible = !!p && !(current!.plan.held && ms > current!.plan.held.at);
    if (!ball.current || !halo.current) return;
    ball.current.visible = halo.current.visible = trail.visible = visible;
    if (!p || !current || !visible) return;
    ball.current.position.set(...p);
    ball.current.rotation.x = ms / 60;
    // Keep a minimum apparent size at long range.
    const d = camera.position.distanceTo(ball.current.position);
    ball.current.scale.setScalar(Math.min(6, Math.max(1.25, d / 26)));
    halo.current.position.copy(ball.current.position);
    halo.current.quaternion.copy(camera.quaternion);
    // The glow only helps at range; close up the ball is clear enough.
    halo.current.scale.setScalar(Math.max(0.3, d / 26));
    const pos = trail.geometry.attributes.position as THREE.BufferAttribute;
    const col = trail.geometry.attributes.color as THREE.BufferAttribute;
    for (let i = 0; i < TRAIL; i++) {
      const q = ballAt(current.plan, Math.max(current.plan.release, ms - i * 16)) ?? p;
      pos.setXYZ(i, ...q);
      const k = (1 - i / TRAIL) ** 2;
      col.setXYZ(i, 0.78 * k, 0.96 * k, 0.3 * k);
    }
    pos.needsUpdate = col.needsUpdate = true;
  });

  return (
    <>
      <mesh ref={ball} castShadow visible={false}><sphereGeometry args={[0.037, 14, 10]} /><meshStandardMaterial color="#ffffff" emissive="#ffffff" emissiveIntensity={0.35} roughness={0.4} /></mesh>
      <mesh ref={halo} visible={false}><planeGeometry args={[1, 1]} /><meshBasicMaterial map={glow} color="#eaffb0" transparent opacity={0.5} depthWrite={false} depthTest={false} blending={THREE.AdditiveBlending} /></mesh>
      <primitive object={trail} dispose={() => { trail.geometry.dispose(); (trail.material as THREE.Material).dispose(); }} />
    </>
  );
}

/** One set of stumps. They break only when the plan says that the wicket was put down. */
export function Stumps({ end }: { end: 'striker' | 'bowler' }) {
  const parts = useRef<(THREE.Mesh | null)[]>([]);
  const z = end === 'striker' ? GROUND.strikerStumpsZ : GROUND.bowlerStumpsZ;
  useFrame(() => {
    const { current } = useBroadcast.getState();
    const s = current?.plan.stumps;
    const ms = current ? performance.now() - current.startedAt : 0;
    const k = s && s.end === end && ms > s.at ? Math.min(1, (ms - s.at) / 700) : 0;
    const away = end === 'striker' ? 1 : -1;
    parts.current.forEach((m, i) => {
      if (!m) return;
      if (i < 3) {
        // The struck stump cartwheels; the others lean.
        const force = i === 1 ? 1 : 0.18;
        m.rotation.x = away * k * force * 1.45;
        m.position.set((i - 1) * 0.105, 0.36 * (1 - k * force * 0.8) + Math.sin(k * Math.PI) * 0.35 * (i === 1 ? 1 : 0), away * k * force * 1.3);
      } else {
        const side = i === 3 ? -1 : 1;
        m.position.set(side * (0.052 + k * 0.7), 0.728 + Math.sin(k * Math.PI) * 1.1 - k * 0.7, away * k * 1.7);
        m.rotation.set(k * 7, 0, Math.PI / 2 + k * 5 * side);
      }
    });
  });
  return (
    <group position={[0, 0, z]}>
      {[0, 1, 2].map((i) => <mesh key={i} ref={(m) => { parts.current[i] = m; }} position={[(i - 1) * 0.105, 0.36, 0]} castShadow><cylinderGeometry args={[0.02, 0.02, 0.72, 10]} /><meshStandardMaterial color="#f2c14e" emissive="#7a4b00" emissiveIntensity={0.5} /></mesh>)}
      {[3, 4].map((i) => <mesh key={i} ref={(m) => { parts.current[i] = m; }} position={[i === 3 ? -0.052 : 0.052, 0.728, 0]} rotation-z={Math.PI / 2}><cylinderGeometry args={[0.012, 0.012, 0.1, 8]} /><meshStandardMaterial color="#ff5a3c" emissive="#ff3b1f" emissiveIntensity={0.9} /></mesh>)}
    </group>
  );
}
