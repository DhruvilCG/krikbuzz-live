/**
 * Turns a delivery the server has already decided into a timed plan: where the ball is, what
 * each player does, and which cameras cover it. Pure functions of (delivery, time).
 *
 * Camera work before contact depends only on the ball number, never on the result, so the
 * broadcast does not give the outcome away.
 */
import { FIELD_SETUPS, GROUND, polarToGround, type BallEvent } from '@krikbuzz/shared';
import { clamp01, smooth, type ClipName } from './poses';

export type Vec3 = [number, number, number];
export type Shot = 'WIDE' | 'BOWLER' | 'BATTER' | 'BALL' | 'BOUNDARY' | 'WICKET' | 'CELEBRATION' | 'TACTICAL' | 'ORBIT' | 'TOSS';
export interface Cue { at: number; shot: Shot }
type End = 'striker' | 'bowler';
interface Segment { t0: number; t1: number; from: Vec3; to: Vec3; kind: 'arc' | 'roll'; apex: number }
export interface Actor { x: number; z: number; heading: number; clip: ClipName; u: number }

export interface Plan {
  ball: BallEvent;
  /** All times are milliseconds from the start of the sequence. */
  duration: number; release: number; contact: number; reveal: number;
  mirror: 1 | -1;
  segments: Segment[];
  /** When and at which end the stumps break. */
  stumps: { at: number; end: End } | null;
  fielder: { index: number; from: Vec3; to: Vec3; arrive: number; clip: ClipName } | null;
  legs: number; runEnd: number;
  dismissedStriker: boolean;
  cues: Cue[];
  shotAngle: number;
  keeperZ: number;
  /** Ball safely in someone's hands from this moment (it is no longer drawn). */
  held: { at: number; byKeeper: boolean; x: number } | null;
}

const { strikerStumpsZ: SZ, bowlerStumpsZ: BZ, boundary: R } = GROUND;
export const STRIKER_SPOT = { x: -0.42, z: 8.95 };
export const RUN_X = 1.35;
const RUNUP_FROM = -25;

/** Keeper stands up to the stumps for spin, back for pace. */
export const keeperDistance = (speedKph: number) => (speedKph < 105 ? 1.5 : 10.5);

