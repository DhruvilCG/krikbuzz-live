/**
 * Run-outs, with expected results taken from the MCC Laws of Cricket (2017 Code, 4th edition, 2026):
 *  - Law 30.2: a batter's ground is the one they are in; with neither batter in a ground, each ground belongs to the
 *    nearer batter. Before the batters cross, each is nearer the end they left; after crossing, the end they are running to.
 *  - Law 38.1: the batter whose ground is at the broken wicket is out.
 *  - Law 38 "Runs scored": the run in progress is not scored; completed runs and penalties (wide, no-ball) stand.
 *  - Law 38 "Bowler does not get credit".
 *  - Law 18.12.1 (with 18.12.1.2, run out): "the not out batter shall return to the wicket they have left but only if
 *    the batters had not already crossed at the instant of the incident causing the dismissal."
 *    The incoming batter therefore takes the other end.
 *  - Laws 21 and 22: a batter can be run out off a no-ball and off a wide.
 *
 * Batting side t0 in batting order: A = t0p0 (on strike), B = t0p1 (non-striker), C = t0p2 (next in). Bowler t1p7.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyDelivery, beginOver, nextInnings, replayDeliveries, startInnings, toLiveState, type EngineState, type MatchSetup, type Outcome, type SimTeam, type StoredDelivery } from '../src/engine/scoring';
import { PRESETS } from '../src/config/probabilities';
import { TEAMS, ROLES } from '../src/prisma/seedData';
import { loadLiveMatch, playDelivery, stepDelivery, type LiveMatch } from '../src/services/simulator/deliveryService';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch, outcome, play } from './helpers';

const team = (i: number): SimTeam => ({
  id: `t${i}`, name: TEAMS[i].name,
  players: TEAMS[i].players.map(([name, role, hand, bowlingStyle, battingSkill, bowlingSkill], k) => ({ id: `t${i}p${k}`, name, role: ROLES[role], hand: hand === 'L' ? 'LEFT' : 'RIGHT', bowlingStyle, battingSkill, bowlingSkill })),
});
const setup = (oversLimit = 20): MatchSetup => ({ matchId: 'm', oversLimit, teams: [team(0), team(1)] });
const A = 't0p0', B = 't0p1', C = 't0p2';

function run(script: Outcome[], s = setup(), start?: EngineState) {
  let state = start ?? startInnings(s, 1);
  for (const o of script) {
    if (!state.bowlerId) state = beginOver(s, state, ['t1p7', 't1p8'][Math.floor(state.legalBalls / 6) % 2].replace('t1', `t${2 - state.innings}`));
    state = applyDelivery(s, state, o).state;
  }
  return { state, live: toLiveState(s, state) };
}
const dot = () => outcome();
/** Run out of `who` after `completed` runs, while going for another one. */
const runOut = (who: string, completed: number, crossed: boolean, extra: Partial<Outcome> = {}) =>
  outcome({ wicketType: 'RUN_OUT', dismissedId: who, fielderId: 't1p3', batterRuns: completed, runsRun: completed, runOutCrossed: crossed, ...extra } as Partial<Outcome>);

interface Expect { runs: number; out: string; striker: string; nonStriker: string; legal: number; wickets?: number }
const check = (script: Outcome[], e: Expect, s = setup()) => {
  const { state, live } = run(script, s);
  expect({ runs: state.runs, wickets: state.wickets, legal: state.legalBalls, striker: live.striker?.id, nonStriker: live.nonStriker?.id })
    .toEqual({ runs: e.runs, wickets: e.wickets ?? 1, legal: e.legal, striker: e.striker, nonStriker: e.nonStriker });
  expect(state.batters[e.out]).toBeDefined();
  expect([state.strikerId, state.nonStrikerId]).not.toContain(e.out);
  expect(state.bowlers.t1p7.wickets).toBe(0);
  return state;
};

