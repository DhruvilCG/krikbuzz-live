/**
 * Pure cricket scoring. `applyDelivery` folds one outcome into the match state; replaying
 * the stored deliveries through it reconstructs any match exactly.
 */
import type {
  BatterLine, BowlerLine, ExtraType, Hand, LiveState, OverBall, PlayerRef, PlayerRole, WicketType,
} from '@krikbuzz/shared';
import { ballChip, oversText, round2, runRate } from '@krikbuzz/shared';

export interface SimPlayer { id: string; name: string; hand: Hand; role: PlayerRole; bowlingStyle: string | null; battingSkill: number; bowlingSkill: number }
export interface SimTeam { id: string; name: string; players: SimPlayer[] }

export interface MatchSetup {
  matchId: string;
  oversLimit: number;
  /** Order of batting: [first innings side, second innings side]. */
  teams: [SimTeam, SimTeam];
}

/** What happened on a ball, before any bookkeeping. */
export interface Outcome {
  batterRuns: number;
  extras: number;
  extraType: ExtraType | null;
  /** Times the batters crossed (0 for boundaries). Decides who is on strike next. */
  runsRun: number;
  wicketType: WicketType | null;
  dismissedId: string | null;
  fielderId: string | null;
  /**
   * Run-outs only: had the batters crossed when the wicket was broken? Under Law 18.12.1 the not-out batter returns
   * to the end they left unless they had crossed; the incoming batter takes the other end. Required (true or false)
   * on every new run-out. Only stored deliveries from before it was recorded may lack it (null): replaying them, the
   * batters are taken to have crossed, as those deliveries were scored then.
   */
  runOutCrossed?: boolean | null;
}

export interface EngineState {
  innings: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  extras: number;
  target: number | null;
  strikerId: string;
  nonStrikerId: string;
  /** Next batting-order index to come in. */
  nextBatter: number;
  /** Bowler of the current over; null between overs. */
  bowlerId: string | null;
  previousBowlerId: string | null;
  freeHit: boolean;
  batters: Record<string, BatterLine>;
  bowlers: Record<string, BowlerLine>;
  overRuns: number;
  overConceded: number;
  overBalls: OverBall[];
  partnership: { runs: number; balls: number };
  firstInnings: LiveState['firstInnings'];
  inningsComplete: boolean;
  matchComplete: boolean;
  result: string | null;
  winnerTeamId: string | null;
}

/** Position and derived facts of the ball just applied. */
export interface AppliedBall {
  innings: number;
  over: number;
  ball: number;
  overDisplay: string;
  strikerId: string;
  nonStrikerId: string;
  bowlerId: string;
  totalRuns: number;
  isLegal: boolean;
  isFreeHit: boolean;
  overComplete: boolean;
  /** Total runs of the over so far, extras included. */
  overRuns: number;
}

const ref = (p: SimPlayer): PlayerRef => ({ id: p.id, name: p.name, hand: p.hand });
const newBatter = (p: SimPlayer): BatterLine => ({ ...ref(p), runs: 0, balls: 0, fours: 0, sixes: 0 });
const newBowler = (p: SimPlayer): BowlerLine => ({ ...ref(p), balls: 0, runs: 0, wickets: 0, maidens: 0 });

export const battingTeam = (setup: MatchSetup, innings: number) => setup.teams[innings - 1];
export const bowlingTeam = (setup: MatchSetup, innings: number) => setup.teams[2 - innings];

export function startInnings(setup: MatchSetup, innings: 1 | 2, first: LiveState['firstInnings'] = null): EngineState {
  const [a, b] = battingTeam(setup, innings).players;
  return {
    innings, runs: 0, wickets: 0, legalBalls: 0, extras: 0,
    target: first ? first.runs + 1 : null,
    strikerId: a.id, nonStrikerId: b.id, nextBatter: 2,
    bowlerId: null, previousBowlerId: null, freeHit: false,
    batters: { [a.id]: newBatter(a), [b.id]: newBatter(b) },
    bowlers: {}, overRuns: 0, overConceded: 0, overBalls: [],
    partnership: { runs: 0, balls: 0 }, firstInnings: first,
    inningsComplete: false, matchComplete: false, result: null, winnerTeamId: null,
  };
}

export const maxOversPerBowler = (oversLimit: number) => Math.ceil(oversLimit / 5);

