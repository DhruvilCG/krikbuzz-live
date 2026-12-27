/** Reusable keyframed clips for a simple jointed figure. Angles are radians. */
export interface Pose {
  y: number; pitch: number; yaw: number; roll: number; tip: number; headYaw: number; headPitch: number;
  /** Arms: f = forward, o = outward, e = elbow bend. */
  alf: number; alo: number; ale: number; arf: number; aro: number; are: number;
  /** Legs: f = forward, o = outward, k = knee bend. */
  llf: number; llo: number; llk: number; lrf: number; lro: number; lrk: number;
  /** Bat angle relative to the right forearm. */
  bat: number;
}
type Frame = [time: number, pose: Partial<Pose>];

const REST: Pose = {
  y: 0, pitch: 0, yaw: 0, roll: 0, tip: 0, headYaw: 0, headPitch: 0,
  alf: 0.08, alo: 0.12, ale: 0.15, arf: 0.08, aro: 0.12, are: 0.15,
  llf: 0, llo: 0.07, llk: 0, lrf: 0, lro: 0.07, lrk: 0, bat: 0,
};
const KEYS = Object.keys(REST) as (keyof Pose)[];

const READY: Partial<Pose> = { y: -0.16, pitch: 0.55, headPitch: -0.45, alf: 0.75, ale: 0.35, arf: 0.75, are: 0.35, llf: 0.55, llk: 0.95, llo: 0.22, lrf: 0.55, lrk: 0.95, lro: 0.22 };
const STANCE: Partial<Pose> = { y: -0.07, pitch: 0.28, headYaw: 1.25, headPitch: -0.1, alf: 0.55, alo: -0.22, ale: 0.35, arf: 0.5, aro: -0.12, are: 0.3, llf: 0.25, llk: 0.4, llo: 0.16, lrf: 0.25, lrk: 0.4, lro: 0.16, bat: -0.45 };
const LIFT: Partial<Pose> = { ...STANCE, yaw: -0.45, headYaw: 1.5, alf: 0.9, alo: -0.75, ale: 0.9, arf: 0.7, aro: 0.75, are: 1.5, bat: 1.2 };

