import { useSearchParams } from 'react-router-dom';
import { CalendarX } from 'lucide-react';
import type { MatchSummary } from '@krikbuzz/shared';
import { MatchCard, MatchCardSkeleton } from '../components/MatchCard';
import { Empty, ErrorState } from '../components/ui';
import { useAsync, useInterval, useTitle } from '../hooks/useAsync';
import { Page } from '../layouts/AppLayout';
import { api } from '../services/api';

const FILTERS = [['all', 'All'], ['live', 'Live'], ['upcoming', 'Upcoming'], ['completed', 'Completed']] as const;
const group = (m: MatchSummary) => (m.status === 'LIVE' || m.status === 'PAUSED' ? 'live' : m.status === 'UPCOMING' ? 'upcoming' : 'completed');
const grid = 'grid gap-4 md:grid-cols-2 xl:grid-cols-3';

export default function MatchesPage() {
  useTitle('Matches');
  const [params, setParams] = useSearchParams();
  const show = FILTERS.find(([k]) => k === params.get('show'))?.[0] ?? 'all';
  const { data, error, reload } = useAsync(api.matches, []);
  useInterval(() => void reload(), 4000);
  const list = data?.matches.filter((m) => show === 'all' || group(m) === show);
  const count = (k: string) => data?.matches.filter((m) => k === 'all' || group(m) === k).length;
  return (
    <Page>
      <h1 className="display text-4xl sm:text-5xl">Match centre</h1>
      <div role="group" aria-label="Filter matches" className="mt-6 mb-7 flex gap-2 overflow-x-auto pb-1">
        {FILTERS.map(([k, label]) => <button key={k} type="button" aria-pressed={show === k} onClick={() => setParams(k === 'all' ? {} : { show: k }, { replace: true })} className={`num h-10 shrink-0 rounded-full border px-4 text-sm font-semibold ${show === k ? 'border-lime bg-lime text-ink' : 'border-line text-soft hover:border-dim hover:text-fg'}`}>{label}{data && <span className="ml-1.5 font-normal opacity-70">{count(k)}</span>}</button>)}
      </div>
      {data?.cached && <p role="status" className="mb-5 text-sm text-warn">Showing the last scores saved on this device.</p>}
      {error && !data ? <ErrorState message={error} onRetry={() => void reload()} />
        : !list ? <div className={grid}>{Array.from({ length: 6 }, (_, i) => <MatchCardSkeleton key={i} />)}</div>
        : list.length ? <div className={grid}>{list.map((m) => <MatchCard key={m.id} match={m} />)}</div>
        : <div className="card"><Empty icon={<CalendarX />} title={`No ${show === 'all' ? '' : show} matches`}>{show === 'live' ? 'The next match starts soon. This page updates by itself.' : 'Check back a little later.'}</Empty></div>}
    </Page>
  );
}
