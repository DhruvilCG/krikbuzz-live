import { Link } from 'react-router-dom';
import { ArrowRight, CalendarClock, Eye } from 'lucide-react';
import { compact, when } from '../utils/format';
import type { MatchSummary, TeamInfo } from '@krikbuzz/shared';
import { Crest, Skeleton, StatusBadge } from './ui';

/** Runs, wickets and overs for a side, from whichever innings it batted in. */
export function sideScore(m: MatchSummary, team: TeamInfo): { score: string; overs: string } | null {
  const s = m.state;
  if (!s) return null;
  if (s.battingTeamId === team.id) return { score: `${s.runs}/${s.wickets}`, overs: s.overs };
  if (s.firstInnings?.teamId === team.id) return { score: `${s.firstInnings.runs}/${s.firstInnings.wickets}`, overs: s.firstInnings.overs };
  return null;
}
export function matchLine(m: MatchSummary): string {
  if (m.result) return m.result;
  const s = m.state;
  if (m.status === 'UPCOMING') return when(m.scheduledAt);
  if (!s) return m.tossText ?? 'Starting soon';
  if (s.required) return `Need ${s.required.runs} from ${s.required.balls} balls, required rate ${s.required.runRate.toFixed(2)}`;
  if (s.inningsComplete) return `Innings break. Target ${s.runs + 1}`;
  return `Run rate ${s.runRate.toFixed(2)}`;
}
/** Share of the match's legal balls bowled so far. */
export function progress(m: MatchSummary): number {
  if (m.status === 'COMPLETED') return 1;
  if (!m.state) return 0;
  return ((m.state.innings - 1) * m.oversLimit * 6 + m.state.legalBalls) / (m.oversLimit * 12);
}

export function MatchCard({ match: m }: { match: MatchSummary }) {
  const live = m.status === 'LIVE' || m.status === 'PAUSED';
  return (
    <Link to={`/matches/${m.id}`} className="card group flex flex-col gap-4 p-5 transition-colors hover:border-dim">
      <div className="flex items-center justify-between gap-3">
        <StatusBadge status={m.status} />
        <span className="flex min-w-0 items-center gap-3 text-xs text-dim"><span className="truncate">{m.oversLimit} overs, {m.venue}</span>{live && !!m.viewers && <span className="num flex shrink-0 items-center gap-1 font-semibold text-soft" title={`${m.viewers} watching now`}><Eye size={13} className="text-live" aria-hidden /><span className="sr-only">Watching:</span>{compact(m.viewers)}</span>}</span>
      </div>
      <div className="space-y-3">
        {[m.home, m.away].map((t) => {
          const s = sideScore(m, t);
          const lost = m.winnerTeamId && m.winnerTeamId !== t.id;
          return (
            <div key={t.id} className={`flex items-center gap-3 ${lost ? 'text-soft' : ''}`}>
              <Crest team={t} size={36} />
              <span className="min-w-0 flex-1 truncate font-semibold">{t.name}</span>
              {s ? <span className="num text-right"><span className="text-lg font-bold">{s.score}</span> <span className="text-xs text-dim">({s.overs})</span></span> : live && <span className="text-xs text-dim">Yet to bat</span>}
            </div>
          );
        })}
      </div>
      {live && <div className="h-1 overflow-hidden rounded-full bg-raised" role="progressbar" aria-label="Match progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress(m) * 100)}><div className="h-full rounded-full bg-emerald" style={{ width: `${progress(m) * 100}%` }} /></div>}
      <div className="mt-auto flex items-center justify-between gap-3 text-sm">
        <span className={`flex min-w-0 items-center gap-1.5 truncate ${m.result ? 'text-emerald' : 'text-soft'}`}>{m.status === 'UPCOMING' && <CalendarClock size={15} aria-hidden />}{matchLine(m)}</span>
        <ArrowRight size={17} className="shrink-0 text-dim transition-transform group-hover:translate-x-1 group-hover:text-lime" aria-hidden />
      </div>
    </Link>
  );
}
export const MatchCardSkeleton = () => <div className="card space-y-4 p-5"><Skeleton className="h-6 w-20" /><Skeleton className="h-9" /><Skeleton className="h-9" /><Skeleton className="h-4 w-2/3" /></div>;
