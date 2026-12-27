/**
 * Simulation tuning. These weights exist to make a fictional match entertaining and
 * plausible. They are NOT derived from, or presented as, real cricket statistics.
 */
export type OutcomeKey = 'DOT' | 'ONE' | 'TWO' | 'THREE' | 'FOUR' | 'SIX' | 'WICKET' | 'WIDE' | 'NO_BALL' | 'BYE' | 'LEG_BYE';
export type Weights = Record<OutcomeKey, number>;
export const PRESETS = ['BALANCED', 'BATTING', 'BOWLING'] as const;
export type Preset = (typeof PRESETS)[number];

export const BASE_WEIGHTS: Weights = {
  DOT: 32, ONE: 35, TWO: 7, THREE: 0.8, FOUR: 11, SIX: 5, WICKET: 5, WIDE: 3, NO_BALL: 0.6, BYE: 0.6, LEG_BYE: 1.2,
};

export const PRESET_FACTORS: Record<Preset, Partial<Weights>> = {
  BALANCED: {},
  BATTING: { DOT: 0.75, FOUR: 1.35, SIX: 1.6, WICKET: 0.7 },
  BOWLING: { DOT: 1.3, FOUR: 0.75, SIX: 0.6, WICKET: 1.5 },
};

export const PHASE_FACTORS: Record<'POWERPLAY' | 'MIDDLE' | 'DEATH', Partial<Weights>> = {
  POWERPLAY: { DOT: 1.15, FOUR: 1.25, ONE: 0.85 },
  MIDDLE: { ONE: 1.15, SIX: 0.8 },
  DEATH: { DOT: 0.75, TWO: 1.3, FOUR: 1.15, SIX: 1.8, WICKET: 1.45, WIDE: 1.2 },
};

export const DISMISSAL_WEIGHTS = { CAUGHT: 58, BOWLED: 19, LBW: 10, RUN_OUT: 8, STUMPED: 5 };

/** Extra pause after dramatic balls so the broadcast can breathe (added to the interval). */
export const DWELL_MS = { four: 1000, six: 2000, wicket: 4000, over: 5000, innings: 20_000 };
