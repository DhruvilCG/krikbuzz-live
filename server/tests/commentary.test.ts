import { describe, expect, it } from 'vitest';
import { forgetMatch, templateCommentary } from '../src/services/ai/commentaryTemplates';
import { rngFor } from '../src/engine/rng';
import type { BallEvent } from '@krikbuzz/shared';
import { delayAfter } from '../src/services/simulator/deliveryService';
import { env } from '../src/config/env';
import { newMatch, play } from './helpers';

describe('built-in commentary', async () => {
  const matches = await Promise.all([11, 222, 3333].map(async (seed) => (await play(await newMatch({ overs: 20, live: true, seed }), Array(110).fill(null))).events));

  /** Lines for a whole match with a seeded line choice, from a fresh memory: the same on every run. */
  const commentate = (balls: BallEvent[], random: () => number) => { forgetMatch(balls[0].matchId); return balls.map((b) => templateCommentary(b, random)); };
  const singlesOf = (balls: BallEvent[], lines: string[]) => balls.flatMap((b, i) => (b.batterRuns === 1 && !b.extraType && !b.isWicket ? [lines[i].split('\n')[0]] : []));
  /** The first pair of identical single-run openings fewer than `window + 1` singles apart, if any. */
  const repeatWithin = (singles: string[], window: number) => {
    for (let i = 0; i < singles.length; i++) { const j = singles.indexOf(singles[i], i + 1); if (j > 0 && j - i <= window) return { line: singles[i], distance: j - i }; }
    return null;
  };

  it('never repeats a line in a match, even for the same result', () => {
    for (const [k, balls] of matches.entries()) {
      const lines = commentate(balls, rngFor(2024 + k, 0));
      expect(new Set(lines).size).toBe(lines.length);
      const singles = singlesOf(balls, lines);
      expect(singles.length).toBeGreaterThan(20);
      // The same words never come back within a dozen singles.
      expect(repeatWithin(singles, 12)).toBeNull();
    }
  });
  it('whatever the random choices, no single-run opening returns within 10 singles (500 seeds per match)', () => {
    // The picker takes unused lines first, then one of the longest-rested quarter of the pool: with 13 single-run
    // openings that keeps any repeat at least 11 singles apart. 12 holds for most choices but not all.
    for (const [k, balls] of matches.entries()) {
      for (let seed = 1; seed <= 500; seed++) {
        const lines = commentate(balls, rngFor(seed * 7919 + k, 1));
        expect(new Set(lines).size).toBe(lines.length);
        expect(repeatWithin(singlesOf(balls, lines), 10)).toBeNull();
      }
    }
  });
  it('control: the check does catch repeats (memory wiped before every ball, so lines come back at once)', () => {
    const balls = matches[0];
    const lines = balls.map((b) => { forgetMatch(b.matchId); return templateCommentary(b, () => 0); });
    expect(repeatWithin(singlesOf(balls, lines), 12)).toMatchObject({ distance: 1 });
    forgetMatch(balls[0].matchId);
  });
  it('reads as finished speech: no leftovers, symbols or over-long lines', () => {
    for (const b of matches.flat()) for (let i = 0; i < 4; i++) {
      const line = templateCommentary({ ...b, matchId: `m${i}` });
      expect(line).not.toMatch(/[{}[\]|*#/]|undefined|null|NaN|  /);
      expect(line.split('\n').length).toBeLessThanOrEqual(2);
      for (const part of line.split('\n')) { expect(part).toMatch(/^['A-Z0-9]/); expect(part).toMatch(/[.!?]$/); expect(part.split(' ').length).toBeLessThan(32); }
    }
  });
  it('says the right thing', () => {
    for (const b of matches.flat()) {
      const call = templateCommentary(b).split('\n')[0].toLowerCase();
      if (b.extraType === 'WIDE' || b.extraType === 'NO_BALL') continue;
      if (!b.isWicket && b.batterRuns < 6) expect(call).not.toMatch(/\bsix\b|maximum/);
      if (!b.isWicket && b.batterRuns === 0) expect(call).not.toMatch(/\bfour\b|boundary|bowled him/);
      if (b.isWicket) expect(call).toMatch(/out|gone|bowled|taken|got him|lbw|stumped|goes/);
    }
  });
});

describe('pace', () => {
  it('an over takes about a minute, and big moments get longer', async () => {
    const before = env.BROADCAST_DWELL;
    Object.assign(env, { BROADCAST_DWELL: true });
    try {
      const { events } = await play(await newMatch({ overs: 20, live: true, seed: 77 }), Array(100).fill(null));
      const overs = events.filter((b) => b.state.overComplete).length;
      const minutes = events.reduce((t, b) => t + delayAfter(b, 10_000), 0) / 60_000 / overs;
      expect(minutes).toBeGreaterThan(0.95);
      expect(minutes).toBeLessThan(1.6);
      const wicket = events.find((b) => b.isWicket)!;
      expect(delayAfter(wicket, 10_000)).toBeGreaterThanOrEqual(14_000);
    } finally { Object.assign(env, { BROADCAST_DWELL: before }); }
  });
});