describe('run-outs by the Laws (engine)', () => {
  // A on strike at the striker's end, B at the non-striker's end; going for the first run.
  it('1. crossed: A runs past B and is out at the non-striker end; B stays at the striker end and faces', () => {
    check([runOut(A, 0, true)], { runs: 0, out: A, striker: B, nonStriker: C, legal: 1 });
  });
  it('2. not crossed: A is sent back and out at the striker end; B returns to the non-striker end; C faces', () => {
    check([runOut(A, 0, false)], { runs: 0, out: A, striker: C, nonStriker: B, legal: 1 });
  });
  it('3. no run attempted: A out of the crease, wicket broken at the striker end; C comes in on strike', () => {
    check([runOut(A, 0, false)], { runs: 0, out: A, striker: C, nonStriker: B, legal: 1 });
  });
  // One run completed (A now at the non-striker end, B at the striker end); going for the second.
  it('4a. one run completed, out going for the second, crossed: B is out at the non-striker end; A stays at the striker end', () => {
    const st = check([runOut(B, 1, true)], { runs: 1, out: B, striker: A, nonStriker: C, legal: 1 });
    expect(st.batters[A].runs).toBe(1);
  });
  it('4b. one run completed, out going for the second, not crossed: A is out at the non-striker end; B returns to the striker end', () => {
    check([runOut(A, 1, false)], { runs: 1, out: A, striker: B, nonStriker: C, legal: 1 });
  });
  it('5. wide, B sent back and run out at the non-striker end (not crossed): 1 wide stands, not a legal ball, A faces again', () => {
    const st = check([runOut(B, 0, false, { batterRuns: 0, runsRun: 0, extraType: 'WIDE', extras: 1 })], { runs: 1, out: B, striker: A, nonStriker: C, legal: 0 });
    expect([st.batters[A].balls, st.bowlers.t1p7.runs]).toEqual([0, 1]);
  });
  it('6. no-ball, one run off the bat then out going for a second, crossed: A out at the striker end; no-ball + 1 stand; C faces the free hit', () => {
    const st = check([runOut(A, 1, true, { extraType: 'NO_BALL', extras: 1 })], { runs: 2, out: A, striker: C, nonStriker: B, legal: 0 });
    expect([st.batters[A].runs, st.batters[A].balls, st.freeHit]).toEqual([1, 1, true]);
  });
  it('7. striker run out: covered by 1, 2, 3, 4b and 6 (A dismissed)', () => {
    check([runOut(A, 2, true)], { runs: 2, out: A, striker: B, nonStriker: C, legal: 1 });
    check([runOut(A, 2, false)], { runs: 2, out: A, striker: C, nonStriker: B, legal: 1 });
  });
  it('8. non-striker run out on the first run: crossed, B out at the striker end and C faces; not crossed, B out at the non-striker end and A faces', () => {
    check([runOut(B, 0, true)], { runs: 0, out: B, striker: C, nonStriker: A, legal: 1 });
    check([runOut(B, 0, false)], { runs: 0, out: B, striker: A, nonStriker: C, legal: 1 });
  });
  it('9. last legal ball of the over: the new over starts from the other end, so the batter at the non-striker end faces it', () => {
    const five = Array(5).fill(dot());
    // Not crossed: C comes in at the striker end, then ends change for the new over: B faces.
    check([...five, runOut(A, 0, false)], { runs: 0, out: A, striker: B, nonStriker: C, legal: 6 });
    // Crossed: B is at the striker end, C at the non-striker end; the new over is faced by C.
    check([...five, runOut(A, 0, true)], { runs: 0, out: A, striker: C, nonStriker: B, legal: 6 });
  });
  it('10. the tenth wicket by run out: completed runs count and the innings ends; a chase that falls short is lost', () => {
    const s = setup(5);
    let state = startInnings(s, 1);
    for (let i = 0; i < 9; i++) {
      if (!state.bowlerId) state = beginOver(s, state, ['t1p7', 't1p8'][Math.floor(state.legalBalls / 6) % 2]);
      state = applyDelivery(s, state, outcome({ wicketType: 'BOWLED', dismissedId: state.strikerId })).state;
    }
    if (!state.bowlerId) state = beginOver(s, state, 't1p8');
    const last = applyDelivery(s, state, runOut(state.nonStrikerId, 1, false)).state;
    expect([last.runs, last.wickets, last.inningsComplete, last.matchComplete]).toEqual([1, 10, true, false]);
    // Second innings, chasing 2: all out for 0, the tenth wicket a run-out, so the side that batted first wins by 1 run.
    let chase = beginOver(s, nextInnings(s, last), 't0p7');
    for (let i = 0; i < 9; i++) {
      if (!chase.bowlerId) chase = beginOver(s, chase, ['t0p7', 't0p8'][Math.floor(chase.legalBalls / 6) % 2]);
      chase = applyDelivery(s, chase, outcome({ wicketType: 'BOWLED', dismissedId: chase.strikerId })).state;
    }
    if (!chase.bowlerId) chase = beginOver(s, chase, 't0p8');
    const end = applyDelivery(s, chase, outcome({ wicketType: 'RUN_OUT', dismissedId: chase.strikerId, fielderId: 't0p3', runOutCrossed: true } as Partial<Outcome>)).state;
    expect([end.runs, end.wickets, end.inningsComplete, end.matchComplete, end.winnerTeamId]).toEqual([0, 10, true, true, 't0']);
    expect(end.result).toBe(`${TEAMS[0].name} won by 1 run`);
  });
  it('the crossing fact is only accepted on a run-out', () => {
    expect(() => run([outcome({ batterRuns: 1, runsRun: 1, runOutCrossed: true } as Partial<Outcome>)])).toThrow(/Invalid outcome/);
    expect(() => run([outcome({ wicketType: 'BOWLED', dismissedId: A, runOutCrossed: false } as Partial<Outcome>)])).toThrow(/Invalid outcome/);
  });
  it('stored deliveries from before crossing was recorded (null) replay exactly as they were scored: as crossed', () => {
    const s = setup();
    const stored = (o: Outcome): StoredDelivery => ({ ...o, innings: 1, bowlerId: 't1p7' });
    for (const [who, done] of [[A, 0], [B, 1], [A, 2]] as const) {
      const legacy = replayDeliveries(s, [stored({ ...runOut(who, done, true), runOutCrossed: null }), stored(dot())]);
      const asScoredThen = replayDeliveries(s, [stored(runOut(who, done, true)), stored(dot())]);
      expect(legacy).toEqual(asScoredThen);
    }
  });
});

