import { Link, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import type { TeamInfo } from '@krikbuzz/shared';
import { FavouriteTeamButton } from '../components/FollowButtons';
import { Crest, Empty, ErrorState, Skeleton } from '../components/ui';
import { useAsync, useTitle } from '../hooks/useAsync';
import { Page } from '../layouts/AppLayout';
import { api } from '../services/api';
import { oversOf, ROLE_LABEL } from '../utils/format';

export function TeamsPage() {
  useTitle('Teams');
  const { data, error, reload } = useAsync(api.teams, []);
  return (
    <Page>
      <h1 className="display text-4xl sm:text-5xl">Teams</h1>
      <p className="mt-3 text-soft">Six fictional city sides and their squads. Star a favourite to hear about its matches.</p>
      {error && !data && <ErrorState message={error} onRetry={() => void reload()} />}
      <div className="mt-8 grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {!data && !error && Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-96 !rounded-card" />)}
        {data?.map((t) => (
          <section key={t.id} className="card overflow-hidden" aria-labelledby={t.id}>
            <div className="flex items-center gap-4 border-b border-line p-5"><Crest team={t} size={52} /><div><h2 id={t.id} className="text-lg font-bold">{t.name}</h2><p className="text-sm text-dim">{t.city}</p></div><FavouriteTeamButton teamId={t.id} name={t.name} /></div>
            <ol>{t.players.map((p) => <li key={p.id}><Link to={`/players/${p.id}`} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm hover:bg-raised"><span className="font-medium">{p.name}{p.isCaptain && <span className="ml-1.5 text-xs text-lime">(c)</span>}</span><span className="text-dim">{ROLE_LABEL[p.role]}</span></Link></li>)}</ol>
          </section>
        ))}
      </div>
    </Page>
  );
}

/** Illustrated portrait in team colours. */
function Portrait({ team, initials }: { team: TeamInfo; initials: string }) {
  return (
    <svg viewBox="0 0 200 220" className="h-full w-full" aria-hidden>
      <path d="M10 220c4-58 38-80 90-80s86 22 90 80z" fill={team.primary} /><path d="M78 141l22 26 22-26-22-8z" fill={team.secondary} /><path d="M82 112h36v32c-8 11-28 11-36 0z" fill="#8d5a3a" />
      <ellipse cx="100" cy="86" rx="33" ry="40" fill="#a56b46" />
      <path d="M63 78c0-31 17-46 37-46s37 15 37 46c-10-9-22-12-37-12s-27 3-37 12z" fill={team.primary} /><path d="M60 78c14-14 66-14 80 0 6 4 4 9-3 8-22-6-52-6-74 0-7 1-9-4-3-8z" fill={team.secondary} />
      <text x="100" y="203" textAnchor="middle" fontFamily="Archivo Variable" fontWeight="800" fontSize="26" fill="#fff" opacity=".9">{initials}</text>
    </svg>
  );
}

function Figures({ title, rows }: { title: string; rows: [string, string | number | null][] }) {
  return <section className="card p-6"><h2 className="mb-5 text-lg font-bold">{title}</h2><dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">{rows.map(([k, v]) => <div key={k}><dt className="label">{k}</dt><dd className="text-2xl font-bold">{v ?? <span className="text-base font-normal text-dim">None yet</span>}</dd></div>)}</dl></section>;
}

export function PlayerPage() {
  const { id = '' } = useParams();
  const { data: p, error, reload } = useAsync(() => api.player(id), [id]);
  useTitle(p?.name ?? 'Player');
  if (error) return <Page><ErrorState message={error} onRetry={() => void reload()} /></Page>;
  if (!p) return <Page><Skeleton className="h-80 !rounded-card" /></Page>;
  const { batting: b, bowling: w } = p.stats;
  return (
    <Page>
      <Link to="/teams" className="mb-5 inline-flex items-center gap-2 text-sm text-soft hover:text-fg"><ArrowLeft size={16} aria-hidden />Teams</Link>
      <header className="card relative overflow-hidden">
        <div className="absolute inset-0" style={{ background: `linear-gradient(100deg, ${p.team.primary}66, transparent 65%)` }} />
        <div className="relative flex flex-wrap items-end gap-6 px-6 pt-6 sm:px-10">
          <div className="h-52 w-48"><Portrait team={p.team} initials={p.name.split(' ').map((x) => x[0]).join('')} /></div>
          <div className="flex-1 pb-8"><p className="flex items-center gap-2 text-soft"><Crest team={p.team} size={26} />{p.team.name}</p><h1 className="display mt-2 text-4xl sm:text-6xl">{p.name}</h1><p className="mt-3 text-soft">{ROLE_LABEL[p.role]}. {p.hand === 'LEFT' ? 'Left' : 'Right'}-hand bat{p.bowlingStyle ? `, ${p.bowlingStyle.toLowerCase()}` : ''}.</p></div>
        </div>
      </header>
      {p.stats.matches ? (
        <div className="mt-5 space-y-5">
          <Figures title="Batting" rows={[['Matches', p.stats.matches], ['Runs', b.runs], ['Highest', b.highest], ['Average', b.average], ['Strike rate', b.strikeRate], ['Balls', b.balls], ['Fours', b.fours], ['Sixes', b.sixes]]} />
          {(w.balls > 0 || p.stats.catches > 0) && <Figures title="Bowling and fielding" rows={[['Overs', oversOf(w.balls)], ['Wickets', w.wickets], ['Runs conceded', w.runs], ['Economy', w.economy], ['Catches', p.stats.catches]]} />}
          <p className="text-sm text-dim">Calculated from every delivery stored on Krikbuzz Live. This player is fictional.</p>
        </div>
      ) : <div className="card mt-5"><Empty title="No deliveries yet">Figures appear after this player bats or bowls in a match here.</Empty></div>}
    </Page>
  );
}
