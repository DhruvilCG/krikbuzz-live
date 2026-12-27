/**
 * Audit 4: cricket scoring rules, one table per rule, then the database path that stores them.
 * Ids: batting side t0p0..t0p10 (in batting order), fielding side t1p0..t1p10, keeper t1p10 in the seed data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { oversText, type BallEvent } from '@krikbuzz/shared';
import { applyDelivery, beginOver, nextInnings, startInnings, toLiveState, type EngineState, type MatchSetup, type Outcome, type SimTeam } from '../src/engine/scoring';
import { buildInnings, type StatBall } from '../src/engine/stats';
import { TEAMS, ROLES } from '../src/prisma/seedData';
import { playDelivery, loadLiveMatch } from '../src/services/simulator/deliveryService';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch, outcome, play } from './helpers';

const team = (i: number): SimTeam => ({
  id: `t${i}`, name: TEAMS[i].name,
  players: TEAMS[i].players.map(([name, role, hand, bowlingStyle, battingSkill, bowlingSkill], k) => ({ id: `t${i}p${k}`, name, role: ROLES[role], hand: hand === 'L' ? 'LEFT' : 'RIGHT', bowlingStyle, battingSkill, bowlingSkill })),
});
const setup = (oversLimit = 20): MatchSetup => ({ matchId: 'm', oversLimit, teams: [team(0), team(1)] });
const BOWLERS = ['t1p7', 't1p8', 't1p9', 't1p6', 't1p5'];
const KEEPER = 't1p10';
const FIELDER = 't1p3';

/** Plays a script, starting each over with the next bowler in rotation. Records stat rows too. */
function run(script: Outcome[], s = setup(), start?: EngineState, bowlers = BOWLERS) {
  let state = start ?? startInnings(s, 1);
  const balls: StatBall[] = [];
  const all = s.teams.flatMap((t) => t.players);
  const who = (id: string | null) => (id ? all.find((p) => p.id === id)! : null);
  let applied;
  for (const [i, o] of script.entries()) {
    // The fielding side is t1 in the first innings and t0 in the second.
    if (!state.bowlerId) state = beginOver(s, state, bowlers[Math.floor(state.legalBalls / 6) % bowlers.length].replace('t1', `t${2 - state.innings}`));
    const r = applyDelivery(s, state, o);
    applied = r.applied;
    balls.push({
      seq: i + 1, innings: r.applied.innings, over: r.applied.over, striker: who(r.applied.strikerId)!, nonStriker: who(r.applied.nonStrikerId)!, bowler: who(r.applied.bowlerId)!,
      batterRuns: o.batterRuns, extras: o.extras, extraType: o.extraType, totalRuns: r.applied.totalRuns, runsRun: o.runsRun, isLegal: r.applied.isLegal,
      isWicket: !!o.wicketType, wicketType: o.wicketType, dismissed: who(o.dismissedId), fielder: who(o.fielderId), shotType: 'DRIVE',
      trajectory: { angle: 0, distance: 30, fielderIndex: 0 } as BallEvent['trajectory'], state: toLiveState(s, r.state) as BallEvent['state'],
    });
    state = r.state;
  }
  const t = s.teams[state.innings - 1];
  const card = () => buildInnings({ innings: state.innings, teamId: t.id, teamName: t.name, target: state.target, squad: t.players }, balls);
  return { state, applied: applied!, live: toLiveState(s, state), card, balls };
}
const bat = (runs: number, runsRun = runs >= 4 && runs !== 5 ? 0 : runs) => outcome({ batterRuns: runs, runsRun });
const wide = (ran = 0, boundary = false) => outcome({ extraType: 'WIDE', extras: 1 + ran + (boundary ? 4 : 0), runsRun: ran });
const noBall = (batRuns = 0, ran = batRuns >= 4 ? 0 : batRuns) => outcome({ extraType: 'NO_BALL', extras: 1, batterRuns: batRuns, runsRun: ran });
const bye = (n: number, type: 'BYE' | 'LEG_BYE' = 'BYE') => outcome({ extraType: type, extras: n, runsRun: n === 4 ? 0 : n });
const wicket = (type: NonNullable<Outcome['wicketType']>, extra: Partial<Outcome> = {}) =>
  outcome({ wicketType: type, dismissedId: 't0p0', fielderId: type === 'CAUGHT' ? FIELDER : type === 'STUMPED' ? KEEPER : type === 'RUN_OUT' ? FIELDER : null, ...(type === 'RUN_OUT' && { runOutCrossed: true }), ...extra });

