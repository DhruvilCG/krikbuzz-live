import { outcomeText, type BallEvent, type InningsCard } from '@krikbuzz/shared';
import { bestBowler, bestPartnership, topBatter } from '../../engine/stats';
import { logger } from '../../utils/logger';
import { prisma } from '../../utils/prisma';
import { ballsSince } from '../match/ballRepository';
import { getScorecard } from '../match/matchService';
import { eventBus } from '../realtime/eventBus';
import { cleanLine, isGrounded } from './grounding';
import { llm } from './providers';
import { viewerCount } from '../realtime';

/** Overs that swung the innings: the most expensive one and any with two or more wickets. */
export function turningPoints(c: InningsCard) {
  const big = [...c.overSummaries].sort((a, b) => b.runs - a.runs)[0];
  const collapse = c.overSummaries.filter((o) => o.wickets >= 2).sort((a, b) => b.wickets - a.wickets)[0];
  return { big, collapse };
}

const count = (v: number, w: string) => `${v} ${w}${v === 1 ? '' : 's'}`;

export function templateSummary(c: InningsCard, balls: BallEvent[], result: string | null): string {
  const bat = topBatter(c);
  const bowl = bestBowler(c);
  const stand = bestPartnership(c);
  const { big, collapse } = turningPoints(c);
  const out = [`${c.teamName} finished on ${c.runs}/${c.wickets} in ${c.overs} overs at ${c.runRate} an over.`];
  if (bat) out.push(`${bat.name} top-scored with ${bat.runs} from ${count(bat.balls, 'ball')}.`);
  if (stand && stand.runs) out.push(`The best partnership was ${count(stand.runs, 'run')} between ${stand.batters.join(' and ')}.`);
  if (bowl) out.push(bowl.wickets ? `${bowl.name} was the pick of the bowlers with ${bowl.wickets}/${bowl.runs} in ${bowl.overs} overs.` : `${bowl.name} was the tightest bowler, conceding ${bowl.runs} in ${bowl.overs} overs.`);
  if (big) out.push(`The biggest over was number ${big.over}, which went for ${big.runs}.`);
  if (collapse) out.push(`Over ${collapse.over} was a turning point: ${count(collapse.wickets, 'wicket')} fell in it.`);
  const last = balls.filter((b) => b.innings === c.innings).at(-1);
  if (result && last) out.push(`${result}, sealed by ${last.striker.name} against ${last.bowler.name} (${outcomeText(last)}).`);
  return out.join(' ');
}

const SYSTEM = `You write short innings reports for a simulated cricket match.
Use ONLY the facts given and copy every number exactly, in digits. Do not add context, history or statistics of your own.
Mention the total, top batter, best bowler, best partnership and turning points. 60 to 110 words, plain text, one paragraph.`;

export async function summariseInnings(matchId: string, innings: number) {
  const row = await prisma.matchInnings.findUnique({ where: { matchId_number: { matchId, number: innings } } });
  if (!row?.completed || row.summary) return;
  const [card, balls] = await Promise.all([getScorecard(matchId), ballsSince(matchId)]);
  const c = card.innings.find((i) => i.innings === innings);
  if (!c) return;
  const fallback = templateSummary(c, balls, innings === 2 ? card.result : null);
  let summary = fallback;
  let source: 'ai' | 'template' = 'template';
  if (llm.available && viewerCount(matchId) > 0) {
    const facts = {
      report: fallback, wicketsFell: c.fallOfWickets, turningPoints: turningPoints(c),
      sixes: balls.filter((b) => b.innings === innings && b.batterRuns === 6).map((b) => `${b.overDisplay} ${b.striker.name}`),
    };
    try {
      const text = cleanLine(await llm.generate({ system: SYSTEM, prompt: `Facts: ${JSON.stringify(facts)}`, timeoutMs: 12_000 }), 1200);
      if (text && isGrounded(text, facts)) { summary = text; source = 'ai'; }
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'AI summary failed; using the computed report');
    }
  }
  await prisma.matchInnings.update({ where: { id: row.id }, data: { summary, summarySource: source } });
  eventBus.publish({ type: 'summary', matchId, innings, summary, source });
}
