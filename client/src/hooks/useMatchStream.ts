import { useEffect } from 'react';
import { io } from 'socket.io-client';
import type { BallEvent, MatchEvent } from '@krikbuzz/shared';
import { api, ApiError, errorText } from '../services/api';
import { createBallSequencer } from '../services/ballSequencer';
import { createLeaderboardWatch } from '../services/leaderboardWatch';
import { speakAnnouncement, stopAudio } from '../services/audio';
import { useAuth } from '../store/auth';
import { flush, onLiveBall } from '../store/broadcast';
import { useMatch, type Line } from '../store/match';

const EVENTS = ['commentary', 'chat', 'leaderboard', 'status', 'over_lock', 'summary', 'notification', 'viewers'] as const;

/** Lets the server count this browser once, however many tabs are open. */
function viewerId(): string {
  try {
    let id = localStorage.getItem('krikbuzz.viewer');
    if (!id) localStorage.setItem('krikbuzz.viewer', (id = crypto.randomUUID()));
    return id;
  } catch { return crypto.randomUUID(); }
}

/**
 * Loads a match and follows it live. The client always joins with the last sequence number it
 * holds, so a reconnect receives exactly the balls it missed, then continues live.
 */
export function useMatchStream(matchId: string) {
  const token = useAuth((s) => s.token);

  useEffect(() => {
    let disposed = false;
    const { reset, load, loadHistory, apply } = useMatch.getState();
    reset(matchId);
    const mine = () => !disposed && useMatch.getState().matchId === matchId;
    const lastSeq = () => useMatch.getState().balls.at(-1)?.seq ?? 0;

    const socket = io({ auth: token ? { token } : {}, transports: ['websocket', 'polling'], reconnectionDelay: 500, reconnectionDelayMax: 4000, autoConnect: false });

    const watch = createLeaderboardWatch({ fetch: () => api.leaderboard(matchId), load: (leaderboard) => load({ leaderboard, leaderboardStatus: 'ready' }), alive: mine });
    const { receive, observe } = createBallSequencer({
      lastSeq, apply, alive: mine,
      fetchSince: (since) => api.balls(matchId, since),
      onApplied: (ball) => { onLiveBall(ball, useMatch.getState().match?.intervalMs ?? 3000); watch.onBall(ball); },
    });

    const join = async () => {
      const r = (await socket.timeout(8000).emitWithAck('match:join', { matchId, since: lastSeq(), viewerId: viewerId() }).catch(() => null)) as { ok: boolean } | null;
      if (!mine()) return;
      if (r?.ok) {
        load({ connection: 'live' });
        // Commentary, chat and standings are not sequenced; refresh them after any gap.
        const [match, lines, chat, leaderboard] = await Promise.all([api.match(matchId), api.commentary(matchId), api.chat(matchId), api.leaderboard(matchId)].map((p) => (p as Promise<unknown>).catch(() => null)));
        if (!mine()) return;
        if (lines) loadHistory([], lines as Line[]);
        // Keep the live viewer count: the snapshot may be a few seconds older.
        const viewers = useMatch.getState().match?.viewers;
        if (match && viewers !== undefined) (match as { viewers: number }).viewers = viewers;
        if (match) useMatch.getState().refreshMatch(match as never);
        load({ ...(chat ? { chat: chat as never } : {}), ...(leaderboard ? { leaderboard: leaderboard as never, leaderboardStatus: 'ready' } : useMatch.getState().leaderboardStatus === 'loading' ? { leaderboardStatus: 'error' } : {}) });
      } else if (socket.connected) setTimeout(() => { if (mine() && socket.connected) void join(); }, 1500);
    };
    socket.on('connect', () => void join());
    socket.on('disconnect', () => { if (mine()) load({ connection: navigator.onLine ? 'reconnecting' : 'offline' }); });
    socket.on('connect_error', (e) => {
      if (!mine()) return;
      if (e.message === 'INVALID_TOKEN') return useAuth.getState().logout(true);
      load({ connection: navigator.onLine ? 'reconnecting' : 'offline' });
    });
    socket.on('ball', (b: BallEvent) => { if (mine()) receive(b); });
    for (const name of EVENTS) socket.on(name, (e: MatchEvent) => { if (mine()) { apply(e); observe(e); if (e.type === 'leaderboard') watch.onLeaderboard(e); } });
    // Phase changes arrive live only, so each announcement is heard once, as it happens.
    socket.on('phase', (e: MatchEvent) => {
      if (!mine() || e.type !== 'phase') return;
      apply(e);
      if (e.data.lines?.length) speakAnnouncement(matchId, `${e.phase}:${e.endsAt}`, e.data.lines);
    });

    const offline = () => load({ connection: 'offline' });
    const online = () => { load({ connection: 'reconnecting' }); if (!socket.connected) socket.connect(); };
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);

    void (async () => {
      try {
        const [match, balls, lines] = await Promise.all([api.match(matchId), api.balls(matchId), api.commentary(matchId)]);
        if (!mine()) return;
        load({ match });
        loadHistory(balls, lines);
      } catch (e) {
        if (mine()) load({ error: errorText(e), missing: e instanceof ApiError && e.status === 404 });
        return;
      }
      if (!navigator.onLine) offline();
      socket.connect();
    })();

    return () => {
      disposed = true;
      watch.dispose();
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
      socket.disconnect();
      flush();
      stopAudio();
    };
  }, [matchId, token]);
}
