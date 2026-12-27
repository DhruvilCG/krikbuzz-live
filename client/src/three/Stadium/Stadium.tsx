import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GROUND, type TeamInfo } from '@krikbuzz/shared';
import { boardTexture, glowTexture, grassTexture, pitchTexture } from './textures';

const R = GROUND.boundary;
interface Tier { r: number; y: number; rows: number; rise: number; run: number }
const TIERS: Tier[] = [{ r: 77, y: 2.6, rows: 11, rise: 0.72, run: 1.05 }, { r: 92, y: 13.5, rows: 12, rise: 0.95, run: 1.02 }];

/** Disposes everything created for a scene part when it unmounts. */
function useDisposable<T extends { dispose(): void }[]>(make: () => T, deps: unknown[]): T {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const items = useMemo(make, deps);
  useEffect(() => () => items.forEach((i) => i.dispose()), [items]);
  return items;
}

function standProfile() {
  const pts: THREE.Vector2[] = [new THREE.Vector2(R + 6.5, 0), new THREE.Vector2(R + 6.5, 2.2)];
  for (const t of TIERS) {
    pts.push(new THREE.Vector2(t.r - 1.2, t.y - 0.6));
    for (let i = 0; i < t.rows; i++) pts.push(new THREE.Vector2(t.r + i * t.run, t.y + i * t.rise), new THREE.Vector2(t.r + (i + 1) * t.run, t.y + i * t.rise));
    const end = t.r + t.rows * t.run;
    pts.push(new THREE.Vector2(end, t.y + t.rows * t.rise + 1));
  }
  pts.push(new THREE.Vector2(107, 26), new THREE.Vector2(107, 0));
  return pts;
}

function Crowd({ home, away, energy, density }: { home: TeamInfo; away: TeamInfo; energy: React.RefObject<number>; density: number }) {
  const uniforms = useMemo(() => ({ uTime: { value: 0 }, uEnergy: { value: 0.08 } }), []);
  const mesh = useMemo(() => {
    // Shoulders and a head: 32 triangles per spectator. Vertex colour tints only the shirt.
    const body = new THREE.CylinderGeometry(0.15, 0.25, 0.56, 6, 1, true).toNonIndexed();
    const head = new THREE.OctahedronGeometry(0.15, 0).translate(0, 0.42, 0);
    const top = new THREE.CircleGeometry(0.15, 6).rotateX(-Math.PI / 2).translate(0, 0.28, 0).toNonIndexed();
    const geometry = mergeGeometries([body, head, top])!;
    [body, head, top].forEach((g) => g.dispose());
    const material = new THREE.MeshLambertMaterial();
    material.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, uniforms);
      s.vertexShader = `uniform float uTime; uniform float uEnergy;\n${s.vertexShader}`.replace('#include <begin_vertex>', `#include <begin_vertex>
        float seed = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
        float hop = abs(sin(uTime * (3.0 + seed * 4.0) + seed * 6.283));
        transformed.y += hop * uEnergy * (0.25 + seed * 0.5);`);
    };
    const seats: [number, number, number][] = [];
    for (const t of TIERS) for (let row = 0; row < t.rows; row++) {
      const r = t.r + (row + 0.55) * t.run;
      const n = Math.floor(((Math.PI * 2 * r) / 0.62) * density);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + (row % 2) * 0.004;
        // Aisles between blocks, and some empty seats.
        if ((a * 14) % (Math.PI / 2) < 0.1 || Math.random() < 0.07) continue;
        seats.push([Math.sin(a) * r, t.y + row * t.rise + 0.42, Math.cos(a) * r]);
      }
    }
    const m = new THREE.InstancedMesh(geometry, material, seats.length);
    const palette = [home.primary, home.primary, away.primary, away.primary, home.secondary, away.secondary, '#e8ecf2', '#37415a', '#b9643f', '#d9c39a'].map((c) => new THREE.Color(c));
    const matrix = new THREE.Matrix4();
    seats.forEach(([x, y, z], i) => {
      matrix.makeTranslation(x, y, z);
      m.setMatrixAt(i, matrix);
      m.setColorAt(i, palette[Math.floor(Math.random() * palette.length)].clone().multiplyScalar(0.55 + Math.random() * 0.45));
    });
    m.frustumCulled = false;
    return m;
  }, [home, away, density, uniforms]);
  useEffect(() => () => { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); mesh.dispose(); }, [mesh]);
  useFrame((_, dt) => {
    uniforms.uTime.value += Math.min(dt, 0.1);
    uniforms.uEnergy.value += ((energy.current ?? 0) - uniforms.uEnergy.value) * Math.min(1, dt * 4);
  });
  return <primitive object={mesh} />;
}