describe('runs off the bat (Part 5)', () => {
  it.each([
    // runs, runsRun, team total, batter, faced, bowler charged, striker after, four, six
    [0, 0, 0, 0, 1, 0, 't0p0', 0, 0], [1, 1, 1, 1, 1, 1, 't0p1', 0, 0], [2, 2, 2, 2, 1, 2, 't0p0', 0, 0], [3, 3, 3, 3, 1, 3, 't0p1', 0, 0],
    [4, 0, 4, 4, 1, 4, 't0p0', 1, 0], [4, 4, 4, 4, 1, 4, 't0p0', 0, 0], [5, 5, 5, 5, 1, 5, 't0p1', 0, 0], [5, 1, 5, 5, 1, 5, 't0p1', 0, 0], [6, 0, 6, 6, 1, 6, 't0p0', 0, 1],
  ])('%i run(s), %i run between the wickets', (runs, ran, total, batterRuns, faced, charged, nextStriker, fours, sixes) => {
    const { state, live } = run([bat(runs, ran)]);
    expect(state.runs).toBe(total);
    expect(state.batters.t0p0).toMatchObject({ runs: batterRuns, balls: faced, fours, sixes });
    expect(state.bowlers.t1p7).toMatchObject({ runs: charged, balls: 1 });
    expect(state.legalBalls).toBe(1);
    expect(live.striker!.id).toBe(nextStriker);
  });
  it('a 4 that was run, or 1 plus 4 overthrows, is not counted as a boundary four', () => {
    expect(run([bat(4, 4)]).state.batters.t0p0.fours).toBe(0);
    expect(run([bat(5, 1)]).state.batters.t0p0.fours).toBe(0);
  });
});

describe('extras (Part 6)', () => {
  it.each([
    // label, ball, total, batter runs, faced by striker, bowler charged, legal, striker after, extras line
    ['wide', wide(), 1, 0, 0, 1, false, 't0p0', { wides: 1 }],
    ['wide + 1 run', wide(1), 2, 0, 0, 2, false, 't0p1', { wides: 2 }],
    ['wide + 2 runs', wide(2), 3, 0, 0, 3, false, 't0p0', { wides: 3 }],
    ['wide to the boundary (5 wides)', wide(0, true), 5, 0, 0, 5, false, 't0p0', { wides: 5 }],
    ['no-ball', noBall(), 1, 0, 1, 1, false, 't0p0', { noBalls: 1 }],
    ['no-ball + 1 off the bat', noBall(1), 2, 1, 1, 2, false, 't0p1', { noBalls: 1 }],
    ['no-ball + 4 off the bat', noBall(4), 5, 4, 1, 5, false, 't0p0', { noBalls: 1 }],
    ['no-ball + 6 off the bat', noBall(6), 7, 6, 1, 7, false, 't0p0', { noBalls: 1 }],
    ['no-ball + 2 byes (no-ball extras, charged to the bowler)', outcome({ extraType: 'NO_BALL', extras: 3, runsRun: 2 }), 3, 0, 1, 3, false, 't0p0', { noBalls: 3 }],
    ['1 bye', bye(1), 1, 0, 1, 0, true, 't0p1', { byes: 1 }],
    ['2 byes', bye(2), 2, 0, 1, 0, true, 't0p0', { byes: 2 }],
    ['4 byes', bye(4), 4, 0, 1, 0, true, 't0p0', { byes: 4 }],
    ['1 leg-bye', bye(1, 'LEG_BYE'), 1, 0, 1, 0, true, 't0p1', { legByes: 1 }],
    ['3 leg-byes', bye(3, 'LEG_BYE'), 3, 0, 1, 0, true, 't0p1', { legByes: 3 }],
    ['4 leg-byes', bye(4, 'LEG_BYE'), 4, 0, 1, 0, true, 't0p0', { legByes: 4 }],
  ] as [string, Outcome, number, number, number, number, boolean, string, object][])('%s', (_l, ball, total, batterRuns, faced, charged, legal, nextStriker, extrasLine) => {
    const { state, live, applied, card } = run([ball]);
    expect([state.runs, state.extras]).toEqual([total, total - batterRuns]);
    expect(state.batters.t0p0).toMatchObject({ runs: batterRuns, balls: faced });
    expect(state.bowlers.t1p7).toMatchObject({ runs: charged, balls: legal ? 1 : 0 });
    expect([applied.isLegal, state.legalBalls]).toEqual([legal, legal ? 1 : 0]);
    expect(live.striker!.id).toBe(nextStriker);
    expect(card().extras).toMatchObject({ total: total - batterRuns, ...extrasLine });
  });
  it('the bowling card counts wides and no-balls as deliveries; their runs are charged and shown as extras', () => {
    const { card } = run([wide(0, true), wide(1), noBall(4), noBall(), bat(1)]);
    const bowler = card().bowling[0];
    expect(bowler).toMatchObject({ wides: 2, noBalls: 2, runs: 5 + 2 + 5 + 1 + 1, balls: 1 });
    expect(card().extras).toMatchObject({ wides: 7, noBalls: 2, total: 9 });
  });
  it('rejects runs off the bat on a wide, bye or leg-bye, and extras without a type', () => {
    for (const o of [outcome({ extraType: 'WIDE', extras: 1, batterRuns: 1 }), outcome({ extraType: 'BYE', extras: 1, batterRuns: 1, runsRun: 1 }), outcome({ extras: 2, runsRun: 2 }), outcome({ extraType: 'NO_BALL', extras: 0 })]) {
      expect(() => run([o])).toThrow(/Invalid outcome/);
    }
  });
});

