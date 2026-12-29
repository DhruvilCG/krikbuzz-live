/**
 * Performance benchmark (Audit 16). Runs the real server in this process against its own database
 * (DATABASE_URL must name a database ending in "_bench"; it is filled with a realistic dataset and
 * nothing else is touched). Viewers run in separate processes (load-test.ts), so their work is not
 * counted as the server's.
 *
 *   DATABASE_URL=postgresql://.../krikbuzz_bench npx tsx load/bench.ts [--quick] [--redis redis://127.0.0.1:6420]
 *
 * Writes load/results/bench-<timestamp>.json and prints a summary.
 */
import { execFileSync, fork, spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { gzipSync } from 'node:zlib';
import { io, type Socket } from 'socket.io-client';
import WebSocket from 'ws';

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] ?? 'true' : null; };
const QUICK = arg('quick') !== null;
const REDIS = arg('redis');
/** Run only these sections (comma-separated): realtime, replay, storm, api, ai, db. Default: all. */
const ONLY = arg('only')?.split(',') ?? null;
const run = (section: string) => !ONLY || ONLY.includes(section);
if (!/_bench(\?|$)/.test(process.env.DATABASE_URL ?? '')) throw new Error('DATABASE_URL must name a database ending in "_bench".');
Object.assign(process.env, {
  NODE_ENV: 'production', LOG_LEVEL: 'warn', DEMO_MODE: 'false', CEREMONY: 'false', BROADCAST_DWELL: 'false', SIMULATOR: 'true',
  AI_PROVIDERS: 'none', TRUST_PROXY: '1', MAX_LIVE_MATCHES: '5', ARCHIVE_AFTER_MINUTES: '100000', ...(REDIS ? { REDIS_URL: REDIS, REDIS_KEY_PREFIX: `krikbuzz-bench:${Date.now()}:` } : { REDIS_URL: '' }),
});

const { prisma } = await import('../src/utils/prisma');
const { startServer } = await import('../src/server');
const { seedTeams, playToCompletion } = await import('../src/prisma/seed');
const { createMatch } = await import('../src/services/match/matchService');
const sim = await import('../src/services/simulator/simulatorService');
const { hub, eventBus } = await import('../src/services/realtime');
const { llm } = await import('../src/services/ai/providers');
const { hashPassword } = await import('../src/services/auth/authService');
const { drainCommentary } = await import('../src/jobs/commentaryQueue');