/** Start of an over: installs the bowler and clears over-scoped counters. */
export function beginOver(setup: MatchSetup, state: EngineState, bowlerId: string): EngineState {
  if (state.bowlerId) throw new Error('Over already in progress');
  if (bowlerId === state.previousBowlerId) throw new Error('A bowler cannot bowl consecutive overs');
  const bowler = bowlingTeam(setup, state.innings).players.find((p) => p.id === bowlerId);
  if (!bowler) throw new Error('Bowler is not in the fielding side');
  const line = state.bowlers[bowlerId] ?? newBowler(bowler);
  if (line.balls >= maxOversPerBowler(setup.oversLimit) * 6) throw new Error('Bowler has no overs left');
  return { ...state, bowlerId, bowlers: { ...state.bowlers, [bowlerId]: line }, overRuns: 0, overConceded: 0, overBalls: [] };
}

/** Runs the batters can have completed by running on this delivery (the rest are boundaries or penalties). */
function runnable(o: Outcome): number {
  switch (o.extraType) {
    case 'WIDE': return o.extras - 1;
    case 'NO_BALL': return o.batterRuns + o.extras - 1;
    case 'BYE': case 'LEG_BYE': return o.extras;
    default: return o.batterRuns;
  }
}

/** `stored`: the delivery is being replayed from the database, where run-outs recorded before crossing was stored are null. */
export interface ApplyOptions { stored?: boolean }

function assertValid(setup: MatchSetup, o: Outcome, state: EngineState, opts: ApplyOptions) {
  const bad = (m: string) => { throw new Error(`Invalid outcome: ${m}`); };
  if (![o.batterRuns, o.extras, o.runsRun].every(Number.isInteger)) bad('runs must be whole numbers');
  if (o.batterRuns < 0 || o.extras < 0 || o.runsRun < 0) bad('negative runs');
  if (o.runsRun > runnable(o)) bad('more runs completed than were scored');
  if (o.dismissedId && !o.wicketType) bad('a dismissed batter without a wicket');
  if (o.runOutCrossed != null && typeof o.runOutCrossed !== 'boolean') bad('crossing must be true or false');
  if (o.runOutCrossed != null && o.wicketType !== 'RUN_OUT') bad('crossing is only recorded for a run-out');
  if (o.wicketType === 'RUN_OUT' && o.runOutCrossed == null && !opts.stored) bad('a run-out must record whether the batters had crossed');
  // The ball is dead the moment a batter is bowled, caught, lbw or stumped: nothing else can be scored,
  // except the one-run penalty of a wide on which the striker is stumped.
  if (o.wicketType && o.wicketType !== 'RUN_OUT') {
    const how = { BOWLED: 'bowled', CAUGHT: 'caught', LBW: 'lbw', STUMPED: 'stumped' }[o.wicketType];
    if (o.batterRuns || o.runsRun) bad(`no runs can be scored when a batter is out ${how}`);
    if (o.extraType && !(o.wicketType === 'STUMPED' && o.extraType === 'WIDE' && o.extras === 1)) bad(`a batter cannot be out ${how} on a ${o.extraType.toLowerCase().replace('_', '-')}${o.extraType === 'WIDE' ? ' that also scored runs' : ''}`);
  }
  const fielders = bowlingTeam(setup, state.innings).players;
  if (o.fielderId && !fielders.some((p) => p.id === o.fielderId)) bad('fielder is not in the fielding side');
  if ((o.wicketType === 'CAUGHT' || o.wicketType === 'STUMPED') && !o.fielderId) bad(`a ${o.wicketType === 'CAUGHT' ? 'catch' : 'stumping'} needs the fielder`);
  if (o.fielderId && (!o.wicketType || o.wicketType === 'BOWLED' || o.wicketType === 'LBW')) bad('a fielder is only recorded for a catch, stumping or run-out');
  if (o.extraType && o.extras < 1) bad('extra without runs');
  if (!o.extraType && o.extras) bad('extra runs without a type');
  if (o.extraType && o.extraType !== 'NO_BALL' && o.batterRuns) bad('batter runs on a wide/bye/leg-bye');
  if (o.wicketType && !o.dismissedId) bad('wicket without a batter');
  if (o.dismissedId && o.dismissedId !== state.strikerId && o.dismissedId !== state.nonStrikerId) bad('dismissed batter not at the crease');
  if (o.wicketType && o.wicketType !== 'RUN_OUT' && o.dismissedId !== state.strikerId) bad('only a run-out can dismiss the non-striker');
  if (o.wicketType && o.wicketType !== 'RUN_OUT' && (state.freeHit || o.extraType === 'NO_BALL')) bad('only a run-out is possible on a no-ball or free hit');
  if (o.extraType === 'WIDE' && o.wicketType && o.wicketType !== 'RUN_OUT' && o.wicketType !== 'STUMPED') bad('impossible dismissal on a wide');
}

