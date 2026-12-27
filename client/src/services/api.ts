import type {
  AppNotification, NotifyPrefs, BallEvent, Bucket, ChatMessage, LeaderboardRow, MatchDetail, MatchSummary, PlayerInfo, PredictionView, Role, Scorecard, TeamInfo,
} from '@krikbuzz/shared';

import type { Line } from '../store/match';

export interface User { id: string; email: string; name: string; role: Role }
export interface Session { token: string; user: User }
export interface ServerConfig { ai: string | null; tts: 'server' | 'browser'; vapidPublicKey: string | null; demo: boolean }
export interface ProfileStats { predictions: number; settled: number; points: number; exact: number; messages: number }
export interface TeamWithPlayers extends TeamInfo { players: PlayerInfo[] }
export interface PlayerProfile extends PlayerInfo {
  team: TeamInfo;
  stats: {
    matches: number; catches: number;
    batting: { runs: number; balls: number; outs: number; highest: number; average: number | null; strikeRate: number | null; fours: number; sixes: number };
    bowling: { balls: number; runs: number; wickets: number; economy: number | null };
  };
}
export interface Follows { matches: string[]; teams: string[] }
export interface Simulation { matchId: string; status: string; running: boolean; lastSeq: number; intervalMs: number }
export interface MatchSettings { homeTeamId: string; awayTeamId: string; oversLimit: number; intervalMs: number; preset: string; venue?: string; scheduledAt?: string }

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: { field: string; message: string }[] & { retryAfterMs?: number }) { super(message); }
}

let token: string | null = null;

/** Set while pages show data saved earlier because the server could not be reached. */
export const freshness = { stale: false, listeners: new Set<(stale: boolean) => void>() };
const setStale = (v: boolean) => { if (freshness.stale !== v) { freshness.stale = v; freshness.listeners.forEach((l) => l(v)); } };
const markStale = () => setStale(true);
const markFresh = () => setStale(false);
let onUnauthorized: () => void = () => {};
export const setApiToken = (t: string | null) => { token = t; };
export const setUnauthorizedHandler = (f: () => void) => { onUnauthorized = f; };

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  let res: Response;
  const sentWith = token;
  try {
    res = await fetch(`/api${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) },
    });
  } catch {
    throw new ApiError(0, 'NETWORK', navigator.onLine ? 'Could not reach the server. Try again in a moment.' : 'You are offline.');
  }
  if (res.ok) {
    // The offline cache answered: the page must say that what it shows is not live.
    if (res.headers.has('x-from-cache')) markStale(); else if (!/\/(notifications|follows)/.test(path)) markFresh();
    return res;
  }
  const { error } = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string; details?: never } };
  if (res.status === 401 && error?.code === 'INVALID_TOKEN' && sentWith === token) onUnauthorized();
  throw new ApiError(res.status, error?.code ?? 'UNKNOWN', error?.message ?? 'The server is not responding. Try again in a moment.', error?.details);
}
async function json<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await send(method, path, body);
  return (res.status === 204 ? undefined : await res.json()) as T;
}
const get = <T>(path: string) => json<T>('GET', path);

export const api = {
  config: () => get<ServerConfig>('/config'),
  signup: (b: { name: string; email: string; password: string }) => json<Session>('POST', '/auth/signup', b),
  login: (b: { email: string; password: string }) => json<Session>('POST', '/auth/login', b),
  me: () => get<{ user: User; stats: ProfileStats }>('/auth/me'),
  signOutEverywhere: () => json<Session>('POST', '/auth/sign-out-everywhere', {}),
  updateMe: (b: { name?: string; currentPassword?: string; newPassword?: string }) => json<Session>('PATCH', '/auth/me', b),

  matches: async () => {
    const res = await send('GET', '/matches');
    return { ...((await res.json()) as { matches: MatchSummary[] }), cached: res.headers.has('x-from-cache') };
  },
  match: async (id: string) => (await get<{ match: MatchDetail }>(`/matches/${id}`)).match,
  balls: async (id: string, since?: number) => (await get<{ balls: BallEvent[] }>(`/matches/${id}/balls${since ? `?since=${since}` : ''}`)).balls,
  commentary: async (id: string) => (await get<{ commentary: Line[] }>(`/matches/${id}/commentary`)).commentary,
  aiUsage: () => get<{ providers: { name: string; model: string; status: 'ready' | 'busy' | 'limit' | 'failing'; availableAt: string | null; usedToday: number; failedToday: number }[]; moderationUsesAi: boolean }>('/admin/ai'),
  scorecard: async (id: string) => (await get<{ scorecard: Scorecard }>(`/matches/${id}/scorecard`)).scorecard,
  leaderboard: async (id: string) => (await get<{ leaderboard: LeaderboardRow[] }>(`/matches/${id}/leaderboard`)).leaderboard,
  myPredictions: async (id: string) => (await get<{ predictions: PredictionView[] }>(`/matches/${id}/predictions/me`)).predictions,
  predict: async (id: string, b: { innings: number; over: number; bucket: Bucket }) => (await json<{ prediction: PredictionView }>('POST', `/matches/${id}/predictions`, b)).prediction,
  chat: async (id: string) => (await get<{ messages: ChatMessage[] }>(`/matches/${id}/chat`)).messages,
  sendChat: (id: string, text: string) => json<{ message: ChatMessage; remaining: number }>('POST', `/matches/${id}/chat`, { text }),
  ask: (id: string, question: string) => json<{ answer: string; source: 'ai' | 'data' }>('POST', `/matches/${id}/ask`, { question }),
  audio: async (id: string, seq: number, part: number) => (await send('GET', `/matches/${id}/balls/${seq}/audio?part=${part}`)).blob(),

  simulate: async (id: string, action: string) => (await json<{ simulation: Simulation }>('POST', `/matches/${id}/simulate`, { action })).simulation,
  createMatch: async (b: MatchSettings) => (await json<{ match: MatchDetail }>('POST', '/matches', b)).match,
  updateMatch: async (id: string, b: Partial<MatchSettings>) => (await json<{ match: MatchDetail }>('PATCH', `/matches/${id}`, b)).match,

  teams: async () => (await get<{ teams: TeamWithPlayers[] }>('/teams')).teams,
  player: async (id: string) => (await get<{ player: PlayerProfile }>(`/players/${id}`)).player,
  notifications: () => get<{ notifications: AppNotification[]; unread: number; follows: Follows; prefs: NotifyPrefs }>('/notifications'),
  follows: () => get<Follows>('/follows'),
  follow: (kind: 'MATCH' | 'TEAM', targetId: string, on: boolean) => json<Follows>('PUT', '/follows', { kind, targetId, on }),
  savePrefs: async (p: Partial<NotifyPrefs>) => (await json<{ prefs: NotifyPrefs }>('PATCH', '/notifications/prefs', p)).prefs,
  phaseAudio: async (id: string, part: number) => (await send('GET', `/matches/${id}/phase/audio?part=${part}`)).blob(),
  readNotifications: () => json<void>('POST', '/notifications/read', {}),
  pushSubscribe: (s: PushSubscriptionJSON) => json<void>('POST', '/push/subscribe', { endpoint: s.endpoint, keys: s.keys }),
  pushUnsubscribe: (endpoint: string) => json<void>('POST', '/push/unsubscribe', { endpoint }),
};
export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');