describe('legal deliveries and overs (Parts 7 and 8)', () => {
  it('legal, wide, legal, no-ball, legal: 3 legal balls, 0.3 overs, 5 deliveries in the over', () => {
    const { state, live } = run([bat(0), wide(), bat(0), noBall(), bat(0)]);
    expect([state.legalBalls, live.overs, live.thisOver.length, live.currentOver]).toEqual([3, '0.3', 5, 1]);
    expect(live.thisOver.map((b) => b.label)).toEqual(['•', 'wd', '•', 'nb', '•']);
  });
  it.each([[0, '0.0'], [1, '0.1'], [2, '0.2'], [5, '0.5'], [6, '1.0'], [7, '1.1'], [12, '2.0'], [119, '19.5'], [120, '20.0']])('%i legal balls is %s overs', (balls, text) => {
    expect(oversText(balls)).toBe(text);
  });
  it('an over completes only on its sixth legal ball, however many wides and no-balls come first', () => {
    const script = [wide(), noBall(), wide(), bat(0), bat(0), noBall(), bat(0), bat(0), wide(), bat(0)];
    const before = run(script);
    expect([before.state.legalBalls, before.state.bowlerId, before.live.overComplete]).toEqual([5, 't1p7', false]);
    const after = run([...script, bat(0)]);
    expect([after.state.legalBalls, after.state.bowlerId, after.live.overComplete, after.applied.overComplete, after.live.overs]).toEqual([6, null, true, true, '1.0']);
  });
  it('positions: a wide keeps the ball number; each legal ball advances it', () => {
    const positions = [bat(0), wide(), bat(0)].map((_, i, all) => run(all.slice(0, i + 1)).applied.overDisplay);
    expect(positions).toEqual(['0.1', '0.2', '0.2']);
  });
  it('remaining balls and overs limit in a chase', () => {
    const s = setup(2);
    const first = run(Array(12).fill(bat(1)), s).state;
    const chase = run([bat(4), wide(), bat(1)], s, nextInnings(s, first));
    expect(chase.live).toMatchObject({ target: 13, oversLimit: 2, overs: '0.2', required: { runs: 7, balls: 10, runRate: 4.2 } });
  });
});