export function buildPlan(ball: BallEvent, opts: { durationMs: number; pace: number }): Plan {
  const { trajectory: t, animation } = ball;
  const { pace } = opts;
  const mirror = ball.striker.hand === 'LEFT' ? -1 : 1;
  const flight = Math.min(720, Math.max(430, (17.5 / (t.speedKph / 3.6)) * 1000)) * pace;
  const duration = Math.max(900, opts.durationMs);
  let release = 1150 * pace;
  let contact = release + flight;
  // Very short intervals squeeze the run-up instead of cutting off the result.
  const room = duration * 0.6;
  if (contact > room) { release *= room / contact; contact = room; }
  const post = duration - contact;
  const at = (k: number) => contact + post * k;

  const segments: Segment[] = [];
  const add = (t0: number, t1: number, from: Vec3, to: Vec3, kind: Segment['kind'], apex = 0) => { segments.push({ t0, t1, from, to, kind, apex }); };
  const lineX = t.line * mirror;
  const keeperZ = SZ + keeperDistance(t.speedKph);
  const start: Vec3 = [-0.45, 2.15, BZ + 1.3];
  const bat: Vec3 = [lineX, t.arriveHeight, SZ - 1.35];

  if (t.length > 0) {
    const pitch: Vec3 = [lineX * 0.85, 0.04, SZ - t.length];
    const share = (pitch[2] - start[2]) / (bat[2] - start[2]);
    const bounceAt = release + (contact - release) * Math.min(0.94, share);
    add(release, bounceAt, start, pitch, 'arc', 0.12);
    add(bounceAt, contact, pitch, bat, 'arc', 0.1);
  } else {
    add(release, contact, start, bat, 'arc', 0.35);
  }

  let reveal = at(0.55);
  let stumps: Plan['stumps'] = null;
  let fielder: Plan['fielder'] = null;
  let held: Plan['held'] = null;
  const keeperTakes = (t1: number, to: Vec3, apex: number) => { add(contact, t1, bat, to, 'arc', apex); held = { at: t1, byKeeper: true, x: to[0] }; };
  const ground = polarToGround(t.angle, t.distance, ball.striker.hand);
  const land: Vec3 = [ground.x, 0.04, ground.z];
  const overRope = Math.hypot(land[0], land[2]) > R;
  const home = (i: number): Vec3 => {
    const f = FIELD_SETUPS[t.fieldSetup][i];
    const p = polarToGround(f.angle, f.distance, ball.striker.hand);
    return [p.x, 0, p.z];
  };
  const insideRope = (p: Vec3): Vec3 => {
    const d = Math.hypot(p[0], p[2]);
    const k = d > R - 1.5 ? (R - 1.5) / d : 1;
    return [p[0] * k, 0, p[2] * k];
  };
  const send = (index: number, to: Vec3, arrive: number, clip: ClipName) => {
    if (index >= 0) fielder = { index, from: home(index), to: insideRope(to), arrive, clip };
  };
  const throwBack = (from: Vec3, t0: number, t1: number, end: End, hitStumps = false) => {
    const z = end === 'striker' ? SZ : BZ;
    const target: Vec3 = hitStumps ? [0, 0.4, z] : [0, 1, z + Math.sign(z) * 0.9];
    add(t0, t1, [from[0], 1.4, from[2]], target, 'arc', Math.min(6, Math.hypot(from[0], from[2]) * 0.09));
  };

  const middled = ball.batterRuns > 0 || (animation === 'DOT' && ball.shotType !== 'MISS' && ball.shotType !== 'LEAVE');
  const extrasRun = ball.extraType === 'BYE' || ball.extraType === 'LEG_BYE';

  if (ball.wicketType === 'BOWLED') {
    const hit = contact + 45 * pace;
    add(contact, hit, bat, [lineX * 0.5, Math.min(0.55, t.arriveHeight), SZ], 'arc');
    add(hit, at(0.45), [lineX * 0.5, 0.5, SZ], [lineX + 1.2, 0.04, SZ + 5], 'arc', 0.5);
    stumps = { at: hit, end: 'striker' };
    reveal = at(0.3);
  } else if (ball.wicketType === 'LBW') {
    add(contact, at(0.14), bat, [lineX + 0.35 * mirror, 0.04, SZ - 2.1], 'arc', 0.25);
  } else if (ball.wicketType === 'CAUGHT' && t.fielderIndex < 0) {
    keeperTakes(contact + 260 * pace, [0.55 * mirror, 1.35, keeperZ - 0.4], 0.2);
    reveal = at(0.35);
  } else if (ball.wicketType === 'CAUGHT') {
    const caught = at(0.5);
    const p = insideRope(land);
    add(contact, caught, bat, [p[0], 1.95, p[2]], 'arc', t.apex);
    send(t.fielderIndex, p, caught, 'catch');
    held = { at: caught + 60, byKeeper: false, x: p[0] };
    reveal = at(0.56);
  } else if (ball.wicketType === 'STUMPED') {
    const taken = contact + 130 * pace;
    const broken = taken + 170 * pace;
    add(contact, taken, bat, [0.3 * mirror, 0.9, keeperZ - 0.5], 'arc');
    add(taken, broken, [0.3 * mirror, 0.9, keeperZ - 0.5], [0.05, 0.65, SZ + 0.12], 'arc');
    stumps = { at: broken, end: 'striker' };
    reveal = at(0.4);
  } else if (ball.wicketType === 'RUN_OUT') {
    const got = at(0.34);
    const broken = at(0.62);
    const p = insideRope(land);
    add(contact, got, bat, land, 'roll', t.apex);
    send(t.fielderIndex, p, got, 'pickup');
    // The stumps break at the end the dismissed batter was running towards.
    const strikerOut = ball.dismissed?.id === ball.striker.id;
    const end: End = strikerOut === (ball.runsRun % 2 === 0) ? 'bowler' : 'striker';
    throwBack(p, got + (broken - got) * 0.3, broken, end, true);
    stumps = { at: broken, end };
    reveal = at(0.68);
  } else if (!middled && !extrasRun) {
    keeperTakes(contact + 260 * pace, [lineX * 1.2, 1.1, keeperZ - 0.4], 0.1);
    reveal = at(0.4);
  } else if (overRope && ball.batterRuns === 6) {
    add(contact, at(0.66), bat, [land[0], 7, land[2]], 'arc', t.apex);
    send(t.fielderIndex, land, at(0.55), 'frustrated');
    reveal = at(0.6);
  } else if (overRope) {
    const crossed = at(0.55);
    add(contact, crossed, bat, land, t.apex > 2 ? 'arc' : 'roll', t.apex);
    add(crossed, at(0.75), land, [land[0] * 1.03, 0.04, land[2] * 1.03], 'roll', 0.1);
    send(t.fielderIndex, land, crossed, 'dive');
  } else if (t.fielderIndex >= 0) {
    const got = at(0.4);
    const p = insideRope(land);
    const from = home(t.fielderIndex);
    add(contact, got, bat, land, 'roll', t.apex);
    send(t.fielderIndex, p, got, Math.hypot(p[0] - from[0], p[2] - from[2]) > 9 ? 'dive' : 'pickup');
    if (ball.runsRun > 0) throwBack(p, got + post * 0.12, at(0.8), ball.runsRun % 2 ? 'bowler' : 'striker');
    reveal = at(0.62);
  } else {
    add(contact, at(0.35), bat, land, 'roll', 0.25);
    reveal = at(0.4);
  }

  const plan: Plan = {
    ball, duration, release, contact, reveal, mirror, segments, stumps, fielder, held,
    legs: ball.runsRun + (ball.wicketType === 'RUN_OUT' ? 1 : 0),
    runEnd: ball.wicketType === 'RUN_OUT' ? at(0.66) : at(0.8),
    dismissedStriker: ball.dismissed?.id === ball.striker.id, cues: [], shotAngle: t.angle * mirror, keeperZ,
  };
  plan.cues = directorCues(plan, overRope && (middled || extrasRun));
  return plan;
}

