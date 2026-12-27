/**
 * Audit 5: ball data model and history, against the real PostgreSQL database, delivery path and HTTP API.
 *
 * One scripted two-innings match covers every delivery scenario. Expected values come from the cricket rules
 * accepted in Audit 4, not from the code under test.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Ball } from '@prisma/client';
import type { Outcome } from '../src/engine/scoring';
import { nextInnings, toLiveState } from '../src/engine/scoring';
import { archiveMatch } from '../src/services/match/archiveService';
import { loadLiveMatch, playDelivery, type LiveMatch } from '../src/services/simulator/deliveryService';
import { stopMatch } from '../src/services/simulator/simulatorService';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch, outcome, play, runs } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
beforeAll(async () => { app = await boot(); });
afterAll(() => app.close());

const balls = (id: string, q = '') => app.call('GET', `/api/matches/${id}/balls${q}`);
const step = async (live: LiveMatch, o: Outcome) => { const r = await playDelivery(live, null, o); if ('stopped' in r) throw new Error(r.stopped); return r.match; };
const rows = (matchId: string) => prisma.ball.findMany({ where: { matchId }, orderBy: { seq: 'asc' } });

/** The scripted match: 2 overs a side. Each step builds its outcome from the live state (who is at the crease). */
type Step = [label: string, make: (l: LiveMatch) => Outcome];
const SCRIPT: Step[] = [
  // Innings 1, over 1
  ['dot', () => outcome()],
  ['single', () => runs(1)],
  ['two', () => runs(2)],
  ['three', () => runs(3)],
  ['four (boundary)', () => runs(4)],
  ['wide', () => outcome({ extraType: 'WIDE', extras: 1 })],
  ['six, ends the over', () => runs(6)],
  // Innings 1, over 2
  ['no-ball + 1 off the bat', () => outcome({ extraType: 'NO_BALL', extras: 1, batterRuns: 1, runsRun: 1 })],
  ['four, all run (on the free hit)', () => outcome({ batterRuns: 4, runsRun: 4 })],
  ['one + four overthrows', () => outcome({ batterRuns: 5, runsRun: 1 })],
  ['two byes', () => outcome({ extraType: 'BYE', extras: 2, runsRun: 2 })],
  ['one leg-bye', () => outcome({ extraType: 'LEG_BYE', extras: 1, runsRun: 1 })],
  ['bowled', (l) => outcome({ wicketType: 'BOWLED', dismissedId: l.state.strikerId })],
  ['run out (crossed, 1 run completed), ends the innings', (l) => outcome({ wicketType: 'RUN_OUT', dismissedId: l.state.nonStrikerId, fielderId: l.setup.teams[1].players[3].id, batterRuns: 1, runsRun: 1, runOutCrossed: true })],
  // Innings 2: chasing 33, six sixes; the last one wins the match.
  ...Array.from({ length: 6 }, (_, i): Step => [i === 5 ? 'six, wins the match' : 'six', () => runs(6)]),
];
// Expected per delivery, by the rules: [batterRuns, extras, extraType, totalRuns, runsRun, isLegal, isWicket, wicketType, innings, over, ball, isFreeHit]
type Row = [number, number, Ball['extraType'], number, number, boolean, boolean, Ball['wicketType'], number, number, number, boolean];
const EXPECTED: Row[] = [
  [0, 0, null, 0, 0, true, false, null, 1, 1, 1, false],
  [1, 0, null, 1, 1, true, false, null, 1, 1, 2, false],
  [2, 0, null, 2, 2, true, false, null, 1, 1, 3, false],
  [3, 0, null, 3, 3, true, false, null, 1, 1, 4, false],
  [4, 0, null, 4, 0, true, false, null, 1, 1, 5, false],
  [0, 1, 'WIDE', 1, 0, false, false, null, 1, 1, 6, false], // a wide keeps the ball number
  [6, 0, null, 6, 0, true, false, null, 1, 1, 6, false],
  [1, 1, 'NO_BALL', 2, 1, false, false, null, 1, 2, 1, false],
  [4, 0, null, 4, 4, true, false, null, 1, 2, 1, true], // the free hit after the no-ball
  [5, 0, null, 5, 1, true, false, null, 1, 2, 2, false],
  [0, 2, 'BYE', 2, 2, true, false, null, 1, 2, 3, false],
  [0, 1, 'LEG_BYE', 1, 1, true, false, null, 1, 2, 4, false],
  [0, 0, null, 0, 0, true, true, 'BOWLED', 1, 2, 5, false],
  [1, 0, null, 1, 1, true, true, 'RUN_OUT', 1, 2, 6, false],
  ...Array.from({ length: 6 }, (_, i): Row => [6, 0, null, 6, 0, true, false, null, 2, 1, i + 1, false]),
];
const FIRST_INNINGS = 0 + 1 + 2 + 3 + 4 + 1 + 6 + 2 + 4 + 5 + 2 + 1 + 0 + 1; // 32

