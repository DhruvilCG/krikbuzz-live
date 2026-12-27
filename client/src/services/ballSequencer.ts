import type { BallEvent, MatchEvent } from '@krikbuzz/shared';

export interface SequencerDeps {
  /** Highest sequence number the client holds. */
  lastSeq(): number;
  /** Takes a ball that is exactly the next one. */
  apply(ball: BallEvent): void;
  /** Reads balls after `since` from the server (GET /balls?since). */
  fetchSince(since: number): Promise<BallEvent[]>;
  /** Called after each applied ball. */
  onApplied?(ball: BallEvent): void;
  /** False once the page has moved on. */
  alive(): boolean;
}

/**
 * Applies each ball exactly once and in order. A ball that is already held is ignored; a hole means something was
 * lost, so the missing balls are re-read from the database.
 */
export function createBallSequencer(d: SequencerDeps) {
  /** Contiguity check: a hole means something was lost, so re-read it from the database. */
  let healing = false;
  /** Another gap appeared while a fill was running: its read may predate that ball, so read again afterwards. */
  let again = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let retryDelay = 1000;
  const heal = async () => {
    if (healing) { again = true; return; }
    healing = true;
    again = false;
    try {
      const missed = await d.fetchSince(d.lastSeq());
      retryDelay = 1000;
      if (d.alive()) missed.forEach((b) => receive({ ...b, replay: true }));
    } catch {
      // Try again by itself, backing off, while this match is still open: no later ball may come to trigger it.
      if (d.alive() && !retry) {
        retry = setTimeout(() => { retry = null; if (d.alive()) void heal(); }, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 10_000);
      }
    } finally {
      healing = false;
      if (again && d.alive()) { again = false; void heal(); }
    }
  };
  const receive = (ball: BallEvent) => {
    const last = d.lastSeq();
    if (ball.seq <= last) return;
    if (ball.seq > last + 1) return void heal();
    d.apply(ball);
    d.onApplied?.(ball);
  };
  /**
   * Other events can prove a ball exists that this client does not hold, e.g. the final ball lost in transit with no
   * later ball to reveal the hole: commentary for a later ball, or the match ending. Then fill from the database.
   */
  const observe = (e: MatchEvent) => {
    if (e.type === 'commentary' && e.ballSeq > d.lastSeq()) return void heal();
    if (e.type === 'status' && (e.status === 'COMPLETED' || e.status === 'ABANDONED')) return void heal();
  };
  return { receive, heal, observe };
}