/** Television coverage: pre-contact shots rotate by ball number, later ones follow the result. */
function directorCues(p: Plan, boundary: boolean): Cue[] {
  const { ball, release, contact, duration, reveal } = p;
  const later = (k: number) => contact + (duration - contact) * k;
  const cues: Cue[] = [];
  if (ball.ball === 1 || ball.seq % 3 === 1) cues.push({ at: 0, shot: 'WIDE' }, { at: release * 0.45, shot: 'BOWLER' });
  else cues.push({ at: 0, shot: 'BOWLER' });
  if (ball.seq % 3 === 2) cues.push({ at: release * 0.65, shot: 'BATTER' });

  const after = contact + 130;
  if (ball.wicketType === 'BOWLED' || ball.wicketType === 'STUMPED') cues.push({ at: after, shot: 'WICKET' }, { at: later(0.5), shot: 'CELEBRATION' });
  else if (ball.wicketType === 'LBW') cues.push({ at: after, shot: 'BATTER' }, { at: reveal, shot: 'CELEBRATION' });
  else if (ball.wicketType === 'RUN_OUT') cues.push({ at: after, shot: 'BALL' }, { at: p.stumps!.at - 500, shot: 'WICKET' });
  else if (ball.wicketType === 'CAUGHT') cues.push({ at: after, shot: 'BALL' }, { at: reveal + 450, shot: 'CELEBRATION' });
  else if (boundary) cues.push({ at: after, shot: 'BALL' }, { at: later(0.42), shot: 'BOUNDARY' });
  else if (p.fielder) cues.push({ at: after, shot: 'BALL' });
  return fitCues(cues, duration);
}

