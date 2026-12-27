/** Every mandatory route: exact method, path, request fields and response structure. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { hub } from '../src/services/realtime';
import { boot, newMatch, play, runs } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
let fan: { token: string; id: string; email: string };
let admin: string;
let match: string;
beforeAll(async () => {
  app = await boot();
  [fan, admin, match] = await Promise.all([app.fan(), app.admin(), newMatch({ live: true })]);
  await play(match, [runs(4), runs(1), runs(0)]);
});
afterAll(() => app.close());

describe('health', () => {
  it('GET /api/health is exactly {status: ok}', async () => {
    expect(await app.call('GET', '/api/health')).toMatchObject({ status: 200 });
    expect((await app.call('GET', '/api/health')).body).toEqual({ status: 'ok' });
  });
});

describe('auth', () => {
  const body = { email: 'Contract.User@Example.com', password: 'password123', name: 'Test User' };
  it('POST /api/auth/signup then /login return exactly {token, user}', async () => {
    const up = await app.call('POST', '/api/auth/signup', { body });
    expect(up.status).toBe(201);
    const user = { id: expect.any(String), email: 'contract.user@example.com', name: 'Test User', role: 'FAN' };
    expect(up.body).toEqual({ token: expect.stringMatching(/^[\w-]+\.[\w-]+\.[\w-]+$/), user });
    const inn = await app.call('POST', '/api/auth/login', { body: { email: body.email, password: body.password } });
    expect(inn.status).toBe(200);
    expect(inn.body).toEqual({ token: expect.any(String), user });
  });
  it('rejects duplicates, bad input and wrong passwords', async () => {
    expect((await app.call('POST', '/api/auth/signup', { body: { ...body, email: fan.email } })).status).toBe(409);
    for (const bad of [{ ...body, email: 'nope' }, { ...body, password: 'short' }, { ...body, name: '' }, {}]) {
      const r = await app.call('POST', '/api/auth/signup', { body: bad });
      expect(r.status).toBe(400);
      expect(r.body.error).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.any(String) });
    }
    expect((await app.call('POST', '/api/auth/login', { body: { email: fan.email, password: 'wrong-password' } })).status).toBe(401);
    expect((await app.call('POST', '/api/auth/login', { body: { email: 'nobody@example.com', password: 'password123' } })).status).toBe(401);
  });
  it('signup cannot grant ADMIN', async () => {
    const r = await app.call('POST', '/api/auth/signup', { body: { ...body, email: 'sneaky@example.com', role: 'ADMIN' } });
    expect(r.body.user.role).toBe('FAN');
    expect((await app.call('PATCH', '/api/auth/me', { token: r.body.token, body: { name: 'Sneaky', role: 'ADMIN' } })).body.user.role).toBe('FAN');
  });
});

describe('matches and ball history', () => {
  it('GET /api/matches', async () => {
    const r = await app.call('GET', '/api/matches');
    expect(r.status).toBe(200);
    expect(r.body.matches.find((m: { id: string }) => m.id === match)).toMatchObject({ status: 'LIVE', home: { name: expect.any(String) }, away: {}, lastSeq: 3, state: { runs: 5, wickets: 0, overs: '0.3' } });
  });
  it('GET /balls returns all history, or only what follows ?since', async () => {
    const all = await app.call('GET', `/api/matches/${match}/balls`);
    expect(Object.keys(all.body)).toEqual(['balls']);
    expect(all.body.balls.map((b: { seq: number }) => b.seq)).toEqual([1, 2, 3]);
    expect(all.body.balls[0]).toMatchObject({ type: 'ball', matchId: match, innings: 1, over: 1, ball: 1, batterRuns: 4, totalRuns: 4, isLegal: true, isWicket: false, trajectory: {}, animation: expect.any(String) });
    expect((await app.call('GET', `/api/matches/${match}/balls?since=2`)).body.balls.map((b: { seq: number }) => b.seq)).toEqual([3]);
    expect((await app.call('GET', `/api/matches/${match}/balls?since=99`)).body).toEqual({ balls: [] });
  });
  it('rejects a bad since and an unknown match', async () => {
    expect((await app.call('GET', `/api/matches/${match}/balls?since=abc`)).status).toBe(400);
    expect((await app.call('GET', `/api/matches/${match}/balls?since=-1`)).status).toBe(400);
    expect((await app.call('GET', '/api/matches/nope/balls')).status).toBe(404);
  });
});

describe('fan routes', () => {
  it('POST /predictions, then GET /leaderboard', async () => {
    const r = await app.call('POST', `/api/matches/${match}/predictions`, { token: fan.token, body: { innings: 1, over: 5, bucket: '6-10' } });
    expect(r.status).toBe(201);
    expect(r.body.prediction).toMatchObject({ innings: 1, over: 5, bucket: '6-10', points: null });
    const board = await app.call('GET', `/api/matches/${match}/leaderboard`);
    expect(board.body.leaderboard).toEqual([{ rank: 1, userId: fan.id, name: 'Test Fan', points: 0, correct: 0, predictions: 1, change: 0 }]);
  });
  it('validates predictions', async () => {
    for (const body of [{ innings: 1, over: 4, bucket: '7-9' }, { innings: 3, over: 4, bucket: '0-5' }, { innings: 1, over: 0, bucket: '0-5' }, { innings: 1, over: 6, bucket: '0-5' }, { innings: 1, over: 2.5, bucket: '0-5' }, {}]) {
      expect((await app.call('POST', `/api/matches/${match}/predictions`, { token: fan.token, body })).status).toBe(400);
    }
  });
  it('POST /chat', async () => {
    const r = await app.call('POST', `/api/matches/${match}/chat`, { token: fan.token, body: { text: 'Great shot!' } });
    expect(r.status).toBe(201);
    expect(r.body.message).toMatchObject({ text: 'Great shot!', name: 'Test Fan', userId: fan.id });
    expect((await app.call('GET', `/api/matches/${match}/chat`)).body.messages).toHaveLength(1);
  });
  it('POST /ask answers {answer} from stored data', async () => {
    const r = await app.call('POST', `/api/matches/${match}/ask`, { token: fan.token, body: { question: 'Who scored the most runs?' } });
    expect(r.status).toBe(200);
    expect(r.body.answer).toMatch(/has scored the most runs: 5 from 2 balls/);
  });
  it.each([['POST', 'predictions'], ['POST', 'chat'], ['POST', 'ask'], ['POST', 'simulate']])('%s /%s needs a valid token', async (m, p) => {
    expect((await app.call(m, `/api/matches/${match}/${p}`, { body: {} })).status).toBe(401);
    expect((await app.call(m, `/api/matches/${match}/${p}`, { body: {}, token: 'not.a.jwt' })).status).toBe(401);
  });
});

describe('admin routes', () => {
  it('POST /simulate is 403 for a fan', async () => {
    const r = await app.call('POST', `/api/matches/${match}/simulate`, { token: fan.token });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('FORBIDDEN');
  });
  it('other admin routes are 403 for a fan', async () => {
    expect((await app.call('POST', '/api/matches', { token: fan.token, body: {} })).status).toBe(403);
    expect((await app.call('PATCH', `/api/matches/${match}`, { token: fan.token, body: { intervalMs: 5000 } })).status).toBe(403);
  });
  it('POST /simulate works for an admin without a body', async () => {
    const id = await newMatch({ overs: 1 });
    const r = await app.call('POST', `/api/matches/${id}/simulate`, { token: admin });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, simulation: { status: 'LIVE', running: true } });
  });
});

describe('WS /ws?matchId&since', () => {
  /**
   * Reads /ws until three ball messages have arrived (or 10 s pass). Other event types share the socket: the hub
   * sends them at once, while balls wait for the history replay, so one can arrive before or between the balls.
   */
  const readBalls = (onOpen?: () => void) => new Promise<{ type?: unknown; seq?: unknown }[]>((resolve, reject) => {
    const ws = new WebSocket(`${app.ws}/ws?matchId=${match}&since=0`);
    const all: { type?: unknown; seq?: unknown }[] = [];
    const balls = () => all.filter((m) => m.type === 'ball').length;
    const timer = setTimeout(() => { ws.close(); reject(new Error(`only ${balls()} ball messages in 10 s; received ${JSON.stringify(all.map((m) => m.type))}`)); }, 10_000);
    ws.on('error', reject);
    if (onOpen) ws.on('open', onOpen);
    ws.on('message', (d) => { all.push(JSON.parse(String(d))); if (balls() === 3) { clearTimeout(timer); ws.close(); resolve(all); } });
  });
  const KNOWN = ['ball', 'commentary', 'chat', 'leaderboard', 'status', 'over_lock', 'summary', 'notification', 'phase', 'viewers'];
  const checkBalls = (all: { type?: unknown; seq?: unknown }[]) => {
    for (const m of all) expect(KNOWN).toContain(m.type);
    const balls = all.filter((m) => m.type === 'ball');
    for (const b of balls) expect(Number.isInteger(b.seq)).toBe(true);
    expect(balls.map((m) => [m.type, m.seq])).toEqual([['ball', 1], ['ball', 2], ['ball', 3]]);
  };
  it('a standard WebSocket client receives {type: ball, seq}', async () => {
    checkBalls(await readBalls());
  });
  it('other events on the same socket (such as the viewer count) never break the ball contract', async () => {
    // A real viewer-count event, sent through the hub the moment the client connects, as the presence ticker would.
    const all = await readBalls(() => hub.dispatch({ type: 'viewers', matchId: match, count: 42 }));
    expect(all.some((m) => m.type === 'viewers')).toBe(true);
    checkBalls(all);
  });
  it.each([['', 400], ['?matchId=nope&since=0', 404], ['?since=0', 400], ['?matchId=MATCH&since=-3', 400], ['?matchId=MATCH&since=0&token=bad', 401]])('refuses /ws%s with %i', async (q, status) => {
    const ws = new WebSocket(`${app.ws}/ws${q.replace('MATCH', match)}`);
    const code = await new Promise((resolve) => { ws.on('unexpected-response', (_r, res) => { resolve(res.statusCode); res.destroy(); }); ws.on('error', () => {}); });
    expect(code).toBe(status);
  });
});

describe('errors', () => {
  it('unknown routes and malformed JSON use the common envelope', async () => {
    expect((await app.call('GET', '/api/none')).body.error.code).toBe('NOT_FOUND');
    const r = await app.call('POST', '/api/auth/login', { raw: '{oops' });
    expect([r.status, r.body.error.code]).toEqual([400, 'INVALID_JSON']);
  });
  it('CORS allows only configured origins', async () => {
    expect((await app.call('GET', '/api/health', { headers: { origin: 'http://localhost:5173' } })).headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect((await app.call('GET', '/api/health', { headers: { origin: 'https://evil.example' } })).headers.get('access-control-allow-origin')).toBeNull();
  });
});
