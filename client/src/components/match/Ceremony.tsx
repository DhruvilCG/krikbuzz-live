import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Award, Coins, Footprints, Target, Trophy } from 'lucide-react';
import { PHASE_MS, PRE_MATCH, type MatchDetail, type MatchPhase, type PhaseName, type TeamInfo } from '@krikbuzz/shared';
import { usePhase } from '../../store/match';
import { Crest } from '../ui';

const ROLE: Record<string, string> = { BATTER: 'Batter', BOWLER: 'Bowler', ALL_ROUNDER: 'All-rounder', WICKET_KEEPER: 'Wicketkeeper' };

/** Ticks once a second so countdowns stay true. */
function useNow() {
  const [now, set] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => set(Date.now()), 1000); return () => clearInterval(t); }, []);
  return now;
}
const clock = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** Time until the next ball, counting the pre-match phases still to come. */
export function untilPlay(p: MatchPhase, now: number): number | null {
  if (!p.endsAt) return null;
  const left = new Date(p.endsAt).getTime() - now;
  if (p.phase === 'INNINGS_BREAK') return left;
  const i = PRE_MATCH.indexOf(p.phase as PhaseName);
  return i < 0 ? null : left + PRE_MATCH.slice(i + 1).reduce((t, x) => t + (PHASE_MS[x] ?? 0), 0);
}

const team = (m: MatchDetail, id?: string): TeamInfo => (id === m.away.id ? m.away : m.home);
const card = 'glass rounded-2xl p-4 shadow-2xl sm:p-5';
const enter = { initial: { opacity: 0, y: 18 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: -10 }, transition: { duration: 0.35 } };

