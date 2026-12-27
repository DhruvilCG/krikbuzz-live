import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ChartNoAxesCombined, ClipboardList, MapPin, MessageSquareText, MessagesSquare, SearchX, Sparkles, Target, Trophy } from 'lucide-react';
import { FollowMatchButton } from '../components/FollowButtons';
import { AskPanel } from '../components/match/AskPanel';
import { ChatPanel } from '../components/match/ChatPanel';
import { Commentary } from '../components/match/Commentary';
import { LeaderboardPanel } from '../components/match/LeaderboardPanel';
import { PredictPanel } from '../components/match/PredictPanel';
import { BallAnnouncer } from '../components/match/BallAnnouncer';
import { ScoreBar } from '../components/match/ScoreBar';
import { Scorecards } from '../components/match/Scorecards';
import { Stage } from '../components/match/Stage';
import { Stats } from '../components/match/Stats';
import { Empty, ErrorState, LinkButton, Skeleton, Tabs, type Tab } from '../components/ui';
import { useTitle } from '../hooks/useAsync';
import { useMatchStream } from '../hooks/useMatchStream';
import { Page } from '../layouts/AppLayout';
import { api } from '../services/api';
import { prepare, speak, useAudio } from '../services/audio';
import { useMatch } from '../store/match';
import { when } from '../utils/format';

type Main = 'commentary' | 'scorecard' | 'stats';
type Side = 'chat' | 'predict' | 'board' | 'ask';
const MAIN: Tab<Main>[] = [{ id: 'commentary', label: 'Commentary', icon: <MessageSquareText size={16} aria-hidden /> }, { id: 'scorecard', label: 'Scorecard', icon: <ClipboardList size={16} aria-hidden /> }, { id: 'stats', label: 'Stats', icon: <ChartNoAxesCombined size={16} aria-hidden /> }];
const SIDE: Tab<Side>[] = [{ id: 'chat', label: 'Chat', icon: <MessagesSquare size={16} aria-hidden /> }, { id: 'predict', label: 'Predict', icon: <Target size={16} aria-hidden /> }, { id: 'board', label: 'Ranks', icon: <Trophy size={16} aria-hidden /> }, { id: 'ask', label: 'Ask', icon: <Sparkles size={16} aria-hidden /> }];

/** Refreshes the scorecard after each revealed ball. Only the newest request may write: an older answer arriving late is dropped. */
export function useScorecard(id: string, revealed: number) {
  const latest = useRef(0);
  useEffect(() => {
    if (!revealed) return;
    const t = setTimeout(() => {
      const mine = ++latest.current;
      api.scorecard(id).then((scorecard) => { if (mine === latest.current && useMatch.getState().matchId === id) useMatch.setState({ scorecard }); }).catch(() => undefined);
    }, 150);
    return () => clearTimeout(t);
  }, [id, revealed]);
}
/** Speaks each commentary line once its ball has been revealed. Never speaks history. */
function useSpokenCommentary(id: string) {
  const revealed = useMatch((s) => s.revealed);
  const lines = useMatch((s) => s.lines);
  const enabled = useAudio((s) => s.enabled);
  const from = useRef(0);
  const said = useRef(new Set<number>());
  useEffect(() => { api.config().then((c) => useAudio.setState({ mode: c.tts })).catch(() => undefined); }, []);
  // Turning sound on speaks the latest line, so the listener hears it work straight away.
  useEffect(() => { from.current = useMatch.getState().revealed - (enabled ? 1 : 0); said.current.clear(); }, [id, enabled]);
  useEffect(() => {
    if (!enabled) return;
    const newest = Object.keys(lines).length ? lines[Math.max(...Object.keys(lines).map(Number))] : undefined;
    if (newest && newest.seq > revealed) prepare(id, newest);
    // A burst means that the viewer was away: resume with the latest ball only.
    for (let seq = Math.max(from.current + 1, revealed - 1); seq <= revealed; seq++) {
      if (lines[seq] && !said.current.has(seq)) { said.current.add(seq); speak(id, lines[seq]); }
    }
  }, [id, revealed, lines, enabled]);
}