describe('strike rotation (Part 9)', () => {
  it.each([
    ['1 run', [bat(1)], 't0p1'], ['2 runs', [bat(2)], 't0p0'], ['3 runs', [bat(3)], 't0p1'], ['4', [bat(4)], 't0p0'], ['6', [bat(6)], 't0p0'],
    ['wide', [wide()], 't0p0'], ['wide + 1 run', [wide(1)], 't0p1'], ['no-ball', [noBall()], 't0p0'], ['no-ball + 1', [noBall(1)], 't0p1'],
    ['bye 1', [bye(1)], 't0p1'], ['leg-bye 2', [bye(2, 'LEG_BYE')], 't0p0'], ['overthrows: 1 run + 4', [bat(5, 1)], 't0p1'],
    ['end of over, dot', Array(6).fill(bat(0)), 't0p1'], ['end of over, single on the last ball', [...Array(5).fill(bat(0)), bat(1)], 't0p0'],
    ['end of over, 3 on the last ball', [...Array(5).fill(bat(0)), bat(3)], 't0p0'], ['end of over after a wide on ball 6', [...Array(5).fill(bat(0)), wide(), bat(0)], 't0p1'],
  ] as [string, Outcome[], string][])('%s: %s faces next', (_l, script, striker) => {
    expect(run(script).live.striker!.id).toBe(striker);
  });
});

