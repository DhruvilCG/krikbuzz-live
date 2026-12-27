import { outcomeText, type BallEvent, type CommentaryEvent } from '@krikbuzz/shared';
import { env } from '../../config/env';
import { templateCommentary } from './commentaryTemplates';
import { notFound } from '../../utils/errors';
import { prisma } from '../../utils/prisma';
import { ballLineNames, cleanLine, isGrounded, matchesBall } from './grounding';
import { llm } from './providers';
import { viewerCount } from '../realtime';

export type CommentaryLine = Pick<CommentaryEvent, 'text' | 'source' | 'extra'>;

const SYSTEM = `You are two television commentators covering ONE delivery of a cricket match, live.
Line 1: the lead commentator calls the ball. At most 18 words.
Line 2 (optional, use it about two times in three): the joker beside them adds one dry, funny remark. At most 16 words.
Rules:
- Sound like people talking, not like a report: contractions, short bursts, half sentences, the odd "oh!". It will be spoken aloud, so write scores as "82 for 3" and never use symbols, emoji, labels or quotation marks.
- Be genuinely funny, warm and clean. Tease the situation, never a person's looks, origin, religion or family.
- Match the energy: relaxed for a dot ball, off the chair for a six or a wicket.
- Say only what the JSON facts support. The outcome is final. Never invent statistics, history or names, and never use a number that is not in the facts.
- Be fresh: do not reuse any joke, opening or phrase from the previous lines.
Reply with the one or two lines only.`;

let budgetWindow = 0;
let spent = 0;
/** Per-minute budget. Big moments may use the last third that routine balls cannot. */
function withinBudget(important: boolean): boolean {
  const minute = Math.floor(Date.now() / 60_000);
  if (minute !== budgetWindow) { budgetWindow = minute; spent = 0; }
  if (spent >= (important ? env.AI_COMMENTARY_RPM : (env.AI_COMMENTARY_RPM * 2) / 3)) return false;
  spent += 1;
  return true;
}

export interface MatchPeople { players: string[]; others: string[] }
const people = new Map<string, Promise<MatchPeople>>();
/** Everyone and everything with a name in this match: the two squads, the teams and the venue. Cached per match. */
export function matchPeople(matchId: string): Promise<MatchPeople> {
  let found = people.get(matchId);
  if (!found) {
    const team = { select: { name: true, short: true, city: true, players: { select: { name: true } } } };
    found = prisma.match.findUnique({ where: { id: matchId }, select: { venue: true, homeTeam: team, awayTeam: team } }).then((m) => {
      if (!m) throw notFound('Match');
      return {
      players: [...m.homeTeam.players, ...m.awayTeam.players].map((p) => p.name),
      others: [m.venue, ...[m.homeTeam, m.awayTeam].flatMap((t) => [t.name, t.short, t.city])],
      };
    });
    found.catch(() => people.delete(matchId));
    people.set(matchId, found);
    // Bounded: a match that never completes (abandoned) is not forgotten by the end-of-match clean-up.
    if (people.size > 60) people.delete(people.keys().next().value!);
  }
  return found;
}
export const forgetPeople = (matchId: string) => people.delete(matchId);

const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Removes team, city and venue names, which any line may use. */
export const withoutPlaces = (text: string, others: string[]) => (others.length ? text.replace(new RegExp(others.filter(Boolean).map(escape).join('|'), 'g'), ' ') : text);

/** A model's line for one ball: its numbers are in the facts, its outcome words fit the ball, and it names only the people involved. */
export async function lineFits(text: string, b: BallEvent, ...facts: unknown[]): Promise<boolean> {
  if (!isGrounded(text, ...facts) || !matchesBall(text, b)) return false;
  const { players, others } = await matchPeople(b.matchId);
  return ballLineNames(withoutPlaces(text, others), b, players);
}

export function commentaryFacts(b: BallEvent) {
  const s = b.state;
  const line = (p: typeof s.striker) => p && `${p.name} ${p.runs} off ${p.balls}`;
  return {
    outcome: outcomeText(b), over: b.overDisplay, batter: b.striker.name, bowler: b.bowler.name,
    delivery: b.deliveryType.toLowerCase().replace('_', ' '), speedKph: b.trajectory.speedKph, shot: b.shotType.toLowerCase(),
    direction: b.trajectory.zone, freeHit: b.isFreeHit, dismissed: b.dismissed?.name ?? null, fielder: b.fielder?.name ?? null,
    scoreNow: `${s.runs}/${s.wickets} after ${s.overs} overs`, target: s.target, runsNeeded: s.required?.runs ?? null, ballsLeft: s.required?.balls ?? null,
    atTheCrease: [line(s.striker), line(s.nonStriker)], bowlerFigures: s.bowler && `${s.bowler.wickets}/${s.bowler.runs}`,
    partnership: s.partnership.runs, overComplete: s.overComplete, inningsComplete: s.inningsComplete, result: s.result,
  };
}

export async function generateCommentary(b: BallEvent, previous: string[]): Promise<CommentaryLine> {
  const fallback = (): CommentaryLine => ({ text: templateCommentary(b), source: 'template' });
  const important = b.isWicket || b.batterRuns >= 4 || b.state.matchComplete;
  // Nobody watching: no AI request is made. The built-in line still records the ball.
  if (!llm.available || viewerCount(b.matchId) === 0 || !withinBudget(important)) return fallback();
  const facts = commentaryFacts(b);
  try {
    const raw = await llm.generate({
      system: SYSTEM, temperature: 1, timeoutMs: 5000,
      prompt: `Facts: ${JSON.stringify(facts)}\nPrevious lines (do not repeat): ${JSON.stringify(previous.slice(-12))}`,
    });
    const text = raw.split('\n').map((l) => cleanLine(l, 200)).filter(Boolean).slice(0, 2).join('\n');
    return text && (await lineFits(text, b, facts)) ? { text, source: 'ai' } : fallback();
  } catch {
    return fallback();
  }
}

/** How many matches' names are cached (diagnostics and tests). */
export const peopleSize = () => people.size;