const CLIPS = {
  idle: [[0, {}], [0.5, { y: -0.008, alf: 0.12, arf: 0.12 }], [1, {}]],
  ready: [[0, READY]],
  stance: [[0, STANCE]],
  /** Bowling action: gather, delivery stride, release at 0.5, follow-through. */
  bowl: [
    [0, { pitch: 0.1, llf: 0.8, llk: 1, alf: 1.4, arf: 0.5, are: 0.9 }],
    [0.25, { y: 0.2, yaw: -0.7, alf: 2.7, ale: 0.1, arf: 1, are: 1.3, llf: 1.2, llk: 1.2, lrf: -0.2, lrk: 0.4 }],
    [0.42, { yaw: -0.5, pitch: -0.12, alf: 1.7, ale: 0, arf: -1.1, are: 0.05, llf: 0.75, lrf: -0.6, lrk: 0.35 }],
    [0.5, { yaw: 0.15, pitch: 0.2, alf: 0.4, arf: -3.05, are: 0, llf: 0.4, lrf: -0.7, lrk: 0.5 }],
    [0.66, { y: -0.1, yaw: 0.7, pitch: 0.85, alf: -0.9, arf: -5.4, are: 0.1, llf: 0.2, llk: 0.3, lrf: -0.3, lrk: 1 }],
    [1, { pitch: 0.35, alf: 0.4, ale: 0.6, arf: -5.9, are: 0.5, llf: 0.35, llk: 0.5, lrf: 0.2, lrk: 0.5 }],
  ],
  // Strokes: contact is at 0.45.
  defend: [
    [0, STANCE], [0.25, LIFT],
    [0.45, { ...STANCE, y: -0.16, pitch: 0.42, alf: 0.85, alo: 0.35, ale: 0.35, arf: 0.85, aro: -0.55, are: 0.35, llo: 0.75, llk: 0.7, lro: 0.3, bat: -0.8 }],
    [1, { ...STANCE, alf: 0.8, arf: 0.8, alo: 0.2, aro: -0.4 }],
  ],
  drive: [
    [0, STANCE], [0.25, LIFT],
    [0.45, { ...STANCE, y: -0.2, yaw: 0.35, pitch: 0.35, alf: 0.6, alo: 0.75, ale: 0.1, arf: 0.6, aro: -0.75, are: 0.1, llo: 0.85, llk: 0.8, lro: 0.4, bat: 0 }],
    [0.68, { y: -0.12, yaw: 0.9, headYaw: 0.7, alf: 1.4, alo: 1.5, ale: 0.6, arf: 1.9, aro: -0.8, are: 0.6, llo: 0.6, llk: 0.5, lro: 0.4, bat: 0.7 }],
    [1, { yaw: 0.8, headYaw: 0.6, alf: 1.9, alo: 0.9, ale: 1.5, arf: 2.1, aro: -0.5, are: 1.3, llo: 0.4, lro: 0.3, bat: 1 }],
  ],
  pull: [
    [0, STANCE], [0.25, { ...LIFT, yaw: -0.8 }],
    [0.45, { yaw: 0.5, headYaw: 0.8, pitch: 0.1, alf: 1.45, alo: 0.4, ale: 0.05, arf: 1.45, aro: -0.4, are: 0.05, llo: 0.35, lro: 0.3, lrk: 0.4, bat: 0.05 }],
    [0.7, { yaw: 1.9, headYaw: 0.1, alf: 1.6, alo: 0.9, ale: 0.6, arf: 1.6, aro: -0.7, are: 0.4, llf: 0.6, llk: 0.9, lro: 0.3, bat: 0.5 }],
    [1, { yaw: 1.7, alf: 1.9, ale: 1.5, arf: 1.8, aro: -0.7, are: 1.2, lro: 0.25, bat: 0.9 }],
  ],
  cut: [
    [0, STANCE], [0.25, { ...LIFT, yaw: -0.7 }],
    [0.45, { ...STANCE, yaw: -0.25, pitch: 0.3, headYaw: 0.9, alf: 1.25, alo: 0.05, ale: 0, arf: 1.25, aro: 0.05, are: 0, lrf: 0.5, lrk: 0.6, bat: 0 }],
    [0.7, { yaw: 0.6, alf: 1.4, alo: 0.9, ale: 0.4, arf: 1.5, aro: -0.6, are: 0.4, lrf: 0.4, lrk: 0.4, bat: 0.4 }],
    [1, { yaw: 0.5, alf: 1.6, alo: 0.7, ale: 1, arf: 1.6, aro: -0.4, are: 0.9 }],
  ],
  sweep: [
    [0, STANCE], [0.25, { ...LIFT, y: -0.25, llo: 0.8, llk: 1, lrk: 1.2 }],
    [0.45, { y: -0.46, pitch: 0.5, yaw: 0.4, headYaw: 0.9, alf: 0.9, alo: 0.6, ale: 0, arf: 0.9, aro: -0.6, are: 0, llo: 1.1, llk: 1.4, lrf: -0.1, lrk: 2, bat: 0 }],
    [0.7, { y: -0.46, pitch: 0.3, yaw: 1.7, alf: 1.4, alo: 0.8, arf: 1.4, aro: -0.7, llo: 1.1, llk: 1.4, lrf: -0.1, lrk: 2, bat: 0.4 }],
    [1, { y: -0.3, pitch: 0.2, yaw: 1.3, alf: 1.6, ale: 1, arf: 1.6, are: 1, llo: 0.8, llk: 1, lrk: 1.4 }],
  ],
  loft: [
    [0, STANCE], [0.25, { ...LIFT, y: -0.12, yaw: -0.85, arf: 1.2, alf: 1.3 }],
    [0.45, { ...STANCE, yaw: 0.4, pitch: 0.12, alf: 0.75, alo: 0.85, ale: 0, arf: 0.75, aro: -0.8, are: 0, llo: 0.7, llk: 0.4, lro: 0.4, bat: 0.1 }],
    [0.62, { yaw: 1.1, pitch: -0.18, headYaw: 0.4, headPitch: -0.35, alf: 2.2, alo: 1, ale: 0.2, arf: 2.4, aro: -0.6, are: 0.2, llo: 0.5, lro: 0.35, bat: 0.5 }],
    [1, { yaw: 1.3, pitch: -0.1, headPitch: -0.4, alf: 2.6, alo: 0.5, ale: 1.3, arf: 2.7, aro: -0.4, are: 1.2, llo: 0.3, lrk: 0.3, bat: 1.1 }],
  ],
  miss: [
    [0, STANCE], [0.25, LIFT],
    [0.45, { ...STANCE, y: -0.12, pitch: 0.4, alf: 0.8, alo: 0.2, arf: 0.8, aro: -0.4, llo: 0.6, llk: 0.5, bat: -0.6 }],
    [0.75, { ...STANCE, headYaw: -0.7, alf: 0.6 }], [1, { ...STANCE, headYaw: -0.9, headPitch: 0.1 }],
  ],
  leave: [
    [0, STANCE], [0.35, { ...STANCE, alf: 1.6, alo: -0.4, arf: 1.7, are: 0.9, ale: 0.9, bat: 1.5, llo: 0.5 }],
    [0.7, { ...STANCE, alf: 2, arf: 2.1, are: 0.9, ale: 0.9, bat: 1.5, headYaw: -0.6 }], [1, STANCE],
  ],
  dejected: [[0, { headPitch: 0.2 }], [1, { pitch: 0.12, headPitch: 0.55, alf: 0.1, arf: 0.05, bat: 0.1 }]],
  crouch: [[0, { y: -0.42, pitch: 0.5, headPitch: -0.4, alf: 1, ale: 0.4, alo: -0.1, arf: 1, are: 0.4, aro: -0.1, llf: 1.35, llk: 2, llo: 0.4, lrf: 1.35, lrk: 2, lro: 0.4 }]],
  take: [
    [0, { y: -0.3, pitch: 0.45, alf: 1, ale: 0.3, arf: 1, are: 0.3, llf: 0.9, llk: 1.4, llo: 0.3, lrf: 0.9, lrk: 1.4, lro: 0.3 }],
    [0.5, { y: -0.08, pitch: 0.2, alf: 1.4, ale: 0.4, alo: -0.2, arf: 1.4, are: 0.4, aro: -0.2, llf: 0.3, llk: 0.5, lrf: 0.3, lrk: 0.5 }],
    [1, { alf: 0.9, ale: 1, arf: 0.9, are: 1 }],
  ],
  stump: [
    [0, { y: -0.2, pitch: 0.4, alf: 1.1, arf: 1.1, llf: 0.6, llk: 1, lrf: 0.6, lrk: 1 }],
    [0.4, { y: -0.15, pitch: 0.6, yaw: 0.5, alf: 1.4, ale: 0, arf: 1.6, are: 0, llf: 0.6, llk: 0.8, lrf: 0.2, lrk: 0.5 }],
    [1, { pitch: -0.05, alf: 2.7, alo: 0.4, arf: 2.7, aro: 0.4 }],
  ],
  catch: [
    [0, { alf: 1, arf: 1 }],
    [0.4, { y: 0.02, pitch: -0.1, headPitch: -0.5, alf: 2.4, alo: -0.15, ale: 0.4, arf: 2.4, aro: -0.15, are: 0.4 }],
    [0.6, { y: -0.1, headPitch: -0.2, alf: 1.8, ale: 1, alo: -0.2, arf: 1.8, are: 1, aro: -0.2, llk: 0.4, llf: 0.2, lrk: 0.4, lrf: 0.2 }],
    [1, { alf: 2.8, alo: 0.35, ale: 0.1, arf: 2.8, aro: 0.35, are: 0.1 }],
  ],
  dive: [
    [0, { pitch: 0.4, llf: 0.8, lrf: -0.7 }],
    [0.45, { y: -0.62, tip: 1.35, alf: 2.8, arf: 2.8, llf: -0.1, lrf: -0.25, headPitch: -0.6 }],
    [0.75, { y: -0.7, tip: 1.45, alf: 2.7, arf: 2.7, headPitch: -0.6, llk: 0.4 }],
    [1, { y: -0.4, tip: 0.5, pitch: 0.4, alf: 1, arf: 1, llf: 0.6, llk: 1.7, lrk: 1.9 }],
  ],
  pickup: [
    [0, { pitch: 0.4 }],
    [0.45, { y: -0.34, pitch: 1.1, headPitch: -0.6, alf: 1.2, arf: 1.3, llf: 0.9, llk: 1.3, lrf: -0.2, lrk: 1 }],
    [1, { pitch: 0.1, arf: 0.6, are: 1.4 }],
  ],
  throw: [
    [0, { yaw: -0.6, arf: -0.8, aro: 1.1, are: 1.6, alf: 1.4 }],
    [0.45, { yaw: 0.5, pitch: 0.35, arf: 1.6, are: 0.1, alf: -0.3, llf: 0.5, llk: 0.3, lrf: -0.5 }],
    [1, { pitch: 0.15, arf: 0.5, alf: 0.2 }],
  ],
  celebrate: [
    [0, { alf: 2.6, alo: 0.5, arf: 2.6, aro: 0.5 }],
    [0.25, { y: 0.32, alf: 2.9, alo: 0.6, arf: 2.9, aro: 0.6, llk: 0.8, lrk: 0.5 }],
    [0.5, { alf: 2.3, alo: 0.7, arf: 3, aro: 0.2, llk: 0.2 }],
    [0.75, { y: 0.26, alf: 2.8, arf: 2.9, lrk: 0.9 }],
    [1, { alf: 2.6, alo: 0.5, arf: 2.6, aro: 0.5 }],
  ],
  appeal: [
    [0, { alf: 1, arf: 1 }],
    [0.3, { y: -0.2, pitch: -0.1, headPitch: -0.2, alf: 2.5, alo: 0.6, arf: 2.5, aro: 0.6, llf: 0.6, llk: 1, lrf: 0.6, lrk: 1 }],
    [1, { y: -0.18, pitch: -0.12, alf: 2.6, alo: 0.5, arf: 2.6, aro: 0.5, llf: 0.6, llk: 1, lrf: 0.6, lrk: 1 }],
  ],
  frustrated: [[0, {}], [0.5, { headPitch: 0.35, alf: 2, alo: 0.9, ale: 2.2, arf: 2, aro: 0.9, are: 2.2 }], [1, { headPitch: 0.35, alf: 2, alo: 0.9, ale: 2.2, arf: 2, aro: 0.9, are: 2.2 }]],
  // Umpire signals.
  sigOut: [[0, {}], [0.4, { arf: 2.95, aro: 0.02, are: 0 }], [1, { arf: 3, aro: 0.02, are: 0 }]],
  sigSix: [[0, {}], [0.4, { alf: 3.05, arf: 3.05, alo: 0.08, aro: 0.08, ale: 0, are: 0 }], [1, { alf: 3.05, arf: 3.05, alo: 0.08, aro: 0.08, ale: 0, are: 0 }]],
  sigFour: [
    [0, {}], [0.2, { arf: 1.4, aro: 1, are: 0 }], [0.4, { arf: 1.4, aro: -0.6, are: 0.2 }],
    [0.6, { arf: 1.4, aro: 1, are: 0 }], [0.8, { arf: 1.4, aro: -0.6, are: 0.2 }], [1, { arf: 1.4, aro: 1, are: 0 }],
  ],
  sigWide: [[0, {}], [0.35, { alo: 1.57, aro: 1.57, alf: 0, arf: 0, ale: 0, are: 0 }], [1, { alo: 1.57, aro: 1.57, alf: 0, arf: 0, ale: 0, are: 0 }]],
  sigNoBall: [[0, {}], [0.35, { aro: 1.57, arf: 0, are: 0 }], [1, { aro: 1.57, arf: 0, are: 0 }]],
  sigBye: [[0, {}], [0.35, { arf: 3, aro: 0.1, are: 0 }], [1, { arf: 3, aro: 0.1, are: 0 }]],
  sigLegBye: [[0, {}], [0.4, { pitch: 0.35, llf: 1.2, llk: 1.3, alf: 1.1, ale: 0.3 }], [1, { pitch: 0.35, llf: 1.2, llk: 1.3, alf: 1.2, ale: 0.3 }]],
} satisfies Record<string, Frame[]>;