/** Drops shots that would be on screen too briefly to follow. */
export function fitCues(cues: Cue[], duration: number, minimum = 750): Cue[] {
  const kept: Cue[] = [];
  cues.forEach((c, i) => {
    const next = cues[i + 1]?.at ?? duration;
    if (next - c.at >= minimum || i === cues.length - 1) kept.push(kept.length ? c : { ...c, at: 0 });
  });
  return kept;
}
export function cueAt(cues: Cue[], ms: number): Shot {
  let shot = cues[0].shot;
  for (const c of cues) if (c.at <= ms) shot = c.shot;
  return shot;
}

/** Ball position, or null while it is still in the bowler's hand. */
export function ballAt(p: Plan, ms: number): Vec3 | null {
  if (ms < p.release) return null;
  let s = p.segments[0];
  for (const c of p.segments) if (c.t0 <= ms) s = c;
  const k = clamp01((ms - s.t0) / Math.max(1, s.t1 - s.t0));
  // Rolling balls lose pace; balls in the air travel evenly.
  const e = s.kind === 'roll' ? 1 - (1 - k) ** 1.7 : k;
  const lift = s.kind === 'roll' ? Math.abs(Math.sin(k * Math.PI * 4)) * s.apex * (1 - k) ** 2 : 4 * s.apex * k * (1 - k);
  return [s.from[0] + (s.to[0] - s.from[0]) * e, s.from[1] + (s.to[1] - s.from[1]) * e + lift, s.from[2] + (s.to[2] - s.from[2]) * e];
}

const facing = (x: number, z: number, tx: number, tz: number) => Math.atan2(tx - x, tz - z);
const loop = (ms: number, period: number) => (ms / period) % 1;
const wonWicket = (p: Plan, ms: number) => p.ball.isWicket && ms > p.reveal;

export function bowlerAt(p: Plan | null, ms: number): Actor {
  if (!p) return { x: -1.1, z: RUNUP_FROM, heading: 0, clip: 'idle', u: loop(ms, 2600) };
  const gather = p.release * 0.72;
  const strideZ = BZ - 1.4;
  if (ms < gather) {
    const k = clamp01(ms / gather);
    const z = RUNUP_FROM + (strideZ - RUNUP_FROM) * (k * 0.75 + k * k * 0.25);
    return { x: -0.9, z, heading: 0, clip: 'run', u: (z - RUNUP_FROM) / 3.1 };
  }
  const actionEnd = 2 * p.release - gather;
  const k = clamp01((ms - gather) / (actionEnd - gather));
  const x = -0.8;
  const z = strideZ + 3.2 * smooth(k);
  if (k < 1) return { x, z, heading: 0, clip: 'bowl', u: k };
  if (p.ball.wicketType === 'LBW' && ms > p.contact && ms < p.reveal) return { x, z, heading: Math.PI, clip: 'appeal', u: (ms - p.contact) / 500 };
  if (wonWicket(p, ms)) return { x, z, heading: Math.PI * 0.8, clip: 'celebrate', u: loop(ms, 900) };
  const b = ballAt(p, ms)!;
  const heading = facing(x, z, b[0], b[2]);
  if (p.ball.batterRuns >= 4 && ms > p.reveal) return { x, z, heading, clip: 'frustrated', u: (ms - p.reveal) / 600 };
  return { x, z, heading, clip: 'ready', u: 0 };
}

const STROKE: Record<BallEvent['shotType'], ClipName> = {
  LEAVE: 'leave', DEFENSIVE: 'defend', DRIVE: 'drive', PULL: 'pull', CUT: 'cut', FLICK: 'pull', SWEEP: 'sweep', LOFTED: 'loft', SLOG: 'loft', MISS: 'miss',
};

/** A batter running between the wickets, or null before setting off. */
function running(p: Plan, ms: number, startZ: number, x: number): Actor | null {
  if (!p.legs) return null;
  const t0 = p.contact + 260;
  const k = clamp01((ms - t0) / Math.max(1, p.runEnd - t0));
  if (k <= 0) return null;
  const travelled = k * p.legs;
  const leg = Math.min(p.legs - 1, Math.floor(travelled));
  const from = leg % 2 ? -startZ : startZ;
  const heading = from > 0 ? Math.PI : 0;
  if (k >= 1) return { x, z: -from, heading, clip: 'idle', u: loop(ms, 2600) };
  return { x, z: from - 2 * from * (travelled - leg), heading, clip: 'run', u: (travelled * 17.7) / 2.9 };
}

