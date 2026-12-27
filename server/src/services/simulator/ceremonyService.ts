/**
 * Everything around the cricket that makes it feel like a broadcast: line-ups, the toss, the
 * walk-out, the innings break and the result. Each phase is stored on the match state with
 * its end time, so a restart, a pause or a late viewer picks it up exactly where it is.
 */
import { PHASE_MS, PRE_MATCH, type MatchPhase, type PhaseData, type PhaseName } from '@krikbuzz/shared';
import { env } from '../../config/env';
import { bestBowler, topBatter } from '../../engine/stats';
import { Prisma, prisma } from '../../utils/prisma';
import { ensureToss, getScorecard } from '../match/matchService';
import { eventBus } from '../realtime/eventBus';
import { viewerCount } from '../realtime';
import { cleanLine, isGrounded } from '../ai/grounding';
import { llm } from '../ai/providers';

const scaled = (phase: PhaseName) => Math.round((PHASE_MS[phase] ?? 0) * env.CEREMONY_SPEED);

type Phaseable = { phase: string; phaseEndsAt: Date | null };
export type Sleeper = (ms: number) => Promise<void>;

export async function currentPhase(matchId: string): Promise<MatchPhase> {
  const s = await prisma.matchState.findUniqueOrThrow({ where: { matchId } });
  return { phase: s.phase as PhaseName, endsAt: s.phaseEndsAt?.toISOString() ?? null, data: (s.phaseData as PhaseData | null) ?? {} };
}

type PhaseListener = (matchId: string, phase: PhaseName, data: PhaseData) => void;
const listeners: PhaseListener[] = [];
export const onPhase = (l: PhaseListener) => { listeners.push(l); };

async function enter(matchId: string, phase: PhaseName, data: PhaseData, ms: number | null) {
  const endsAt = ms === null ? null : new Date(Date.now() + ms);
  await prisma.matchState.update({ where: { matchId }, data: { phase, phaseEndsAt: endsAt, phaseData: data as Prisma.InputJsonValue } });
  eventBus.publish({ type: 'phase', matchId, phase, endsAt: endsAt?.toISOString() ?? null, data });
  for (const l of listeners) l(matchId, phase, data);
}

const first = (name: string) => name.split(' ')[0];
const last = (name: string) => name.split(' ').slice(-1)[0];
const pick = <T>(seed: number, salt: number, xs: T[]) => xs[(seed * 31 + salt * 17) % xs.length];

async function matchWithSquads(matchId: string) {
  const players = { players: { orderBy: { battingOrder: 'asc' as const } } };
  return prisma.match.findUniqueOrThrow({ where: { id: matchId }, include: { homeTeam: { include: players }, awayTeam: { include: players } } });
}
type Full = Awaited<ReturnType<typeof matchWithSquads>>;
type Side = Full['homeTeam'];
const captain = (t: Side) => t.players.find((p) => p.isCaptain) ?? t.players[0];
const keeper = (t: Side) => t.players.find((p) => p.role === 'WICKET_KEEPER') ?? t.players[0];

const PHASE_SYSTEM = `You are the two-person commentary box of a simulated T20 cricket broadcast: a lead commentator and a dry, warm, genuinely funny partner.
Write what they say at this moment of the broadcast: first the lead (at most 26 words), then the partner's joke (at most 18 words).
Use only the facts given. Copy names and numbers exactly; invent no statistics, history or names. Spoken aloud: no symbols, emoji or quotes. Tease the occasion, never a person's looks, origin, religion or family.
Reply with JSON only: {"lines":["lead line","partner line"]}`;

/** The AI rewrites a phase's lines when someone is watching. The given lines remain the fallback. */
async function voiced(matchId: string, phase: PhaseName, data: PhaseData): Promise<PhaseData> {
  if (!data.lines?.length || !llm.available || viewerCount(matchId) === 0) return data;
  const { lines: fallback, lineup, ...facts } = data;
  const context = { moment: phase, ...facts, lineup: lineup?.map((p) => `${p.name}${p.isCaptain ? ' (captain)' : ''}${p.role === 'WICKET_KEEPER' ? ' (wicketkeeper)' : ''}`), factsInPlainWords: fallback };
  try {
    const raw = await llm.generate({ system: PHASE_SYSTEM, json: true, temperature: 1, timeoutMs: 4500, prompt: JSON.stringify(context) });
    const lines = ((JSON.parse(raw.replace(/^```(?:json)?|```$/g, '').trim()) as { lines?: unknown[] }).lines ?? []).map((l) => cleanLine(String(l), 240)).filter(Boolean).slice(0, 2);
    return lines.length && lines.every((l) => isGrounded(l, context)) ? { ...data, lines } : data;
  } catch {
    return data;
  }
}

