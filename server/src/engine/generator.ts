/**
 * Decides deliveries. The outcome is drawn first; the shot, trajectory and animation are then
 * chosen to be consistent with it, so nothing downstream can contradict the score.
 */
import {
  FIELD_SETUPS, boundaryDistance, nearestFielder, round2, zoneName,
  type AnimationId, type DeliveryType, type FieldSetup, type ShotType, type Trajectory, type WicketType,
} from '@krikbuzz/shared';
import {
  BASE_WEIGHTS, DISMISSAL_WEIGHTS, PHASE_FACTORS, PRESET_FACTORS, type OutcomeKey, type Preset, type Weights,
} from '../config/probabilities';
import { between, pick, weighted, type Rng } from './rng';
import { bowlingTeam, maxOversPerBowler, type EngineState, type MatchSetup, type Outcome, type SimPlayer } from './scoring';

export interface PlannedDelivery { outcome: Outcome; deliveryType: DeliveryType; shotType: ShotType; trajectory: Trajectory; animation: AnimationId }

type Phase = keyof typeof PHASE_FACTORS;

export function phaseOf(legalBalls: number, oversLimit: number): Phase {
  const progress = legalBalls / (oversLimit * 6);
  return progress < 0.3 ? 'POWERPLAY' : progress < 0.75 ? 'MIDDLE' : 'DEATH';
}

export function weightsFor(state: EngineState, setup: MatchSetup, preset: Preset, batting: number, bowling: number): Weights {
  const w = { ...BASE_WEIGHTS };
  const scale = (f: Partial<Weights>) => { for (const k of Object.keys(f) as OutcomeKey[]) w[k] *= f[k]!; };
  scale(PRESET_FACTORS[preset]);
  scale(PHASE_FACTORS[phaseOf(state.legalBalls, setup.oversLimit)]);
  const edge = (batting - bowling) / 100; // -1..1
  scale({ FOUR: 1 + edge * 0.6, SIX: 1 + edge * 0.7, WICKET: 1 - edge * 0.7, DOT: 1 - edge * 0.35 });
  if (state.target !== null) {
    // Chasing sides take more risk as the asking rate climbs.
    const ballsLeft = setup.oversLimit * 6 - state.legalBalls;
    const asking = ((state.target - state.runs) * 6) / Math.max(1, ballsLeft);
    const push = Math.min(1, Math.max(0, (asking - 8) / 8));
    scale({ FOUR: 1 + push * 0.4, SIX: 1 + push * 0.8, WICKET: 1 + push * 0.6, DOT: 1 - push * 0.25 });
  }
  return w;
}

/** Picks the bowler for the next over: never consecutive, never past the quota. */
export function chooseBowler(setup: MatchSetup, state: EngineState, rng: Rng): string {
  const quota = maxOversPerBowler(setup.oversLimit);
  const side = bowlingTeam(setup, state.innings).players;
  const eligible = side.filter((p) => p.role === 'BOWLER' || p.role === 'ALL_ROUNDER')
    .map((p) => ({ p, left: quota - Math.ceil((state.bowlers[p.id]?.balls ?? 0) / 6) }))
    .filter((x) => x.left > 0 && x.p.id !== state.previousBowlerId);
  if (!eligible.length) throw new Error('No eligible bowler');
  // Bowlers with the most overs left go first, which guarantees the quota always works out.
  const most = Math.max(...eligible.map((x) => x.left));
  const pool = eligible.filter((x) => x.left === most);
  return weighted(rng, Object.fromEntries(pool.map((x) => [x.p.id, x.p.bowlingSkill])));
}

export function chooseField(state: EngineState, setup: MatchSetup): FieldSetup {
  const phase = phaseOf(state.legalBalls, setup.oversLimit);
  if (phase === 'DEATH') return 'DEFENSIVE';
  const newBatter = (state.batters[state.strikerId]?.balls ?? 0) < 4 && state.wickets > 0;
  return phase === 'POWERPLAY' || newBatter ? 'ATTACKING' : 'BALANCED';
}

const DELIVERY: Record<DeliveryType, { length: [number, number]; height: [number, number] }> = {
  GOOD_LENGTH: { length: [6, 8], height: [0.65, 0.85] },
  FULL: { length: [3, 5], height: [0.4, 0.6] },
  YORKER: { length: [1.3, 2], height: [0.08, 0.2] },
  FULL_TOSS: { length: [0, 0], height: [0.6, 0.9] },
  SHORT: { length: [8.5, 10], height: [1.0, 1.25] },
  BOUNCER: { length: [10, 11.5], height: [1.5, 1.8] },
};

/** Angle windows (degrees) for each stroke. */
const SHOT_ARCS: Record<ShotType, [number, number][]> = {
  LEAVE: [[180, 180]], MISS: [[180, 180]],
  DEFENSIVE: [[-35, 45]],
  DRIVE: [[5, 65], [-25, -5]],
  PULL: [[-110, -55]],
  CUT: [[78, 125]],
  FLICK: [[-85, -30]],
  SWEEP: [[-130, -85]],
  LOFTED: [[-30, 30], [40, 60]],
  SLOG: [[-70, -30]],
};

