/** Scorecards and statistics, always derived from the stored deliveries. */
import {
  ballChip, oversText, round2, runRate,
  type BallEvent, type BattingRow, type BowlingRow, type InningsCard, type PlayerRef,
} from '@krikbuzz/shared';
import type { SimPlayer } from './scoring';

export type StatBall = Pick<BallEvent,
  | 'seq' | 'innings' | 'over' | 'striker' | 'nonStriker' | 'bowler' | 'batterRuns' | 'extras' | 'extraType' | 'totalRuns'
  | 'runsRun' | 'isLegal' | 'isWicket' | 'wicketType' | 'dismissed' | 'fielder' | 'trajectory' | 'shotType' | 'state'>;

export interface InningsMeta { innings: number; teamId: string; teamName: string; target: number | null; squad: SimPlayer[] | PlayerRef[] }

export function dismissalText(b: Pick<StatBall, 'wicketType' | 'fielder' | 'bowler'>): string {
  switch (b.wicketType) {
    case 'BOWLED': return `b ${b.bowler.name}`;
    case 'LBW': return `lbw b ${b.bowler.name}`;
    case 'CAUGHT': return b.fielder?.id === b.bowler.id ? `c & b ${b.bowler.name}` : `c ${b.fielder?.name ?? 'fielder'} b ${b.bowler.name}`;
    case 'STUMPED': return `st ${b.fielder?.name ?? 'keeper'} b ${b.bowler.name}`;
    case 'RUN_OUT': return `run out (${b.fielder?.name ?? 'fielder'})`;
    default: return 'not out';
  }
}

export const chargedToBowler = (b: Pick<StatBall, 'extraType' | 'totalRuns'>) =>
  b.extraType === 'BYE' || b.extraType === 'LEG_BYE' ? 0 : b.totalRuns;

export function buildInnings(meta: InningsMeta, all: StatBall[]): InningsCard {
  const balls = all.filter((b) => b.innings === meta.innings);
  const last = balls[balls.length - 1];
  const batting = new Map<string, BattingRow>();
  const bowling = new Map<string, BowlingRow & { overRuns: Map<number, { runs: number; legal: number }> }>();
  const extras = { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 };
  const card: InningsCard = {
    innings: meta.innings, teamId: meta.teamId, teamName: meta.teamName, runs: 0, wickets: 0, overs: '0.0', legalBalls: 0,
    runRate: 0, target: meta.target, complete: last?.state.inningsComplete ?? false, extras,
    batting: [], yetToBat: [], bowling: [], partnerships: [], fallOfWickets: [], overSummaries: [], shots: [],
  };
  const bat = (p: PlayerRef) => {
    let row = batting.get(p.id);
    if (!row) batting.set(p.id, (row = { ...p, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, dismissal: 'not out', out: false, batting: true }));
    return row;
  };
  let stand = { runs: 0, balls: 0 };

  for (const b of balls) {
    const s = bat(b.striker);
    const ns = bat(b.nonStriker);
    if (b.extraType !== 'WIDE') { s.balls += 1; stand.balls += 1; }
    s.runs += b.batterRuns;
    if (b.batterRuns === 4 && b.runsRun === 0) s.fours += 1;
    if (b.batterRuns === 6 && b.runsRun === 0) s.sixes += 1;
    card.runs += b.totalRuns;
    stand.runs += b.totalRuns;
    if (b.isLegal) card.legalBalls += 1;

    extras.total += b.extras;
    if (b.extraType === 'WIDE') extras.wides += b.extras;
    if (b.extraType === 'NO_BALL') extras.noBalls += b.extras;
    if (b.extraType === 'BYE') extras.byes += b.extras;
    if (b.extraType === 'LEG_BYE') extras.legByes += b.extras;

    let w = bowling.get(b.bowler.id);
    if (!w) bowling.set(b.bowler.id, (w = { ...b.bowler, overs: '0.0', balls: 0, maidens: 0, runs: 0, wickets: 0, economy: 0, wides: 0, noBalls: 0, dots: 0, overRuns: new Map() }));
    const conceded = chargedToBowler(b);
    w.runs += conceded;
    if (b.isLegal) w.balls += 1;
    if (b.isLegal && b.totalRuns === 0) w.dots += 1;
    if (b.extraType === 'WIDE') w.wides += 1; // Deliveries, like no-balls; the runs are in the extras line.
    if (b.extraType === 'NO_BALL') w.noBalls += 1;
    if (b.isWicket && b.wicketType !== 'RUN_OUT') w.wickets += 1;
    const o = w.overRuns.get(b.over) ?? { runs: 0, legal: 0 };
    o.runs += conceded; o.legal += b.isLegal ? 1 : 0;
    w.overRuns.set(b.over, o);

    let ov = card.overSummaries[card.overSummaries.length - 1];
    if (!ov || ov.over !== b.over) card.overSummaries.push((ov = { over: b.over, runs: 0, wickets: 0, bowler: b.bowler.name, balls: [], cumulative: 0, runRate: 0, complete: false }));
    ov.runs += b.totalRuns;
    ov.wickets += b.isWicket ? 1 : 0;
    ov.balls.push(ballChip(b));
    ov.cumulative = card.runs;
    ov.runRate = runRate(card.runs, card.legalBalls);
    ov.complete = card.legalBalls === b.over * 6;

    if (b.trajectory.fielderIndex !== -2 && b.extraType !== 'BYE' && b.extraType !== 'LEG_BYE' && b.batterRuns > 0) {
      card.shots.push({ seq: b.seq, angle: b.trajectory.angle, distance: b.trajectory.distance, runs: b.batterRuns, batter: b.striker.name, hand: b.striker.hand });
    }
    if (b.isWicket && b.dismissed) {
      card.wickets += 1;
      const out = bat(b.dismissed);
      out.out = true; out.batting = false; out.dismissal = dismissalText(b);
      card.fallOfWickets.push({ wicket: card.wickets, runs: card.runs, overs: oversText(card.legalBalls), name: b.dismissed.name });
      card.partnerships.push({ wicket: card.wickets, batters: [s.name, ns.name], ...stand, unbroken: false });
      stand = { runs: 0, balls: 0 };
    }
  }

  // Batters who have arrived but not yet faced or backed up a ball.
  if (last && card.wickets < 10) {
    for (const p of [last.state.striker, last.state.nonStriker]) if (p) bat({ id: p.id, name: p.name, hand: p.hand });
    if (last.state.striker && last.state.nonStriker) {
      card.partnerships.push({ wicket: card.wickets + 1, batters: [last.state.striker.name, last.state.nonStriker.name], ...stand, unbroken: true });
    }
  }
  card.overs = oversText(card.legalBalls);
  card.runRate = runRate(card.runs, card.legalBalls);
  card.batting = [...batting.values()].map((r) => ({
    ...r, batting: !r.out && !card.complete, strikeRate: r.balls ? round2((r.runs * 100) / r.balls) : 0,
  }));
  card.yetToBat = meta.squad.filter((p) => !batting.has(p.id)).map((p) => p.name);
  card.bowling = [...bowling.values()].map(({ overRuns, ...r }) => ({
    ...r, overs: oversText(r.balls), economy: runRate(r.runs, r.balls),
    maidens: [...overRuns.values()].filter((o) => o.legal === 6 && o.runs === 0).length,
  }));
  return card;
}

export const topBatter = (c: InningsCard) => [...c.batting].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
export const bestBowler = (c: InningsCard) => [...c.bowling].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
export const bestPartnership = (c: InningsCard) => [...c.partnerships].sort((a, b) => b.runs - a.runs)[0];
