/**
 * Guards against invented facts in model output. Every number a model writes (in digits or
 * as a word) must already appear in the verified facts it was given; it may name only people
 * the facts name; and a line about one delivery may not claim a different outcome. Anything
 * that fails is discarded in favour of the computed answer or the built-in line.
 */
import type { BallEvent } from '@krikbuzz/shared';

const NUMBERS = /\d+(?:\.\d+)?/g;
const normal = (n: string) => String(Number(n));
/** Number words that state a quantity. "one", "four" and "six" are left out: they are idioms and outcomes, checked below. */
const NUMBER_WORDS: Record<string, string> = {
  two: '2', three: '3', five: '5', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12', fifteen: '15',
  twenty: '20', thirty: '30', forty: '40', fifty: '50', sixty: '60', seventy: '70', eighty: '80', ninety: '90', hundred: '100',
  century: '100', 'half-century': '50', 'half century': '50',
};
const WORD_RE = new RegExp(`\\b(?:${Object.keys(NUMBER_WORDS).sort((a, b) => b.length - a.length).join('|')})\\b`, 'gi');
const numbersIn = (text: string) => [...(text.match(NUMBERS) ?? []), ...(text.match(WORD_RE) ?? []).map((w) => NUMBER_WORDS[w.toLowerCase()])];

export function isGrounded(text: string, ...sources: unknown[]): boolean {
  const known = new Set((sources.map((s) => (typeof s === 'string' ? s : JSON.stringify(s))).join(' ').match(NUMBERS) ?? []).map(normal));
  return numbersIn(text).every((n) => known.has(normal(n)));
}

/** A rephrasing of `required` (a computed answer) still carries at least one of its figures, if it has any. */
export function keepsNumbers(text: string, required: string): boolean {
  const need = (required.match(NUMBERS) ?? []).map(normal);
  if (!need.length) return true;
  const have = new Set(numbersIn(text).map(normal));
  return need.some((n) => have.has(n));
}