describe('wickets (Part 10)', () => {
  it.each(['BOWLED', 'CAUGHT', 'LBW', 'STUMPED'] as const)('%s: one wicket, credited to the bowler, next batter in on strike', (type) => {
    const { state, live, card } = run([wicket(type)]);
    expect([state.wickets, state.runs, state.bowlers.t1p7.wickets]).toEqual([1, 0, 1]);
    expect([live.striker!.id, live.nonStriker!.id]).toEqual(['t0p2', 't0p1']);
    const c = card();
    expect(c.batting.find((b) => b.id === 't0p0')).toMatchObject({ out: true, batting: false, balls: 1 });
    expect(c.fallOfWickets).toEqual([{ wicket: 1, runs: 0, overs: '0.1', name: c.batting[0].name }]);
  });
  it('dismissal descriptions', () => {
    const text = (o: Outcome) => run([o]).card().batting.find((b) => b.id === 't0p0')!.dismissal;
    const bowler = TEAMS[1].players[7][0];
    expect(text(wicket('BOWLED'))).toBe(`b ${bowler}`);
    expect(text(wicket('LBW'))).toBe(`lbw b ${bowler}`);
    expect(text(wicket('CAUGHT'))).toBe(`c ${TEAMS[1].players[3][0]} b ${bowler}`);
    expect(text(wicket('CAUGHT', { fielderId: 't1p7' }))).toBe(`c & b ${bowler}`);
    expect(text(wicket('STUMPED'))).toBe(`st ${TEAMS[1].players[10][0]} b ${bowler}`);
    expect(text(wicket('RUN_OUT'))).toBe(`run out (${TEAMS[1].players[3][0]})`);
  });
  it('run out: never credited to the bowler; completed runs count; the right batter leaves', () => {
    const striker0 = run([wicket('RUN_OUT')]);
    expect([striker0.state.wickets, striker0.state.bowlers.t1p7.wickets, striker0.state.runs]).toEqual([1, 0, 0]);
    expect([striker0.live.striker!.id, striker0.live.nonStriker!.id]).toEqual(['t0p1', 't0p2']);
    // One run completed, then the non-striker (now at the striker's end after crossing) is run out going for a second.
    const nonStriker1 = run([wicket('RUN_OUT', { dismissedId: 't0p1', batterRuns: 1, runsRun: 1 })]);
    expect([nonStriker1.state.runs, nonStriker1.state.batters.t0p0.runs, nonStriker1.state.bowlers.t1p7]).toEqual([1, 1, expect.objectContaining({ runs: 1, wickets: 0 })]);
    expect([nonStriker1.live.striker!.id, nonStriker1.live.nonStriker!.id].sort()).toEqual(['t0p0', 't0p2']);
    expect(nonStriker1.card().batting.find((b) => b.id === 't0p1')).toMatchObject({ out: true, balls: 0 });
  });
  it('a run-out is possible on a no-ball, a free hit and a wide; the delivery stays illegal', () => {
    for (const [o, legal] of [[wicket('RUN_OUT', { extraType: 'NO_BALL', extras: 1 }), false], [wicket('RUN_OUT', { extraType: 'WIDE', extras: 1 }), false]] as const) {
      const { state } = run([o]);
      expect([state.wickets, state.legalBalls === 1, state.bowlers.t1p7.wickets]).toEqual([1, legal, 0]);
    }
    const free = run([noBall(), wicket('RUN_OUT')]);
    expect(free.state.wickets).toBe(1);
  });
  it('stumped off a wide: one wide run, not a legal ball, not faced, wicket to the bowler', () => {
    const { state, card } = run([wicket('STUMPED', { extraType: 'WIDE', extras: 1 })]);
    expect([state.runs, state.legalBalls, state.batters.t0p0.balls, state.bowlers.t1p7.wickets, state.bowlers.t1p7.runs]).toEqual([1, 0, 0, 1, 1]);
    expect(card().batting.find((b) => b.id === 't0p0')!.dismissal).toMatch(/^st /);
  });
  it.each([
    ['bowled off a no-ball', wicket('BOWLED', { extraType: 'NO_BALL', extras: 1 })], ['caught off a no-ball', wicket('CAUGHT', { extraType: 'NO_BALL', extras: 1 })],
    ['lbw off a no-ball', wicket('LBW', { extraType: 'NO_BALL', extras: 1 })], ['stumped off a no-ball', wicket('STUMPED', { extraType: 'NO_BALL', extras: 1 })],
    ['bowled off a wide', wicket('BOWLED', { extraType: 'WIDE', extras: 1 })], ['caught off a wide', wicket('CAUGHT', { extraType: 'WIDE', extras: 1 })],
    ['lbw off a wide', wicket('LBW', { extraType: 'WIDE', extras: 1 })], ['stumped off a wide that went for more', wicket('STUMPED', { extraType: 'WIDE', extras: 2, runsRun: 1 })],
    ['caught with a run completed', wicket('CAUGHT', { batterRuns: 1, runsRun: 1 })], ['bowled with byes', wicket('BOWLED', { extraType: 'BYE', extras: 1, runsRun: 1 })],
    ['lbw with a leg-bye', wicket('LBW', { extraType: 'LEG_BYE', extras: 1, runsRun: 1 })], ['the non-striker bowled', wicket('BOWLED', { dismissedId: 't0p1' })],
    ['a batter not at the crease', wicket('RUN_OUT', { dismissedId: 't0p5' })], ['a catch without a fielder', wicket('CAUGHT', { fielderId: null })],
    ['caught by a batter', wicket('CAUGHT', { fielderId: 't0p6' })], ['a fielder on a bowled', wicket('BOWLED', { fielderId: FIELDER })],
    ['an unknown fielder', wicket('RUN_OUT', { fielderId: 'nobody' })], ['a dismissed batter but no wicket', outcome({ dismissedId: 't0p0' })],
  ])('rejects %s', (_l, o) => { expect(() => run([o])).toThrow(/Invalid outcome/); });
  it('rejects anything but a run-out on a free hit', () => {
    for (const t of ['BOWLED', 'CAUGHT', 'LBW', 'STUMPED'] as const) expect(() => run([noBall(), wicket(t)])).toThrow(/only a run-out/);
  });
  it('a wicket on the last ball of an over: the new batter is at the striker\'s end, the other batter faces the next over', () => {
    const { live } = run([...Array(5).fill(bat(0)), wicket('CAUGHT')]);
    expect([live.striker!.id, live.nonStriker!.id]).toEqual(['t0p1', 't0p2']);
  });
  it('batters come in in batting order and a dismissed batter never bats again', () => {
    const { state } = run([wicket('BOWLED'), wicket('BOWLED', { dismissedId: 't0p2' }), bat(1), wicket('BOWLED', { dismissedId: 't0p1' })]);
    expect([state.wickets, state.nextBatter, state.strikerId, state.nonStrikerId]).toEqual([3, 5, 't0p4', 't0p3']);
    expect(() => run([wicket('BOWLED'), wicket('RUN_OUT', { dismissedId: 't0p0' })])).toThrow(/not at the crease/);
  });
});

