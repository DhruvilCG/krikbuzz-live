/**
 * Race-safe replay + live delivery, shared by Socket.IO and the native /ws endpoint.
 *
 * A subscriber is registered (and starts buffering) BEFORE history is read, so a ball
 * committed at any moment is in the history query, the buffer, or both. Sequence numbers
 * remove duplicates, and any gap is filled from the database, which is authoritative.
 */
import type { BallEvent, MatchEvent } from '@krikbuzz/shared';
import { logger } from '../../utils/logger';

export type HistoryLoader = (matchId: string, since: number) => Promise<BallEvent[]>;
export interface Subscription { matchId: string; close(): void; readonly lastSeq: number; ready: Promise<void> }

class Subscriber implements Subscription {
  ready: Promise<void>;
  private buffer: BallEvent[] = [];
  private draining = true;
  private closed = false;
  private resyncWanted = false;
  /** After a failed database read: try again by itself, backing off, so a quiet match never leaves a viewer behind. */
  private retryTimer: NodeJS.Timeout | null = null;
  private retryDelay = 500;

  constructor(
    readonly matchId: string,
    public lastSeq: number,
    private send: (e: MatchEvent) => void,
    private history: HistoryLoader,
    private onClose: (s: Subscriber) => void,
    readonly userId: string | null = null,
    /** Identifies the person: a signed-in user, a browser, or else this one connection. */
    readonly viewerKey: string = userId ?? `c:${Math.random()}`,
  ) {
    this.ready = this.start();
  }

  private async start() {
    try {
      await this.recover();
      await this.drain();
    } catch (err) {
      logger.warn({ err, matchId: this.matchId }, 'initial replay failed; retrying');
      this.draining = false;
      this.retrySoon();
    }
  }

  push(event: MatchEvent) {
    if (this.closed) return;
    if (event.type !== 'ball') return this.send(event);
    this.buffer.push(event);
    if (!this.draining) {
      this.draining = true;
      this.drain().catch((err) => {
        this.draining = false;
        logger.warn({ err, matchId: this.matchId }, 'gap recovery failed; retrying');
        this.retrySoon();
      });
    }
  }

  private async drain() {
    while (this.buffer.length && !this.closed) {
      this.buffer.sort((a, b) => a.seq - b.seq);
      const next = this.buffer[0];
      if (next.seq > this.lastSeq + 1) {
        await this.recover();
        // Still ahead of history only if the database lags; keep the ball and try again later.
        if (this.buffer[0].seq > this.lastSeq + 1) break;
        continue;
      }
      this.buffer.shift();
      this.deliver(next);
    }
    this.draining = false;
    if (this.resyncWanted) { this.resyncWanted = false; this.resync(); }
  }

  /** Re-reads from the database anything this viewer has not had yet (after the event stream may have dropped some). */
  resync() {
    if (this.closed) return;
    if (this.draining) { this.resyncWanted = true; return; }
    this.draining = true;
    this.recover().then(() => this.drain(), (err) => {
      this.draining = false;
      logger.warn({ err, matchId: this.matchId }, 'catch-up failed; retrying');
      this.retrySoon();
    }).catch((err) => {
      this.draining = false;
      logger.warn({ err, matchId: this.matchId }, 'catch-up failed; retrying');
      this.retrySoon();
    });
  }

  private retrySoon() {
    if (this.closed || this.retryTimer) return;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.resync(); }, this.retryDelay);
    this.retryTimer.unref?.();
    this.retryDelay = Math.min(this.retryDelay * 2, 10_000);
  }

  private async recover() {
    const balls = await this.history(this.matchId, this.lastSeq);
    this.retryDelay = 500; // the database answered
    for (const ball of balls) this.deliver({ ...ball, replay: true });
  }

  private deliver(ball: BallEvent) {
    if (this.closed || ball.seq <= this.lastSeq) return;
    this.lastSeq = ball.seq;
    this.send(ball);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    this.buffer = [];
    this.onClose(this);
  }
}

export class SubscriptionHub {
  /** Match-specific rooms. */
  private rooms = new Map<string, Set<Subscriber>>();

  constructor(private history: HistoryLoader) {}

  subscribe(matchId: string, since: number, send: (e: MatchEvent) => void, userId: string | null = null, viewerId: string | null = null): Subscription {
    let room = this.rooms.get(matchId);
    if (!room) this.rooms.set(matchId, (room = new Set()));
    // Subscriber's constructor kicks off the history read asynchronously; adding it to the
    // room in the same synchronous step means no published ball can slip in between.
    const sub = new Subscriber(matchId, since, send, this.history, (s) => this.remove(s), userId, userId ?? (viewerId ? `v:${viewerId}` : undefined));
    this.onChange(matchId);
    room.add(sub);
    return sub;
  }

  dispatch(event: MatchEvent) {
    for (const sub of this.rooms.get(event.matchId) ?? []) {
      try { sub.push(event); } catch (err) { logger.warn({ err }, 'subscriber send failed'); }
    }
  }

  /** Called whenever someone arrives or leaves. */
  onChange: (matchId: string) => void = () => {};

  /** Distinct people watching on this instance; several tabs count once. */
  viewers(matchId: string) { return new Set([...(this.rooms.get(matchId) ?? [])].map((s) => s.viewerKey)).size; }
  activeMatches(): string[] { return [...this.rooms.keys()]; }

  /** Every viewer catches up from the database: the event stream may have dropped balls (e.g. while Redis was away). */
  resync() {
    for (const room of this.rooms.values()) for (const sub of room) sub.resync();
  }

  /** Signed-in fans with this match open on this instance. */
  watchers(matchId: string): Set<string> {
    return new Set([...(this.rooms.get(matchId) ?? [])].flatMap((s) => (s.userId ? [s.userId] : [])));
  }

  private remove(sub: Subscriber) {
    const room = this.rooms.get(sub.matchId);
    room?.delete(sub);
    if (room && !room.size) this.rooms.delete(sub.matchId);
    this.onChange(sub.matchId);
  }
}