/** Capitalised words that start sentences or exclamations and are not names. */
const NOT_NAMES = new Set('I Oh Ooh Ah Aha Wow What Well That This There The He She It They His Her Their And But So Now Here Yes No Not Nope Shot Lovely Brilliant Great Good Big Huge Sir Sorry Gone Out Six Four Dot Wide Over Hello Hi Hey Ladies Gentlemen Folks Friends Absolutely Just Easy Oops Uh Um Look Watch Glorious Magnificent Beautiful Pure Classy Class Delightful Superb Cracking Oof Ouch Wicket Boundary Maximum Free Hit Bowled Caught Stumped Run'.split(' '));
const tokens = (names: string[]) => new Set(names.flatMap((n) => n.split(/[\s.'-]+/)).filter((t) => t.length >= 2));

/**
 * The text names nobody outside `allowed`: no other player of the match (`known`) and no
 * invented person (two or more capitalised words together that are neither allowed nor
 * ordinary words).
 */
export function namesAllowed(text: string, allowed: string[], known: string[]): boolean {
  const ok = tokens(allowed);
  for (const t of tokens(known)) if (!ok.has(t) && new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text)) return false;
  for (const run of text.match(/\b[A-Z][a-zA-Z']+(?:\s+[A-Z][a-zA-Z']+)+/g) ?? []) {
    const strangers = run.split(/\s+/).filter((w) => !ok.has(w.replace(/'s$/, '')) && !NOT_NAMES.has(w));
    if (strangers.length >= 2) return false;
  }
  return true;
}

/** Words that state what happened to a ball, and whether this ball bears them out. */
export function matchesBall(text: string, b: BallEvent): boolean {
  // Phrases that mention the boundary without claiming one: "saved the boundary", "just short of the rope".
  const t = text.toLowerCase().replace(/\b(?:sav|stopp|cut|keep|kept|prevent|deny|denied|den)\w*(?: off)? (?:the |a )?(?:boundary|four|rope)|\b(?:short of|inside|near|before|in front of|towards|toward) (?:the )?(?:boundary|rope|ropes|fence)/g, ' ')
    // Fielding positions and the pitch: "mid-wicket", "the keeper", "round the wicket", "a flat wicket".
    .replace(/\b(?:deep |short )?mid-?wicket\b|\bwicket-?keep\w*|\b(?:over|round|around) the wicket\b|\b(?:flat|slow|dry|good|green|turning|true|sticky|dead|two-paced) (?:wicket|pitch)\b|\bthe wicket (?:is|looks|has)\b/g, ' ')
    // Wishes and near misses: "deserved a wicket", "so nearly a wicket", "looking for a wicket", "wicket-taking ball".
    .replace(/\b(?:deserved|deserves|deserving of|nearly|almost|looking for|hunting for|needs?|wants?|wanting|in search of|chance of|no|could have been|should have been|might have been) (?:a |the |another )?wicket\b|\bwicket-?taking\b|\bwicket ball\b/g, ' ');
  const says = (re: RegExp) => re.test(t);
  const extrasBoundary = (b.extraType === 'BYE' || b.extraType === 'LEG_BYE') ? b.extras === 4 : b.extraType === 'WIDE' && b.extras === 5;
  if (says(/\bsix(?:es)?\b|\bmaximum\b|\bout of the (?:park|ground|stadium)\b|\binto the stands\b/) && b.batterRuns !== 6) return false;
  if (says(/\bfour\b/) && b.batterRuns !== 4 && !extrasBoundary) return false;
  if (says(/\bboundar(?:y|ies)\b|\bfence\b|\bropes?\b/) && b.batterRuns < 4 && !extrasBoundary) return false;
  if (says(/\bhat-?trick\b|\bfive-?for\b|\bfifer\b|\brecord\b/)) return false; // Not in the facts of one ball.
  const wicketWords = /\bwicket\b|\bbowled him\b|\bclean(?:ed)? (?:him )?(?:up|bowled)\b|\bknock(?:s|ed)? (?:him )?over\b|(?<!(?:whoever|someone|somebody|nobody|spectator|fan|crowd|who) )\bcaught\b(?! (?:that|it|in two minds|napping|off guard|in the crowd|by (?:a|the) (?:fan|spectator|crowd)))|\bstumped\b|\blbw\b|\bleg before\b|\brun out\b|\bdismiss(?:ed|al)\b|\bdeparts\b|\bwalks? back\b|\bhas to go\b|\b(?:is|he's|she's|that's|thats|given|and he's|he is) out\b(?! of)|\bout!/;
  if (!b.isWicket && says(wicketWords)) return false;
  if (b.isWicket) {
    const modes: [RegExp, string][] = [[/(?<!(?:whoever|someone|somebody|nobody|spectator|fan|crowd|who) )\bcaught\b(?! (?:that|it|in two minds|napping|off guard|in the crowd))/, 'CAUGHT'], [/\bstumped\b/, 'STUMPED'], [/\blbw\b|\bleg before\b/, 'LBW'], [/\brun out\b/, 'RUN_OUT'], [/\bbowled him\b|\bclean(?:ed)? (?:him )?(?:up|bowled)\b|\bstumps\b/, 'BOWLED']];
    if (modes.some(([re, mode]) => re.test(t) && mode !== b.wicketType)) return false;
  }
  if (says(/\b(?:a|another) wide\b|\bwides\b/) && b.extraType !== 'WIDE') return false;
  if (says(/\bno-?ball\b/) && b.extraType !== 'NO_BALL') return false;
  if (says(/\bleg-?byes?\b/) && b.extraType !== 'LEG_BYE') return false;
  if (says(/(?<!leg[- ])\bbyes?\b/) && b.extraType !== 'BYE') return false;
  if (says(/\bfree hit\b/) && !b.isFreeHit && b.extraType !== 'NO_BALL') return false;
  return true;
}

/** People one ball's line may name: the bowler, the striker, whoever was out and the fielder; the non-striker only beside the striker. */
export function ballLineNames(text: string, b: BallEvent, known: string[]): boolean {
  const people = [b.striker.name, b.bowler.name, b.dismissed?.name, b.fielder?.name].filter(Boolean) as string[];
  const partner = b.state.nonStriker?.name;
  if (namesAllowed(text, people, known)) return true;
  if (!partner || !namesAllowed(text, [...people, partner], known)) return false;
  // The partner did not face this ball: naming them is fine only alongside the striker.
  return [...tokens([b.striker.name])].some((t) => new RegExp(`\\b${t}\\b`).test(text));
}

export const cleanLine = (s: string, max = 400) => s.replace(/^["'\s]+|["'\s]+$/g, '').replace(/[*_#`]/g, '').replace(/\s+/g, ' ').slice(0, max);