export default function MatchPage() {
  const { id = '' } = useParams();
  useMatchStream(id);
  const ours = useMatch((s) => s.matchId === id);
  const match = useMatch((s) => (s.matchId === id ? s.match : null));
  const error = useMatch((s) => s.error);
  const missing = useMatch((s) => s.missing);
  const revealed = useMatch((s) => s.revealed);
  const [main, setMain] = useState<Main>('commentary');
  const [side, setSide] = useState<Side>('chat');
  useScorecard(id, revealed);
  useSpokenCommentary(id);
  useTitle(match?.title ?? 'Match');

  if (ours && missing && !match) return <Page><div className="card"><Empty icon={<SearchX />} title="Match not found"><p className="mb-5">This match does not exist. The link may be old or mistyped.</p><LinkButton to="/matches">See all matches</LinkButton></Empty></div></Page>;
  if (ours && error && !match) return <Page><ErrorState message={error} onRetry={() => location.reload()} /><p className="text-center"><Link to="/matches" className="text-emerald underline">See all matches</Link></p></Page>;
  if (!match) return <Page className="grid gap-5 xl:grid-cols-[1fr_380px]"><div className="space-y-5"><Skeleton className="aspect-video !rounded-card" /><Skeleton className="h-44 !rounded-card" /></div><Skeleton className="h-96 !rounded-card" /></Page>;

  const finished = match.status === 'COMPLETED' || match.status === 'ABANDONED';
  return (
    <Page className="!pt-5">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <h1 className="display text-2xl sm:text-3xl">{match.home.name} <span className="text-dim">v</span> {match.away.name}</h1>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2"><p className="num flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-soft"><span className="flex items-center gap-1.5"><MapPin size={15} aria-hidden />{match.venue}</span><span>{when(match.startedAt ?? match.scheduledAt)}</span></p>{!finished && <FollowMatchButton matchId={id} />}</div>
      </div>
      {finished && match.result && <div role="status" className="card mb-4 flex flex-wrap items-center justify-between gap-3 border-emerald/50 p-4"><p className="font-semibold text-emerald">{match.result}</p><LinkButton to="/matches?show=live" size="sm" variant="secondary">Find a live match</LinkButton></div>}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_380px] xl:grid-rows-[auto_1fr]">
        <div className="min-w-0 space-y-5"><Stage match={match} /><ScoreBar match={match} /><BallAnnouncer /></div>
        <aside aria-label="Fan zone" className="card flex h-[34rem] flex-col overflow-hidden xl:row-span-2 xl:sticky xl:top-20 xl:h-[calc(100dvh-10rem)] xl:max-h-[52rem]">
          <Tabs tabs={SIDE} value={side} onChange={setSide} label="Fan zone" idBase="side" className="border-b border-line px-2" />
          <div role="tabpanel" id="side-panel" aria-labelledby={`side-tab-${side}`} className="min-h-0 flex-1">
            {side === 'chat' && <ChatPanel key={id} matchId={id} />}{side === 'predict' && <PredictPanel match={match} />}{side === 'board' && <LeaderboardPanel />}
            {/* Kept mounted so that a conversation survives switching tabs. */}
            <div className={side === 'ask' ? 'h-full' : 'hidden'}><AskPanel key={id} matchId={id} /></div>
          </div>
        </aside>
        <div className="card min-w-0 self-start overflow-hidden xl:col-start-1">
          <Tabs tabs={MAIN} value={main} onChange={setMain} label="Match detail" idBase="main" className="border-b border-line px-2 sm:[&>button]:flex-none sm:[&>button]:px-5" />
          <div role="tabpanel" id="main-panel" aria-labelledby={`main-tab-${main}`}><h2 className="sr-only">{MAIN.find((t) => t.id === main)!.label}</h2>{main === 'commentary' ? <Commentary /> : main === 'scorecard' ? <Scorecards /> : <Stats oversLimit={match.oversLimit} />}</div>
        </div>
      </div>
    </Page>
  );
}
