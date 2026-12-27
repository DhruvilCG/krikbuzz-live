import { describe, expect, it } from 'vitest';
import type { BallEvent } from '@krikbuzz/shared';
import { createBallSequencer } from '../src/services/ballSequencer';

const ball = (seq: number) => ({ type: 'ball', matchId: 'm', seq }) as BallEvent;
const until = async (check: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error('Timed out waiting for condition'); await new Promise((r) => setTimeout(r, 10)); }
};
/** A client store plus a server whose GET /balls?since can be held, released or failed. */
function setup(serverBalls: number[]) {
  const applied: number[] = [];
  const fetches: { since: number; resolve(): void; reject(): void }[] = [];
  const server = { committed: serverBalls, hold: true, failNext: 0 };
  const seq = createBallSequencer({
    lastSeq: () => applied.at(-1) ?? 0,
    apply: (b) => applied.push(b.seq),
    alive: () => true,
    fetchSince: (since) => new Promise<BallEvent[]>((resolve, reject) => {
      // The answer reflects what was stored when the query ran, not when the answer arrives.
      const snapshot = server.committed.filter((s) => s > since);
      const f = { since, resolve: () => resolve(snapshot.map(ball)), reject: () => reject(new Error('network')) };
      fetches.push(f);
      if (server.failNext > 0) { server.failNext--; return f.reject(); }
      if (!server.hold) f.resolve();
    }),
  });
  return { applied, fetches, server, seq };
}

describe('client ball sequencing', () => {
  it('applies balls in order, ignores duplicates and old ones', () => {
    const { applied, seq } = setup([]);
    for (const s of [1, 2, 2, 1, 3]) seq.receive(ball(s));
    expect(applied).toEqual([1, 2, 3]);
  });
  it('a gap is filled from the server, then later balls continue', async () => {
    const { applied, server, seq } = setup([1, 2, 3, 4, 5]);
    server.hold = false;
    seq.receive(ball(1));
    seq.receive(ball(5)); // 2..4 lost in transit
    await until(() => applied.length === 5);
    seq.receive(ball(6));
    expect(applied).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it('C1: a ball arriving while a gap is being filled is not lost, even when nothing follows it', async () => {
    const { applied, fetches, server, seq } = setup([1, 2, 3]);
    seq.receive(ball(1));
    seq.receive(ball(3)); // gap: fetch since 1 starts, held
    server.committed.push(4);
    seq.receive(ball(4)); // arrives during the fetch
    fetches[0].resolve(); // the fetch was answered before 4 was stored: returns 2, 3
    server.hold = false;
    await until(() => applied.length === 4);
    expect(applied).toEqual([1, 2, 3, 4]);
  });
  it('C2: a failed gap fill is retried by itself (the final ball still arrives)', async () => {
    const { applied, server, seq } = setup([1, 2, 3]);
    server.hold = false;
    server.failNext = 1;
    seq.receive(ball(1));
    seq.receive(ball(3)); // the fill fails once; 3 is the final ball, nothing else will arrive
    await until(() => applied.length === 3, 6000);
    expect(applied).toEqual([1, 2, 3]);
  });
  it('stops retrying once the page has moved on', async () => {
    let alive = true; let fetches = 0;
    const seq = createBallSequencer({ lastSeq: () => 1, apply: () => {}, alive: () => alive, fetchSince: async () => { fetches++; throw new Error('network'); } });
    seq.receive(ball(5));
    await until(() => fetches >= 1);
    alive = false;
    const after = fetches;
    await new Promise((r) => setTimeout(r, 3000));
    expect(fetches).toBeLessThanOrEqual(after + 1);
  });
  it('a lost final ball is fetched when the match-ending status or later commentary reveals it', async () => {
    const a = setup([1, 2, 3]); a.server.hold = false;
    a.seq.receive(ball(1)); a.seq.receive(ball(2)); // ball 3 (the last) never arrives
    a.seq.observe({ type: 'status', matchId: 'm', status: 'COMPLETED', result: 'won' });
    await until(() => a.applied.length === 3);
    expect(a.applied).toEqual([1, 2, 3]);
    const b = setup([1, 2]); b.server.hold = false;
    b.seq.receive(ball(1));
    b.seq.observe({ type: 'commentary', matchId: 'm', ballSeq: 2, text: 'x', source: 'template' });
    await until(() => b.applied.length === 2);
    const c = setup([1]); c.server.hold = false;
    c.seq.receive(ball(1));
    c.seq.observe({ type: 'commentary', matchId: 'm', ballSeq: 1, text: 'x', source: 'template' }); // nothing missing: no fetch
    c.seq.observe({ type: 'viewers', matchId: 'm', count: 3 });
    await new Promise((r) => setTimeout(r, 50));
    expect(c.fetches).toHaveLength(0);
  });
});

