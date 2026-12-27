import { create } from 'zustand';
import type { BallEvent, ChatMessage, CommentaryExtra, LeaderboardRow, LiveState, MatchDetail, MatchEvent, MatchPhase, PhaseName, Scorecard } from '@krikbuzz/shared';

export type Connection = 'connecting' | 'live' | 'reconnecting' | 'offline';
export interface Line { seq: number; text: string; source: 'ai' | 'template'; extra?: CommentaryExtra | null }
export interface OverResult { innings: number; over: number; runs: number; bucket: string }

interface MatchStore {
  matchId: string | null;
  match: MatchDetail | null;
  /** Every delivery received, ascending, without gaps. */
  balls: BallEvent[];
  /** Deliveries up to here are shown in the UI. The rest are still being broadcast in 3D. */
  revealed: number;
  lines: Record<number, Line>;
  chat: ChatMessage[];
  leaderboard: LeaderboardRow[];
  /** Whether the leaderboard has been loaded at least once, or its load failed. */
  leaderboardStatus: 'loading' | 'ready' | 'error';
  scorecard: Scorecard | null;
  connection: Connection;
  error: string | null;
  /** The match does not exist (the API answered 404). */
  missing: boolean;
  lastOver: OverResult | null;
  /** How far through the match's phases it is (see `step`), so that a late phase event cannot move it back. */
  phaseStep: number;
  reset: (matchId: string) => void;
  /** A fresh copy of the match from the server, which may be older than live events already applied. */
  refreshMatch: (m: MatchDetail) => void;
  load: (d: Partial<Pick<MatchStore, 'match' | 'chat' | 'leaderboard' | 'leaderboardStatus' | 'scorecard' | 'error' | 'missing' | 'connection'>>) => void;
  loadHistory: (balls: BallEvent[], lines: Line[]) => void;
  apply: (e: MatchEvent) => void;
  reveal: (seq: number) => void;
}

const empty = { match: null, balls: [], revealed: 0, lines: {}, chat: [], leaderboard: [], leaderboardStatus: 'loading' as const, scorecard: null, connection: 'connecting' as Connection, error: null, missing: false, lastOver: null, phaseStep: -1 };

/** Merges by sequence number: duplicates vanish and order is guaranteed. */
export function mergeBalls(have: BallEvent[], incoming: BallEvent[]): BallEvent[] {
  if (incoming.length === 1 && incoming[0].seq === (have.at(-1)?.seq ?? 0) + 1) return [...have, incoming[0]];
  const map = new Map(have.map((b) => [b.seq, b]));
  for (const b of incoming) if (!map.has(b.seq)) map.set(b.seq, b);
  return [...map.values()].sort((a, b) => a.seq - b.seq);
}

const finished = (status: string | undefined) => status === 'COMPLETED' || status === 'ABANDONED';
const ORDER: PhaseName[] = ['PRE', 'LINEUPS_HOME', 'LINEUPS_AWAY', 'TOSS', 'TOSS_RESULT', 'WALKOUT'];
/**
 * Where a phase falls in a match: the pre-match phases in order, then play (6), the innings
 * break (7), play in the chase (8) and the result (9). Phases only move forward within a match.
 */
function step(name: PhaseName, chasing: boolean): number {
  const i = ORDER.indexOf(name);
  if (i >= 0) return i;
  return name === 'INNINGS_BREAK' ? 7 : name === 'RESULT' ? 9 : chasing ? 8 : 6;
}
/** The step the match is at: play counts as the chase once the first innings is over. */
const stepOf = (m: MatchDetail, live: LiveState | null | undefined) => step(m.phase.phase, !!live && (live.innings >= 2 || live.inningsComplete));

