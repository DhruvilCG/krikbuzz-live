import { describe, expect, it } from 'vitest';
import { bucketFor, pointsFor, polarToGround, boundaryDistance, GROUND, type BallEvent } from '@krikbuzz/shared';
import { PRESETS } from '../src/config/probabilities';
import { chooseBowler, planDelivery } from '../src/engine/generator';
import { rngFor } from '../src/engine/rng';
import { applyDelivery, beginOver, nextInnings, replayDeliveries, startInnings, toLiveState, type EngineState, type MatchSetup, type Outcome, type SimTeam, type StoredDelivery } from '../src/engine/scoring';
import { buildInnings, type StatBall } from '../src/engine/stats';
import { TEAMS, ROLES } from '../src/prisma/seedData';
import { outcome, runs } from './helpers';
import { playerTotals } from '../src/services/match/archiveService';

const team = (i: number): SimTeam => ({
  id: `t${i}`, name: TEAMS[i].name,
  players: TEAMS[i].players.map(([name, role, hand, bowlingStyle, battingSkill, bowlingSkill], k) => ({ id: `t${i}p${k}`, name, role: ROLES[role], hand: hand === 'L' ? 'LEFT' : 'RIGHT', bowlingStyle, battingSkill, bowlingSkill })),
});
const setup = (oversLimit = 20): MatchSetup => ({ matchId: 'm', oversLimit, teams: [team(0), team(1)] });
const BOWLERS = ['t1p7', 't1p8', 't1p9', 't1p10', 't1p5', 't1p6'];

function run(script: Outcome[], s = setup(), start?: EngineState) {
  let state = start ?? startInnings(s, 1);
  let last;
  for (const o of script) {
    if (!state.bowlerId) state = beginOver(s, state, BOWLERS[Math.floor(state.legalBalls / 6) % 5]);
    last = applyDelivery(s, state, o);
    state = last.state;
  }
  return { state, applied: last!.applied, live: toLiveState(s, state) };
}
const wide = (extra = 0) => outcome({ extraType: 'WIDE', extras: 1 + extra, runsRun: extra });
const noBall = (bat = 0) => outcome({ extraType: 'NO_BALL', extras: 1, batterRuns: bat, runsRun: bat >= 4 ? 0 : bat });
const out = (id = 't0p0', type: Outcome['wicketType'] = 'BOWLED') => outcome({ wicketType: type, dismissedId: id });

describe('scoring a single delivery', () => {
  it('dot ball: legal, no runs, faced by the batter', () => {
    const { state, applied } = run([runs(0)]);
    expect(state).toMatchObject({ runs: 0, legalBalls: 1, strikerId: 't0p0' });
    expect(state.batters.t0p0).toMatchObject({ runs: 0, balls: 1 });
    expect(applied).toMatchObject({ over: 1, ball: 1, overDisplay: '0.1', isLegal: true });
  });
  it('single rotates the strike', () => {
    const { state } = run([runs(1)]);
    expect(state).toMatchObject({ runs: 1, strikerId: 't0p1', nonStrikerId: 't0p0' });
  });
  it('two keeps the strike, three rotates it', () => {
    expect(run([runs(2)]).state.strikerId).toBe('t0p0');
    expect(run([runs(3)]).state.strikerId).toBe('t0p1');
  });
  it('four and six count as boundaries and keep the strike', () => {
    const { state } = run([runs(4), runs(6)]);
    expect(state.batters.t0p0).toMatchObject({ runs: 10, balls: 2, fours: 1, sixes: 1 });
    expect(state.strikerId).toBe('t0p0');
  });
  it('wide: one extra, not a legal ball, not faced, charged to the bowler', () => {
    const { state, applied } = run([wide()]);
    expect(state).toMatchObject({ runs: 1, extras: 1, legalBalls: 0 });
    expect(state.batters.t0p0).toMatchObject({ runs: 0, balls: 0 });
    expect(state.bowlers.t1p7).toMatchObject({ balls: 0, runs: 1 });
    expect(applied.isLegal).toBe(false);
  });
  it('wide with a run crosses the batters', () => {
    expect(run([wide(1)]).state).toMatchObject({ runs: 2, extras: 2, strikerId: 't0p1' });
  });
  it('no-ball: extra plus bat runs, not legal, faced, and earns a free hit', () => {
    const { state } = run([noBall(4)]);
    expect(state).toMatchObject({ runs: 5, extras: 1, legalBalls: 0, freeHit: true });
    expect(state.batters.t0p0).toMatchObject({ runs: 4, balls: 1, fours: 1 });
    expect(state.bowlers.t1p7.runs).toBe(5);
  });
  it('free hit survives a wide, ends on a legal ball, and allows only a run-out', () => {
    expect(run([noBall(), wide()]).state.freeHit).toBe(true);
    expect(run([noBall(), runs(0)]).state.freeHit).toBe(false);
    expect(() => run([noBall(), out()])).toThrow(/free hit/);
    expect(run([noBall(), { ...out('t0p0', 'RUN_OUT'), runOutCrossed: true }]).state.wickets).toBe(1);
  });
  it.each(['BYE', 'LEG_BYE'] as const)('%s: team extras only, legal, not charged to the bowler', (extraType) => {
    const { state } = run([outcome({ extraType, extras: 2, runsRun: 2 })]);
    expect(state).toMatchObject({ runs: 2, extras: 2, legalBalls: 1 });
    expect(state.batters.t0p0).toMatchObject({ runs: 0, balls: 1 });
    expect(state.bowlers.t1p7).toMatchObject({ balls: 1, runs: 0 });
  });
});