export type ClipName = keyof typeof CLIPS | 'run' | 'walk';

const mix = (a: number, b: number, k: number) => a + (b - a) * k;
export const smooth = (k: number) => k * k * (3 - 2 * k);
export const clamp01 = (k: number) => Math.min(1, Math.max(0, k));

/** Running is procedural so that stride rate can follow ground speed. `u` counts strides. */
function runPose(u: number, out: Pose, effort = 1): Pose {
  const s = Math.sin(u * Math.PI * 2);
  Object.assign(out, REST);
  out.y = Math.abs(Math.cos(u * Math.PI * 2)) * 0.07 - 0.03;
  out.pitch = 0.24;
  out.yaw = s * 0.14;
  out.llf = s * 0.85 + 0.15; out.llk = Math.max(0, -s) * 1.5 + 0.2;
  out.lrf = -s * 0.85 + 0.15; out.lrk = Math.max(0, s) * 1.5 + 0.2;
  out.alf = -s * 0.8; out.arf = s * 0.8;
  out.ale = out.are = 1.35;
  if (effort < 1) for (const key of KEYS) out[key] = mix(REST[key], out[key], effort);
  return out;
}

/** Samples a clip at u (0..1; strides for "run") into `out`. */
export function samplePose(clip: ClipName, u: number, out: Pose): Pose {
  if (clip === 'run') return runPose(u, out);
  if (clip === 'walk') return runPose(u, out, 0.48);
  const frames = CLIPS[clip] as Frame[];
  const t = clamp01(u);
  let i = 0;
  while (i < frames.length - 1 && frames[i + 1][0] <= t) i++;
  const [ta, a] = frames[i];
  const [tb, b] = frames[Math.min(i + 1, frames.length - 1)];
  const k = tb > ta ? smooth((t - ta) / (tb - ta)) : 0;
  for (const key of KEYS) out[key] = mix(a[key] ?? REST[key], b[key] ?? REST[key], k);
  return out;
}
export const newPose = (): Pose => ({ ...REST });
/** Eases the displayed pose towards the target so clip changes never pop. */
export function blendPose(current: Pose, target: Pose, k: number) {
  // A bowling arm finishes a full turn; take the short way back.
  while (current.arf - target.arf > Math.PI) current.arf -= Math.PI * 2;
  while (target.arf - current.arf > Math.PI) current.arf += Math.PI * 2;
  for (const key of KEYS) current[key] = mix(current[key], target[key], k);
}