export const useMatch = create<MatchStore>((set) => ({
  matchId: null, ...empty,
  reset: (matchId) => set({ matchId, ...empty }),
  load: (d) => set(d.match ? { ...d, phaseStep: stepOf(d.match, d.match.state) } : d),
  refreshMatch: (m) => set((s) => {
    const cur = s.match;
    if (!cur || cur.id !== m.id) return { match: m };
    // Keep what live events have already moved past: a later phase, and the end of the match.
    const fresh = stepOf(m, m.state);
    const keepPhase = fresh < s.phaseStep;
    const keepEnd = finished(cur.status) && !finished(m.status);
    return { phaseStep: Math.max(fresh, s.phaseStep), match: { ...m, ...(keepPhase ? { phase: cur.phase } : {}), ...(keepEnd ? { status: cur.status, result: cur.result } : {}) } };
  }),
  loadHistory: (balls, lines) => set((s) => {
    const merged = mergeBalls(s.balls, balls);
    return { balls: merged, revealed: Math.max(s.revealed, balls.at(-1)?.seq ?? 0), lines: { ...Object.fromEntries(lines.map((l) => [l.seq, l])), ...s.lines } };
  }),
  reveal: (seq) => set((s) => (seq > s.revealed ? { revealed: seq } : s)),
  apply: (e) => set((s) => {
    if (e.matchId !== s.matchId) return s;
    switch (e.type) {
      case 'ball': return { balls: mergeBalls(s.balls, [e]) };
      case 'commentary': return { lines: { ...s.lines, [e.ballSeq]: { seq: e.ballSeq, text: e.text, source: e.source, extra: e.extra } } };
      case 'chat': return s.chat.some((m) => m.id === e.message.id) ? s : { chat: [...s.chat, e.message].slice(-200) };
      case 'leaderboard': return { leaderboard: e.leaderboard, leaderboardStatus: 'ready', lastOver: { innings: e.innings, over: e.over, runs: e.overRuns, bucket: e.bucket } };
      case 'status': return s.match && !(finished(s.match.status) && !finished(e.status)) ? { match: { ...s.match, status: e.status, result: e.result ?? s.match.result } } : s;
      case 'viewers': return s.match ? { match: { ...s.match, viewers: e.count } } : s;
      case 'phase': {
        // Phases only move forward: a late or repeated event from an earlier phase is ignored.
        const next = step(e.phase, s.phaseStep >= 7);
        if (!s.match || next < s.phaseStep) return s;
        return { phaseStep: next, match: { ...s.match, phase: { phase: e.phase, endsAt: e.endsAt, data: e.data }, ...(e.phase === 'TOSS_RESULT' && e.data.winnerTeamId ? { tossText: `${(e.data.winnerTeamId === s.match.home.id ? s.match.home : s.match.away).name} won the toss and chose to ${e.data.decision}` } : {}), ...(e.data.playerOfMatch ? { playerOfMatch: e.data.playerOfMatch } : {}) } };
      }
      case 'summary': return s.match ? { match: { ...s.match, summaries: [...s.match.summaries.filter((x) => x.innings !== e.innings), { innings: e.innings, text: e.summary, source: e.source }].sort((a, b) => a.innings - b.innings) } } : s;
      default: return s;
    }
  }),
}));

/** Most recent delivery the viewer is allowed to know about. */
export const lastRevealed = (s: MatchStore): BallEvent | undefined => {
  for (let i = s.balls.length - 1; i >= 0; i--) if (s.balls[i].seq <= s.revealed) return s.balls[i];
  return undefined;
};
export const useLive = (): LiveState | null => useMatch((s) => lastRevealed(s)?.state ?? (s.balls.length ? null : s.match?.state ?? null));
export const useLastBall = () => useMatch(lastRevealed);

/** The broadcast phase, or PLAY once the cricket is under way. */
export const usePhase = (): MatchPhase | null => useMatch((s) => s.match?.phase ?? null);

/** Chat messages the commentators have answered on air. */
export const useAnsweredIds = () => useMatch((s) => Object.values(s.lines).flatMap((l) => l.extra?.fans?.map((f) => f.messageId) ?? []).join(','));