const SHOTS_BY_LENGTH: Record<DeliveryType, ShotType[]> = {
  GOOD_LENGTH: ['DRIVE', 'FLICK', 'CUT'], FULL: ['DRIVE', 'FLICK', 'SWEEP'], YORKER: ['FLICK', 'DRIVE'],
  FULL_TOSS: ['DRIVE', 'FLICK', 'PULL'], SHORT: ['PULL', 'CUT'], BOUNCER: ['PULL'],
};

export function planDelivery(setup: MatchSetup, state: EngineState, preset: Preset, rng: Rng): PlannedDelivery {
  const fielding = bowlingTeam(setup, state.innings).players;
  const batter = setup.teams[state.innings - 1].players.find((p) => p.id === state.strikerId)!;
  const bowler = fielding.find((p) => p.id === state.bowlerId)!;
  const keeper = fielding.find((p) => p.role === 'WICKET_KEEPER')!;
  const outfield = fieldersFor(fielding, bowler.id);
  const fieldSetup = chooseField(state, setup);

  const key = weighted(rng, weightsFor(state, setup, preset, batter.battingSkill, bowler.bowlingSkill));
  const wicket: WicketType | null = key === 'WICKET' ? (state.freeHit ? 'RUN_OUT' : weighted(rng, DISMISSAL_WEIGHTS)) : null;

  const lengths: Record<DeliveryType, number> = { GOOD_LENGTH: 40, FULL: 20, YORKER: 12, FULL_TOSS: 5, SHORT: 15, BOUNCER: 8 };
  if (wicket === 'BOWLED' || wicket === 'LBW') Object.assign(lengths, { BOUNCER: 0, SHORT: 0, FULL_TOSS: 0, YORKER: 35 });
  if (wicket === 'STUMPED') Object.assign(lengths, { BOUNCER: 0, SHORT: 0, YORKER: 0, FULL_TOSS: 0 });
  if (key === 'NO_BALL') Object.assign(lengths, { FULL_TOSS: 30 });
  const deliveryType = weighted(rng, lengths);
  const spec = DELIVERY[deliveryType];
  const pace = /spin|break|orthodox/i.test(bowler.bowlingStyle ?? '') ? [78, 96] : [122, 148];

  const t: Trajectory = {
    line: round2(between(rng, -0.12, 0.38)), length: round2(between(rng, ...spec.length)),
    arriveHeight: round2(between(rng, ...spec.height)), speedKph: Math.round(between(rng, pace[0], pace[1])),
    angle: 180, distance: 11, apex: 0.6, zone: '', fieldSetup, fielderIndex: -2,
  };
  const outcome: Outcome = { batterRuns: 0, extras: 0, extraType: null, runsRun: 0, wicketType: wicket, dismissedId: null, fielderId: null };
  let shotType: ShotType = 'MISS';
  let animation: AnimationId = 'DOT';

  const aim = (shot: ShotType) => { shotType = shot; t.angle = Math.round(between(rng, ...pick(rng, SHOT_ARCS[shot]))); };
  /** Ball fielded in the outfield at roughly the given range. */
  const fieldedAt = (lo: number, hi: number, apex: number) => {
    t.fielderIndex = nearestFielder(fieldSetup, t.angle, (lo + hi) / 2);
    t.distance = round2(Math.min(between(rng, lo, hi), boundaryDistance(t.angle) - 3));
    t.apex = apex;
  };
  const stroke = () => aim(pick(rng, SHOTS_BY_LENGTH[deliveryType]));

  const hitForRuns = (runs: number) => {
    outcome.batterRuns = runs;
    if (runs === 6) {
      aim(deliveryType === 'SHORT' || deliveryType === 'BOUNCER' ? 'PULL' : pick(rng, ['LOFTED', 'LOFTED', 'SLOG'] as const));
      t.distance = round2(boundaryDistance(t.angle) + between(rng, 8, 24));
      t.apex = round2(between(rng, 20, 32));
      t.fielderIndex = nearestFielder(fieldSetup, t.angle, 60);
      animation = 'SIX';
    } else if (runs === 4) {
      stroke();
      t.distance = round2(boundaryDistance(t.angle) + 1.5);
      t.apex = rng() < 0.25 ? round2(between(rng, 5, 9)) : 0.5;
      t.fielderIndex = nearestFielder(fieldSetup, t.angle, 58);
      animation = 'FOUR';
    } else {
      outcome.runsRun = runs;
      stroke();
      if (runs === 1) fieldedAt(26, 44, 0.5); else if (runs === 2) fieldedAt(44, 56, 0.7); else fieldedAt(54, 64, 0.8);
      animation = 'RUNS';
    }
  };

  switch (key) {
    case 'DOT': {
      const kind = weighted(rng, { DEFENSIVE: 45, FIELDED: 30, MISS: 15, LEAVE: 10 });
      if (kind === 'DEFENSIVE') { aim('DEFENSIVE'); t.distance = round2(between(rng, 3, 9)); t.apex = 0.3; t.fielderIndex = -3; }
      else if (kind === 'FIELDED') {
        stroke();
        // Straight to a man: snap the shot onto the closest inner fielder.
        t.fielderIndex = nearestFielder(fieldSetup, t.angle, 27);
        const f = FIELD_SETUPS[fieldSetup][t.fielderIndex];
        t.angle = f.angle; t.distance = Math.min(f.distance, 40); t.apex = 0.4;
      } else if (kind === 'LEAVE') { shotType = 'LEAVE'; t.line = round2(between(rng, 0.4, 0.65)); animation = 'LEAVE'; }
      else { t.line = round2(between(rng, 0.22, 0.4)); animation = 'BEATEN'; }
      break;
    }
    case 'ONE': hitForRuns(1); break;
    case 'TWO': hitForRuns(2); break;
    case 'THREE': hitForRuns(3); break;
    case 'FOUR': hitForRuns(4); break;
    case 'SIX': hitForRuns(6); break;
    case 'WIDE': {
      outcome.extraType = 'WIDE';
      outcome.runsRun = rng() < 0.08 ? 1 : 0;
      outcome.extras = 1 + outcome.runsRun;
      shotType = 'LEAVE';
      t.line = round2(rng() < 0.7 ? between(rng, 1.0, 1.4) : between(rng, -0.9, -0.6));
      animation = 'WIDE';
      break;
    }
    case 'NO_BALL': {
      const runs = Number(weighted(rng, { 0: 45, 1: 30, 4: 15, 6: 10 }));
      if (runs) hitForRuns(runs);
      outcome.extraType = 'NO_BALL';
      outcome.extras = 1;
      animation = 'NO_BALL';
      break;
    }
    case 'BYE':
    case 'LEG_BYE': {
      const runs = Number(weighted(rng, { 1: 80, 2: 14, 4: 6 }));
      outcome.extraType = key;
      outcome.extras = runs;
      outcome.runsRun = runs === 4 ? 0 : runs;
      t.angle = Math.round(key === 'BYE' ? between(rng, 165, 180) : between(rng, -150, -110));
      t.distance = runs === 4 ? round2(boundaryDistance(t.angle) + 1.5) : round2(between(rng, 24, 40));
      t.apex = 0.5;
      t.fielderIndex = nearestFielder(fieldSetup, t.angle, 45);
      animation = key;
      break;
    }
    case 'WICKET': {
      outcome.dismissedId = state.strikerId;
      animation = wicket!;
      if (wicket === 'BOWLED') { t.line = round2(between(rng, -0.08, 0.08)); t.arriveHeight = Math.min(t.arriveHeight, 0.6); t.fielderIndex = -1; }
      else if (wicket === 'LBW') { t.line = round2(between(rng, -0.05, 0.1)); t.arriveHeight = Math.min(t.arriveHeight, 0.5); t.fielderIndex = -1; t.distance = 1; }
      else if (wicket === 'STUMPED') { t.line = round2(between(rng, 0.25, 0.4)); outcome.fielderId = keeper.id; }
      else if (wicket === 'CAUGHT') {
        if (rng() < 0.22) { // Edge behind.
          shotType = 'DRIVE'; t.line = round2(between(rng, 0.25, 0.4)); t.angle = 178; t.distance = 11; t.apex = 1.1;
          outcome.fielderId = keeper.id;
        } else {
          aim(pick(rng, ['LOFTED', 'PULL', 'CUT', 'DRIVE', 'SLOG'] as const));
          t.fielderIndex = nearestFielder(fieldSetup, t.angle, between(rng, 25, 62));
          const f = FIELD_SETUPS[fieldSetup][t.fielderIndex];
          t.angle = f.angle; t.distance = f.distance; t.apex = round2(f.distance > 45 ? between(rng, 16, 26) : between(rng, 3, 9));
          outcome.fielderId = outfield[t.fielderIndex].id;
        }
      } else {
        // Run-out while attempting one more run than was completed.
        const done = Number(weighted(rng, { 0: 60, 1: 40 }));
        stroke();
        fieldedAt(done ? 40 : 24, done ? 54 : 32, 0.5);
        outcome.batterRuns = done;
        outcome.runsRun = done;
        outcome.dismissedId = rng() < 0.5 ? state.strikerId : state.nonStrikerId;
        outcome.fielderId = outfield[t.fielderIndex].id;
        // Out having crossed (beaten to the far end) more often than sent back.
        outcome.runOutCrossed = rng() < 0.65;
      }
    }
  }
  t.zone = zoneName(t.angle);
  return { outcome, deliveryType, shotType, trajectory: t, animation };
}

/** The nine outfielders in a stable order matching FIELD_SETUPS indexes. */
export function fieldersFor(side: SimPlayer[], bowlerId: string): SimPlayer[] {
  return side.filter((p) => p.id !== bowlerId && p.role !== 'WICKET_KEEPER');
}
