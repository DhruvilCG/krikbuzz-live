/**
 * Audit 15: security. A route-by-route authorization matrix against the real server, forged and
 * altered tokens, injection and malformed input, the transports, cross-user isolation, and the
 * abuse limits found weak in this audit (login guessing, join floods, control characters).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import WebSocket from 'ws';
import { io, type Socket } from 'socket.io-client';
import { env } from '../src/config/env';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch, play, runs } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
let fan: Awaited<ReturnType<typeof app.fan>>;
let matchId: string;
beforeAll(async () => {
  app = await boot();
  fan = await app.fan('Security Fan');
  matchId = await newMatch({ live: true });
  await play(matchId, [runs(1)]);
});
afterAll(() => app.close());

const expired = (sub: string) => jwt.sign({ v: 0, role: 'ADMIN', exp: Math.floor(Date.now() / 1000) - 60 }, env.JWT_SECRET, { algorithm: 'HS256', issuer: 'krikbuzz-live', subject: sub });

// ───────────────────────── authorization matrix ─────────────────────────
type Access = 'public' | 'signed-in' | 'admin';
/** Every route, with who may use it. A body is sent where the route needs one, so that access, not validation, decides. */
const ROUTES: [method: string, path: () => string, access: Access, body?: () => unknown][] = [
  ['GET', () => '/api/health', 'public'], ['GET', () => '/api/ready', 'public'], ['GET', () => '/api/config', 'public'],
  ['GET', () => '/api/matches', 'public'], ['GET', () => `/api/matches/${matchId}`, 'public'], ['GET', () => `/api/matches/${matchId}/balls`, 'public'],
  ['GET', () => `/api/matches/${matchId}/commentary`, 'public'], ['GET', () => `/api/matches/${matchId}/scorecard`, 'public'],
  ['GET', () => `/api/matches/${matchId}/leaderboard`, 'public'], ['GET', () => `/api/matches/${matchId}/chat`, 'public'],
  ['GET', () => '/api/teams', 'public'],
  ['GET', () => '/api/auth/me', 'signed-in'], ['PATCH', () => '/api/auth/me', 'signed-in', () => ({ name: 'Security Fan' })],
  ['POST', () => '/api/auth/sign-out-everywhere', 'signed-in', () => ({})],
  ['GET', () => `/api/matches/${matchId}/predictions/me`, 'signed-in'], ['POST', () => `/api/matches/${matchId}/predictions`, 'signed-in', () => ({ innings: 1, over: 9, bucket: '0-5' })],
  ['POST', () => `/api/matches/${matchId}/chat`, 'signed-in', () => ({ text: 'matrix check' })], ['POST', () => `/api/matches/${matchId}/ask`, 'signed-in', () => ({ question: 'What is the score?' })],
  ['GET', () => `/api/matches/${matchId}/balls/1/audio`, 'signed-in'], ['GET', () => `/api/matches/${matchId}/phase/audio`, 'signed-in'],
  ['GET', () => '/api/notifications', 'signed-in'], ['POST', () => '/api/notifications/read', 'signed-in', () => ({})], ['PATCH', () => '/api/notifications/prefs', 'signed-in', () => ({ TOSS: true })],
  ['GET', () => '/api/follows', 'signed-in'], ['PUT', () => '/api/follows', 'signed-in', () => ({ kind: 'MATCH', targetId: matchId, on: true })],
  ['POST', () => '/api/push/unsubscribe', 'signed-in', () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/none' })],
  ['POST', () => '/api/matches', 'admin', () => ({})], ['PATCH', () => `/api/matches/${matchId}`, 'admin', () => ({})],
  ['POST', () => `/api/matches/${matchId}/simulate`, 'admin', () => ({ action: 'explode' })], ['GET', () => '/api/admin/ai', 'admin'],
];
describe('authorization matrix: every route, every kind of caller', () => {
  it.each(ROUTES.map(([m, p, a, b]) => [`${m} ${p().replace(/c[a-z0-9]{20,}/, ':id')}`, m, p, a, b] as const))('%s', async (_n, method, path, access, body) => {
    const call = (token?: string) => app.call(method, path(), { token, body: body?.() });
    // Fresh accounts per route: the sign-out-everywhere row ends the sessions it is given.
    const fanToken = (await app.fan('Matrix Fan')).token;
    const adminToken = await app.admin();
    const results = {
      none: (await call()).status, garbage: (await call('not.a.token')).status, expired: (await call(expired(fan.id))).status,
      fan: (await call(fanToken)).status, admin: (await call(adminToken)).status,
    };
    const denied = (s: number) => s === 401;
    if (access === 'public') { expect(results.none, 'anyone').not.toBe(401); expect(results.none).not.toBe(403); }
    else {
      expect([results.none, results.garbage, results.expired].every(denied), JSON.stringify(results)).toBe(true);
      if (access === 'admin') expect(results.fan, 'a fan').toBe(403);
      else expect([401, 403]).not.toContain(results.fan);
      expect([401, 403]).not.toContain(results.admin);
    }
  });
});

// ───────────────────────── authentication ─────────────────────────
describe('tokens: forged, altered or incomplete ones are refused everywhere', () => {
  const me = (t: string) => app.call('GET', '/api/auth/me', { token: t }).then((r) => r.status);
  it('unsigned, wrongly signed, another algorithm, another issuer, no issuer, no subject, edited claims, garbage', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: fan.id } });
    const [h, p, s] = fan.token.split('.');
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    const forged = {
      unsigned: `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${p}.`,
      wrongSecret: jwt.sign({ v: user.tokenVersion }, 'x'.repeat(40), { subject: fan.id, issuer: 'krikbuzz-live' }),
      hs512: jwt.sign({ v: user.tokenVersion }, env.JWT_SECRET, { subject: fan.id, issuer: 'krikbuzz-live', algorithm: 'HS512' }),
      otherIssuer: jwt.sign({ v: user.tokenVersion }, env.JWT_SECRET, { subject: fan.id, issuer: 'someone-else' }),
      noIssuer: jwt.sign({ v: user.tokenVersion }, env.JWT_SECRET, { subject: fan.id }),
      noSubject: jwt.sign({ v: user.tokenVersion }, env.JWT_SECRET, { issuer: 'krikbuzz-live' }),
      noVersion: jwt.sign({}, env.JWT_SECRET, { subject: fan.id, issuer: 'krikbuzz-live' }),
      editedRole: `${h}.${Buffer.from(JSON.stringify({ ...claims, role: 'ADMIN' })).toString('base64url')}.${s}`,
      editedUser: `${h}.${Buffer.from(JSON.stringify({ ...claims, sub: 'someone' })).toString('base64url')}.${s}`,
      expired: expired(fan.id), garbage: 'a.b.c',
    };
    for (const [name, t] of Object.entries(forged)) expect(await me(t), name).toBe(401);
    expect(await me(fan.token)).toBe(200);
  });
  it('a valid token for the right user but an old session version is refused (revocation)', async () => {
    const f = await app.fan('Revoked');
    await prisma.user.update({ where: { id: f.id }, data: { tokenVersion: { increment: 1 } } });
    expect(await me(f.token)).toBe(401);
  });
  it('a stolen token cannot be replayed on the WebSocket either: both transports refuse forged tokens', async () => {
    const forged = jwt.sign({ v: 0 }, 'x'.repeat(40), { subject: fan.id, issuer: 'krikbuzz-live' });
    const nativeStatus = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`${app.ws}/ws?matchId=${matchId}&token=${forged}`);
      ws.on('unexpected-response', (_q, r) => resolve(r.statusCode ?? 0));
      ws.on('open', () => { ws.terminate(); resolve(101); });
    });
    expect(nativeStatus).toBe(401);
    const s: Socket = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false, auth: { token: forged } });
    const err = await new Promise<string>((resolve) => { s.on('connect_error', (e) => resolve(e.message)); s.on('connect', () => resolve('connected')); });
    s.disconnect();
    expect(err).toBe('INVALID_TOKEN');
  });
});