/** Words for each phase. The built-in lines are deterministic; the AI's, when present, replace them. */
export async function phaseData(matchId: string, phase: PhaseName): Promise<PhaseData> {
  const m = await matchWithSquads(matchId);
  const { homeTeam: home, awayTeam: away, seed } = m;
  const lineup = (t: Side) => t.players.map((p) => ({ id: p.id, name: p.name, role: p.role, isCaptain: p.isCaptain }));
  switch (phase) {
    case 'LINEUPS_HOME':
      return { teamId: home.id, lineup: lineup(home), lines: [
        `Good evening, and welcome to ${m.venue}! It's ${home.name} against ${away.name}, ${m.oversLimit} overs a side.`,
        pick(seed, 1, [`${home.name} first. ${captain(home).name} leads them, and ${last(keeper(home).name)} keeps wicket.`, `Here's the home side. Captain ${captain(home).name}, gloves with ${last(keeper(home).name)}.`]),
      ] };
    case 'LINEUPS_AWAY':
      return { teamId: away.id, lineup: lineup(away), lines: [
        `And the visitors, ${away.name}, led by ${captain(away).name}.`,
        pick(seed, 2, ["Two good sides. One very nervous scorer.", "I've done my homework. I've also forgotten all of it.", 'Lovely evening for it. Even the floodlights look excited.']),
      ] };
    case 'TOSS':
      return { callerTeamId: away.id, caller: captain(away).name, lines: [
        `The captains are out in the middle. ${last(captain(away).name)} will call.`, pick(seed, 3, ["Heads or tails. The most important guess of the evening.", "Shiny coin. Somebody's polished that."]),
      ] };
    case 'TOSS_RESULT': {
      const t = await ensureToss(matchId);
      const winner = t.tossWinnerId === home.id ? home : away;
      const batting = (t.tossDecision === 'bat') === (winner === home) ? home : away;
      const call = (t.tossCall ?? 'heads') as 'heads' | 'tails';
      const callerWon = winner.id === away.id;
      const coin = callerWon ? call : call === 'heads' ? 'tails' : 'heads';
      return { winnerTeamId: winner.id, decision: t.tossDecision as 'bat' | 'bowl', call, coin, battingTeamId: batting.id, lines: [
        `${last(captain(away).name)} calls ${call}... and it's ${coin}! ${winner.name} win the toss and will ${t.tossDecision} first.`,
        t.tossDecision === 'bat' ? pick(seed, 4, ['Put some runs on the board. Old-fashioned. I like it.', 'Batting first. Brave, or they just fancy dinner early.']) : pick(seed, 4, ['Bowl first and chase. Everyone loves a chase.', "They'll bowl. Somebody's checked the dew forecast."]),
      ] };
    }
    case 'WALKOUT': {
      const t = await ensureToss(matchId);
      const batFirst = (t.tossWinnerId === home.id) === (t.tossDecision === 'bat') ? home : away;
      const field = batFirst === home ? away : home;
      const openers = batFirst.players.slice(0, 2).map((p) => p.name);
      return { battingTeamId: batFirst.id, openers, lines: [
        `Here come the players. ${field.name} take the field, and ${first(openers[0])} ${last(openers[0])} and ${last(openers[1])} will open for ${batFirst.name}.`,
        pick(seed, 5, ['Here we go. Seat belts on.', 'Phones down, everybody. This is the good bit.']),
      ] };
    }
    case 'INNINGS_BREAK': {
      const card = await getScorecard(matchId);
      const i1 = card.innings[0];
      const bat = topBatter(i1);
      const bowl = bestBowler(i1);
      const chasing = i1.teamId === home.id ? away : home;
      return {
        firstInnings: { teamId: i1.teamId, runs: i1.runs, wickets: i1.wickets, overs: i1.overs }, target: i1.runs + 1, battingTeamId: chasing.id,
        topBatter: bat && { name: bat.name, runs: bat.runs, balls: bat.balls }, bestBowler: bowl && { name: bowl.name, wickets: bowl.wickets, runs: bowl.runs },
        lines: [
          `That's the innings. ${i1.teamName} finish on ${i1.runs} for ${i1.wickets}, so ${chasing.name} need ${i1.runs + 1} to win.`,
          bat ? `${bat.name} top scored with ${bat.runs}. ${pick(seed, 6, ['Time for a cup of tea and a strong opinion.', 'Big chase or easy chase? Ask me in ten minutes.'])}` : 'Time for a cup of tea and a strong opinion.',
        ],
      };
    }
    default:
      return {};
  }
}