describe('run-outs through the database', () => {
  let app: Awaited<ReturnType<typeof boot>>;
  beforeAll(async () => { app = await boot(); });
  afterAll(() => app.close());

  it.each([
    ['not crossed, striker out', false, 'striker', 'incoming'],
    ['crossed, striker out', true, 'striker', 'survivor'],
    ['not crossed, non-striker out', false, 'nonStriker', 'survivor'],
    ['crossed, non-striker out', true, 'nonStriker', 'incoming'],
  ] as const)('%s: stored, next ball faced by the right batter, scorecard and replay agree', async (_l, crossed, who, nextFaces) => {
    const id = await newMatch({ live: true });
    const start = await loadLiveMatch(id);
    const [striker, nonStriker] = [start.state.strikerId, start.state.nonStrikerId];
    const out = who === 'striker' ? striker : nonStriker;
    const survivor = who === 'striker' ? nonStriker : striker;
    const incoming = start.setup.teams[0].players[2].id;
    const fielder = start.setup.teams[1].players[3].id;
    await play(id, [outcome({ wicketType: 'RUN_OUT', dismissedId: out, fielderId: fielder, runOutCrossed: crossed } as Partial<Outcome>), outcome({ batterRuns: 2, runsRun: 2 })]);
    const balls = await prisma.ball.findMany({ where: { matchId: id }, orderBy: { seq: 'asc' } });
    expect(balls[0]).toMatchObject({ isWicket: true, wicketType: 'RUN_OUT', dismissedId: out, runOutCrossed: crossed, totalRuns: 0, isLegal: true });
    // The ball after the run-out is faced by the batter the Laws put at the striker's end.
    expect(balls[1].strikerId).toBe(nextFaces === 'incoming' ? incoming : survivor);
    expect(balls[1].nonStrikerId).toBe(nextFaces === 'incoming' ? survivor : incoming);
    const card = (await app.call('GET', `/api/matches/${id}/scorecard`)).body.scorecard.innings[0];
    expect(card).toMatchObject({ runs: 2, wickets: 1, legalBalls: 2 });
    expect(card.batting.find((r: { id: string }) => r.id === out)).toMatchObject({ out: true, dismissal: expect.stringMatching(/^run out/) });
    expect(card.fallOfWickets).toEqual([expect.objectContaining({ wicket: 1, runs: 0, overs: '0.1' })]);
    expect(card.bowling[0].wickets).toBe(0);
    // Rebuilding the match from the stored deliveries gives the same positions.
    const rebuilt = await loadLiveMatch(id);
    expect([rebuilt.state.strikerId, rebuilt.state.nonStrikerId]).toEqual([balls[1].strikerId, balls[1].nonStrikerId]);
    const state = await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } });
    expect(state.live).toEqual(balls[1].stateAfter);
  });
  it('a legacy row (crossing NULL, scored under the old crossed rule) still replays to exactly what was stored', async () => {
    const id = await newMatch({ live: true });
    const start = await loadLiveMatch(id);
    // Scored as the old code did (crossed), then the column emptied as it is on rows stored before the migration.
    await play(id, [runOut(start.state.strikerId, 0, true, { fielderId: start.setup.teams[1].players[3].id }), outcome({ batterRuns: 1, runsRun: 1 }), outcome()]);
    await prisma.ball.updateMany({ where: { matchId: id, seq: 1 }, data: { runOutCrossed: null } });
    expect((await prisma.ball.findFirstOrThrow({ where: { matchId: id, seq: 1 } })).runOutCrossed).toBeNull();
    const rebuilt = await loadLiveMatch(id);
    const last = await prisma.ball.findFirstOrThrow({ where: { matchId: id, seq: 3 } });
    expect(toLiveState(rebuilt.setup, rebuilt.state)).toEqual(last.stateAfter);
    // And the match carries on from the rebuilt state.
    const next = await playDelivery(rebuilt, null, outcome({ batterRuns: 2, runsRun: 2 }));
    expect('stopped' in next ? next.stopped : next.event.seq).toBe(4);
  });
});

