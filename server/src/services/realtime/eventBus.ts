/**
 * The single stream of match events. Producers call `publish`; both transports consume it
 * through SubscriptionHub. With Redis configured, events fan out to every API instance.
 *
 * Viewers on this instance get an event straight away; Redis only carries it to the other instances. So a Redis
 * outage never holds up this instance's viewers, and the other instances recover missed balls from the database.
 */
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { MatchEvent } from '@krikbuzz/shared';
import { logger } from '../../utils/logger';
import { create, redis } from '../../utils/redis';

const CHANNEL = 'krikbuzz:match-events';
/** Tags this instance's messages, so their echo from Redis is not delivered twice. */
const INSTANCE = randomUUID();
type Listener = (e: MatchEvent) => void;

class MatchEventBus {
  private emitter = new EventEmitter().setMaxListeners(0);
  private subscriber = redis ? create('subscriber') : null;
  private reconnectListeners: ((gap: { since: Date; settled: boolean }) => void)[] = [];
  /** When the subscriber last lost Redis: what was published from then on never reached this instance. */
  private lostAt: number | null = null;
  /** Events Redis refused, published again (in order) once this instance's Redis connection is back. */
  private unsent: MatchEvent[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private connectedBefore = false;

  constructor() {
    this.subscriber?.subscribe(CHANNEL).catch((err) => logger.error({ err }, 'redis subscribe failed'));
    // Redis keeps no messages for a subscriber that is away: after a reconnect, viewers catch up from the database.
    // Twice: at once, and again after ioredis has resubscribed, for anything published in between. Idempotent.
    this.subscriber?.on('ready', () => {
      if (!this.connectedBefore) { this.connectedBefore = true; return; }
      logger.info('redis subscriber reconnected; viewers catch up from the database');
      // A margin before the loss covers clock skew between instances and messages in flight.
      const since = new Date((this.lostAt ?? Date.now()) - 2000);
      const run = (settled: boolean) => { for (const l of this.reconnectListeners) l({ since, settled }); };
      run(false);
      setTimeout(() => { this.lostAt = null; run(true); }, 1000).unref();
    });
    for (const lost of ['close', 'end'] as const) this.subscriber?.on(lost, () => { if (this.connectedBefore) this.lostAt ??= Date.now(); });
    // After a reconnect, a second's grace lets the other instances resubscribe before events are sent again.
    redis?.on('ready', () => this.flushSoon(1000));
    this.subscriber?.on('message', (_c, raw) => {
      const msg = JSON.parse(raw) as { origin?: string; event?: MatchEvent } & MatchEvent;
      if (msg.origin === INSTANCE) return; // already delivered here
      this.emitLocal(msg.origin && msg.event ? msg.event : msg);
    });
  }

  publish(event: MatchEvent): void {
    this.emitLocal(event);
    this.send(event);
  }

  private send(event: MatchEvent) {
    redis?.publish(CHANNEL, JSON.stringify({ origin: INSTANCE, event })).catch((err) => {
      if (this.unsent.length >= 1000) this.unsent.shift();
      this.unsent.push(event);
      logger.warn({ err: (err as Error).message }, 'redis publish failed; will publish again when Redis is back');
      // A refusal can arrive after the reconnect has already happened, so retry on a timer too, not only on 'ready'.
      this.flushSoon(1000);
    });
  }

  /** Sends the refused events again, in order, once the connection is ready. One timer at a time. */
  private flushSoon(delayMs: number) {
    if (this.flushTimer || !this.unsent.length) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      if (redis?.status !== 'ready') return; // the next 'ready' schedules it again
      for (const e of this.unsent.splice(0)) this.send(e);
    }, delayMs);
    this.flushTimer.unref();
  }

  /** Called after the Redis subscriber reconnects, when events may have been missed. */
  onReconnect(listener: (gap: { since: Date; settled: boolean }) => void) { this.reconnectListeners.push(listener); }

  on(listener: Listener): () => void {
    this.emitter.on('event', listener);
    return () => this.emitter.off('event', listener);
  }

  async close() {
    this.emitter.removeAllListeners();
    this.reconnectListeners = [];
    this.unsent = [];
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.subscriber?.disconnect();
  }

  private emitLocal(event: MatchEvent) {
    for (const l of this.emitter.listeners('event') as Listener[]) {
      try { l(event); } catch (err) { logger.error({ err }, 'match event listener failed'); }
    }
  }
}

export const eventBus = new MatchEventBus();