describe('batter and bowler figures (Parts 11 and 12)', () => {
  const innings = () => run([
    bat(4), bat(1), bye(1), bat(6), wide(), noBall(4), bat(0), bat(2), // over 1: t1p7
    bat(0), bat(0), bat(0), bat(0), bye(4), wicket('BOWLED', { dismissedId: 't0p1' }), // over 2 (t1p8), t0p1 facing: maiden despite the byes, and a wicket
    bat(1), wicket('RUN_OUT', { dismissedId: 't0p2' }), bat(3), // over 3 (t1p9), t0p0 facing: run out is not the bowler's
  ]);
  it('batting: runs, balls faced (no-balls count, wides do not), fours, sixes, strike rate', () => {
    const c = innings().card();
    const row = (id: string) => c.batting.find((b) => b.id === id)!;
    // t0p0: 4, 1, 6, nb+4 (faced, a four), 0, 2 in over 1; 1 and 3 in over 3.
    expect(row('t0p0')).toMatchObject({ runs: 21, balls: 8, fours: 2, sixes: 1, strikeRate: 262.5, out: false });
    // t0p1: faced the bye in over 1 and all six balls of over 2 (7 in all), scoring nothing, then bowled.
    expect(row('t0p1')).toMatchObject({ runs: 0, balls: 7, fours: 0, sixes: 0, strikeRate: 0, out: true, dismissal: expect.stringMatching(/^b /) });
    // t0p2: run out off the one ball faced.
    expect(row('t0p2')).toMatchObject({ runs: 0, balls: 1, out: true, dismissal: expect.stringMatching(/^run out/) });
  });
  it('bowling: overs in cricket notation, runs charged, wickets, maidens, economy from legal balls', () => {
    const c = innings().card();
    const row = (id: string) => c.bowling.find((b) => b.id === id)!;
    expect(row('t1p7')).toMatchObject({ overs: '1.0', balls: 6, runs: 4 + 1 + 6 + 1 + 5 + 2, wickets: 0, maidens: 0, wides: 1, noBalls: 1, economy: 19 });
    expect(row('t1p8')).toMatchObject({ overs: '1.0', runs: 0, wickets: 1, maidens: 1 });
    expect(row('t1p9')).toMatchObject({ overs: '0.3', balls: 3, runs: 4, wickets: 0, economy: 8 });
    expect(c).toMatchObject({ runs: 28, wickets: 2, overs: '2.3', extras: { total: 1 + 1 + 1 + 4, byes: 5, wides: 1, noBalls: 1, legByes: 0 } });
    expect(c.bowling.reduce((t, b) => t + b.runs, 0) + c.extras.byes + c.extras.legByes).toBe(c.runs);
  });
  it('economy uses balls, not decimal overs: 9 runs off 1.3 overs is 6.00 (not 6.92)', () => {
    // t1p7 bowls overs 1 and 3: 6 + 3 legal balls, one run each.
    const { card } = run([...Array(6).fill(bat(1)), ...Array(6).fill(bat(0)), ...Array(3).fill(bat(1))], setup(), undefined, ['t1p7', 't1p8']);
    expect(card().bowling.find((b) => b.id === 't1p7')).toMatchObject({ overs: '1.3', balls: 9, runs: 9, economy: 6 });
  });
  it('no division by zero: a batter yet to face and a bowler yet to bowl a legal ball', () => {
    const c = run([wide()]).card();
    expect(c.batting.find((b) => b.id === 't0p0')!.strikeRate).toBe(0);
    expect(c.bowling[0]).toMatchObject({ balls: 0, economy: 0, overs: '0.0' });
  });
});

