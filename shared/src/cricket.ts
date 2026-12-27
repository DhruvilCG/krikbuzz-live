import type { BallEvent, Bucket, OverBall } from './types';
import { BUCKETS } from './types';

export const oversText = (legalBalls: number) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

export const round2 = (n: number) => Math.round(n * 100) / 100;

export const runRate = (runs: number, legalBalls: number) => (legalBalls === 0 ? 0 : round2((runs * 6) / legalBalls));

export function bucketFor(runs: number): Bucket {
  return runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+';
}

/** Exact bucket 10, neighbouring bucket 3, otherwise 0. */
export function pointsFor(predicted: Bucket, actual: Bucket): 0 | 3 | 10 {
  const gap = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual));
  return gap === 0 ? 10 : gap === 1 ? 3 : 0;
}

type Labelled = Pick<BallEvent, 'isWicket' | 'extraType' | 'totalRuns' | 'batterRuns' | 'extras'>;

export function ballChip(b: Labelled): OverBall {
  if (b.isWicket) return { label: b.totalRuns > 0 ? `W${b.totalRuns}` : 'W', kind: 'wicket' };
  if (b.extraType === 'WIDE') return { label: b.extras > 1 ? `${b.extras}wd` : 'wd', kind: 'extra' };
  if (b.extraType === 'NO_BALL') return { label: b.batterRuns ? `nb+${b.batterRuns}` : 'nb', kind: 'extra' };
  if (b.extraType === 'BYE') return { label: `${b.extras}b`, kind: 'extra' };
  if (b.extraType === 'LEG_BYE') return { label: `${b.extras}lb`, kind: 'extra' };
  if (b.batterRuns === 6) return { label: '6', kind: 'six' };
  if (b.batterRuns === 4) return { label: '4', kind: 'four' };
  if (b.batterRuns === 0) return { label: '•', kind: 'dot' };
  return { label: String(b.batterRuns), kind: 'run' };
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Short factual outcome, e.g. "FOUR", "Wide", "2 runs". */
export function outcomeText(b: Labelled & Pick<BallEvent, 'wicketType'>): string {
  if (b.isWicket) {
    const how = { BOWLED: 'Bowled', CAUGHT: 'Caught', LBW: 'LBW', RUN_OUT: 'Run out', STUMPED: 'Stumped' }[b.wicketType!];
    return `WICKET, ${how}${b.totalRuns ? ` (${plural(b.totalRuns, 'run')})` : ''}`;
  }
  switch (b.extraType) {
    case 'WIDE': return b.extras > 1 ? `Wide, ${plural(b.extras, 'run')}` : 'Wide';
    case 'NO_BALL': return b.batterRuns ? `No-ball, ${plural(b.batterRuns, 'run')} off the bat` : 'No-ball';
    case 'BYE': return plural(b.extras, 'bye');
    case 'LEG_BYE': return plural(b.extras, 'leg-bye');
  }
  if (b.batterRuns === 6) return 'SIX';
  if (b.batterRuns === 4) return 'FOUR';
  return b.batterRuns === 0 ? 'Dot ball' : plural(b.batterRuns, 'run');
}