/** Plays SCRIPT through the real delivery service; records who was at the crease before each ball. */
async function playScripted() {
  const id = await newMatch({ overs: 2, live: true });
  let live = await loadLiveMatch(id);
  const before: { striker: string; nonStriker: string }[] = [];
  for (const [, make] of SCRIPT) {
    // At an innings change the next ball is faced by the other side's openers.
    const at = live.state.inningsComplete && live.state.innings === 1 ? nextInnings(live.setup, live.state) : live.state;
    before.push({ striker: at.strikerId, nonStriker: at.nonStrikerId });
    live = await step(live, make(live));
  }
  return { id, live, before };
}

describe('database constraints', () => {
  let matchId: string;
  beforeAll(async () => { matchId = await newMatch({ live: true }); await play(matchId, [runs(1)]); });
  /** Copies the stored ball with one column changed; returns the database error, if any. */
  const insertVariant = async (seq: number, set: string) => {
    try {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "Ball" (id, "matchId", seq, innings, "over", ball, "strikerId", "nonStrikerId", "bowlerId", "batterRuns", extras, "extraType", "totalRuns", "runsRun", "isLegal", "isWicket", "wicketType", "dismissedId", "fielderId", "isFreeHit", "deliveryType", "shotType", trajectory, animation, "stateAfter", "runOutCrossed")
         SELECT 'v-' || md5(random()::text), "matchId", $2, innings, "over", ball, "strikerId", "nonStrikerId", "bowlerId", "batterRuns", extras, "extraType", "totalRuns", "runsRun", "isLegal", "isWicket", "wicketType", "dismissedId", "fielderId", "isFreeHit", "deliveryType", "shotType", trajectory, animation, "stateAfter", "runOutCrossed"
         FROM "Ball" WHERE "matchId" = $1 AND seq = 1`, matchId, seq);
      if (set) await prisma.$executeRawUnsafe(`UPDATE "Ball" SET ${set} WHERE "matchId" = $1 AND id LIKE 'v-%'`, matchId);
      return null;
    } catch (e) {
      return String((e as Error).message);
    } finally {
      // Only the copies this helper inserted (ids starting v-), never the original delivery.
      await prisma.$executeRawUnsafe(`DELETE FROM "Ball" WHERE "matchId" = $1 AND id LIKE 'v-%'`, matchId);
    }
  };
  it('a valid copy is accepted (control), and the same sequence twice is refused', async () => {
    expect(await insertVariant(50, '')).toBeNull();
    expect(await insertVariant(1, '')).toMatch(/Code: `23505`/); // unique_violation on (matchId, seq)
  });
  it.each([
    ['seq 0', 'seq = 0', 'Ball_seq_positive'],
    ['a third innings', 'innings = 3', 'Ball_innings_valid'],
    ['ball 7 of an over', 'ball = 7', 'Ball_position_valid'],
    ['over 0', '"over" = 0', 'Ball_position_valid'],
    ['negative runs', '"batterRuns" = -1, "totalRuns" = -1', 'Ball_runs_not_negative'],
    ['a total that is not bat + extras', '"totalRuns" = 99', 'Ball_total_is_bat_plus_extras'],
    ['extras without a type', 'extras = 1, "totalRuns" = "batterRuns" + 1', 'Ball_extras_have_a_type'],
    ['an extra type without extras', `"extraType" = 'BYE', "batterRuns" = 0, "totalRuns" = 0, "isLegal" = true`, 'Ball_extras_have_a_type'],
    ['bat runs on a wide', `"extraType" = 'WIDE', extras = 1, "totalRuns" = "batterRuns" + 1, "isLegal" = false`, 'Ball_no_bat_runs_on_wide_bye_legbye'],
    ['a wide marked legal', `"extraType" = 'WIDE', extras = 1, "batterRuns" = 0, "runsRun" = 0, "totalRuns" = 1`, 'Ball_legal_matches_extra'],
    ['a normal ball marked illegal', '"isLegal" = false', 'Ball_legal_matches_extra'],
    ['a wicket flag without a type', '"isWicket" = true', 'Ball_wicket_has_a_type'],
    ['a dismissal type without the flag', `"wicketType" = 'BOWLED'`, 'Ball_wicket_has_a_type'],
    ['a dismissed player without a wicket', '"dismissedId" = "strikerId"', 'Ball_dismissal_needs_a_wicket'],
    ['crossing on a non-run-out', '"runOutCrossed" = true', 'Ball_crossing_only_on_run_out'],
  ])('refuses %s', async (_l, set, constraint) => {
    expect(await insertVariant(60, set)).toContain(constraint);
    expect(await prisma.ball.count({ where: { matchId } })).toBe(1);
  });
  it('refuses unknown players and matches (foreign keys)', async () => {
    expect(await insertVariant(61, `"bowlerId" = 'no-such-player'`)).toMatch(/Ball_bowlerId_fkey|Foreign key/);
    expect(await insertVariant(62, `"dismissedId" = 'no-such-player', "isWicket" = true, "wicketType" = 'BOWLED'`)).toMatch(/Ball_dismissedId_fkey|Foreign key/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "Ball" SET "matchId" = 'no-such-match' WHERE "matchId" = $1`, matchId)).rejects.toThrow(/Ball_matchId_fkey|Foreign key/);
    expect(await prisma.ball.count({ where: { matchId } })).toBe(1);
  });
});

