import { AnimatePresence, motion } from 'framer-motion';
import type { MatchDetail } from '@krikbuzz/shared';
import { useLive, usePhase } from '../../store/match';
import { phaseHeadline } from './Ceremony';
import { oversOf } from '../../utils/format';
import { BallChip, Counter, Crest } from '../ui';

export function ScoreBar({ match }: { match: MatchDetail }) {
  const s = useLive();
  const phase = usePhase();
  if (!s) {
    return (
      <section aria-label="Score" className="card flex flex-wrap items-center gap-4 p-5">
        <Crest team={match.home} /><Crest team={match.away} />
        <div><p className="text-lg font-bold">{match.home.name} vs {match.away.name}</p><p className="text-sm text-soft">{match.status === 'UPCOMING' ? 'The match has not started. Line-ups and the toss come first.' : phaseHeadline(match, phase) ?? (match.tossText ? `${match.tossText}.` : 'The first ball is moments away.')}</p></div>
      </section>
    );
  }
  const team = s.battingTeamId === match.home.id ? match.home : match.away;
  const other = team === match.home ? match.away : match.home;
  const headline = s.result ?? phaseHeadline(match, phase) ?? (s.inningsComplete ? `Innings break. ${other.name} need ${s.runs + 1} to win.` : s.required ? `${team.short} need ${s.required.runs} from ${s.required.balls} balls` : s.freeHit ? 'Free hit' : match.tossText);
  return (
    <section aria-label="Score" className="card overflow-hidden">
      <div className="h-1" style={{ background: `linear-gradient(90deg, ${team.primary} 60%, ${team.secondary})` }} />
      <div className="flex flex-wrap items-center gap-x-8 gap-y-4 p-4 sm:p-5">
        <div className="flex items-center gap-4">
          <Crest team={team} size={54} />
          <div>
            <p className="text-sm font-semibold text-soft">{team.name}</p>
            <p className="flex items-baseline gap-2.5"><span className="display text-4xl sm:text-5xl"><Counter value={s.runs} />/{s.wickets}</span><span className="num text-lg text-soft">{s.overs}<span className="text-sm text-dim"> of {s.oversLimit}</span></span></p>
          </div>
        </div>
        <dl className="num flex gap-6 text-sm">
          <div><dt className="label">Run rate</dt><dd className="text-lg font-bold">{s.runRate.toFixed(2)}</dd></div>
          {s.required && <div><dt className="label">Required</dt><dd className="text-lg font-bold text-lime">{s.required.runRate.toFixed(2)}</dd></div>}
          {s.target && <div><dt className="label">Target</dt><dd className="text-lg font-bold">{s.target}</dd></div>}
          {s.firstInnings && <div><dt className="label">{other.short}</dt><dd className="text-lg font-bold">{s.firstInnings.runs}/{s.firstInnings.wickets}</dd></div>}
        </dl>
        <p aria-live="polite" className={`text-sm font-medium lg:ml-auto lg:max-w-60 lg:text-right ${s.result ? 'text-emerald' : s.freeHit ? 'text-warn' : 'text-soft'}`}>{headline}</p>
      </div>
      <div className="grid gap-x-8 gap-y-3 border-t border-line px-4 py-3.5 sm:px-5 md:grid-cols-[1.2fr_1fr_1.4fr]">
        <div className="space-y-1">
          {[s.striker, s.nonStriker].map((b, i) => b && !s.inningsComplete && <p key={b.id} className="prose-row text-sm"><span className="truncate font-semibold">{b.name}{i === 0 && <span className="text-lime" aria-label=" on strike"> *</span>}</span><span className="num whitespace-nowrap"><b>{b.runs}</b> <span className="text-dim">({b.balls})</span></span></p>)}
          {s.inningsComplete && <p className="text-sm text-soft">Innings complete</p>}
        </div>
        <div className="space-y-1 text-sm">
          {s.bowler && <p className="prose-row"><span className="truncate font-semibold">{s.bowler.name}</span><span className="num whitespace-nowrap"><b>{s.bowler.wickets}/{s.bowler.runs}</b> <span className="text-dim">({oversOf(s.bowler.balls)})</span></span></p>}
          <p className="prose-row text-soft"><span>Partnership</span><span className="num">{s.partnership.runs} <span className="text-dim">({s.partnership.balls})</span></span></p>
        </div>
        <div>
          <p className="label mb-1.5">Over {s.currentOver}</p>
          <div className="flex min-h-8 flex-wrap gap-1.5"><AnimatePresence initial={false}>{s.thisOver.map((b, i) => <motion.span key={`${s.innings}-${s.currentOver}-${i}`} initial={{ scale: 0 }} animate={{ scale: 1 }}><BallChip ball={b} /></motion.span>)}</AnimatePresence></div>
        </div>
      </div>
    </section>
  );
}
