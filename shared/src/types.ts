/** Wire types shared by the API and the web client. The server is the only producer. */

export type Role = 'FAN' | 'ADMIN';
export type MatchStatus = 'UPCOMING' | 'LIVE' | 'PAUSED' | 'COMPLETED' | 'ABANDONED';
export type ExtraType = 'WIDE' | 'NO_BALL' | 'BYE' | 'LEG_BYE';
export type WicketType = 'BOWLED' | 'CAUGHT' | 'LBW' | 'RUN_OUT' | 'STUMPED';
export type DeliveryType = 'GOOD_LENGTH' | 'YORKER' | 'BOUNCER' | 'FULL_TOSS' | 'SHORT' | 'FULL';
export type ShotType =
  | 'LEAVE' | 'DEFENSIVE' | 'DRIVE' | 'PULL' | 'CUT' | 'FLICK' | 'SWEEP' | 'LOFTED' | 'SLOG' | 'MISS';
export type PlayerRole = 'BATTER' | 'BOWLER' | 'ALL_ROUNDER' | 'WICKET_KEEPER';
export type Hand = 'RIGHT' | 'LEFT';
export type FieldSetup = 'ATTACKING' | 'BALANCED' | 'DEFENSIVE';

export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];

/** Animation clip the client must play. Derived from the outcome, never the other way round. */
export type AnimationId =
  | 'DOT' | 'LEAVE' | 'BEATEN' | 'RUNS' | 'FOUR' | 'SIX' | 'WIDE' | 'NO_BALL' | 'BYE' | 'LEG_BYE'
  | 'BOWLED' | 'CAUGHT' | 'LBW' | 'RUN_OUT' | 'STUMPED';

export interface Trajectory {
  /** Lateral line at the stumps in metres; positive = off side. */
  line: number;
  /** Pitching point, metres in front of the striker's stumps. 0 = never pitches (full toss). */
  length: number;
  /** Ball height when it reaches the batter, metres. */
  arriveHeight: number;
  speedKph: number;
  /** Shot direction in degrees. 0 = straight past the bowler, + = off side, ±180 = behind the keeper. */
  angle: number;
  /** Metres from the striker to where the ball lands / is fielded. */
  distance: number;
  /** Peak height after contact, metres. */
  apex: number;
  zone: string;
  fieldSetup: FieldSetup;
  /** Index into FIELD_SETUPS[fieldSetup] of the fielder involved, -1 for none, -2 keeper, -3 bowler. */
  fielderIndex: number;
}

export interface PlayerRef { id: string; name: string; hand: Hand }
export interface BatterLine extends PlayerRef { runs: number; balls: number; fours: number; sixes: number }
export interface BowlerLine extends PlayerRef { balls: number; runs: number; wickets: number; maidens: number }

export interface OverBall { label: string; kind: 'dot' | 'run' | 'four' | 'six' | 'wicket' | 'extra' }

/** Complete live situation after a delivery. */
export interface LiveState {
  innings: number;
  battingTeamId: string;
  bowlingTeamId: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  oversLimit: number;
  runRate: number;
  target: number | null;
  required: { runs: number; balls: number; runRate: number } | null;
  striker: BatterLine | null;
  nonStriker: BatterLine | null;
  bowler: BowlerLine | null;
  partnership: { runs: number; balls: number };
  extras: number;
  thisOver: OverBall[];
  /** 1-based number of the over the most recent ball belongs to (0 before the first ball). */
  currentOver: number;
  freeHit: boolean;
  overComplete: boolean;
  inningsComplete: boolean;
  matchComplete: boolean;
  firstInnings: { teamId: string; runs: number; wickets: number; overs: string } | null;
  /** Next over that can be predicted, null when no over remains. */
  nextOver: { innings: number; over: number } | null;
  result: string | null;
  winnerTeamId: string | null;
}