export function strikerAt(p: Plan | null, ms: number, mirror: number): Actor {
  const base = { x: STRIKER_SPOT.x * mirror, z: STRIKER_SPOT.z, heading: (Math.PI / 2) * mirror };
  if (!p) return { ...base, clip: 'stance', u: 0 };
  const strokeMs = 780 * Math.max(0.6, p.contact / 1700);
  const strokeStart = p.contact - strokeMs * 0.45;
  if (ms < strokeStart) return { ...base, clip: 'stance', u: 0 };
  // A stumped batter comes down the pitch and is stranded.
  const advance = p.ball.wicketType === 'STUMPED' ? 1.7 * smooth(clamp01((ms - strokeStart) / (p.contact - strokeStart))) : 0;
  const z = base.z - advance;
  const out = p.ball.isWicket && p.dismissedStriker && ms > p.reveal;
  const run = running(p, ms, STRIKER_SPOT.z, RUN_X * mirror);
  if (run) return out ? { ...run, clip: 'dejected', u: (ms - p.reveal) / 500 } : run;
  if (out) return { ...base, z, clip: 'dejected', u: (ms - p.reveal) / 600 };
  return { ...base, z, clip: STROKE[p.ball.shotType], u: (ms - strokeStart) / strokeMs };
}

export function nonStrikerAt(p: Plan | null, ms: number, mirror: number): Actor {
  const x = -RUN_X * mirror;
  const idle: Actor = { x: x * 1.2, z: -STRIKER_SPOT.z, heading: 0, clip: 'idle', u: loop(ms, 3100) };
  if (!p) return idle;
  const run = running(p, ms, -STRIKER_SPOT.z, x);
  if (run) return p.ball.wicketType === 'RUN_OUT' && !p.dismissedStriker && ms > p.reveal ? { ...run, clip: 'dejected', u: (ms - p.reveal) / 500 } : run;
  // Backing up as the bowler releases.
  return { ...idle, z: idle.z + 1.4 * smooth(clamp01((ms - p.release) / 500)) };
}

export function keeperAt(p: Plan | null, ms: number, lastSpeed: number): Actor {
  const z = p ? p.keeperZ : SZ + keeperDistance(lastSpeed);
  const x = 0.3 * (p?.mirror ?? 1);
  const base = { x, z, heading: Math.PI };
  if (!p || ms < p.contact - 150) return { ...base, clip: 'crouch', u: 0 };
  if (p.ball.wicketType === 'STUMPED') return { ...base, z: SZ + 0.8, clip: 'stump', u: (ms - p.contact) / 520 };
  if (p.held?.byKeeper) {
    // Moves across so that the ball finishes in the gloves.
    const across = x + (p.held.x - x) * smooth(clamp01((ms - p.contact + 150) / Math.max(1, p.held.at - p.contact + 150)));
    if (wonWicket(p, ms)) return { ...base, x: across, clip: 'celebrate', u: loop(ms + 200, 900) };
    return { ...base, x: across, clip: 'take', u: (ms - p.contact) / 520 };
  }
  if (wonWicket(p, ms)) return { ...base, clip: 'celebrate', u: loop(ms + 200, 900) };
  if (p.legs && ms > p.contact + 300) {
    // Up to the stumps for the return throw.
    const k = clamp01((ms - p.contact - 300) / 900);
    const far = z - (SZ + 1.1);
    return { x, z: z - far * smooth(k), heading: Math.PI, clip: k < 1 && far > 2 ? 'run' : 'ready', u: k * 3 };
  }
  return { ...base, clip: 'ready', u: 0 };
}

