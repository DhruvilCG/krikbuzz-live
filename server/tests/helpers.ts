import { randomUUID } from 'node:crypto';
import type { BallEvent } from '@krikbuzz/shared';
import type { Outcome } from '../src/engine/scoring';
import { startServer } from '../src/server';
import { hashPassword } from '../src/services/auth/authService';
import { createMatch } from '../src/services/match/matchService';
import { loadLiveMatch, playDelivery, type LiveMatch } from '../src/services/simulator/deliveryService';
import { prisma } from '../src/utils/prisma';

export const outcome = (o: Partial<Outcome> = {}): Outcome =>
  ({ batterRuns: 0, extras: 0, extraType: null, runsRun: 0, wicketType: null, dismissedId: null, fielderId: null, ...o });
export const runs = (n: number) => outcome({ batterRuns: n, runsRun: n >= 4 ? 0 : n });

/** A fake AI that answers over-commentary requests in their JSON format. `call` writes each ball's line. */
export function overReply(prompt: string, call: (ball: { seq: number; over: string }) => string, fallback = 'Lovely stuff.'): string {
  if (!prompt.startsWith('{')) return fallback;
  const input = JSON.parse(prompt) as { balls?: { seq: number; over: string }[] };
  if (!input.balls) return fallback;
  return JSON.stringify({ balls: input.balls.map((b) => ({ seq: b.seq, call: call(b), joke: null })), answers: [] });
}

export async function boot() {
  const server = await startServer({ port: 0, supervise: false });
  const base = `http://127.0.0.1:${server.port}`;
  const call = async (method: string, path: string, opts: { token?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {}) => {
    const res = await fetch(base + path, {
      method, body: opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
      headers: { ...(opts.body !== undefined || opts.raw ? { 'content-type': 'application/json' } : {}), ...(opts.token && { authorization: `Bearer ${opts.token}` }), ...opts.headers },
    });
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : null) as any };
  };
  const fan = async (name = 'Test Fan') => {
    const email = `fan-${randomUUID()}@example.com`;
    const { body } = await call('POST', '/api/auth/signup', { body: { email, password: 'password123', name } });
    return { token: body.token as string, id: body.user.id as string, email, name };
  };
  const admin = async () => {
    const email = `admin-${randomUUID()}@example.com`;
    await prisma.user.create({ data: { email, name: 'Admin', role: 'ADMIN', passwordHash: await hashPassword('password123') } });
    return (await call('POST', '/api/auth/login', { body: { email, password: 'password123' } })).body.token as string;
  };
  return { ...server, base, ws: base.replace('http', 'ws'), call, fan, admin };
}

export async function newMatch(o: { overs?: number; intervalMs?: number; live?: boolean; seed?: number } = {}) {
  const [a, b] = await prisma.team.findMany({ orderBy: { short: 'asc' }, take: 2 });
  const m = await createMatch({ homeTeamId: a.id, awayTeamId: b.id, oversLimit: o.overs ?? 5, intervalMs: o.intervalMs ?? 50, preset: 'BALANCED', seed: o.seed });
  if (o.live) await prisma.match.update({ where: { id: m.id }, data: { status: 'LIVE', startedAt: new Date() } });
  return m.id;
}

/** Plays scripted outcomes through the real transactional path. */
export async function play(matchId: string, script: (Outcome | null)[]): Promise<{ live: LiveMatch; events: BallEvent[] }> {
  let live = await loadLiveMatch(matchId);
  const events: BallEvent[] = [];
  for (const o of script) {
    const r = await playDelivery(live, null, o ?? undefined);
    if ('stopped' in r) throw new Error(r.stopped);
    live = r.match;
    events.push(r.event);
  }
  return { live, events };
}
export const until = async (check: () => boolean | Promise<boolean>, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 15));
  }
};