describe('crossing is required on every new run-out', () => {
  it('the engine refuses a new run-out without it, a value that is not true or false, and the field on any other delivery', () => {
    const missing = { ...runOut(A, 0, true), runOutCrossed: undefined };
    const asNull = { ...runOut(A, 0, true), runOutCrossed: null };
    expect(() => run([missing])).toThrow('Invalid outcome: a run-out must record whether the batters had crossed');
    expect(() => run([asNull])).toThrow('Invalid outcome: a run-out must record whether the batters had crossed');
    for (const v of ['yes', 1, 0, 'false', {}]) expect(() => run([{ ...runOut(A, 0, true), runOutCrossed: v as never }])).toThrow('Invalid outcome: crossing must be true or false');
    for (const o of [outcome({ batterRuns: 1, runsRun: 1 }), outcome({ extraType: 'WIDE', extras: 1 }), outcome({ wicketType: 'BOWLED', dismissedId: A }), outcome({ wicketType: 'CAUGHT', dismissedId: A, fielderId: 't1p3' })]) {
      for (const v of [true, false]) expect(() => run([{ ...o, runOutCrossed: v }])).toThrow('Invalid outcome: crossing is only recorded for a run-out');
    }
    // Explicit values are accepted.
    expect(run([runOut(A, 0, true)]).state.wickets).toBe(1);
    expect(run([runOut(A, 0, false)]).state.wickets).toBe(1);
  });
  it('the simulator records it on every run-out it generates (the same function every new delivery goes through)', () => {
    const s = setup(10);
    let runOuts = 0;
    for (let seed = 1; seed <= 40; seed++) {
      let state = startInnings(s, 1);
      for (let seq = 1; !state.matchComplete && seq < 800; seq++) {
        const step = stepDelivery(s, state, seed * 104729, seq, PRESETS[seed % 3]);
        if (step.outcome.wicketType === 'RUN_OUT') { runOuts++; expect(typeof step.outcome.runOutCrossed).toBe('boolean'); }
        else expect(step.outcome.runOutCrossed ?? null).toBeNull();
        state = step.state;
      }
    }
    expect(runOuts).toBeGreaterThan(20);
  });
});

describe('the database path refuses run-outs without crossing, and stores nothing', () => {
  let app: Awaited<ReturnType<typeof boot>>;
  beforeAll(async () => { app = await boot(); });
  afterAll(() => app.close());
  it.each([
    ['a run-out without crossing', (l: LiveMatch) => ({ ...runOut(l.state.strikerId, 0, true, { fielderId: l.setup.teams[1].players[3].id }), runOutCrossed: undefined })],
    ['a run-out with crossing "yes"', (l: LiveMatch) => ({ ...runOut(l.state.strikerId, 0, true, { fielderId: l.setup.teams[1].players[3].id }), runOutCrossed: 'yes' as never })],
    ['a single carrying crossing false', () => outcome({ batterRuns: 1, runsRun: 1, runOutCrossed: false })],
  ] as [string, (l: LiveMatch) => Outcome][])('%s', async (_l, make) => {
    const id = await newMatch({ live: true });
    const { live } = await play(id, [outcome({ batterRuns: 1, runsRun: 1 })]);
    await expect(playDelivery(live, null, make(live))).rejects.toThrow(/Invalid outcome/);
    expect(await prisma.ball.count({ where: { matchId: id } })).toBe(1);
    expect((await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } })).lastSeq).toBe(1);
  });
});

