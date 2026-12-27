import { describe, expect, it } from 'vitest';
import { FIELD_SETUPS, GROUND, boundaryDistance, polarToGround, type BallEvent, type WicketType } from '@krikbuzz/shared';
import { ballAt, buildPlan, bowlerAt, cueAt, fielderAt, fitCues, keeperAt, nonStrikerAt, strikerAt, umpireAt, type Plan } from '../src/three/Animations/choreography';
import { mergeBalls } from '../src/store/match';

const p = (id: string, hand: 'RIGHT' | 'LEFT' = 'RIGHT') => ({ id, name: id, hand });
function ball(o: Partial<BallEvent> = {}, t: Partial<BallEvent['trajectory']> = {}): BallEvent {
  return {
    type: 'ball', seq: 3, matchId: 'm', innings: 1, over: 1, ball: 3, overDisplay: '0.3', striker: p('s'), nonStriker: p('n'), bowler: p('b'),
    batterRuns: 0, extras: 0, extraType: null, totalRuns: 0, runsRun: 0, isLegal: true, isWicket: false, wicketType: null, dismissed: null, fielder: null, isFreeHit: false, runOutCrossed: null,
    deliveryType: 'GOOD_LENGTH', shotType: 'DRIVE', animation: 'RUNS', state: {} as BallEvent['state'], createdAt: '',
    trajectory: { line: 0.1, length: 7, arriveHeight: 0.7, speedKph: 135, angle: 40, distance: 30, apex: 0.5, zone: 'cover', fieldSetup: 'BALANCED', fielderIndex: 1, ...t }, ...o,
  };
}
const out = (wicketType: WicketType, extra: Partial<BallEvent> = {}, t = {}) => ball({ isWicket: true, wicketType, animation: wicketType, dismissed: p('s'), ...extra }, t);
const plan = (b: BallEvent, durationMs = 2880) => buildPlan(b, { durationMs, pace: 1 });
const f2 = FIELD_SETUPS.BALANCED[1];
const all: Record<string, BallEvent> = {
  dot: ball({ animation: 'DOT', shotType: 'DEFENSIVE' }, { distance: 5, fielderIndex: -3 }), one: ball({ batterRuns: 1, runsRun: 1 }), three: ball({ batterRuns: 3, runsRun: 3 }, { distance: 58 }),
  four: ball({ batterRuns: 4, animation: 'FOUR' }, { distance: boundaryDistance(40) + 1.5 }), six: ball({ batterRuns: 6, animation: 'SIX', shotType: 'LOFTED' }, { distance: boundaryDistance(40) + 15, apex: 25 }),
  wide: ball({ extraType: 'WIDE', extras: 1, isLegal: false, shotType: 'LEAVE', animation: 'WIDE' }, { line: 1.2, angle: 180, fielderIndex: -2 }), bye: ball({ extraType: 'BYE', extras: 2, runsRun: 2, shotType: 'MISS', animation: 'BYE' }, { angle: 172 }),
  bowled: out('BOWLED'), lbw: out('LBW'), caught: out('CAUGHT', { shotType: 'LOFTED' }, { angle: f2.angle, distance: f2.distance, apex: 8 }), behind: out('CAUGHT', {}, { angle: 178, distance: 11, fielderIndex: -2 }),
  stumped: out('STUMPED', { shotType: 'MISS' }, { speedKph: 85 }), runOut: out('RUN_OUT', { batterRuns: 1, runsRun: 1 }),
};

describe.each(Object.entries(all))('%s', (_name, b) => {
  it.each([900, 1880, 2880, 6400])('is coherent over %i ms', (ms) => {
    const pl = plan(b, ms);
    expect(pl.release).toBeGreaterThan(0);
    expect(pl.contact).toBeGreaterThan(pl.release);
    expect(pl.reveal).toBeGreaterThan(pl.contact);
    expect(pl.reveal).toBeLessThanOrEqual(pl.duration);
    expect(ballAt(pl, pl.release - 1)).toBeNull();
    for (const s of pl.segments) expect(s.t1).toBeGreaterThan(s.t0);
    // The ball never teleports, goes underground, or turns into NaN.
    let last = ballAt(pl, pl.release)!;
    for (let t = pl.release; t <= pl.duration; t += 4) {
      const q = ballAt(pl, t)!;
      expect(q.every(Number.isFinite)).toBe(true);
      expect(q[1]).toBeGreaterThanOrEqual(0.03);
      expect(Math.hypot(q[0] - last[0], q[2] - last[2])).toBeLessThan(ms < 1000 ? 6 : 2.2);
      last = q;
    }
    for (let t = 0; t <= pl.duration; t += 30) for (const a of [bowlerAt(pl, t), strikerAt(pl, t, 1), nonStrikerAt(pl, t, 1), keeperAt(pl, t, 130), umpireAt(pl, t), fielderAt(pl, t, 1, polarToGround(f2.angle, f2.distance))]) expect([a.x, a.z, a.heading, a.u].every(Number.isFinite)).toBe(true);
  });
});