describe('wickets', () => {
  it('credits the bowler and brings in the next batter on strike', () => {
    const { state } = run([out()]);
    expect(state).toMatchObject({ wickets: 1, strikerId: 't0p2', nonStrikerId: 't0p1', partnership: { runs: 0, balls: 0 } });
    expect(state.bowlers.t1p7.wickets).toBe(1);
  });
  it('run-out: runs completed count, no credit to the bowler', () => {
    const { state } = run([outcome({ batterRuns: 1, runsRun: 1, wicketType: 'RUN_OUT', dismissedId: 't0p1', runOutCrossed: true })]);
    expect(state).toMatchObject({ runs: 1, wickets: 1 });
    expect(state.bowlers.t1p7.wickets).toBe(0);
    expect([state.strikerId, state.nonStrikerId].sort()).toEqual(['t0p0', 't0p2']);
  });
  it('rejects impossible dismissals', () => {
    expect(() => run([out('t0p1')])).toThrow(/run-out/);
    expect(() => run([outcome({ extraType: 'WIDE', extras: 1, wicketType: 'BOWLED', dismissedId: 't0p0' })])).toThrow(/wide/);
    expect(() => run([out('t0p7')])).toThrow(/crease/);
  });
  it('ends the innings at ten wickets and refuses an eleventh', () => {
    const s = setup();
    let st = startInnings(s, 1);
    for (let i = 0; i < 10; i++) {
      if (!st.bowlerId) st = beginOver(s, st, BOWLERS[Math.floor(st.legalBalls / 6) % 5]);
      st = applyDelivery(s, st, out(st.strikerId)).state;
    }
    expect(st).toMatchObject({ wickets: 10, inningsComplete: true });
    expect(() => applyDelivery(s, st, runs(0))).toThrow(/complete/);
  });
});

describe('overs and innings', () => {
  it('needs six legal balls to complete an over', () => {
    const five = run([runs(0), wide(), runs(0), noBall(), runs(0), runs(0), runs(0)]);
    expect(five.live).toMatchObject({ overs: '0.5', overComplete: false });
    const done = run([runs(0), wide(), runs(0), noBall(), runs(0), runs(0), runs(0), runs(0)]);
    expect(done.live).toMatchObject({ overs: '1.0', overComplete: true, currentOver: 1, nextOver: { innings: 1, over: 2 } });
    expect(done.applied.overRuns).toBe(2);
  });
  it('a wide keeps the ball number', () => {
    expect(run([runs(0), runs(0), runs(0), wide()]).applied.overDisplay).toBe('0.4');
    expect(run([runs(0), runs(0), runs(0), wide(), runs(2)]).applied.overDisplay).toBe('0.4');
  });
  it('swaps strike at the end of the over', () => {
    expect(run(Array(6).fill(runs(0))).state.strikerId).toBe('t0p1');
    expect(run([...Array(5).fill(runs(0)), runs(1)]).state.strikerId).toBe('t0p0');
  });
  it('counts maidens; byes do not spoil one but a wide does', () => {
    const bye = outcome({ extraType: 'BYE', extras: 1, runsRun: 1 });
    expect(run([bye, ...Array(5).fill(runs(0))]).state.bowlers.t1p7.maidens).toBe(1);
    expect(run([wide(), ...Array(6).fill(runs(0))]).state.bowlers.t1p7.maidens).toBe(0);
  });
  it('enforces bowling rules', () => {
    const s = setup();
    const { state } = run(Array(6).fill(runs(0)), s);
    expect(() => beginOver(s, state, 't1p7')).toThrow(/consecutive/);
    expect(() => beginOver(s, state, 't0p7')).toThrow(/fielding side/);
  });
  it('run rate uses legal balls', () => {
    expect(run([runs(4), runs(4), wide(), runs(0)]).live.runRate).toBe(18);
    expect(toLiveState(setup(), startInnings(setup(), 1)).runRate).toBe(0);
  });
  const first = (s: MatchSetup) => run([runs(6), ...Array(5).fill(runs(0))], s).state;
  it('sets a target and tracks the required rate', () => {
    const s = setup(1);
    const i1 = first(s);
    expect(i1.inningsComplete).toBe(true);
    const chase = beginOver(s, nextInnings(s, i1), 't0p7');
    expect(chase.target).toBe(7);
    expect(toLiveState(s, applyDelivery(s, chase, runs(1)).state).required).toEqual({ runs: 6, balls: 5, runRate: 7.2 });
  });
  it.each([
    ['chase', [runs(4), runs(4)], /won by 10 wickets/], ['defence', Array(6).fill(runs(0)), /won by 6 runs/], ['tie', [runs(6), ...Array(5).fill(runs(0))], /tied/],
  ] as [string, Outcome[], RegExp][])('decides the result: %s', (_n, script, result) => {
    const s = setup(1);
    let st = beginOver(s, nextInnings(s, first(s)), 't0p7');
    for (const o of script) st = applyDelivery(s, st, o).state;
    expect(st.matchComplete).toBe(true);
    expect(st.result).toMatch(result);
  });
});

