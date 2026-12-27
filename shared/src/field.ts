import type { FieldSetup, Hand } from './types';

export interface FieldPosition { name: string; angle: number; distance: number }

/**
 * Nine fielders besides bowler and keeper. Angles use the Trajectory convention for a
 * right-hander (0 = straight, + = off side); mirror for left-handers.
 */
export const FIELD_SETUPS: Record<FieldSetup, FieldPosition[]> = {
  ATTACKING: [
    { name: 'First slip', angle: 170, distance: 13 },
    { name: 'Gully', angle: 128, distance: 15 },
    { name: 'Point', angle: 90, distance: 27 },
    { name: 'Cover', angle: 55, distance: 27 },
    { name: 'Mid-off', angle: 20, distance: 30 },
    { name: 'Mid-on', angle: -20, distance: 30 },
    { name: 'Mid-wicket', angle: -58, distance: 27 },
    { name: 'Deep square leg', angle: -98, distance: 60 },
    { name: 'Deep third', angle: 148, distance: 54 },
  ],
  BALANCED: [
    { name: 'Backward point', angle: 102, distance: 27 },
    { name: 'Cover', angle: 58, distance: 28 },
    { name: 'Mid-off', angle: 18, distance: 31 },
    { name: 'Mid-on', angle: -20, distance: 31 },
    { name: 'Square leg', angle: -88, distance: 27 },
    { name: 'Deep mid-wicket', angle: -52, distance: 62 },
    { name: 'Deep cover', angle: 74, distance: 62 },
    { name: 'Fine leg', angle: -145, distance: 54 },
    { name: 'Deep third', angle: 145, distance: 54 },
  ],
  DEFENSIVE: [
    { name: 'Long-off', angle: 16, distance: 71 },
    { name: 'Long-on', angle: -16, distance: 71 },
    { name: 'Deep mid-wicket', angle: -54, distance: 64 },
    { name: 'Deep square leg', angle: -94, distance: 60 },
    { name: 'Deep cover', angle: 66, distance: 63 },
    { name: 'Point', angle: 92, distance: 28 },
    { name: 'Extra cover', angle: 40, distance: 30 },
    { name: 'Mid-wicket', angle: -40, distance: 28 },
    { name: 'Fine leg', angle: -140, distance: 54 },
  ],
};

/** Ground geometry in metres. The pitch runs along Z; the striker is at +Z facing -Z. */
export const GROUND = { boundary: 68, strikerStumpsZ: 10.06, bowlerStumpsZ: -10.06, creaseZ: 8.84 } as const;

export function polarToGround(angleDeg: number, distance: number, hand: Hand = 'RIGHT'): { x: number; z: number } {
  const a = (angleDeg * Math.PI) / 180;
  const mirror = hand === 'LEFT' ? -1 : 1;
  return { x: Math.sin(a) * distance * mirror, z: GROUND.creaseZ - Math.cos(a) * distance };
}

/** Distance from the striker to the rope in a given direction. */
export function boundaryDistance(angleDeg: number): number {
  const dz = -Math.cos((angleDeg * Math.PI) / 180);
  const b = GROUND.creaseZ * dz;
  return -b + Math.sqrt(b * b - (GROUND.creaseZ ** 2 - GROUND.boundary ** 2));
}

const angularGap = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

export function nearestFielder(setup: FieldSetup, angle: number, distance: number): number {
  const target = polarToGround(angle, distance);
  let best = 0;
  let bestD = Infinity;
  FIELD_SETUPS[setup].forEach((f, i) => {
    const p = polarToGround(f.angle, f.distance);
    const d = Math.hypot(p.x - target.x, p.z - target.z);
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

export function zoneName(angle: number): string {
  const zones: [number, string][] = [
    [0, 'straight'], [22, 'mid-off'], [45, 'extra cover'], [68, 'cover'], [92, 'point'], [125, 'backward point'], [155, 'third'],
    [-22, 'mid-on'], [-55, 'mid-wicket'], [-92, 'square leg'], [-125, 'backward square leg'], [-155, 'fine leg'], [180, 'behind the keeper'],
  ];
  return zones.reduce((best, z) => (angularGap(angle, z[0]) < angularGap(angle, best[0]) ? z : best))[1];
}