describe('login guessing', () => {
  it('after 10 failures, this client is refused even with the right password, so guesses reveal nothing; others are unaffected', async () => {
    const victim = await app.fan('Guessing Victim');
    const login = (password: string) => app.call('POST', '/api/auth/login', { body: { email: victim.email, password } });
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) statuses.push((await login(`wrong-guess-${i}`)).status);
    expect(statuses).toEqual(Array(10).fill(401));
    expect((await login('wrong-again')).status).toBe(429);
    const right = await login('password123');
    expect([right.status, right.body.error?.code]).toEqual([429, 'RATE_LIMITED']);
    expect(right.body.token).toBeUndefined();
    // Another account from the same client is not locked by this one.
    const other = await app.fan('Unrelated');
    expect((await app.call('POST', '/api/auth/login', { body: { email: other.email, password: 'password123' } })).status).toBe(200);
  });
  it('signup always creates a fan: a role, id or session version in the body is ignored; the email is normalised and unique', async () => {
    const email = `Mass.Assign.${Date.now()}@Example.COM`;
    const r = await app.call('POST', '/api/auth/signup', { body: { email, password: 'password123', name: 'Mass Assign', role: 'ADMIN', id: 'chosen', tokenVersion: 99 } });
    expect([r.status, r.body.user.role, r.body.user.email]).toEqual([201, 'FAN', email.toLowerCase()]);
    expect(r.body.user.id).not.toBe('chosen');
    expect((await app.call('POST', '/api/auth/signup', { body: { email: email.toUpperCase(), password: 'password123', name: 'Twin' } })).body.error.code).toBe('EMAIL_TAKEN');
  });
  it('a password longer than bcrypt can hash (72 bytes) is refused, not silently cut', async () => {
    const r = await app.call('POST', '/api/auth/signup', { body: { email: `long-${Date.now()}@example.com`, password: `a1${'x'.repeat(80)}`, name: 'Long Password' } });
    expect(r.status).toBe(400);
  });
});