const end = (pl: Plan) => ballAt(pl, pl.duration)!;
describe('animation matches the result', () => {
  it('sixes clear the rope in the air, fours cross it on the ground', () => {
    const six = plan(all.six); const four = plan(all.four);
    expect(Math.hypot(end(six)[0], end(six)[2])).toBeGreaterThan(GROUND.boundary);
    const crossing = Array.from({ length: 400 }, (_, i) => ballAt(six, six.contact + i * 4)!).find((q) => Math.hypot(q[0], q[2]) > GROUND.boundary)!;
    expect(crossing[1]).toBeGreaterThan(5);
    expect(Math.hypot(end(four)[0], end(four)[2])).toBeGreaterThan(GROUND.boundary);
    expect(end(four)[1]).toBeLessThan(0.5);
  });
  it('only bowled, stumped and run-out break the stumps', () => {
    for (const [name, b] of Object.entries(all)) expect(!!plan(b).stumps, name).toBe(['bowled', 'stumped', 'runOut'].includes(name));
  });
  it('batters cross exactly as many times as runs were run', () => {
    const at = (b: BallEvent) => strikerAt(plan(b, 5000), 4900, 1).z > 0;
    expect([at(all.one), at(all.three), at(all.dot), at(all.four)]).toEqual([false, false, true, true]);
    expect(at(ball({ batterRuns: 2, runsRun: 2 }))).toBe(true);
  });
  it('a run-out breaks the end the dismissed batter was running to', () => {
    expect(plan(out('RUN_OUT')).stumps!.end).toBe('bowler');
    expect(plan(all.runOut).stumps!.end).toBe('striker');
    expect(plan(out('RUN_OUT', { dismissed: p('n') })).stumps!.end).toBe('striker');
  });
  it('a catch arrives where the fielder is', () => {
    const pl = plan(all.caught); const t = pl.fielder!.arrive;
    const a = fielderAt(pl, t, 1, polarToGround(f2.angle, f2.distance)); const q = ballAt(pl, t)!;
    expect(Math.hypot(a.x - q[0], a.z - q[2])).toBeLessThan(0.3);
  });
  it('the keeper finishes behind the ball, even for a wide', () => {
    const pl = plan(all.wide);
    expect(keeperAt(pl, pl.held!.at, 130).x).toBeCloseTo(ballAt(pl, pl.held!.at)![0], 1);
  });
  it('left-handers are mirrored', () => {
    const l = plan(ball({ batterRuns: 1, runsRun: 1, striker: p('s', 'LEFT') }));
    expect(l.fielder!.to[0]).toBeCloseTo(-plan(all.one).fielder!.to[0]);
  });
});

describe('camera director', () => {
  it('does not reveal the outcome before contact', () => {
    for (const seq of [1, 2, 3]) {
      const before = Object.values(all).map((b) => { const pl = plan({ ...b, seq }); return [0, 0.5, 0.95].map((k) => cueAt(pl.cues, pl.release * k)).join(); });
      expect(new Set(before).size).toBe(1);
    }
  });
  it('covers sixes at the boundary and wickets close up', () => {
    const shots = (b: BallEvent) => plan(b, 5000).cues.map((c) => c.shot);
    expect(shots(all.six)).toEqual(expect.arrayContaining(['BALL', 'BOUNDARY']));
    expect(shots(all.bowled)).toEqual(expect.arrayContaining(['WICKET', 'CELEBRATION']));
  });
  it('drops shots too short to follow', () => {
    expect(fitCues([{ at: 0, shot: 'WIDE' }, { at: 300, shot: 'BOWLER' }, { at: 2000, shot: 'BALL' }], 3000).map((c) => [c.at, c.shot])).toEqual([[0, 'BOWLER'], [2000, 'BALL']]);
  });
});

describe('client sequence handling', () => {
  const s = (n: number) => ball({ seq: n });
  it('orders and de-duplicates balls', () => {
    expect(mergeBalls([s(1), s(2)], [s(4), s(2), s(3)]).map((b) => b.seq)).toEqual([1, 2, 3, 4]);
    expect(mergeBalls([], [s(1)]).map((b) => b.seq)).toEqual([1]);
  });
});

describe('commentary lines', async () => {
  const { useMatch } = await import('../src/store/match');
  it('fan questions are never mistaken for the joke', () => {
    const fan = { messageId: 'm1', name: 'Priya Nair', question: 'Who wins?', answer: 'Ha.' };
    const withJoke = { seq: 1, source: 'ai' as const, text: 'Call\nJoke\nPriya asks: Who wins?\nHa.', extra: { roles: ['lead', 'joker', 'joker', 'lead'] as ('lead' | 'joker')[], fans: [fan] } };
    const noJoke = { seq: 2, source: 'ai' as const, text: 'Call\nPriya asks: Who wins?\nHa.', extra: { roles: ['lead', 'joker', 'lead'] as ('lead' | 'joker')[], fans: [fan] } };
    const fanLines = (l: typeof withJoke) => l.text.split('\n').length - l.extra.fans.length * 2;
    expect(fanLines(withJoke)).toBe(2);
    expect(fanLines(noJoke)).toBe(1);
    useMatch.getState().reset('m');
    useMatch.getState().apply({ type: 'commentary', matchId: 'm', ballSeq: 2, text: noJoke.text, source: 'ai', extra: noJoke.extra });
    expect(useMatch.getState().lines[2].extra?.fans?.[0].messageId).toBe('m1');
  });
});