/** Plays a whole generated match and returns everything needed to cross-check it. */
function simulate(seed: number, overs: number, preset: (typeof PRESETS)[number]) {
  const s = setup(overs);
  let st = startInnings(s, 1);
  const balls: (StatBall & StoredDelivery)[] = [];
  const plans = [];
  for (let seq = 1; !st.matchComplete; seq++) {
    const r = rngFor(seed, seq);
    if (st.inningsComplete) st = nextInnings(s, st);
    if (!st.bowlerId) st = beginOver(s, st, chooseBowler(s, st, r));
    const plan = planDelivery(s, st, preset, r);
    const res = applyDelivery(s, st, plan.outcome);
    const all = s.teams.flatMap((t) => t.players);
    const who = (id: string | null) => (id ? all.find((p) => p.id === id)! : null);
    balls.push({
      ...plan.outcome, ...res.applied, seq, striker: who(st.strikerId)!, nonStriker: who(st.nonStrikerId)!, bowler: who(st.bowlerId)!, dismissed: who(plan.outcome.dismissedId), fielder: who(plan.outcome.fielderId),
      isWicket: !!plan.outcome.wicketType, trajectory: plan.trajectory, shotType: plan.shotType, state: toLiveState(s, res.state) as BallEvent['state'],
    });
    plans.push(plan);
    st = res.state;
    if (seq > 1000) throw new Error('Match did not finish');
  }
  return { s, st, balls, plans };
}

