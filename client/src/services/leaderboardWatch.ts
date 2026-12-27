import type { BallEvent, LeaderboardRow } from '@krikbuzz/shared';

export interface LeaderboardWatchDeps {
  /** GET /api/matches/:id/leaderboard */
  fetch(): Promise<LeaderboardRow[]>;
  load(rows: LeaderboardRow[]): void;
  alive(): boolean;
  /** How long to wait for the pushed update before asking the server. */
  graceMs?: number;
}

/**
 * Every over that ends is followed by a pushed leaderboard. If that push does not arrive (e.g. lost between servers
 * while Redis was away), the authoritative leaderboard is fetched instead, so the panel is never left stale.
 */
export function createLeaderboardWatch(d: LeaderboardWatchDeps) {
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const grace = d.graceMs ?? 4000;
  return {
    /** A live ball: if it ended an over or innings, expect that over's leaderboard. */
    onBall(b: BallEvent) {
      if (b.replay || !(b.state.overComplete || b.state.inningsComplete)) return;
      const key = `${b.innings}.${b.over}`;
      if (pending.has(key)) return;
      pending.set(key, setTimeout(() => {
        pending.delete(key);
        if (d.alive()) d.fetch().then((rows) => { if (d.alive()) d.load(rows); }, () => { /* the next over or a rejoin retries */ });
      }, grace));
    },
    onLeaderboard(e: { innings: number; over: number }) {
      const key = `${e.innings}.${e.over}`;
      const t = pending.get(key);
      if (t) { clearTimeout(t); pending.delete(key); }
    },
    dispose() { for (const t of pending.values()) clearTimeout(t); pending.clear(); },
  };
}
