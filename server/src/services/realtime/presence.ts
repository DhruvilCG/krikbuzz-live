/**
 * Live viewer counts. Each instance counts the people it serves; with Redis, the instances
 * add their counts together, so every viewer sees the same number. A changed count is pushed
 * to that match's viewers within about a second.
 */
import { randomUUID } from 'node:crypto';
import type { ViewersEvent } from '@krikbuzz/shared';
import { logger } from '../../utils/logger';
import { redis } from '../../utils/redis';
import type { SubscriptionHub } from './subscriptionHub';

const INSTANCE = randomUUID();
const TICK_MS = 4000;
const STALE_MS = 15_000;
const key = (matchId: string) => `viewers:${matchId}`;

export class Presence {
  private totals = new Map<string, number>();
  private reported = new Set<string>();
  private pending = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private ticker: NodeJS.Timeout;

  constructor(private hub: SubscriptionHub) {
    hub.onChange = (matchId) => this.soon(matchId);
    this.ticker = setInterval(() => void this.refresh([...new Set([...hub.activeMatches(), ...this.reported])]), TICK_MS);
    this.ticker.unref();
  }

  /** Viewers across the whole deployment, as last measured. */
  count(matchId: string): number { return this.totals.get(matchId) ?? this.hub.viewers(matchId); }

  private soon(matchId: string) {
    this.pending.add(matchId);
    this.timer ??= setTimeout(() => {
      this.timer = null;
      const ids = [...this.pending];
      this.pending.clear();
      void this.refresh(ids);
    }, 600);
  }

  private async refresh(matchIds: string[]) {
    for (const matchId of matchIds) {
      const local = this.hub.viewers(matchId);
      let total = local;
      if (redis) {
        try {
          const now = Date.now();
          const [, , [, all]] = (await redis.multi().hset(key(matchId), INSTANCE, `${local}:${now}`).pexpire(key(matchId), STALE_MS * 4).hgetall(key(matchId)).exec())! as [unknown, unknown, [unknown, Record<string, string>]];
          // Instances that stopped reporting no longer count.
          total = Object.values(all).reduce((t, v) => { const [n, at] = v.split(':').map(Number); return at > now - STALE_MS ? t + n : t; }, 0);
        } catch (err) {
          logger.warn({ err: (err as Error).message }, 'shared viewer count unavailable; using this instance only');
        }
      }
      if (local) this.reported.add(matchId); else this.reported.delete(matchId);
      if (this.totals.get(matchId) === total) continue;
      if (total) this.totals.set(matchId, total); else this.totals.delete(matchId);
      const event: ViewersEvent = { type: 'viewers', matchId, count: total };
      this.hub.dispatch(event); // Local viewers only: every instance computes the same total.
    }
  }

  stop() { clearInterval(this.ticker); if (this.timer) clearTimeout(this.timer); }
}