export interface BallEvent {
  type: 'ball';
  seq: number;
  matchId: string;
  innings: number;
  /** 1-based over number (the same numbering predictions use). */
  over: number;
  /** 1..6: the legal ball being attempted. A wide keeps the number. */
  ball: number;
  /** Conventional notation, e.g. "10.4". */
  overDisplay: string;
  striker: PlayerRef;
  nonStriker: PlayerRef;
  bowler: PlayerRef;
  batterRuns: number;
  extras: number;
  extraType: ExtraType | null;
  totalRuns: number;
  /** Times the batters physically crossed. */
  runsRun: number;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: WicketType | null;
  dismissed: PlayerRef | null;
  fielder: PlayerRef | null;
  isFreeHit: boolean;
  /** Run-outs only: whether the batters had crossed when the wicket was broken. Null otherwise or if unrecorded. */
  runOutCrossed: boolean | null;
  deliveryType: DeliveryType;
  shotType: ShotType;
  trajectory: Trajectory;
  animation: AnimationId;
  state: LiveState;
  createdAt: string;
  /** Milliseconds until the simulator plans the next ball. Pacing hint only, live messages only. */
  nextInMs?: number;
  /** Server clock at broadcast. Live messages only. */
  emittedAt?: number;
  /** True when the message was recovered from history. */
  replay?: boolean;
}

/** A fan's chat question, answered on air at the end of an over. */
export interface FanAnswer { messageId: string; name: string; question: string; answer: string }
export interface CommentaryExtra { roles?: ('lead' | 'joker')[]; fans?: FanAnswer[] }
export interface CommentaryEvent { type: 'commentary'; matchId: string; ballSeq: number; text: string; source: 'ai' | 'template'; extra?: CommentaryExtra | null }
export interface ChatEvent { type: 'chat'; matchId: string; message: ChatMessage }
export interface LeaderboardEvent { type: 'leaderboard'; matchId: string; innings: number; over: number; overRuns: number; bucket: Bucket; leaderboard: LeaderboardRow[] }
export interface StatusEvent { type: 'status'; matchId: string; status: MatchStatus; result: string | null }
export interface OverLockEvent { type: 'over_lock'; matchId: string; innings: number; over: number }
export interface SummaryEvent { type: 'summary'; matchId: string; innings: number; summary: string; source: 'ai' | 'template' }
/** The broadcast around the cricket: line-ups, toss, walk-out, breaks and the result. */
export type PhaseName = 'PRE' | 'LINEUPS_HOME' | 'LINEUPS_AWAY' | 'TOSS' | 'TOSS_RESULT' | 'WALKOUT' | 'PLAY' | 'INNINGS_BREAK' | 'RESULT';
export interface LineupPlayer { id: string; name: string; role: PlayerRole; isCaptain: boolean }
export interface PhaseData {
  /** Spoken lines: lead commentator, then (optionally) the second voice. */
  lines?: string[];
  teamId?: string;
  lineup?: LineupPlayer[];
  callerTeamId?: string;
  caller?: string;
  call?: 'heads' | 'tails';
  coin?: 'heads' | 'tails';
  winnerTeamId?: string;
  decision?: 'bat' | 'bowl';
  battingTeamId?: string;
  openers?: string[];
  firstInnings?: { teamId: string; runs: number; wickets: number; overs: string };
  target?: number;
  topBatter?: { name: string; runs: number; balls: number };
  bestBowler?: { name: string; wickets: number; runs: number };
  result?: string;
  playerOfMatch?: { id: string; name: string; teamId: string; summary: string };
}
/** Milliseconds each phase is on screen: about 50 seconds from line-ups to the first ball. */
export const PHASE_MS: Partial<Record<PhaseName, number>> = {
  LINEUPS_HOME: 13_000, LINEUPS_AWAY: 13_000, TOSS: 7_000, TOSS_RESULT: 8_000, WALKOUT: 11_000, INNINGS_BREAK: 28_000,
};
export const PRE_MATCH: PhaseName[] = ['LINEUPS_HOME', 'LINEUPS_AWAY', 'TOSS', 'TOSS_RESULT', 'WALKOUT'];
export interface MatchPhase { phase: PhaseName; endsAt: string | null; data: PhaseData }
export interface PhaseEvent extends MatchPhase { type: 'phase'; matchId: string }