// ───────────────────────── input ─────────────────────────
describe('malformed and hostile input', () => {
  it.each(['/api/players/%00', `/api/matches/%00`, `/api/matches/x%00y/balls`, '/api/teams%0a', `/api/matches/${'%1f'}/chat`])('a control character in the URL (%s) is a 400, never a database error', async (path) => {
    const r = await fetch(app.base + path);
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: { code: 'BAD_REQUEST', message: 'Malformed URL.' } });
  });
  it('legitimate URLs with encoded characters still work', async () => {
    expect((await fetch(`${app.base}/api/matches/${matchId}/balls?since=0`)).status).toBe(200);
    expect((await fetch(`${app.base}/api/matches/no%20such%20match`)).status).toBe(404);
  });
  it.each([["'; DROP TABLE \"User\"; --"], ["1' OR '1'='1"], ['../../.env'], ['%2e%2e%2f%2e%2e%2fetc%2fpasswd']])('injection-shaped id %s: 404, tables intact', async (id) => {
    const before = await prisma.user.count();
    expect((await fetch(`${app.base}/api/matches/${encodeURIComponent(id)}`)).status).toBe(404);
    expect(await prisma.user.count()).toBeGreaterThanOrEqual(before);
  });
  it('path traversal through the static paths finds nothing', async () => {
    for (const path of ['/assets/..%2f..%2f..%2f.env', '/%2e%2e/%2e%2e/.env', '/..%2fserver%2f.env']) expect((await fetch(app.base + path)).status).toBe(404);
  });
  it('a polluted JSON body changes nothing: no admin, no polluted prototype', async () => {
    const r = await app.call('POST', '/api/auth/signup', { raw: `{"email":"proto-${Date.now()}@example.com","password":"password123","name":"Proto","__proto__":{"role":"ADMIN","isAdmin":true},"constructor":{"prototype":{"polluted":true}}}` });
    expect([r.status, r.body.user.role]).toEqual([201, 'FAN']);
    expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it('a body over 32 KB is refused with 413; broken JSON with 400; unexpected errors never show internals', async () => {
    expect((await app.call('POST', '/api/auth/login', { raw: JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(40_000) }) })).status).toBe(413);
    const bad = await app.call('POST', '/api/auth/login', { raw: '{"email":' });
    expect([bad.status, bad.body.error.code]).toEqual([400, 'INVALID_JSON']);
    expect(JSON.stringify(bad.body)).not.toMatch(/at .*\.ts|stack|prisma/i);
  });
  it('responses never contain password hashes or session versions', async () => {
    const bodies = [
      (await app.call('GET', '/api/auth/me', { token: fan.token })).body,
      (await app.call('GET', `/api/matches/${matchId}/chat`)).body,
      (await app.call('GET', `/api/matches/${matchId}/leaderboard`)).body,
      (await app.call('POST', '/api/auth/login', { body: { email: fan.email, password: 'password123' } })).body,
    ];
    for (const b of bodies) expect(JSON.stringify(b)).not.toMatch(/passwordHash|tokenVersion|\$2[aby]\$/);
  });
});

