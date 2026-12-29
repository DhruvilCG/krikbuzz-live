/**
 * Load test against a running server. No extra tooling needed.
 *   npm run load                          50 viewers for 30 s on the current live match
 *   npm run load -- --clients 200 --seconds 40 --url http://localhost:4100
 * Options: --transport io|ws|both (default both), --rest off (no REST polling), --churn off (no
 * forced reconnects), --match <id> (default: the first live match), --out <file> (write the JSON report).
 */
import { writeFileSync } from 'node:fs';
import { io } from 'socket.io-client';
import WebSocket from 'ws';

const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const URL_ = arg('url', 'http://localhost:4100');
const CLIENTS = Number(arg('clients', '50'));
const SECONDS = Number(arg('seconds', '30'));
const TRANSPORT = arg('transport', 'both');
const REST = arg('rest', 'on') !== 'off';
const CHURN = arg('churn', 'on') !== 'off';
const OUT = arg('out', '');
const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] : NaN);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const { matches } = (await (await fetch(`${URL_}/api/matches`)).json()) as { matches: { id: string; status: string; lastSeq: number }[] };
const wanted = arg('match', '');
const match = wanted ? matches.find((m) => m.id === wanted) : matches.find((m) => m.status === 'LIVE');
if (!match) throw new Error('No live match. Start one first.');

const latency: number[] = [];
let connected = 0;
let dropped = 0;
let errors = 0;

class Viewer {
  seqs: number[] = [];
  last = match!.lastSeq;
  private stop = () => {};
  constructor(private kind: 'ws' | 'io') {}
  private onBall = (e: { type: string; seq: number; emittedAt?: number; replay?: boolean }) => {
    if (e.type !== 'ball') return;
    this.seqs.push(e.seq);
    this.last = e.seq;
    if (e.emittedAt && !e.replay) latency.push(Date.now() - e.emittedAt);
  };
  async connect() {
    try {
      if (this.kind === 'ws') {
        const ws = new WebSocket(`${URL_.replace('http', 'ws')}/ws?matchId=${match!.id}&since=${this.last}`);
        ws.on('message', (d) => this.onBall(JSON.parse(String(d))));
        this.stop = () => ws.terminate();
        await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
      } else {
        const s = io(URL_, { transports: ['websocket'], forceNew: true, reconnection: false });
        s.on('ball', this.onBall);
        this.stop = () => s.disconnect();
        await new Promise<void>((r, j) => { s.on('connect', () => r()); s.on('connect_error', j); });
        await s.emitWithAck('match:join', { matchId: match!.id, since: this.last });
      }
      connected += 1;
    } catch { errors += 1; }
  }
  disconnect() { this.stop(); dropped += 1; }
  close() { this.stop(); }
}

const viewers = Array.from({ length: CLIENTS }, (_, i) => new Viewer(TRANSPORT === 'ws' ? 'ws' : TRANSPORT === 'io' ? 'io' : i % 2 ? 'ws' : 'io'));
await Promise.all(viewers.map((v) => v.connect()));
const end = Date.now() + SECONDS * 1000;

// REST traffic: every viewer polls something every ~2 s.
const rest: Record<string, number[]> = {};
let restErrors = 0;
const paths = ['/api/matches', `/api/matches/${match.id}`, `/api/matches/${match.id}/balls`, `/api/matches/${match.id}/scorecard`, `/api/matches/${match.id}/leaderboard`];
const traffic = !REST ? sleep(SECONDS * 1000) : Promise.all(viewers.map(async (_v, i) => {
  await sleep((i / CLIENTS) * 2000);
  for (let k = i; Date.now() < end; k++) {
    const path = paths[k % paths.length];
    const t = performance.now();
    const res = await fetch(URL_ + path).catch(() => null);
    await res?.arrayBuffer();
    if (!res?.ok) restErrors += 1; else (rest[path.replace(match!.id, ':id')] ??= []).push(performance.now() - t);
    await sleep(2000);
  }
}));

// A fifth of the viewers lose their connection mid-match and come back with their last seq.
const churn = (async () => {
  if (!CHURN) return;
  await sleep(SECONDS * 300);
  const some = viewers.filter((_, i) => i % 5 === 0);
  some.forEach((v) => v.disconnect());
  await sleep(SECONDS * 250);
  await Promise.all(some.map((v) => v.connect()));
})();
await Promise.all([traffic, churn]);
await sleep(500);

const lastSeq = Math.max(...viewers.map((v) => v.last));
let missing = 0; let duplicate = 0; let disorder = 0;
for (const v of viewers) {
  const set = new Set(v.seqs);
  duplicate += v.seqs.length - set.size;
  for (let s = match.lastSeq + 1; s <= lastSeq; s++) if (!set.has(s)) missing += 1;
  v.seqs.forEach((s, i) => { if (i && s <= v.seqs[i - 1]) disorder += 1; });
}
viewers.forEach((v) => v.close());

const report = {
  viewers: CLIENTS, seconds: SECONDS, connections: { succeeded: connected, failed: errors, forcedReconnects: dropped },
  deliveries: { balls: lastSeq - match.lastSeq, received: viewers.reduce((n, v) => n + v.seqs.length, 0), missing, duplicate, outOfOrder: disorder },
  latencyMs: { samples: latency.length, p50: pct(latency, 0.5), p95: pct(latency, 0.95), p99: pct(latency, 0.99), max: Math.max(...latency) },
  restMs: Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, { n: v.length, p50: Math.round(pct(v, 0.5)), p95: Math.round(pct(v, 0.95)) }])), restErrors,
};
console.log(JSON.stringify(report, null, 2));
if (OUT) writeFileSync(OUT, JSON.stringify({ transport: TRANSPORT, rest: REST, churn: CHURN, ...report }));
const ok = !errors && !missing && !duplicate && !disorder && !restErrors && report.latencyMs.p99 < 1000 && report.deliveries.balls > 0;
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