export type NotificationKind = 'TOSS' | 'START' | 'WICKET' | 'MILESTONE' | 'INNINGS' | 'CLOSE' | 'RESULT';
export type NotifyPrefs = Record<NotificationKind, boolean>;

/** People watching a match right now, across every server. */
export interface ViewersEvent { type: 'viewers'; matchId: string; count: number }
export interface NotificationEvent { type: 'notification'; matchId: string; notification: AppNotification }
export type MatchEvent =
  | BallEvent | CommentaryEvent | ChatEvent | LeaderboardEvent | StatusEvent | OverLockEvent | SummaryEvent | NotificationEvent | PhaseEvent | ViewersEvent;

export interface ChatMessage { id: string; userId: string; name: string; text: string; createdAt: string }
export interface AppNotification { id: string; matchId: string | null; kind: string; title: string; body: string; createdAt: string }
export interface LeaderboardRow {
  rank: number; userId: string; name: string; points: number;
  /** Exact-bucket hits. */
  correct: number;
  predictions: number;
  /** Places gained (+) or lost (-) since the previously settled over. */
  change: number;
}

export interface TeamInfo { id: string; name: string; short: string; city: string; primary: string; secondary: string }
export interface MatchSummary {
  id: string; title: string; venue: string; status: MatchStatus; isDemo: boolean;
  home: TeamInfo; away: TeamInfo;
  oversLimit: number; intervalMs: number; preset: string; scheduledAt: string; startedAt: string | null; completedAt: string | null;
  tossText: string | null; lastSeq: number; state: LiveState | null; result: string | null; winnerTeamId: string | null;
  /** Live matches only. */
  viewers?: number;
}
export interface PlayerInfo { id: string; name: string; role: PlayerRole; isCaptain: boolean; hand: Hand; bowlingStyle: string | null; battingOrder: number; teamId: string }
export interface MatchDetail extends MatchSummary {
  squads: Record<string, PlayerInfo[]>;
  summaries: { innings: number; text: string; source: string }[];
  viewers: number;
  phase: MatchPhase;
  playerOfMatch: { id: string; name: string; teamId: string } | null;
}

export interface BattingRow extends PlayerRef { runs: number; balls: number; fours: number; sixes: number; strikeRate: number; dismissal: string; out: boolean; batting: boolean }
export interface BowlingRow extends PlayerRef { overs: string; balls: number; maidens: number; runs: number; wickets: number; economy: number; wides: number; noBalls: number; dots: number }
export interface Partnership { wicket: number; batters: [string, string]; runs: number; balls: number; unbroken: boolean }
export interface FallOfWicket { wicket: number; runs: number; overs: string; name: string }
export interface OverSummary { over: number; runs: number; wickets: number; bowler: string; balls: OverBall[]; cumulative: number; runRate: number; complete: boolean }
export interface ShotPoint { seq: number; angle: number; distance: number; runs: number; batter: string; hand: Hand }
export interface InningsCard {
  innings: number; teamId: string; teamName: string; runs: number; wickets: number; overs: string; legalBalls: number;
  runRate: number; target: number | null; complete: boolean;
  extras: { total: number; wides: number; noBalls: number; byes: number; legByes: number };
  batting: BattingRow[]; yetToBat: string[]; bowling: BowlingRow[];
  partnerships: Partnership[]; fallOfWickets: FallOfWicket[]; overSummaries: OverSummary[]; shots: ShotPoint[];
}
export interface Scorecard { matchId: string; lastSeq: number; status: MatchStatus; result: string | null; innings: InningsCard[] }

export interface PredictionView {
  id: string; innings: number; over: number; bucket: Bucket; createdAt: string;
  points: number | null; actualRuns: number | null; locked: boolean;
}