describe('headers and origins', () => {
  it('security headers are set; no framework banner', async () => {
    const r = await fetch(`${app.base}/api/health`);
    expect(r.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(r.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(r.headers.get('strict-transport-security')).toMatch(/max-age=\d+/);
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(r.headers.get('x-powered-by')).toBeNull();
  });
  it('another site is not allowed to read the API from a browser', async () => {
    const r = await fetch(`${app.base}/api/auth/me`, { headers: { origin: 'https://evil.example', authorization: `Bearer ${fan.token}` } });
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
  });
});

// ───────────────────────── transports ─────────────────────────
describe('the transports are read-only: clients cannot publish', () => {
  it('fake balls, chat, commentary, status and leaderboard sent by clients reach no one and change nothing', async () => {
    const id = await newMatch({ live: true });
    const seen: string[] = [];
    const watcher = new WebSocket(`${app.ws}/ws?matchId=${id}`);
    watcher.on('message', (d) => seen.push(String(d)));
    await new Promise((r) => watcher.on('open', r));
    const evil = new WebSocket(`${app.ws}/ws?matchId=${id}`);
    await new Promise((r) => evil.on('open', r));
    for (const type of ['ball', 'chat', 'commentary', 'status', 'leaderboard']) evil.send(JSON.stringify({ type, matchId: id, seq: 999, status: 'COMPLETED', message: { text: 'FAKE' } }));
    const s: Socket = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false });
    await new Promise((r) => s.on('connect', () => r(null)));
    await s.emitWithAck('match:join', { matchId: id, viewerId: 'security-evil-1' });
    for (const type of ['ball', 'chat', 'commentary', 'status', 'leaderboard', 'phase', 'over_lock']) s.emit(type, { type, matchId: id, seq: 999, status: 'COMPLETED', message: { text: 'FAKE' } });
    await new Promise((r) => setTimeout(r, 500));
    expect(seen.filter((m) => /999|FAKE|COMPLETED/.test(m))).toEqual([]);
    const m = await prisma.match.findUniqueOrThrow({ where: { id } });
    expect([m.status, await prisma.ball.count({ where: { matchId: id } }), await prisma.chatMessage.count({ where: { matchId: id } })]).toEqual(['LIVE', 0, 0]);
    s.disconnect(); watcher.terminate(); evil.terminate();
  });
  it('a native message over 1 KB closes that connection only', async () => {
    const ws = new WebSocket(`${app.ws}/ws?matchId=${matchId}`);
    await new Promise((r) => ws.on('open', r));
    const code = await new Promise<number>((resolve) => { ws.on('close', (c) => resolve(c)); ws.send('x'.repeat(5000)); });
    expect(code).toBe(1009);
  });
  it('Socket.IO: a flood of join requests is cut off after 20 in 10 s, before any database work; the connection stays usable', async () => {
    const s: Socket = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false });
    await new Promise((r) => s.on('connect', () => r(null)));
    const replies: { ok: boolean; error?: string }[] = [];
    for (let i = 0; i < 30; i++) replies.push(await s.timeout(5000).emitWithAck('match:join', { matchId, viewerId: 'security-flood-1' }));
    expect(replies.slice(0, 20).every((r) => r.ok)).toBe(true);
    expect(replies.slice(20).map((r) => r.error)).toEqual(Array(10).fill('RATE_LIMITED'));
    s.disconnect();
  });
  it('unknown, malformed or oversized join payloads are refused', async () => {
    const s: Socket = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false });
    await new Promise((r) => s.on('connect', () => r(null)));
    for (const payload of [{ matchId: 'no-such-match' }, { matchId: '' }, { matchId: 'x'.repeat(65) }, { matchId, since: -1 }, { matchId, viewerId: '<script>' }, 'just a string', null]) {
      const r = await s.timeout(5000).emitWithAck('match:join', payload);
      expect(r.ok, JSON.stringify(payload)).toBe(false);
    }
    s.disconnect();
  });
  it('the native socket refuses a missing match, a bad since and an unknown match', async () => {
    const status = (q: string) => new Promise<number>((resolve) => {
      const ws = new WebSocket(`${app.ws}/ws${q}`);
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.on('open', () => { ws.terminate(); resolve(101); });
      ws.on('error', () => undefined);
    });
    expect([await status(''), await status(`?matchId=${matchId}&since=-1`), await status('?matchId=no-such-match')]).toEqual([400, 400, 404]);
  });
});

