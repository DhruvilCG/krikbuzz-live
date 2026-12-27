import { Link } from 'react-router-dom';
import { ArrowRight, Play, Sparkles } from 'lucide-react';
import type { LeaderboardRow, MatchSummary } from '@krikbuzz/shared';
import { MatchCard, MatchCardSkeleton, matchLine, sideScore } from '../components/MatchCard';
import { BallChip, Crest, Empty, ErrorState, LinkButton, StatusBadge } from '../components/ui';
import { useAsync, useInterval, useTitle } from '../hooks/useAsync';
import { api } from '../services/api';

/** Real data for the previews: the latest lines and standings of the match being featured. */
async function loadHome() {
  const { matches } = await api.matches();
  const featured = matches.find((m) => m.status === 'LIVE') ?? matches.find((m) => m.status === 'PAUSED') ?? null;
  const story = featured ?? matches.find((m) => m.status === 'COMPLETED') ?? null;
  const [lines, board] = story ? await Promise.all([api.commentary(story.id).catch(() => []), api.leaderboard(story.id).catch(() => [])]) : [[], []];
  return { matches, featured, lines: lines.slice(-3).reverse(), board: board.slice(0, 5) };
}

export default function LandingPage() {
  useTitle('');
  const { data, error, loading, reload } = useAsync(loadHome, []);
  useInterval(() => void reload(), 5000);
  const by = (s: MatchSummary['status']) => data?.matches.filter((m) => m.status === s) ?? [];
  const watch = data?.featured ? `/matches/${data.featured.id}` : '/matches';
  return (
    <>
      <section className="relative isolate -mt-16 overflow-hidden pt-16">
        <img src="/stadium-night.jpg" alt="" fetchPriority="high" className="absolute inset-0 -z-10 h-full w-full object-cover" />
        <div className="absolute inset-0 -z-10 bg-gradient-to-r from-ink via-ink/80 to-ink/50 lg:via-ink/75 lg:to-ink/20" />
        <div className="absolute inset-x-0 bottom-0 -z-10 h-48 bg-gradient-to-t from-ink to-transparent" />
        <div className="mx-auto grid max-w-[1440px] grid-cols-1 items-end gap-10 px-4 py-20 sm:px-6 lg:min-h-[42rem] lg:grid-cols-[1.25fr_1fr] lg:py-28">
          <div>
            {data?.featured && <Link to={watch} className="mb-6 inline-flex items-center gap-2 rounded-full bg-live px-3.5 py-1.5 text-sm font-bold text-white"><span className="size-2 animate-pulse-dot rounded-full bg-white" />LIVE MATCH</Link>}
            <h1 className="display max-w-2xl text-5xl text-balance sm:text-7xl">Experience Cricket Beyond the Boundary.</h1>
            <p className="mt-6 max-w-lg text-lg text-soft">Simulated T20 cricket, played ball by ball in a 3D stadium. Hear the commentary, call the next over and talk it through with other fans.</p>
            <div className="mt-9 flex flex-wrap gap-3">
              <LinkButton to={watch} size="lg"><Play size={18} fill="currentColor" aria-hidden />Watch live</LinkButton>
              <LinkButton to="/matches" size="lg" variant="secondary">Explore matches</LinkButton>
            </div>
          </div>
          {data?.featured && <Featured match={data.featured} />}
        </div>
      </section>

      <div className="mx-auto max-w-[1440px] space-y-20 px-4 pt-14 sm:px-6">
        {error && !data && <ErrorState message={error} onRetry={() => void reload()} />}
        {(data || !error) && <Row title="Upcoming" link="/matches?show=upcoming" matches={by('UPCOMING').slice(0, 3)} loading={loading && !data} empty="New fixtures are added regularly." />}

        <section className="grid items-center gap-8 lg:grid-cols-[1.5fr_1fr] lg:gap-14">
          <img src="/stadium-batter.jpg" alt="A batter facing a delivery in the 3D stadium" loading="lazy" className="aspect-video w-full rounded-card border border-line object-cover" />
          <div>
            <h2 className="display text-4xl">Every ball, from every angle</h2>
            <p className="mt-4 text-soft">An automatic director follows each delivery the way a broadcast crew would. Take over whenever you like, with eight camera positions and slow-motion replays of sixes, fours and wickets.</p>
            <LinkButton to={watch} variant="secondary" className="mt-7">Step into the stadium<ArrowRight size={17} aria-hidden /></LinkButton>
          </div>
        </section>

        <section className="grid gap-5 lg:grid-cols-2">
          <div className="card p-6 sm:p-8">
            <h2 className="display text-3xl">Commentary that keeps up</h2>
            <p className="mt-3 text-soft">Each ball gets its own line, written from the match data and read aloud when you turn sound on.</p>
            <ol className="mt-6 space-y-4" aria-label="Latest commentary">
              {data?.lines.map((l, i) => <li key={l.seq} className={`flex gap-3 ${i ? 'text-soft' : 'font-medium'}`}><span className={`mt-2.5 size-1.5 shrink-0 rounded-full ${i ? 'bg-line' : 'bg-lime'}`} /><span>{l.text.replace('\n', ' ')}{l.source === 'ai' && <Sparkles size={13} className="ml-1.5 inline text-emerald" aria-label="Written by AI" />}</span></li>)}
              {data && !data.lines.length && <li className="text-dim">The first line arrives with the first ball.</li>}
            </ol>
          </div>
          <div className="card p-6 sm:p-8">
            <h2 className="display text-3xl">Call the next over</h2>
            <p className="mt-3 text-soft">Pick a range before the over starts. The exact range earns 10 points, the one beside it 3.</p>
            {data?.board.length ? <Board rows={data.board} /> : <Empty title="The leaderboard is open">Nobody has predicted an over in this match yet.</Empty>}
            <LinkButton to={watch} variant="secondary" size="sm" className="mt-5">Make a prediction</LinkButton>
          </div>
        </section>

        {(data || !error) && <Row title="Recent results" link="/matches?show=completed" matches={by('COMPLETED').slice(0, 3)} loading={loading && !data} empty="Results appear here when a match finishes." />}
      </div>
    </>
  );
}