export function applyDelivery(setup: MatchSetup, prev: EngineState, o: Outcome, opts: ApplyOptions = {}): { state: EngineState; applied: AppliedBall } {
  if (prev.inningsComplete) throw new Error('Innings is complete');
  if (!prev.bowlerId) throw new Error('No over in progress');
  assertValid(setup, o, prev, opts);

  const isLegal = o.extraType !== 'WIDE' && o.extraType !== 'NO_BALL';
  const totalRuns = o.batterRuns + o.extras;
  const over = Math.floor(prev.legalBalls / 6) + 1;
  const ball = (prev.legalBalls % 6) + 1;

  const s: EngineState = {
    ...prev,
    batters: { ...prev.batters },
    bowlers: { ...prev.bowlers },
    runs: prev.runs + totalRuns,
    extras: prev.extras + o.extras,
    legalBalls: prev.legalBalls + (isLegal ? 1 : 0),
    overRuns: prev.overRuns + totalRuns,
    partnership: { runs: prev.partnership.runs + totalRuns, balls: prev.partnership.balls + (o.extraType === 'WIDE' ? 0 : 1) },
    overBalls: [...prev.overBalls, ballChip({ ...o, totalRuns, isWicket: !!o.wicketType })],
    // A no-ball earns a free hit, which survives a following wide or no-ball.
    freeHit: o.extraType === 'NO_BALL' || (prev.freeHit && !isLegal),
  };

  // Batter: every ball except a wide counts as faced.
  const striker = { ...prev.batters[prev.strikerId] };
  if (o.extraType !== 'WIDE') striker.balls += 1;
  striker.runs += o.batterRuns;
  if (o.batterRuns === 4 && o.runsRun === 0) striker.fours += 1;
  if (o.batterRuns === 6 && o.runsRun === 0) striker.sixes += 1;
  s.batters[prev.strikerId] = striker;

  // Bowler: byes and leg-byes are not charged; run-outs are not credited.
  const conceded = o.extraType === 'BYE' || o.extraType === 'LEG_BYE' ? 0 : totalRuns;
  const bowler = { ...prev.bowlers[prev.bowlerId] };
  if (isLegal) bowler.balls += 1;
  bowler.runs += conceded;
  if (o.wicketType && o.wicketType !== 'RUN_OUT') bowler.wickets += 1;
  s.overConceded = prev.overConceded + conceded;

  // Running between the wickets.
  if (o.runsRun % 2 === 1) [s.strikerId, s.nonStrikerId] = [s.nonStrikerId, s.strikerId];

  if (o.wicketType) {
    s.wickets += 1;
    s.partnership = { runs: 0, balls: 0 };
    const incoming = s.wickets < 10 ? battingTeam(setup, s.innings).players[s.nextBatter] : undefined;
    if (incoming) {
      s.nextBatter += 1;
      s.batters[incoming.id] = newBatter(incoming);
      if (o.wicketType === 'RUN_OUT') {
        // Ends after the completed runs: s.strikerId is at the striker's end. Law 18.12.1: the not-out batter
        // returns to the end they left unless the batters had crossed, in which case they are at the end they were
        // running to. The incoming batter takes the other end.
        const crossed = o.runOutCrossed ?? true; // null only on stored deliveries from before it was recorded
        const survivor = s.strikerId === o.dismissedId ? s.nonStrikerId : s.strikerId;
        const survivorAtStrikerEnd = (survivor === s.strikerId) !== crossed;
        [s.strikerId, s.nonStrikerId] = survivorAtStrikerEnd ? [survivor, incoming.id] : [incoming.id, survivor];
      } else {
        s.strikerId = incoming.id;
      }
    }
  }

  const overComplete = isLegal && s.legalBalls % 6 === 0;
  if (overComplete) {
    if (s.overConceded === 0) bowler.maidens += 1;
    s.previousBowlerId = prev.bowlerId;
    s.bowlerId = null;
    [s.strikerId, s.nonStrikerId] = [s.nonStrikerId, s.strikerId];
  }
  s.bowlers[prev.bowlerId] = bowler;

  const chased = s.target !== null && s.runs >= s.target;
  s.inningsComplete = s.wickets >= 10 || s.legalBalls >= setup.oversLimit * 6 || chased;
  if (s.inningsComplete && s.innings === 2) Object.assign(s, decideResult(setup, s));

  return {
    state: s,
    applied: {
      innings: prev.innings, over, ball, overDisplay: `${over - 1}.${ball}`,
      strikerId: prev.strikerId, nonStrikerId: prev.nonStrikerId, bowlerId: prev.bowlerId,
      totalRuns, isLegal, isFreeHit: prev.freeHit, overComplete, overRuns: s.overRuns,
    },
  };
}