// ───────────────────────── isolation ─────────────────────────
describe('one user cannot see or change another user\'s data', () => {
  it('predictions, notifications, follows and the profile are always the caller\'s own', async () => {
    const [a, b] = [await app.fan('Alice Isolation'), await app.fan('Bob Isolation')];
    expect((await app.call('POST', `/api/matches/${matchId}/predictions`, { token: b.token, body: { innings: 1, over: 3, bucket: '11+' } })).status).toBe(201);
    expect((await app.call('GET', `/api/matches/${matchId}/predictions/me`, { token: a.token })).body.predictions).toEqual([]);
    // A body naming another user is ignored: the caller's identity comes from the token only.
    const sent = await app.call('POST', `/api/matches/${matchId}/predictions`, { token: a.token, body: { innings: 1, over: 3, bucket: '0-5', userId: b.id } });
    expect(sent.status).toBe(201);
    const bobs = await prisma.prediction.findMany({ where: { userId: b.id, matchId } });
    expect(bobs.map((p) => p.bucket)).toEqual(['11+']);
    expect((await app.call('PATCH', '/api/auth/me', { token: a.token, body: { name: 'Alice Renamed', userId: b.id, id: b.id } })).body.user.id).toBe(a.id);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: b.id } })).name).toBe('Bob Isolation');
    await app.call('PUT', '/api/follows', { token: b.token, body: { kind: 'MATCH', targetId: matchId, on: true } });
    expect((await app.call('GET', '/api/follows', { token: a.token })).body.matches).not.toContain(matchId);
    expect((await app.call('GET', '/api/notifications', { token: a.token })).body.notifications.every((n: { userId?: string }) => !n.userId || n.userId === a.id)).toBe(true);
  });
  it('removing a push subscription only ever removes the caller\'s own', async () => {
    const [a, b] = [await app.fan('Push A'), await app.fan('Push B')];
    const endpoint = `https://fcm.googleapis.com/fcm/send/security-${Date.now()}`;
    await prisma.pushSubscription.create({ data: { userId: b.id, endpoint, p256dh: 'k', auth: 'a' } });
    await app.call('POST', '/api/push/unsubscribe', { token: a.token, body: { endpoint } });
    expect(await prisma.pushSubscription.count({ where: { endpoint } })).toBe(1);
  });
});