function Floodlights() {
  const [glow] = useDisposable(() => [glowTexture()], []);
  const towers = [0.78, 2.36, 3.92, 5.5];
  return (
    <>
      {towers.map((a) => (
        <group key={a} position={[Math.sin(a) * 109, 0, Math.cos(a) * 109]} rotation={[0, a + Math.PI, 0]}>
          <mesh position={[0, 24, 0]}><cylinderGeometry args={[0.7, 1.4, 48, 8]} /><meshStandardMaterial color="#5a6880" roughness={0.6} /></mesh>
          <group position={[0, 49, 0]} rotation={[0.42, 0, 0]}>
            <mesh><boxGeometry args={[15, 8.5, 0.8]} /><meshStandardMaterial color="#2a3446" /></mesh>
            {Array.from({ length: 15 }, (_, i) => (
              <mesh key={i} position={[((i % 5) - 2) * 2.8, (Math.floor(i / 5) - 1) * 2.6, 0.5]}><circleGeometry args={[1, 16]} /><meshBasicMaterial color="#f4f8ff" toneMapped={false} /></mesh>
            ))}
            <sprite scale={[42, 30, 1]} position={[0, 0, 3]}><spriteMaterial map={glow} transparent opacity={0.42} depthWrite={false} blending={THREE.AdditiveBlending} /></sprite>
          </group>
        </group>
      ))}
    </>
  );
}

function Ground() {
  const [grass, pitch] = useDisposable(() => [grassTexture(), pitchTexture()], []);
  const crease = (z: number) => {
    const s = Math.sign(z);
    return (
      <group key={z}>
        {/* Bowling crease, popping crease and return creases. */}
        <mesh position={[0, 0.026, s * GROUND.strikerStumpsZ]} rotation-x={-Math.PI / 2}><planeGeometry args={[2.64, 0.05]} /><meshBasicMaterial color="#f7f7f2" /></mesh>
        <mesh position={[0, 0.026, s * GROUND.creaseZ]} rotation-x={-Math.PI / 2}><planeGeometry args={[3.66, 0.05]} /><meshBasicMaterial color="#f7f7f2" /></mesh>
        {[-1.32, 1.32].map((x) => <mesh key={x} position={[x, 0.026, s * 10.1]} rotation-x={-Math.PI / 2}><planeGeometry args={[0.05, 2.44]} /><meshBasicMaterial color="#f7f7f2" /></mesh>)}
      </group>
    );
  };
  return (
    <>
      <mesh rotation-x={-Math.PI / 2} receiveShadow><circleGeometry args={[75, 96]} /><meshStandardMaterial map={grass} roughness={0.95} /></mesh>
      <mesh rotation-x={-Math.PI / 2} position={[0, 0.012, 0]} receiveShadow><planeGeometry args={[3.05, 23.5]} /><meshStandardMaterial map={pitch} roughness={0.95} /></mesh>
      {crease(1)}{crease(-1)}
      <mesh rotation-x={Math.PI / 2} position={[0, 0.12, 0]}><torusGeometry args={[R, 0.16, 6, 180]} /><meshStandardMaterial color="#f4f6f8" roughness={0.6} /></mesh>
    </>
  );
}

export function Stadium({ home, away, energy, density = 1 }: { home: TeamInfo; away: TeamInfo; energy: React.RefObject<number>; density?: number }) {
  const [boards, stand, roof] = useDisposable(() => {
    const b = boardTexture(home, away);
    b.wrapS = THREE.RepeatWrapping;
    b.repeat.set(-2, 1); // Viewed from the inside.
    const roofLine = [[93, 31], [100, 32.6], [108, 32], [108, 31.4], [100, 32], [93, 30.6]].map(([x, y]) => new THREE.Vector2(x, y));
    return [b, new THREE.LatheGeometry(standProfile(), 96), new THREE.LatheGeometry(roofLine, 96)];
  }, [home, away]);
  const lights = useRef<THREE.DirectionalLight>(null);

  return (
    <>
      <color attach="background" args={['#070d1a']} />
      <fog attach="fog" args={['#0a1222', 130, 330]} />
      <hemisphereLight args={['#cfe0ff', '#23422b', 1.05]} />
      <directionalLight
        ref={lights} position={[38, 62, 26]} intensity={2.3} color="#f5f8ff" castShadow
        shadow-mapSize={[2048, 2048]} shadow-camera-left={-34} shadow-camera-right={34} shadow-camera-top={34} shadow-camera-bottom={-34} shadow-camera-near={20} shadow-camera-far={130} shadow-bias={-0.0006}
      />
      <directionalLight position={[-44, 50, -32]} intensity={1} color="#dfe9ff" />
      <Ground />
      <mesh position={[0, 0.75, 0]}><cylinderGeometry args={[R + 4.5, R + 4.5, 1.5, 96, 1, true]} /><meshBasicMaterial map={boards} side={THREE.BackSide} toneMapped={false} /></mesh>
      <mesh geometry={stand}><meshStandardMaterial color="#34415a" roughness={0.9} side={THREE.DoubleSide} /></mesh>
      <mesh geometry={roof}><meshStandardMaterial color="#94a3b8" roughness={0.5} side={THREE.DoubleSide} /></mesh>
      <Crowd home={home} away={away} energy={energy} density={density} />
      {/* Sight screens. */}
      {[-1, 1].map((s) => <mesh key={s} position={[0, 2.3, s * (R + 4.1)]}><boxGeometry args={[9.5, 4.6, 0.3]} /><meshStandardMaterial color="#24334d" roughness={1} /></mesh>)}
      <Floodlights />
    </>
  );
}