function decideResult(setup: MatchSetup, s: EngineState): Pick<EngineState, 'matchComplete' | 'result' | 'winnerTeamId'> {
  const chasing = battingTeam(setup, 2);
  const defending = bowlingTeam(setup, 2);
  const target = s.target!;
  if (s.runs >= target) {
    const left = 10 - s.wickets;
    return { matchComplete: true, winnerTeamId: chasing.id, result: `${chasing.name} won by ${left} wicket${left === 1 ? '' : 's'}` };
  }
  if (s.runs === target - 1) return { matchComplete: true, winnerTeamId: null, result: 'Match tied' };
  const margin = target - 1 - s.runs;
  return { matchComplete: true, winnerTeamId: defending.id, result: `${defending.name} won by ${margin} run${margin === 1 ? '' : 's'}` };
}

/** Second innings start state, given the completed first innings. */
export function nextInnings(setup: MatchSetup, s: EngineState): EngineState {
  if (!s.inningsComplete || s.innings !== 1) throw new Error('First innings is not complete');
  return startInnings(setup, 2, {
    teamId: battingTeam(setup, 1).id, runs: s.runs, wickets: s.wickets, overs: oversText(s.legalBalls),
  });
}

export function toLiveState(setup: MatchSetup, s: EngineState): LiveState {
  const over = s.bowlerId ? Math.floor(s.legalBalls / 6) + 1 : Math.floor(s.legalBalls / 6);
  const ballsLeft = setup.oversLimit * 6 - s.legalBalls;
  const needed = s.target === null ? 0 : Math.max(0, s.target - s.runs);
  const bowlerId = s.bowlerId ?? s.previousBowlerId;
  let nextOver: LiveState['nextOver'] = null;
  if (s.inningsComplete) nextOver = s.innings === 1 ? { innings: 2, over: 1 } : null;
  else if (over < setup.oversLimit) nextOver = { innings: s.innings, over: over + 1 };
  else if (s.innings === 1) nextOver = { innings: 2, over: 1 };

  return {
    innings: s.innings,
    battingTeamId: battingTeam(setup, s.innings).id,
    bowlingTeamId: bowlingTeam(setup, s.innings).id,
    runs: s.runs, wickets: s.wickets, legalBalls: s.legalBalls, overs: oversText(s.legalBalls),
    oversLimit: setup.oversLimit, runRate: runRate(s.runs, s.legalBalls),
    target: s.target,
    required: s.target === null || s.inningsComplete ? null
      : { runs: needed, balls: ballsLeft, runRate: ballsLeft ? round2((needed * 6) / ballsLeft) : 0 },
    striker: s.batters[s.strikerId] ?? null,
    nonStriker: s.batters[s.nonStrikerId] ?? null,
    bowler: bowlerId ? s.bowlers[bowlerId] : null,
    partnership: s.partnership, extras: s.extras, thisOver: s.overBalls, currentOver: over,
    freeHit: s.freeHit, overComplete: s.bowlerId === null && s.legalBalls > 0,
    inningsComplete: s.inningsComplete, matchComplete: s.matchComplete,
    firstInnings: s.firstInnings, nextOver, result: s.result, winnerTeamId: s.winnerTeamId,
  };
}

export type StoredDelivery = Outcome & { innings: number; bowlerId: string };

/** Rebuilds the engine state from stored deliveries. */
export function replayDeliveries(setup: MatchSetup, balls: StoredDelivery[]): EngineState {
  let s = startInnings(setup, 1);
  for (const b of balls) {
    if (b.innings === 2 && s.innings === 1) s = nextInnings(setup, s);
    if (!s.bowlerId) s = beginOver(setup, s, b.bowlerId);
    s = applyDelivery(setup, s, b, { stored: true }).state;
  }
  return s;
}