describe('the scripted match: storage, sequence and accuracy', () => {
  let m: Awaited<ReturnType<typeof playScripted>>;
  let stored: Ball[];
  beforeAll(async () => { m = await playScripted(); stored = await rows(m.id); });

  it('stores every delivery, wides and no-balls included, with sequence 1..20 across both innings', () => {
    expect(stored.map((b) => b.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(stored.filter((b) => b.isLegal)).toHaveLength(18);
    expect(stored.find((b) => b.innings === 2)!.seq).toBe(stored.filter((b) => b.innings === 1).at(-1)!.seq + 1);
    expect(new Set(stored.map((b) => b.id)).size).toBe(20);
  });
  it.each(SCRIPT.map(([label], i) => [i + 1, label]))('ball %i (%s) is stored exactly as it happened', (seq) => {
    const b = stored[seq - 1];
    const [batterRuns, extras, extraType, totalRuns, runsRun, isLegal, isWicket, wicketType, innings, over, ball, isFreeHit] = EXPECTED[seq - 1];
    expect({ batterRuns: b.batterRuns, extras: b.extras, extraType: b.extraType, totalRuns: b.totalRuns, runsRun: b.runsRun, isLegal: b.isLegal, isWicket: b.isWicket, wicketType: b.wicketType, innings: b.innings, over: b.over, ball: b.ball, isFreeHit: b.isFreeHit })
      .toEqual({ batterRuns, extras, extraType, totalRuns, runsRun, isLegal, isWicket, wicketType, innings, over, ball, isFreeHit });
    // The batter on strike, the other batter, and the dismissed batter are who was at the crease.
    expect([b.strikerId, b.nonStrikerId]).toEqual([m.before[seq - 1].striker, m.before[seq - 1].nonStriker]);
    if (b.wicketType === 'BOWLED') expect(b.dismissedId).toBe(b.strikerId);
    if (b.wicketType === 'RUN_OUT') expect([b.dismissedId, b.runOutCrossed, b.fielderId]).toEqual([b.nonStrikerId, true, expect.any(String)]);
    if (!b.isWicket) expect([b.dismissedId, b.runOutCrossed]).toEqual([null, null]);
    expect(b.createdAt).toBeInstanceOf(Date);
  });
  it('strike rotates by the rules from one stored ball to the next (independent of the engine)', () => {
    for (let i = 0; i + 1 < stored.length; i++) {
      const [a, b] = [stored[i], stored[i + 1]];
      if (a.isWicket || a.innings !== b.innings) continue;
      const crossed = a.runsRun % 2 === 1;
      const overEnded = a.isLegal && a.ball === 6;
      const expected = crossed !== overEnded ? a.nonStrikerId : a.strikerId;
      expect(b.strikerId).toBe(expected);
    }
  });
  it('bowlers: one per over, never two overs in a row, always from the fielding side', () => {
    const byOver = new Map<string, Set<string>>();
    for (const b of stored) byOver.set(`${b.innings}.${b.over}`, (byOver.get(`${b.innings}.${b.over}`) ?? new Set()).add(b.bowlerId));
    for (const s of byOver.values()) expect(s.size).toBe(1);
    expect(stored.find((b) => b.innings === 1 && b.over === 1)!.bowlerId).not.toBe(stored.find((b) => b.innings === 1 && b.over === 2)!.bowlerId);
    const fielding = (n: number) => new Set(m.live.setup.teams[2 - n].players.map((p) => p.id));
    for (const b of stored) expect(fielding(b.innings).has(b.bowlerId)).toBe(true);
  });
  it('history agrees with the innings totals, the scorecard, the live state and the result', async () => {
    const innings = await prisma.matchInnings.findMany({ where: { matchId: m.id }, orderBy: { number: 'asc' } });
    for (const inn of innings) {
      const own = stored.filter((b) => b.innings === inn.number);
      expect([inn.runs, inn.wickets, inn.legalBalls, inn.completed]).toEqual([own.reduce((t, b) => t + b.totalRuns, 0), own.filter((b) => b.isWicket).length, own.filter((b) => b.isLegal).length, true]);
    }
    expect(innings.map((i) => [i.runs, i.wickets, i.legalBalls, i.target])).toEqual([[FIRST_INNINGS, 2, 12, null], [36, 0, 6, FIRST_INNINGS + 1]]);
    const card = (await app.call('GET', `/api/matches/${m.id}/scorecard`)).body.scorecard;
    expect(card.innings.map((c: { runs: number; wickets: number; overs: string; extras: { total: number } }) => [c.runs, c.wickets, c.overs, c.extras.total])).toEqual([[32, 2, '2.0', 1 + 1 + 2 + 1], [36, 0, '1.0', 0]]);
    expect((await prisma.matchState.findUniqueOrThrow({ where: { matchId: m.id } })).live).toEqual(stored.at(-1)!.stateAfter);
    const match = await prisma.match.findUniqueOrThrow({ where: { id: m.id } });
    expect([match.status, match.result]).toEqual(['COMPLETED', `${m.live.setup.teams[1].name} won by 10 wickets`]);
    // Every ball's innings has an innings row (the database does not link them; the delivery transaction does).
    for (const b of stored) expect(innings.some((i) => i.number === b.innings)).toBe(true);
  });
  it('rebuilding from the stored deliveries reproduces the scoring engine\'s final state exactly', async () => {
    const rebuilt = await loadLiveMatch(m.id);
    expect(rebuilt.state).toEqual(m.live.state);
    expect(rebuilt.lastSeq).toBe(20);
    expect(toLiveState(rebuilt.setup, rebuilt.state)).toEqual(stored.at(-1)!.stateAfter);
  });
});

describe('GET /api/matches/:id/balls', () => {
  let id: string;
  let all: { seq: number; innings: number }[];
  beforeAll(async () => { id = (await playScripted()).id; all = (await balls(id)).body.balls; });

  it('returns exactly {balls: [...]}: the whole history, both innings, in order, no duplicates', async () => {
    const r = await balls(id);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/application\/json/);
    expect(Object.keys(r.body)).toEqual(['balls']);
    expect(all.map((b) => b.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(new Set(all.map((b) => b.innings))).toEqual(new Set([1, 2]));
  });
  it.each([
    ['', 0], ['?since=0', 0], ['?since=1', 1], ['?since=7', 7], ['?since=14', 14], ['?since=19', 19], ['?since=20', 20], ['?since=21', 21], ['?since=99999', 99999],
  ])('since is exclusive: %s returns the balls after it', async (q, since) => {
    const r = await balls(id, q);
    expect(r.status).toBe(200);
    expect(r.body.balls.map((b: { seq: number }) => b.seq)).toEqual(all.map((b) => b.seq).filter((s) => s > since));
  });
  it('each ball is the stored delivery, with the fields the contract needs', async () => {
    const first = (await balls(id, '?since=5')).body.balls[0];
    expect(first).toMatchObject({ type: 'ball', seq: 6, matchId: id, innings: 1, over: 1, ball: 6, overDisplay: '0.6', extraType: 'WIDE', extras: 1, totalRuns: 1, isLegal: false, isWicket: false, runOutCrossed: null });
    expect(first.striker).toEqual({ id: expect.any(String), name: expect.any(String), hand: expect.stringMatching(/RIGHT|LEFT/) });
    expect(first.state).toMatchObject({ innings: 1, legalBalls: 5, overs: '0.5' });
    const runOut = (await balls(id, '?since=13')).body.balls[0];
    expect(runOut).toMatchObject({ seq: 14, wicketType: 'RUN_OUT', runOutCrossed: true, dismissed: { id: expect.any(String) } });
  });
  it.each([
    ['?since=-1', 'since cannot be negative.'], ['?since=1.5', 'since must be a whole number.'], ['?since=abc', 'since must be a number.'],
    ['?since=1&since=2', 'since must be a number.'], ['?since=99999999999', undefined],
  ])('refuses %s with 400', async (q, message) => {
    const r = await balls(id, q);
    expect([r.status, r.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    if (message) expect(r.body.error.message).toBe(message);
  });
  it('an empty since means the default (0), like leaving it out', async () => {
    expect((await balls(id, '?since=')).body.balls).toHaveLength(20);
  });
  it('unknown match: 404; missing match id: 404; a match with no deliveries: an empty list', async () => {
    expect((await balls('no-such-match')).body.error).toEqual({ code: 'NOT_FOUND', message: 'Match not found.' });
    expect((await app.call('GET', '/api/matches//balls')).status).toBe(404);
    const empty = await newMatch();
    expect(await balls(empty)).toMatchObject({ status: 200, body: { balls: [] } });
    expect(await balls(empty, '?since=5')).toMatchObject({ status: 200, body: { balls: [] } });
  });
  it('carries no secrets or user data', async () => {
    const text = JSON.stringify((await balls(id)).body);
    expect(text).not.toMatch(/passwordHash|tokenVersion|email|"seed"|battingSkill|bowlingSkill|runnerId|leaseUntil|JWT/);
  });
});

describe('history integrity and persistence', () => {
  it('reading history changes nothing, and repeated reads are identical', async () => {
    const { id } = await playScripted();
    const before = await rows(id);
    const reads = await Promise.all(Array.from({ length: 5 }, () => balls(id)));
    for (const r of reads) expect(r.body).toEqual(reads[0].body);
    expect(await rows(id)).toEqual(before);
  });
  it('survives a server restart', async () => {
    const { id } = await playScripted();
    const before = (await balls(id)).body;
    await app.close();
    app = await boot();
    expect((await balls(id)).body).toEqual(before);
  });
  it('a completed match keeps its history, and archiving it changes nothing a client can see', async () => {
    const { id } = await playScripted();
    const before = (await balls(id)).body;
    const since = (await balls(id, '?since=12')).body;
    expect(await archiveMatch(id)).toBe(true);
    expect([await prisma.ball.count({ where: { matchId: id } }), await prisma.matchArchive.count({ where: { matchId: id } })]).toEqual([0, 1]);
    expect((await balls(id)).body).toEqual(before);
    expect((await balls(id, '?since=12')).body).toEqual(since);
    expect((await balls(id, '?since=20')).body).toEqual({ balls: [] });
  });
  it('stopping (abandoning) a match keeps the deliveries already bowled', async () => {
    const id = await newMatch({ live: true });
    await play(id, [runs(1), runs(4), outcome({ extraType: 'WIDE', extras: 1 })]);
    await stopMatch(id);
    expect((await prisma.match.findUniqueOrThrow({ where: { id } })).status).toBe('ABANDONED');
    expect((await balls(id)).body.balls.map((b: { seq: number; totalRuns: number }) => [b.seq, b.totalRuns])).toEqual([[1, 1], [2, 4], [3, 1]]);
  });
});

describe('concurrency, stale and rejected deliveries', () => {
  it('ten rounds of four simultaneous submissions store exactly ten deliveries, 1..10, in order', async () => {
    const id = await newMatch({ live: true });
    let live = await loadLiveMatch(id);
    for (let round = 0; round < 10; round++) {
      const results = await Promise.all(Array.from({ length: 4 }, () => playDelivery(live, null, runs(1))));
      const played = results.filter((r) => !('stopped' in r));
      expect(played).toHaveLength(1);
      expect(results.filter((r) => 'stopped' in r && r.stopped === 'STALE')).toHaveLength(3);
      live = (played[0] as { match: LiveMatch }).match;
    }
    expect((await rows(id)).map((b) => b.seq)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect((await balls(id)).body.balls.map((b: { seq: number }) => b.seq)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
  });
  it('a stale copy submitted later is refused and stores nothing', async () => {
    const id = await newMatch({ live: true });
    const stale = await loadLiveMatch(id);
    await play(id, [runs(2)]);
    expect(await playDelivery(stale, null, runs(6))).toEqual({ stopped: 'STALE' });
    expect((await rows(id)).map((b) => [b.seq, b.totalRuns])).toEqual([[1, 2]]);
  });
  it.each([
    ['a dismissed player who is not at the crease', (l: LiveMatch) => outcome({ wicketType: 'BOWLED', dismissedId: l.setup.teams[0].players[7].id })],
    ['an unknown player as fielder', (l: LiveMatch) => outcome({ wicketType: 'CAUGHT', dismissedId: l.state.strikerId, fielderId: 'no-such-player' })],
    ['a wicket without the dismissed batter', () => outcome({ wicketType: 'LBW' })],
    ['extras without a type', () => outcome({ extras: 2, runsRun: 2 })],
    ['bat runs on a wide', () => outcome({ extraType: 'WIDE', extras: 1, batterRuns: 1 })],
    ['a fractional run', () => outcome({ batterRuns: 1.5, runsRun: 1 })],
  ] as [string, (l: LiveMatch) => Outcome][])('refuses %s without touching history', async (_l, make) => {
    const id = await newMatch({ live: true });
    const { live } = await play(id, [runs(1)]);
    const before = await rows(id);
    await expect(playDelivery(live, null, make(live))).rejects.toThrow(/Invalid outcome/);
    expect(await rows(id)).toEqual(before);
    expect((await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } })).lastSeq).toBe(1);
  });
  it('an unknown match cannot be loaded for a delivery', async () => {
    await expect(loadLiveMatch('no-such-match')).rejects.toThrow(/Match not found/);
  });
});