describe('innings and result (Part 13)', () => {
  const first = (s: MatchSetup, script: Outcome[] = Array(s.oversLimit * 6).fill(bat(1))) => run(script, s).state;
  it('the first innings ends at the overs limit; the match is not over', () => {
    const st = first(setup(1));
    expect([st.inningsComplete, st.matchComplete, st.result, st.runs]).toEqual([true, false, null, 6]);
  });
  it('the second innings: teams swap, totals are separate, target is first innings + 1', () => {
    const s = setup(1);
    const two = nextInnings(s, first(s));
    expect(toLiveState(s, two)).toMatchObject({ innings: 2, battingTeamId: 't1', bowlingTeamId: 't0', runs: 0, wickets: 0, target: 7, firstInnings: { teamId: 't0', runs: 6, overs: '1.0' } });
  });
  it('all out at ten wickets ends the innings; no eleventh ball', () => {
    const s = setup(5);
    let state = startInnings(s, 1);
    for (let i = 0; i < 10; i++) {
      if (!state.bowlerId) state = beginOver(s, state, BOWLERS[Math.floor(state.legalBalls / 6)]);
      state = applyDelivery(s, state, wicket('BOWLED', { dismissedId: state.strikerId })).state;
    }
    expect([state.wickets, state.inningsComplete, state.legalBalls]).toEqual([10, true, 10]);
    expect(() => applyDelivery(s, beginOver(s, { ...state, bowlerId: null }, 't1p9'), bat(1))).toThrow(/Innings is complete/);
  });
  it('a chase ends the moment the target is passed, even on a wide', () => {
    const s = setup(1);
    const chase = run([bat(6), wide()], s, nextInnings(s, first(s)));
    expect(chase.state).toMatchObject({ runs: 7, inningsComplete: true, matchComplete: true, winnerTeamId: 't1', result: `${TEAMS[1].name} won by 10 wickets` });
  });
  it.each([
    ['defended', [bat(1), bat(1), bat(0), bat(0), bat(0), bat(0)], `${TEAMS[0].name} won by 4 runs`],
    ['tied', [bat(6), bat(0), bat(0), bat(0), bat(0), bat(0)], 'Match tied'],
    ['won by wickets', [wicket('BOWLED', { dismissedId: 't1p0' }), bat(6), bat(1)], `${TEAMS[1].name} won by 9 wickets`],
  ] as [string, Outcome[], string][])('result when %s', (_l, script, result) => {
    const s = setup(1);
    const two = nextInnings(s, first(s));
    // Second innings ids: the chasing side is t1, the fielding side t0.
    const swap = (o: Outcome): Outcome => ({ ...o, fielderId: o.fielderId?.replace('t1', 't0') ?? null });
    let st = beginOver(s, two, 't0p7');
    for (const o of script.map(swap)) st = applyDelivery(s, st, o).state;
    expect(st.result).toBe(result);
  });
  it('the first innings cannot be continued, nor a second innings started early', () => {
    const s = setup(1);
    const done = first(s);
    expect(() => applyDelivery(s, beginOver(s, { ...done, bowlerId: null }, 't1p8'), bat(1))).toThrow(/Innings is complete/);
    expect(() => nextInnings(s, run([bat(1)], s).state)).toThrow(/not complete/);
  });
});