export function fielderAt(p: Plan | null, ms: number, i: number, home: { x: number; z: number }): Actor {
  const toPitch = facing(home.x, home.z, 0, 4);
  if (!p) return { ...home, heading: toPitch, clip: 'idle', u: loop(ms + i * 370, 2900) };
  const f = p.fielder;
  const t0 = p.contact + 80;
  // Walks in with the bowler, then sets.
  const walk = (1.6 * smooth(clamp01(ms / p.release))) / (Math.hypot(home.x, home.z - 4) || 1);
  const set = { x: home.x - home.x * walk, z: home.z - (home.z - 4) * walk };

  if (f?.index === i && ms > t0) {
    const k = clamp01((ms - t0) / Math.max(1, f.arrive - t0));
    const x = set.x + (f.to[0] - set.x) * k;
    const z = set.z + (f.to[2] - set.z) * k;
    const dist = Math.hypot(f.to[0] - set.x, f.to[2] - set.z);
    const heading = dist > 1 ? facing(set.x, set.z, f.to[0], f.to[2]) : toPitch;
    const lead = 220;
    if (ms < f.arrive - lead && dist > 1) return { x, z, heading, clip: 'run', u: (dist * k) / 2.9 };
    const u = (ms - f.arrive + lead) / 650;
    const inward = facing(x, z, 0, 0);
    if (f.clip === 'catch' && u >= 1) return { x, z, heading: inward, clip: 'celebrate', u: loop(ms, 900) };
    if (f.clip === 'pickup' && u >= 0.8) return { x, z, heading: inward, clip: 'throw', u: (u - 0.8) / 0.7 };
    return { x, z, heading: f.clip === 'catch' || f.clip === 'frustrated' ? inward : heading, clip: f.clip, u };
  }
  if (wonWicket(p, ms)) {
    // Fielders inside the circle converge on the bowler to celebrate.
    const near = Math.hypot(home.x, home.z) < 40;
    const k = near ? clamp01((ms - p.reveal - i * 60) / 2600) : 0;
    const tx = Math.sin(i * 0.7) * 2.4;
    const tz = -6 + Math.cos(i * 0.7) * 2.4;
    const reach = smooth(k) * 0.8;
    const x = set.x + (tx - set.x) * reach;
    const z = set.z + (tz - set.z) * reach;
    if (k > 0 && k < 1) return { x, z, heading: facing(set.x, set.z, tx, tz), clip: 'run', u: ms / 420 };
    return { x, z, heading: facing(x, z, 0, -6), clip: 'celebrate', u: loop(ms + i * 130, 900) };
  }
  const b = ms > p.contact ? ballAt(p, ms) : null;
  return { ...set, heading: b ? facing(set.x, set.z, b[0], b[2]) : toPitch, clip: 'ready', u: 0 };
}

const SIGNAL: Partial<Record<BallEvent['animation'], ClipName>> = {
  FOUR: 'sigFour', SIX: 'sigSix', WIDE: 'sigWide', NO_BALL: 'sigNoBall', BYE: 'sigBye', LEG_BYE: 'sigLegBye',
  BOWLED: 'sigOut', CAUGHT: 'sigOut', LBW: 'sigOut', RUN_OUT: 'sigOut', STUMPED: 'sigOut',
};
export function umpireAt(p: Plan | null, ms: number): Actor {
  const idle: Actor = { x: 1.05, z: BZ - 2.2, heading: 0, clip: 'idle', u: loop(ms, 3400) };
  const signal = p && SIGNAL[p.ball.animation];
  if (!signal) return idle;
  const from = p.ball.animation === 'NO_BALL' ? p.release + 100 : p.reveal - 120;
  return ms > from ? { ...idle, clip: signal, u: (ms - from) / 700 } : idle;
}

/** Crowd energy, 0..1. */
export function excitementAt(p: Plan | null, ms: number): number {
  if (!p || ms < p.reveal) return 0.08;
  const peak = p.ball.isWicket || p.ball.batterRuns === 6 ? 1 : p.ball.batterRuns === 4 ? 0.8 : 0.12;
  return peak * Math.min(1, (ms - p.reveal) / 250);
}