describe('generated matches', () => {
  const games = Array.from({ length: 60 }, (_, i) => simulate(i * 7919 + 1, [1, 5, 10, 20][i % 4], PRESETS[i % 3]));

  it('always finish legally, with consistent scorecards', () => {
    for (const { s, st, balls } of games) {
      expect(st.result).toBeTruthy();
      for (const innings of [1, 2]) {
        const t = s.teams[innings - 1];
        const card = buildInnings({ innings, teamId: t.id, teamName: t.name, target: null, squad: t.players }, balls);
        const live = balls.filter((b) => b.innings === innings).at(-1)!.state;
        expect(card).toMatchObject({ runs: live.runs, wickets: live.wickets, legalBalls: live.legalBalls });
        expect(card.batting.reduce((n, b) => n + b.runs, 0) + card.extras.total).toBe(card.runs);
        expect(card.bowling.reduce((n, b) => n + b.runs, 0) + card.extras.byes + card.extras.legByes).toBe(card.runs);
        expect(card.bowling.reduce((n, b) => n + b.balls, 0)).toBe(card.legalBalls);
        expect(card.partnerships.reduce((n, p) => n + p.runs, 0)).toBe(card.runs);
        expect(card.overSummaries.reduce((n, o) => n + o.runs, 0)).toBe(card.runs);
        expect(card.fallOfWickets).toHaveLength(card.wickets);
        expect(card.wickets).toBeLessThanOrEqual(10);
        expect(card.legalBalls).toBeLessThanOrEqual(s.oversLimit * 6);
        for (const b of card.bowling) expect(b.balls).toBeLessThanOrEqual(Math.ceil(s.oversLimit / 5) * 6);
        for (const o of card.overSummaries.slice(0, -1)) expect(o.complete).toBe(true);
        const lastBatters = [live.striker!, live.nonStriker!];
        for (const b of lastBatters) expect(card.batting.find((r) => r.id === b.id)).toMatchObject({ runs: b.runs, balls: b.balls, fours: b.fours, sixes: b.sixes });
      }
    }
  });
  it('the scorecard and the archive agree on every player (batting, bowling, wickets)', () => {
    for (const { s, balls } of games) {
      const cards = [1, 2].map((innings) => { const t = s.teams[innings - 1]; return buildInnings({ innings, teamId: t.id, teamName: t.name, target: null, squad: t.players }, balls); });
      const totals = playerTotals(balls.map((b) => ({ ...b, strikerId: b.striker.id, bowlerId: b.bowler.id, dismissedId: b.dismissed?.id ?? null, fielderId: b.fielder?.id ?? null })));
      for (const p of s.teams.flatMap((t) => t.players)) {
        const batting = cards.flatMap((c) => c.batting).filter((r) => r.id === p.id);
        const bowling = cards.flatMap((c) => c.bowling).filter((r) => r.id === p.id);
        const sum = <T,>(rows: T[], k: keyof T) => rows.reduce((n, r) => n + (r[k] as number), 0);
        const t = totals.get(p.id) ?? { runs: 0, faced: 0, fours: 0, sixes: 0, outs: 0, bowled: 0, conceded: 0, wickets: 0 };
        expect({ runs: t.runs, faced: t.faced, fours: t.fours, sixes: t.sixes, outs: t.outs, bowled: t.bowled, conceded: t.conceded, wickets: t.wickets }).toEqual({
          runs: sum(batting, 'runs'), faced: sum(batting, 'balls'), fours: sum(batting, 'fours'), sixes: sum(batting, 'sixes'), outs: batting.filter((r) => r.out).length,
          bowled: sum(bowling, 'balls'), conceded: sum(bowling, 'runs'), wickets: sum(bowling, 'wickets'),
        });
      }
    }
  });
  it('replaying stored deliveries reproduces the final state exactly', () => {
    for (const { s, st, balls } of games) {
      const stored = balls.map((b) => ({ ...b, bowlerId: b.bowler.id }));
      expect(replayDeliveries(s, stored)).toEqual(st);
      const half = stored.slice(0, Math.floor(stored.length / 2));
      expect(toLiveState(s, replayDeliveries(s, half))).toEqual(half.at(-1)!.state);
    }
  });
  it('is deterministic for a seed', () => {
    expect(simulate(42, 5, 'BALANCED').balls).toEqual(simulate(42, 5, 'BALANCED').balls);
    expect(simulate(43, 5, 'BALANCED').balls).not.toEqual(simulate(42, 5, 'BALANCED').balls);
  });
  it('covers every outcome type', () => {
    const seen = new Set(games.flatMap((g) => g.plans.map((p) => p.animation)));
    for (const a of ['DOT', 'LEAVE', 'BEATEN', 'RUNS', 'FOUR', 'SIX', 'WIDE', 'NO_BALL', 'BYE', 'LEG_BYE', 'BOWLED', 'CAUGHT', 'LBW', 'RUN_OUT', 'STUMPED']) expect(seen).toContain(a);
  });
  it('trajectories never contradict the score', () => {
    for (const { plans } of games) for (const { outcome: o, trajectory: t, animation } of plans) {
      const p = polarToGround(t.angle, t.distance);
      const fromCentre = Math.hypot(p.x, p.z);
      const boundary = (o.batterRuns >= 4 || (o.extras === 4 && o.extraType !== 'WIDE')) && o.runsRun === 0;
      if (boundary) { expect(t.distance).toBeGreaterThan(boundaryDistance(t.angle)); expect(fromCentre).toBeGreaterThan(GROUND.boundary); }
      else expect(fromCentre).toBeLessThan(GROUND.boundary);
      if (animation === 'SIX') { expect(o.batterRuns).toBe(6); expect(t.apex).toBeGreaterThan(15); }
      if (o.wicketType) expect(animation).toBe(o.wicketType);
    }
  });
});

describe('prediction buckets', () => {
  it.each([[0, '0-5'], [5, '0-5'], [6, '6-10'], [10, '6-10'], [11, '11+'], [36, '11+']] as const)('%i runs is %s', (n, b) => expect(bucketFor(n)).toBe(b));
  it('scores 10 exact, 3 adjacent, 0 otherwise', () => {
    expect([pointsFor('0-5', '0-5'), pointsFor('0-5', '6-10'), pointsFor('11+', '6-10'), pointsFor('0-5', '11+'), pointsFor('11+', '0-5')]).toEqual([10, 3, 3, 0, 0]);
  });
});