describe('stored deliveries (Part 14)', () => {
  let app: Awaited<ReturnType<typeof boot>>;
  beforeAll(async () => { app = await boot(); });
  afterAll(() => app.close());
  const counts = async (matchId: string) => {
    const [balls, state, innings] = await Promise.all([prisma.ball.count({ where: { matchId } }), prisma.matchState.findUniqueOrThrow({ where: { matchId } }), prisma.matchInnings.findMany({ where: { matchId } })]);
    return { balls, lastSeq: state.lastSeq, innings: innings.map((i) => [i.number, i.runs, i.wickets, i.legalBalls]) };
  };

  it('every stored record agrees: balls, innings totals, live state, scorecard', async () => {
    const id = await newMatch({ overs: 2, live: true });
    const live = await loadLiveMatch(id);
    // After the wide with one run (ball 2) the batters have swapped ends: the first non-striker is on strike for ball 5.
    const onStrike = live.state.nonStrikerId;
    const keeper = live.setup.teams[1].players[10].id;
    await play(id, [bat(4), wide(1), noBall(6), bye(2), outcome({ wicketType: 'STUMPED', dismissedId: onStrike, fielderId: keeper, extraType: 'WIDE', extras: 1 }), bat(1), bat(3), bat(0)]);
    const balls = await prisma.ball.findMany({ where: { matchId: id }, orderBy: { seq: 'asc' } });
    const inn = await prisma.matchInnings.findUniqueOrThrow({ where: { matchId_number: { matchId: id, number: 1 } } });
    const state = await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } });
    expect(inn).toMatchObject({ runs: balls.reduce((t, b) => t + b.totalRuns, 0), wickets: 1, legalBalls: balls.filter((b) => b.isLegal).length });
    expect([inn.runs, inn.legalBalls]).toEqual([4 + 2 + 7 + 2 + 1 + 1 + 3 + 0, 5]);
    expect(state.live).toEqual(balls.at(-1)!.stateAfter);
    expect(balls.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const card = (await app.call('GET', `/api/matches/${id}/scorecard`)).body.scorecard.innings[0];
    expect(card).toMatchObject({ runs: inn.runs, wickets: 1, legalBalls: 5, overs: '0.5', extras: { total: 2 + 1 + 2 + 1, wides: 3, noBalls: 1, byes: 2 } });
    expect((state.live as { overs: string }).overs).toBe('0.5');
  });
  it('the same delivery sent twice at once is stored once', async () => {
    const id = await newMatch({ live: true });
    const live = await loadLiveMatch(id);
    const results = await Promise.all([playDelivery(live, null, bat(4)), playDelivery(live, null, bat(4))]);
    expect(results.map((r) => ('stopped' in r ? r.stopped : 'played')).sort()).toEqual(['STALE', 'played']);
    expect(await counts(id)).toMatchObject({ balls: 1, lastSeq: 1, innings: [[1, 4, 0, 1]] });
    // Replaying a stale copy later is refused too.
    expect(await playDelivery(live, null, bat(6))).toEqual({ stopped: 'STALE' });
    expect((await counts(id)).balls).toBe(1);
  });
  it('an invalid delivery or player changes nothing', async () => {
    const id = await newMatch({ live: true });
    await play(id, [bat(1)]);
    const before = await counts(id);
    const live = await loadLiveMatch(id);
    const batting = live.setup.teams[0].players[5].id;
    for (const bad of [outcome({ wicketType: 'CAUGHT', dismissedId: live.state.strikerId, fielderId: batting }), outcome({ batterRuns: -1 }), outcome({ wicketType: 'RUN_OUT', dismissedId: 'not-a-player', runOutCrossed: true })]) {
      await expect(playDelivery(live, null, bad)).rejects.toThrow(/Invalid outcome/);
    }
    expect(await counts(id)).toEqual(before);
  });
  it('a failure halfway through a delivery rolls the whole delivery back', async () => {
    const id = await newMatch({ live: true });
    await play(id, [bat(2), bat(2)]);
    const before = await counts(id);
    const live = await loadLiveMatch(id);
    // The ball row is written first; removing the innings row makes the next write in the same transaction fail.
    const saved = await prisma.matchInnings.findUniqueOrThrow({ where: { matchId_number: { matchId: id, number: 1 } } });
    await prisma.matchInnings.delete({ where: { id: saved.id } });
    await expect(playDelivery(live, null, bat(6))).rejects.toThrow();
    expect(await prisma.ball.count({ where: { matchId: id } })).toBe(before.balls);
    expect((await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } })).lastSeq).toBe(before.lastSeq);
    await prisma.matchInnings.create({ data: saved });
    expect(await counts(id)).toEqual(before);
  });
  it('a finished match takes no more deliveries', async () => {
    const id = await newMatch({ overs: 1, live: true });
    await prisma.match.update({ where: { id }, data: { status: 'COMPLETED' } });
    expect(await playDelivery(await loadLiveMatch(id), null, bat(1))).toEqual({ stopped: 'NOT_LIVE' });
    expect((await counts(id)).balls).toBe(0);
  });
  it('the simulator writes through the same rules: a whole generated match is consistent in the database', async () => {
    const id = await newMatch({ overs: 2, live: true, seed: 2024 });
    let current = await loadLiveMatch(id);
    for (let i = 0; i < 400 && !current.state.matchComplete; i++) {
      const r = await playDelivery(current, null);
      if ('stopped' in r) throw new Error(r.stopped);
      current = r.match;
    }
    expect(current.state.matchComplete).toBe(true);
    const match = await prisma.match.findUniqueOrThrow({ where: { id }, include: { innings: { orderBy: { number: 'asc' } } } });
    expect([match.status, match.result]).toEqual(['COMPLETED', current.state.result]);
    const card = (await app.call('GET', `/api/matches/${id}/scorecard`)).body.scorecard;
    for (const [i, inn] of match.innings.entries()) {
      expect(card.innings[i]).toMatchObject({ runs: inn.runs, wickets: inn.wickets, legalBalls: inn.legalBalls, complete: true });
      expect(inn.completed).toBe(true);
    }
    expect(match.innings[1].target).toBe(match.innings[0].runs + 1);
    expect(await loadLiveMatch(id).then((l) => l.state)).toEqual(current.state);
  });
});
