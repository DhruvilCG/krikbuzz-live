import { motion } from 'framer-motion';
import { ChevronDown, ChevronUp, Minus, Trophy } from 'lucide-react';
import { useAuth } from '../../store/auth';
import { useMatch } from '../../store/match';
import { api } from '../../services/api';
import { Empty, ErrorState, Skeleton } from '../ui';

export function LeaderboardPanel() {
  const rows = useMatch((s) => s.leaderboard);
  const last = useMatch((s) => s.lastOver);
  const user = useAuth((s) => s.user);
  const status = useMatch((s) => s.leaderboardStatus);
  const matchId = useMatch((s) => s.matchId);
  const retry = () => {
    if (!matchId) return;
    useMatch.setState({ leaderboardStatus: 'loading' });
    api.leaderboard(matchId).then((leaderboard) => { if (useMatch.getState().matchId === matchId) useMatch.setState({ leaderboard, leaderboardStatus: 'ready' }); }, () => useMatch.setState({ leaderboardStatus: 'error' }));
  };
  if (!rows.length && status === 'loading') return <div className="space-y-2 p-5" aria-busy="true"><p className="sr-only" role="status">Loading the leaderboard</p>{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-9" />)}</div>;
  if (!rows.length && status === 'error') return <ErrorState message="The leaderboard could not be loaded." onRetry={retry} />;
  if (!rows.length) return <Empty icon={<Trophy />} title="No predictions yet">Predict an over to open the leaderboard.</Empty>;
  return (
    <div className="h-full overflow-y-auto">
      {last && <p role="status" className="num border-b border-line px-5 py-3 text-sm text-soft">Over {last.over} went for <b className="text-fg">{last.runs}</b>. Winning range: <b className="text-lime">{last.bucket}</b></p>}
      <table className="num w-full text-sm">
        <caption className="sr-only">Prediction leaderboard</caption>
        <thead><tr className="text-left text-xs text-dim"><th scope="col" className="py-2.5 pl-5 font-semibold">Rank</th><th scope="col" className="font-semibold">Fan</th><th scope="col" className="px-2 text-right font-semibold">Exact</th><th scope="col" className="pr-5 text-right font-semibold">Points</th></tr></thead>
        <tbody>
          {rows.slice(0, 50).map((r) => (
            <motion.tr layout="position" key={r.userId} className={`border-t border-line/60 ${r.userId === user?.id ? 'bg-lime/8' : ''}`}>
              <td className="py-3 pl-5"><span className="flex items-center gap-1.5"><b className={r.rank <= 3 ? 'text-lime' : ''}>{r.rank}</b>{r.change > 0 ? <span className="flex items-center text-xs text-emerald"><ChevronUp size={14} aria-hidden /><span className="sr-only">up </span>{r.change}</span> : r.change < 0 ? <span className="flex items-center text-xs text-live"><ChevronDown size={14} aria-hidden /><span className="sr-only">down </span>{-r.change}</span> : <Minus size={12} className="text-dim" aria-label="no change" />}</span></td>
              <td className="max-w-36 truncate font-medium">{r.name}{r.userId === user?.id && <span className="text-dim"> (you)</span>}</td>
              <td className="px-2 text-right text-soft">{r.correct}/{r.predictions}</td>
              <td className="pr-5 text-right text-base font-bold">{r.points}</td>
            </motion.tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