describe('special run-outs through PostgreSQL', () => {
  let app: Awaited<ReturnType<typeof boot>>;
  beforeAll(async () => { app = await boot(); });
  afterAll(() => app.close());
  /** Plays one forced delivery through the real service and returns the new state. */
  const step = async (live: LiveMatch, o: Outcome) => { const r = await playDelivery(live, null, o); if ('stopped' in r) throw new Error(r.stopped); return r; };
  const start = async (overs = 5) => {
    const id = await newMatch({ overs, live: true });
    const live = await loadLiveMatch(id);
    const [bat, field] = live.setup.teams;
    return { id, live, a: live.state.strikerId, b: live.state.nonStrikerId, c: bat.players[2].id, fielder: field.players[3].id };
  };
  const card = async (id: string, innings = 1) => (await app.call('GET', `/api/matches/${id}/scorecard`)).body.scorecard.innings[innings - 1];
  const row = (c: { batting: { id: string }[] }, pid: string) => c.batting.find((r) => r.id === pid) as Record<string, unknown>;

  it('on a wide: B sent back and run out (not crossed); 1 wide, no legal ball, A faces the next ball', async () => {
    const m = await start();
    const r = await step(m.live, runOut(m.b, 0, false, { batterRuns: 0, runsRun: 0, extraType: 'WIDE', extras: 1, fielderId: m.fielder }));
    const ball = await prisma.ball.findFirstOrThrow({ where: { matchId: m.id, seq: 1 } });
    expect(ball).toMatchObject({ extraType: 'WIDE', extras: 1, batterRuns: 0, totalRuns: 1, isLegal: false, isWicket: true, wicketType: 'RUN_OUT', dismissedId: m.b, runOutCrossed: false, strikerId: m.a, nonStrikerId: m.b });
    await step(r.match, outcome());
    const next = await prisma.ball.findFirstOrThrow({ where: { matchId: m.id, seq: 2 } });
    expect([next.strikerId, next.nonStrikerId]).toEqual([m.a, m.c]);
    const inn = await prisma.matchInnings.findUniqueOrThrow({ where: { matchId_number: { matchId: m.id, number: 1 } } });
    expect([inn.runs, inn.wickets, inn.legalBalls]).toEqual([1, 1, 1]);
    const c = await card(m.id);
    expect(c).toMatchObject({ runs: 1, wickets: 1, legalBalls: 1, extras: { total: 1, wides: 1, noBalls: 0 } });
    expect(row(c, m.b)).toMatchObject({ out: true, balls: 0, dismissal: expect.stringMatching(/^run out/) });
    expect(row(c, m.a)).toMatchObject({ balls: 1 });
    expect(c.bowling[0]).toMatchObject({ wides: 1, runs: 1, wickets: 0 });
    expect(c.fallOfWickets).toEqual([expect.objectContaining({ wicket: 1, runs: 1, overs: '0.0' })]);
  });

  it('on a no-ball: 1 run off the bat, A out going for a second (crossed); 2 runs, no legal ball, C faces the free hit', async () => {
    const m = await start();
    const r = await step(m.live, runOut(m.a, 1, true, { extraType: 'NO_BALL', extras: 1, fielderId: m.fielder }));
    const ball = await prisma.ball.findFirstOrThrow({ where: { matchId: m.id, seq: 1 } });
    expect(ball).toMatchObject({ extraType: 'NO_BALL', extras: 1, batterRuns: 1, runsRun: 1, totalRuns: 2, isLegal: false, wicketType: 'RUN_OUT', dismissedId: m.a, runOutCrossed: true });
    await step(r.match, outcome());
    const next = await prisma.ball.findFirstOrThrow({ where: { matchId: m.id, seq: 2 } });
    expect([next.strikerId, next.nonStrikerId, next.isFreeHit]).toEqual([m.c, m.b, true]);
    const c = await card(m.id);
    expect(c).toMatchObject({ runs: 2, wickets: 1, legalBalls: 1, extras: { total: 1, noBalls: 1 } });
    expect(row(c, m.a)).toMatchObject({ out: true, runs: 1, balls: 1 });
    expect(c.bowling[0]).toMatchObject({ noBalls: 1, runs: 2, wickets: 0 });
    expect(c.fallOfWickets).toEqual([expect.objectContaining({ wicket: 1, runs: 2, overs: '0.0' })]);
  });

  it.each([
    ['not crossed: C comes in at the striker end, ends change, B faces the new over', false, 'b', 'c'],
    ['crossed: B ends up at the striker end, C at the other, ends change, C faces the new over', true, 'c', 'b'],
  ] as const)('on the last legal ball of an over, %s', async (_l, crossed, faces, other) => {
    const m = await start();
    let live = m.live;
    for (let i = 0; i < 5; i++) live = (await step(live, outcome())).match;
    const r = await step(live, runOut(m.a, 0, crossed, { fielderId: m.fielder }));
    expect(r.event).toMatchObject({ over: 1, ball: 6, overDisplay: '0.6', isLegal: true, runOutCrossed: crossed });
    expect(r.event.state).toMatchObject({ overs: '1.0', legalBalls: 6, wickets: 1, overComplete: true });
    expect(r.settled).toEqual({ innings: 1, over: 1, runs: 0 });
    await step(r.match, outcome());
    const [six, seven] = await prisma.ball.findMany({ where: { matchId: m.id, seq: { in: [6, 7] } }, orderBy: { seq: 'asc' } });
    const ids = { b: m.b, c: m.c };
    expect([seven.strikerId, seven.nonStrikerId]).toEqual([ids[faces], ids[other]]);
    expect(seven.bowlerId).not.toBe(six.bowlerId);
    expect([seven.over, seven.ball]).toEqual([2, 1]);
    const c = await card(m.id);
    expect(c).toMatchObject({ runs: 0, wickets: 1, legalBalls: 7, overs: '1.1' });
    expect(c.bowling.find((b: { id: string }) => b.id === six.bowlerId)).toMatchObject({ overs: '1.0', wickets: 0, maidens: 1 });
    expect(c.fallOfWickets).toEqual([expect.objectContaining({ wicket: 1, runs: 0, overs: '1.0' })]);
  });

  it('the tenth wicket by run-out: completed run counts, the innings is complete and stored as such, the next ball starts the chase', async () => {
    const m = await start();
    let live = m.live;
    for (let i = 0; i < 9; i++) live = (await step(live, outcome({ wicketType: 'BOWLED', dismissedId: live.state.strikerId }))).match;
    const lastPair = [live.state.strikerId, live.state.nonStrikerId];
    const r = await step(live, runOut(live.state.nonStrikerId, 1, false, { fielderId: m.fielder }));
    expect(r.event.state).toMatchObject({ runs: 1, wickets: 10, legalBalls: 10, inningsComplete: true, matchComplete: false });
    const ball = await prisma.ball.findFirstOrThrow({ where: { matchId: m.id, seq: 10 } });
    expect(ball).toMatchObject({ wicketType: 'RUN_OUT', dismissedId: lastPair[1], runOutCrossed: false, batterRuns: 1, runsRun: 1, totalRuns: 1, isLegal: true });
    const inn = await prisma.matchInnings.findUniqueOrThrow({ where: { matchId_number: { matchId: m.id, number: 1 } } });
    expect([inn.runs, inn.wickets, inn.legalBalls, inn.completed, inn.completedAt instanceof Date]).toEqual([1, 10, 10, true, true]);
    expect((await prisma.match.findUniqueOrThrow({ where: { id: m.id } })).status).toBe('LIVE');
    const c = await card(m.id);
    expect(c).toMatchObject({ runs: 1, wickets: 10, legalBalls: 10, overs: '1.4', complete: true });
    expect(c.fallOfWickets).toHaveLength(10);
    expect(c.fallOfWickets[9]).toMatchObject({ wicket: 10, runs: 1, overs: '1.4' });
    expect(row(c, lastPair[1])).toMatchObject({ out: true, dismissal: expect.stringMatching(/^run out/) });
    expect(row(c, lastPair[0])).toMatchObject({ out: false, batting: false, runs: 1 });
    expect(c.batting.filter((b: { out: boolean }) => b.out)).toHaveLength(10);
    // The next delivery is the first ball of the chase, against a target of 2.
    const chase = await step(r.match, outcome());
    expect(chase.event).toMatchObject({ seq: 11, innings: 2, over: 1, ball: 1 });
    const second = await prisma.matchInnings.findUniqueOrThrow({ where: { matchId_number: { matchId: m.id, number: 2 } } });
    expect([second.target, second.battingTeamId]).toEqual([2, m.live.setup.teams[1].id]);
    // Replaying everything stored gives the same state.
    expect((await loadLiveMatch(m.id)).state).toEqual(chase.match.state);
  });
});