/** Plays whatever is left of the pre-match. Returns false if the runner was stopped. */
export async function runPreMatch(matchId: string, sleep: Sleeper, stopped: () => boolean): Promise<boolean> {
  const state: Phaseable = await prisma.matchState.findUniqueOrThrow({ where: { matchId } });
  if (!env.CEREMONY || state.phase === 'PLAY') return true;
  let start = Math.max(0, PRE_MATCH.indexOf(state.phase as PhaseName));
  if (state.phaseEndsAt && PRE_MATCH.includes(state.phase as PhaseName)) {
    // Resume the phase on screen instead of starting the broadcast again.
    const left = state.phaseEndsAt.getTime() - Date.now();
    if (left > 0) { await sleep(left); if (stopped()) return false; }
    start += 1;
  }
  for (const phase of PRE_MATCH.slice(start)) {
    await enter(matchId, phase, await voiced(matchId, phase, await phaseData(matchId, phase)), scaled(phase));
    await sleep(scaled(phase));
    if (stopped()) return false;
  }
  await enter(matchId, 'PLAY', {}, null);
  return true;
}

/** Between innings. Resumable like the pre-match. */
export async function runInningsBreak(matchId: string, sleep: Sleeper, stopped: () => boolean): Promise<boolean> {
  if (!env.CEREMONY) return true;
  const state: Phaseable = await prisma.matchState.findUniqueOrThrow({ where: { matchId } });
  if (state.phase === 'INNINGS_BREAK' && state.phaseEndsAt) {
    const left = state.phaseEndsAt.getTime() - Date.now();
    if (left > 0) await sleep(left);
  } else {
    await enter(matchId, 'INNINGS_BREAK', await voiced(matchId, 'INNINGS_BREAK', await phaseData(matchId, 'INNINGS_BREAK')), scaled('INNINGS_BREAK'));
    await sleep(scaled('INNINGS_BREAK'));
  }
  if (stopped()) return false;
  await enter(matchId, 'PLAY', {}, null);
  return true;
}

/** Run, wicket and catch contributions, with a nudge for the winning side. */
export async function playerOfMatch(matchId: string) {
  const [card, m] = await Promise.all([getScorecard(matchId), matchWithSquads(matchId)]);
  const scores = new Map<string, { score: number; runs: number; balls: number; wickets: number; conceded: number }>();
  const of = (id: string) => { let s = scores.get(id); if (!s) scores.set(id, (s = { score: 0, runs: 0, balls: 0, wickets: 0, conceded: 0 })); return s; };
  for (const i of card.innings) {
    for (const b of i.batting) { const s = of(b.id); s.runs += b.runs; s.balls += b.balls; s.score += b.runs + (b.balls >= 10 ? (b.runs - b.balls * 1.25) * 0.4 : 0); }
    for (const w of i.bowling) { const s = of(w.id); s.wickets += w.wickets; s.conceded += w.runs; s.score += w.wickets * 22 + (w.balls >= 12 ? (w.balls * 1.35 - w.runs) * 0.8 : 0); }
  }
  const everyone = [...m.homeTeam.players, ...m.awayTeam.players];
  let best: { id: string; name: string; teamId: string; summary: string } | null = null;
  let top = -Infinity;
  for (const [id, s] of scores) {
    const p = everyone.find((x) => x.id === id);
    if (!p) continue;
    const score = s.score * (p.teamId === m.winnerTeamId ? 1.2 : 1);
    if (score <= top) continue;
    top = score;
    const parts = [s.balls ? `${s.runs} off ${s.balls}` : '', s.wickets || s.conceded ? `${s.wickets} for ${s.conceded}` : ''].filter(Boolean);
    best = { id, name: p.name, teamId: p.teamId, summary: parts.join(' and ') };
  }
  return best;
}

/** After the last ball: player of the match, then the result phase that stays on screen. */
export async function finishMatch(matchId: string, announce = true) {
  const m = await prisma.match.findUniqueOrThrow({ where: { id: matchId } });
  const pom = m.status === 'COMPLETED' ? await playerOfMatch(matchId) : null;
  if (pom) await prisma.match.update({ where: { id: matchId }, data: { playerOfMatchId: pom.id } });
  const data: PhaseData = {
    result: m.result ?? 'Match abandoned', winnerTeamId: m.winnerTeamId ?? undefined, playerOfMatch: pom ?? undefined,
    lines: [`${m.result ?? 'The match has been abandoned'}.`, ...(pom ? [`And the player of the match is ${pom.name}, ${pom.summary}.`] : [])],
  };
  if (announce) await enter(matchId, 'RESULT', await voiced(matchId, 'RESULT', data), null);
  else await prisma.matchState.update({ where: { matchId }, data: { phase: 'RESULT', phaseEndsAt: null, phaseData: data as Prisma.InputJsonValue } });
}