const Board = ({ rows }: { rows: LeaderboardRow[] }) => (
  <ol className="num mt-6 divide-y divide-line">{rows.map((r) => <li key={r.userId} className="flex items-center gap-4 py-2.5"><b className="w-5 text-lime">{r.rank}</b><span className="min-w-0 flex-1 truncate">{r.name}</span><b>{r.points}</b></li>)}</ol>
);

function Featured({ match: m }: { match: MatchSummary }) {
  return (
    <Link to={`/matches/${m.id}`} className="glass group block rounded-card p-5 transition-colors hover:border-white/25 sm:p-6">
      <div className="flex items-center justify-between"><StatusBadge status={m.status} /><span className="text-xs text-soft">{m.venue}</span></div>
      <div className="mt-5 space-y-4">
        {[m.home, m.away].map((t) => {
          const s = sideScore(m, t);
          return <div key={t.id} className="flex items-center gap-3.5"><Crest team={t} size={46} /><span className="min-w-0 flex-1 truncate text-lg font-semibold">{t.name}</span>{s ? <span className="num text-right"><span className="display text-3xl">{s.score}</span><span className="ml-2 text-sm text-soft">{s.overs}</span></span> : <span className="text-sm text-dim">Yet to bat</span>}</div>;
        })}
      </div>
      {!!m.state?.thisOver.length && <div className="mt-5 flex flex-wrap gap-1.5">{m.state.thisOver.map((b, i) => <BallChip key={i} ball={b} small />)}</div>}
      <p className="num mt-4 flex items-center justify-between border-t border-white/10 pt-4 text-sm text-soft">{matchLine(m)}<ArrowRight size={17} className="text-lime transition-transform group-hover:translate-x-1" aria-hidden /></p>
    </Link>
  );
}

function Row({ title, link, matches, loading, empty }: { title: string; link: string; matches: MatchSummary[]; loading: boolean; empty: string }) {
  return (
    <section>
      <div className="mb-5 flex items-end justify-between"><h2 className="display text-3xl">{title}</h2><Link to={link} className="text-sm font-semibold text-emerald hover:underline">See all</Link></div>
      {loading ? <div className="grid gap-4 md:grid-cols-3">{[0, 1, 2].map((i) => <MatchCardSkeleton key={i} />)}</div>
        : matches.length ? <div className="grid gap-4 md:grid-cols-3">{matches.map((m) => <MatchCard key={m.id} match={m} />)}</div>
        : <div className="card"><Empty title="Nothing here yet">{empty}</Empty></div>}
    </section>
  );
}