/** Broadcast graphics for everything that is not a delivery. */
export function CeremonyOverlay({ match }: { match: MatchDetail }) {
  const p = usePhase();
  const now = useNow();
  if (!p || p.phase === 'PLAY' || p.phase === 'PRE') return null;
  const d = p.data;
  const wait = untilPlay(p, now);
  let body: React.ReactNode = null;

  if (p.phase === 'LINEUPS_HOME' || p.phase === 'LINEUPS_AWAY') {
    const t = team(match, d.teamId);
    body = (
      <motion.section key={p.phase} {...enter} className={`${card} absolute top-14 left-3 w-[min(22rem,calc(100%-1.5rem))] sm:left-5`} aria-label={`${t.name} playing eleven`}>
        <div className="mb-3 flex items-center gap-3"><Crest team={t} size={40} /><div><p className="label">Playing XI</p><h3 className="text-lg font-bold">{t.name}</h3></div></div>
        <ol className="grid gap-0.5 text-sm sm:gap-1">
          {d.lineup?.map((pl, i) => (
            <motion.li key={pl.id} initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.25 + i * 0.07 }} className="flex items-center gap-2.5">
              <span className="num w-4 text-right text-dim">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate font-medium">{pl.name}{pl.isCaptain && <span className="ml-1.5 rounded bg-lime px-1 text-[0.65rem] font-bold text-ink" title="Captain">C</span>}{pl.role === 'WICKET_KEEPER' && <span className="ml-1.5 rounded bg-raised px-1 text-[0.65rem] font-bold text-soft" title="Wicketkeeper">WK</span>}</span>
              <span className="text-xs text-dim max-sm:hidden">{ROLE[pl.role]}</span>
            </motion.li>
          ))}
        </ol>
      </motion.section>
    );
  } else if (p.phase === 'TOSS' || p.phase === 'TOSS_RESULT') {
    const won = p.phase === 'TOSS_RESULT' && d.winnerTeamId ? team(match, d.winnerTeamId) : null;
    body = (
      <motion.section key="toss" {...enter} className={`${card} absolute top-14 left-3 w-[min(19rem,calc(100%-1.5rem))] text-center sm:left-5`} aria-label="The toss">
        <p className="label flex items-center justify-center gap-1.5"><Coins size={14} aria-hidden />The toss</p>
        <div className="my-3 flex justify-center" aria-hidden><span className={`grid size-14 place-items-center rounded-full border-4 border-[#e9c46a] bg-[#f4d58d] font-bold text-[#7a5b12] ${won ? '' : 'animate-[spin_0.45s_linear_infinite] [transform-style:preserve-3d]'}`}>{won ? (d.coin === 'heads' ? 'H' : 'T') : ''}</span></div>
        {won ? <p className="text-lg font-bold"><span className="block text-sm font-medium text-soft">{d.call ? `The call was ${d.call}.` : ''}</span>It's {d.coin}! <span className="text-lime">{won.name}</span> win the toss and will {d.decision} first.</p> : <p className="text-lg font-semibold">{d.caller} calls...</p>}
      </motion.section>
    );
  } else if (p.phase === 'WALKOUT') {
    const bat = team(match, d.battingTeamId);
    body = (
      <motion.section key="walk" {...enter} className={`${card} absolute bottom-16 left-3 max-w-md sm:left-5`} aria-label="Players walking out">
        <p className="flex items-center gap-2 font-bold"><Footprints size={17} className="text-lime" aria-hidden />The players are walking out</p>
        {d.openers && <p className="mt-1 text-sm text-soft">Opening for {bat.name}: {d.openers.join(' and ')}</p>}
      </motion.section>
    );
  } else if (p.phase === 'INNINGS_BREAK' && d.firstInnings) {
    const first = team(match, d.firstInnings.teamId);
    const chase = team(match, d.battingTeamId);
    body = (
      <motion.section key="break" {...enter} className={`${card} absolute top-14 left-3 w-[min(24rem,calc(100%-1.5rem))] sm:left-5`} aria-label="Innings break">
        <p className="label">Innings break</p>
        <p className="mt-2 flex items-center gap-3"><Crest team={first} size={36} /><span className="font-semibold">{first.name}</span><span className="display ml-auto text-3xl">{d.firstInnings.runs}/{d.firstInnings.wickets}</span></p>
        <p className="num mt-1 text-right text-sm text-dim">{d.firstInnings.overs} overs</p>
        <dl className="mt-3 space-y-1.5 border-t border-white/10 pt-3 text-sm">
          {d.topBatter && <div className="prose-row"><dt className="text-soft">Top score</dt><dd className="num"><b>{d.topBatter.name}</b> {d.topBatter.runs} ({d.topBatter.balls})</dd></div>}
          {d.bestBowler && <div className="prose-row"><dt className="text-soft">Best bowling</dt><dd className="num"><b>{d.bestBowler.name}</b> {d.bestBowler.wickets}/{d.bestBowler.runs}</dd></div>}
        </dl>
        <p className="mt-3 flex items-center gap-2 rounded-xl bg-lime/12 px-3 py-2 font-semibold"><Target size={17} className="text-lime" aria-hidden />{chase.name} need {d.target} to win</p>
      </motion.section>
    );
  } else if (p.phase === 'RESULT' && d.result) {
    const pom = d.playerOfMatch;
    body = (
      <motion.section key="result" {...enter} className={`${card} absolute inset-x-3 top-1/2 mx-auto max-w-md -translate-y-1/2 text-center`} aria-label="Result">
        <Trophy className="mx-auto text-lime" size={30} aria-hidden />
        <p className="display mt-2 text-2xl text-balance">{d.result}</p>
        {pom && <p className="mt-4 flex items-center justify-center gap-2 text-sm"><Award size={17} className="text-emerald" aria-hidden /><span className="text-soft">Player of the match</span><b>{pom.name}</b><span className="text-dim">{pom.summary}</span></p>}
      </motion.section>
    );
  }
  return (
    <>
      <AnimatePresence mode="wait">{body}</AnimatePresence>
      {wait !== null && <p role="timer" aria-live="off" className="num glass absolute top-12 right-3 rounded-full px-3 py-1 text-xs font-semibold sm:top-14 sm:right-4">{p.phase === 'INNINGS_BREAK' ? 'Chase starts in' : 'First ball in'} {clock(wait)}</p>}
    </>
  );
}

/** Text for the phase, for the score area and the commentary feed. */
export function phaseHeadline(m: MatchDetail, p: MatchPhase | null): string | null {
  if (!p) return null;
  const d = p.data;
  switch (p.phase) {
    case 'LINEUPS_HOME': case 'LINEUPS_AWAY': return 'Team line-ups. The toss is next.';
    case 'TOSS': return `The toss: ${d.caller} calls.`;
    case 'TOSS_RESULT': case 'WALKOUT': return d.winnerTeamId || m.tossText ? `${m.tossText ?? ''}. The players are walking out.`.replace(/^\. /, '') : 'The players are walking out.';
    case 'INNINGS_BREAK': return d.target ? `Innings break. ${team(m, d.battingTeamId).name} need ${d.target} to win.` : 'Innings break.';
    default: return null;
  }
}