const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] : NaN);
const stats = (xs: number[]) => ({ n: xs.length, p50: +pct(xs, 0.5).toFixed(1), p95: +pct(xs, 0.95).toFixed(1), p99: +pct(xs, 0.99).toFixed(1), max: +Math.max(...xs).toFixed(1) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mb = (b: number) => +(b / 1048576).toFixed(1);
const gc = () => (globalThis as { gc?: () => void }).gc?.();
const report: Record<string, unknown> = {};
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ───────────── environment ─────────────
const pgVersion = (await prisma.$queryRaw<{ v: string }[]>`SELECT version() AS v`)[0].v.split(' on ')[0];
report.environment = {
  os: `${os.type()} ${os.release()}`, cpu: os.cpus()[0]?.model, cores: os.cpus().length, memoryGb: +(os.totalmem() / 1073741824).toFixed(1),
  node: process.version, postgres: pgVersion, redis: REDIS ? 'redis:7-alpine (docker), isolated key prefix' : 'none (single instance)',
  serverInstances: REDIS ? 2 : 1, note: 'Server and viewers on the same machine: no network latency; viewer processes compete for the same CPU.',
};

// ───────────── dataset ─────────────
const t0 = Date.now();
await seedTeams();
const teams = await prisma.team.findMany({ orderBy: { short: 'asc' } });
const finished = await prisma.match.count({ where: { status: 'COMPLETED' } });
const WANT = QUICK ? 4 : 40;
for (let i = finished; i < WANT; i++) {
  const m = await createMatch({ homeTeamId: teams[i % teams.length].id, awayTeamId: teams[(i + 1) % teams.length].id, oversLimit: 20, intervalMs: 3000, preset: 'BALANCED', seed: 1000 + i, scheduledAt: new Date(Date.now() - (i + 2) * 3_600_000) });
  await playToCompletion(m.id, new Date(Date.now() - (i + 2) * 3_600_000));
}
let long = await prisma.match.findFirst({ where: { oversLimit: 50, status: 'COMPLETED' }, select: { id: true } });
if (!long) {
  const m = await createMatch({ homeTeamId: teams[0].id, awayTeamId: teams[3].id, oversLimit: 50, intervalMs: 3000, preset: 'BATTING', seed: 4242, scheduledAt: new Date(Date.now() - 3_600_000) });
  await playToCompletion(m.id, new Date(Date.now() - 3_600_000));
  long = { id: m.id };
}
const USERS = QUICK ? 60 : 400;
if ((await prisma.user.count()) < USERS) {
  const hash = await hashPassword('benchpass123');
  await prisma.user.createMany({ data: Array.from({ length: USERS }, (_, i) => ({ email: `bench-${i}@example.com`, name: `Bench Fan ${i}`, passwordHash: hash })), skipDuplicates: true });
}
const longBalls = await prisma.ball.count({ where: { matchId: long.id } });
report.dataset = {
  seconds: Math.round((Date.now() - t0) / 1000),
  rows: Object.fromEntries(await Promise.all(['Match', 'Ball', 'Commentary', 'User', 'Prediction', 'PredictionScore', 'ChatMessage'].map(async (t) => [t, Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${t}"`))[0].n)]))),
  replayMatchBalls: longBalls,
};
log('dataset ready', report.dataset);

// ───────────── server ─────────────
const server = await startServer({ port: 0, supervise: false });
const base = `http://127.0.0.1:${server.port}`;
let other: ReturnType<typeof fork> | null = null;
let otherBase = '';
if (REDIS) {
  const port = server.port + 1;
  other = fork('src/index.ts', { execArgv: ['--import', 'tsx'], env: { ...process.env, SERVER_PORT: String(port), SIMULATOR: 'false' }, stdio: 'ignore' });
  otherBase = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) { if (await fetch(`${otherBase}/api/health`).then((r) => r.ok, () => false)) break; await sleep(500); }
}
const live = await createMatch({ homeTeamId: teams[1].id, awayTeamId: teams[2].id, oversLimit: 50, intervalMs: 1000, preset: 'BALANCED', seed: 777 });
await sim.startMatch(live.id);
for (let i = 0; i < 60 && !(await prisma.ball.count({ where: { matchId: live.id } })); i++) await sleep(500);
log('live match running', live.id, 'base', base);

// Server-side sampling: event-loop delay, CPU and memory, while a scenario runs.
async function sampled<T>(work: () => Promise<T>) {
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  const cpu = process.cpuUsage();
  const start = performance.now();
  let peakRss = 0; let peakHeap = 0;
  const timer = setInterval(() => { const m = process.memoryUsage(); peakRss = Math.max(peakRss, m.rss); peakHeap = Math.max(peakHeap, m.heapUsed); }, 250);
  const result = await work();
  clearInterval(timer);
  loop.disable();
  const used = process.cpuUsage(cpu);
  const wall = performance.now() - start;
  return { result, server: { cpuPercentOfOneCore: +(((used.user + used.system) / 1000 / wall) * 100).toFixed(1), eventLoopDelayMs: { p50: +(loop.percentile(50) / 1e6).toFixed(1), p99: +(loop.percentile(99) / 1e6).toFixed(1), max: +(loop.max / 1e6).toFixed(1) }, peakRssMb: mb(peakRss), peakHeapMb: mb(peakHeap) } };
}

function viewersRun(url: string, opts: { clients: number; seconds: number; transport: string; rest?: boolean; churn?: boolean; match: string }) {
  const out = join(os.tmpdir(), `krikbuzz-load-${process.pid}-${Math.random().toString(36).slice(2)}.json`);
  return new Promise<Record<string, unknown>>((resolve) => {
    const p = spawn(process.execPath, ['--import', 'tsx', 'load/load-test.ts', '--url', url, '--clients', String(opts.clients), '--seconds', String(opts.seconds), '--transport', opts.transport,
      '--rest', opts.rest ? 'on' : 'off', '--churn', opts.churn ? 'on' : 'off', '--match', opts.match, '--out', out], { stdio: 'ignore' });
    p.on('exit', (code) => { let r: Record<string, unknown> = {}; try { r = JSON.parse(readFileSync(out, 'utf8')); } catch { /* no report */ } resolve({ ...r, exitCode: code }); });
  });
}

// ───────────── realtime: each transport alone, increasing viewers ─────────────
const realtime: Record<string, unknown>[] = [];
const SECONDS = QUICK ? 8 : 20;
for (const transport of run('realtime') ? ['io', 'ws'] : []) {
  for (const clients of QUICK ? [1, 50] : [1, 10, 50, 100, 200]) {
    const { result, server: srv } = await sampled(() => viewersRun(base, { clients, seconds: SECONDS, transport, match: live.id }));
    await sleep(1500);
    const leftover = hub.viewers(live.id);
    realtime.push({ transport, clients, ...result, serverDuring: srv, viewersLeftAfterDisconnect: leftover });
    log('realtime', transport, clients, JSON.stringify((result as { latencyMs?: unknown }).latencyMs), (result as { deliveries?: unknown }).deliveries);
  }
}
// The original mixed scenario: both transports, REST polling and a fifth reconnecting mid-test.
for (const clients of !run('realtime') ? [] : QUICK ? [50] : [50, 200]) {
  const { result, server: srv } = await sampled(() => viewersRun(base, { clients, seconds: SECONDS * 1.5, transport: 'both', rest: true, churn: true, match: live.id }));
  await sleep(1500);
  realtime.push({ transport: 'both + REST + reconnects', clients, ...result, serverDuring: srv, viewersLeftAfterDisconnect: hub.viewers(live.id) });
  log('mixed', clients, JSON.stringify((result as { latencyMs?: unknown }).latencyMs));
}
if (REDIS && run('realtime')) {
  // Two instances: half the viewers on the instance running the match, half on the other (via Redis).
  const { result, server: srv } = await sampled(async () => {
    const [a, b] = await Promise.all([viewersRun(base, { clients: 25, seconds: SECONDS, transport: 'both', match: live.id }), viewersRun(otherBase, { clients: 25, seconds: SECONDS, transport: 'both', match: live.id })]);
    return { onMatchInstance: a, onOtherInstance: b };
  });
  realtime.push({ transport: 'two instances via Redis', clients: 50, ...result, serverDuring: srv });
  log('cluster', JSON.stringify(result));
}
report.realtime = realtime;

// ───────────── replay of a 600-ball match to many viewers at once ─────────────
async function replay(kind: 'ws' | 'io', viewers: number) {
  gc();
  const heapBefore = process.memoryUsage().heapUsed;
  const times: number[] = [];
  let wrong = 0;
  const { server: srv } = await sampled(async () => {
    await Promise.all(Array.from({ length: viewers }, async (_, i) => {
      const t = performance.now();
      const seqs: number[] = [];
      await new Promise<void>((resolve) => {
        const done = () => { times.push(performance.now() - t); if (seqs.length !== longBalls || seqs.some((s, k) => s !== k + 1)) wrong++; resolve(); };
        if (kind === 'ws') {
          const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?matchId=${long!.id}&since=0`);
          ws.on('message', (d) => { const e = JSON.parse(String(d)); if (e.type === 'ball') { seqs.push(e.seq); if (seqs.length === longBalls) { ws.terminate(); done(); } } });
          ws.on('error', () => { wrong++; resolve(); });
        } else {
          const s: Socket = io(base, { transports: ['websocket'], forceNew: true, reconnection: false });
          s.on('ball', (e: { seq: number }) => { seqs.push(e.seq); if (seqs.length === longBalls) { s.disconnect(); done(); } });
          s.on('connect', () => void s.emitWithAck('match:join', { matchId: long!.id, since: 0, viewerId: `bench-replay-${i}-viewer` }));
        }
      });
    }));
  });
  await sleep(500); gc();
  return { transport: kind, viewers, balls: longBalls, timeToFullHistoryMs: stats(times), incompleteOrOutOfOrder: wrong, heapGrowthAfterMb: mb(process.memoryUsage().heapUsed - heapBefore), serverDuring: srv };
}
report.replay = [];
for (const kind of run('replay') ? (['ws', 'io'] as const) : []) for (const n of QUICK ? [10] : [1, 50, 100]) { (report.replay as unknown[]).push(await replay(kind, n)); log('replay', kind, n); }

// ───────────── live viewers while many others download a long history ─────────────
if (run('storm')) {
  const storms: unknown[] = [];
  for (const kind of ['ws', 'io'] as const) {
    const liveRun = viewersRun(base, { clients: 50, seconds: 20, transport: kind, match: live.id });
    await sleep(6000); // the live viewers are settled
    const storm = await replay(kind, 100);
    const watching = await liveRun;
    storms.push({ transport: kind, liveViewers: 50, replayingViewers: 100, live: { deliveries: watching.deliveries, latencyMs: watching.latencyMs }, storm });
    log('storm', kind, JSON.stringify((watching as { latencyMs?: unknown }).latencyMs), 'replay p50', storm.timeToFullHistoryMs.p50);
  }
  report.storm = storms;
}

// ───────────── HTTP API ─────────────
const users = await prisma.user.findMany({ where: { email: { startsWith: 'bench-' } }, select: { id: true, email: true }, take: USERS });
const tokens: string[] = [];
for (const u of users.slice(0, QUICK ? 40 : 300)) {
  const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.9.${tokens.length >> 8}.${tokens.length & 255}` }, body: JSON.stringify({ email: u.email, password: 'benchpass123' }) });
  tokens.push(((await r.json()) as { token: string }).token);
}
let ip = 0;
const nextIp = () => { ip++; return `10.${(ip >> 16) & 255}.${(ip >> 8) & 255}.${ip & 255}`; };
async function endpoint(name: string, build: (i: number) => { method?: string; path: string; body?: unknown; token?: string }, concurrency: number, seconds: number) {
  const times: number[] = []; const codes: Record<number, number> = {}; let bytes = 0; let i = 0;
  const end = Date.now() + seconds * 1000;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (Date.now() < end) {
      const k = i++;
      const req = build(k);
      const t = performance.now();
      const r = await fetch(base + req.path, { method: req.method ?? 'GET', headers: { 'x-forwarded-for': nextIp(), ...(req.body !== undefined && { 'content-type': 'application/json' }), ...(req.token && { authorization: `Bearer ${req.token}` }) }, body: req.body === undefined ? undefined : JSON.stringify(req.body) }).catch(() => null);
      const buf = r ? await r.arrayBuffer() : new ArrayBuffer(0);
      times.push(performance.now() - t);
      codes[r?.status ?? 0] = (codes[r?.status ?? 0] ?? 0) + 1;
      bytes += buf.byteLength;
    }
  }));
  return { endpoint: name, concurrency, requests: times.length, perSecond: Math.round(times.length / seconds), ms: stats(times), statuses: codes, avgBytes: Math.round(bytes / Math.max(1, times.length)) };
}
const EP: [string, (i: number) => { method?: string; path: string; body?: unknown; token?: string }][] = [
  ['GET /api/health', () => ({ path: '/api/health' })],
  ['GET /api/ready', () => ({ path: '/api/ready' })],
  ['GET /api/matches', () => ({ path: '/api/matches' })],
  ['GET /api/matches/:id (live)', () => ({ path: `/api/matches/${live.id}` })],
  ['GET /api/matches/:id/balls (600 balls)', () => ({ path: `/api/matches/${long!.id}/balls` })],
  ['GET /api/matches/:id/balls?since (live, last 5)', () => ({ path: `/api/matches/${live.id}/balls?since=${Math.max(0, liveSeq() - 5)}` })],
  ['GET /api/matches/:id/scorecard (600 balls)', () => ({ path: `/api/matches/${long!.id}/scorecard` })],
  ['GET /api/matches/:id/commentary (600 lines)', () => ({ path: `/api/matches/${long!.id}/commentary` })],
  ['GET /api/matches/:id/leaderboard (live)', () => ({ path: `/api/matches/${live.id}/leaderboard` })],
  ['GET /api/matches/:id/chat', () => ({ path: `/api/matches/${live.id}/chat` })],
  ['POST /api/auth/login (bcrypt)', (i) => ({ method: 'POST', path: '/api/auth/login', body: { email: users[i % users.length].email, password: 'benchpass123' } })],
  ['POST /api/auth/login (wrong password)', (i) => ({ method: 'POST', path: '/api/auth/login', body: { email: users[i % users.length].email, password: 'wrong-password-1' } })],
  ['POST /api/matches/:id/predictions', (i) => ({ method: 'POST', path: `/api/matches/${live.id}/predictions`, token: tokens[i % tokens.length], body: { innings: 2, over: 1 + (Math.floor(i / tokens.length) % 50), bucket: '6-10' } })],
  ['POST /api/matches/:id/chat (5 per 10 s per fan)', (i) => ({ method: 'POST', path: `/api/matches/${live.id}/chat`, token: tokens[i % tokens.length], body: { text: `Bench message ${i}` } })],
  ['POST /api/matches/:id/ask (data answers)', (i) => ({ method: 'POST', path: `/api/matches/${live.id}/ask`, token: tokens[i % tokens.length], body: { question: ['What is the score?', 'Who is bowling?', 'How many extras?', 'What is the run rate?'][i % 4] } })],
  ['GET /api/matches/:id/balls (invalid since)', () => ({ path: `/api/matches/${live.id}/balls?since=-3` })],
  ['GET /api/matches/:id (unknown)', () => ({ path: '/api/matches/no-such-match' })],
];
let liveLast = 0;
const liveSeq = () => liveLast;
eventBus.on((e) => { if (e.type === 'ball' && e.matchId === live.id) liveLast = e.seq; });
report.api = [];
for (const c of !run('api') ? [] : QUICK ? [10] : [1, 10, 50]) {
  for (const [name, build] of EP) {
    const r = await endpoint(name, build, c, QUICK ? 2 : 5);
    (report.api as unknown[]).push(r);
    log('api', c, name, r.ms.p50, r.ms.p95, JSON.stringify(r.statuses));
  }
}
// Rate limits answer quickly: one fan hammering chat.
if (run('api')) (report.api as unknown[]).push({ ...(await endpoint('POST /chat, one fan, over the limit (429s)', (i) => ({ method: 'POST', path: `/api/matches/${live.id}/chat`, token: tokens[0], body: { text: `flood ${i}` } }), 10, 3)) });

// ───────────── AI commentary with a slow, failing stand-in model ─────────────
if (run('ai')) {
  let calls = 0;
  llm.use({ name: 'bench-slow', generate: async () => { calls++; await sleep(1500); if (calls % 5 === 0) throw new Error('timeout'); return 'Tidy stuff.'; } });
  const sub = hub.subscribe(live.id, 0, () => {}, null, 'bench-ai-viewer');
  const balls: number[] = []; const lag: number[] = []; const order: number[] = [];
  const emitted = new Map<number, number>();
  const off = eventBus.on((e) => {
    if (e.matchId !== live.id) return;
    if (e.type === 'ball') { balls.push(Date.now()); emitted.set(e.seq, Date.now()); }
    if (e.type === 'commentary') { order.push(e.ballSeq); const t = emitted.get(e.ballSeq); if (t) lag.push(Date.now() - t); }
  });
  await sleep(QUICK ? 10_000 : 30_000);
  off(); sub.close(); llm.use(null);
  await drainCommentary();
  const gaps = balls.slice(1).map((t, i) => t - balls[i]);
  const dupes = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) - count(DISTINCT "ballId") AS n FROM "Commentary" WHERE "matchId" = ${live.id}`;
  report.ai = { model: 'stand-in: 1.5 s per request, every 5th fails', modelCalls: calls, ballsDuring: balls.length, ballIntervalMs: stats(gaps), configuredIntervalMs: 1000, commentaryLagAfterBallMs: stats(lag), commentaryInOrder: order.every((s, i) => !i || s > order[i - 1]), duplicateCommentaryRows: Number(dupes[0].n) };
  log('ai', JSON.stringify(report.ai));
}

// ───────────── database plans on this dataset ─────────────
const plan = async (name: string, sql: string, ...params: unknown[]) => {
  const rows = await prisma.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`, ...params);
  const text = rows.map((r) => r['QUERY PLAN']).join('\n');
  return { query: name, executionMs: Number(/Execution Time: ([\d.]+)/.exec(text)?.[1]), usesIndex: /Index (Only )?Scan|Bitmap Index Scan/.test(text), seqScanOn: [...text.matchAll(/Seq Scan on "?(\w+)"?/g)].map((m) => m[1]) };
};
report.database = !run('db') ? [] : [
  await plan('balls of a 600-ball match', 'SELECT * FROM "Ball" WHERE "matchId" = $1 AND "seq" > 0 ORDER BY "seq"', long.id),
  await plan('live balls since (gap fill)', 'SELECT * FROM "Ball" WHERE "matchId" = $1 AND "seq" > $2 ORDER BY "seq"', live.id, Math.max(0, liveSeq() - 5)),
  await plan('commentary of a 600-ball match', 'SELECT seq, text, source, extra FROM "Commentary" WHERE "matchId" = $1 AND seq > 0 ORDER BY seq', long.id),
  await plan('upcoming fixtures (list)', `SELECT id FROM "Match" WHERE status = 'UPCOMING' ORDER BY "scheduledAt" LIMIT 20`),
  await plan('results (list)', `SELECT id FROM "Match" WHERE status IN ('COMPLETED','ABANDONED') ORDER BY "completedAt" DESC LIMIT 20`),
  await plan('chat history (last 60)', 'SELECT * FROM "ChatMessage" WHERE "matchId" = $1 ORDER BY "createdAt" DESC LIMIT 60', live.id),
  await plan('leaderboard', `WITH latest AS (SELECT p."innings", p."over" FROM "Prediction" p JOIN "PredictionScore" s ON s."predictionId" = p."id" WHERE p."matchId" = $1 ORDER BY p."innings" DESC, p."over" DESC LIMIT 1)
    SELECT u."id", u."name", COALESCE(SUM(s."points"), 0)::int, COUNT(*) FILTER (WHERE s."points" = 10)::int, COUNT(*)::int, COALESCE(SUM(s."points") FILTER (WHERE (p."innings", p."over") NOT IN (SELECT * FROM latest)), 0)::int
    FROM "Prediction" p JOIN "User" u ON u."id" = p."userId" LEFT JOIN "PredictionScore" s ON s."predictionId" = p."id" WHERE p."matchId" = $1 GROUP BY u."id", u."name"`, live.id),
];
report.connections = (await prisma.$queryRaw<{ state: string; n: bigint }[]>`SELECT coalesce(state, 'other') AS state, count(*) AS n FROM pg_stat_activity WHERE datname = current_database() GROUP BY 1`).map((r) => ({ state: r.state, n: Number(r.n) }));

// ───────────── frontend bundle ─────────────
const dist = '../client/dist/assets';
try {
  const files = readdirSync(dist).filter((f) => /\.(js|css)$/.test(f));
  report.frontend = files.map((f) => { const b = readFileSync(join(dist, f)); return { file: f.replace(/-[\w-]{8}\./, '.'), kb: Math.round(statSync(join(dist, f)).size / 1024), gzipKb: Math.round(gzipSync(b).length / 1024) }; }).sort((a, b) => b.kb - a.kb);
} catch { report.frontend = 'client/dist not built'; }

// ───────────── clean-up after the live match ends ─────────────
await sim.stopMatch(live.id);
await sleep(1500); gc();
report.cleanup = { liveMatchLoopRunning: sim.isRunning(live.id), subscriptionsOpen: hub.activeMatches().length, heapAfterMb: mb(process.memoryUsage().heapUsed), rssAfterMb: mb(process.memoryUsage().rss) };
other?.kill();
await server.close();

mkdirSync('load/results', { recursive: true });
const file = `load/results/bench-${new Date().toISOString().replace(/[:.]/g, '-')}${REDIS ? '-redis' : ''}.json`;
writeFileSync(file, JSON.stringify(report, null, 2));
log('written', file);
try { execFileSync('git', ['--version']); } catch { /* informational only */ }
process.exit(0);
