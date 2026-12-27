/** Audit 2: authentication and roles, against the real HTTP API and database. */
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io } from 'socket.io-client';
import WebSocket from 'ws';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
let matchId: string;
beforeAll(async () => { app = await boot(); matchId = await newMatch({ live: true }); });
afterAll(() => app.close());

const SECRET = process.env.JWT_SECRET!;
const fresh = () => `auth-${randomUUID()}@example.com`;
const signup = (body: unknown) => app.call('POST', '/api/auth/signup', { body });
const login = (body: unknown) => app.call('POST', '/api/auth/login', { body });
const me = (token?: string, headers?: Record<string, string>) => app.call('GET', '/api/auth/me', { token, headers });
const claims = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
/** Every response body is scanned for things that must never leave the server. */
const leaks = (body: unknown) => /passwordHash|\$2[aby]\$|tokenVersion|JWT_SECRET/.test(JSON.stringify(body ?? null));

describe('signup', () => {
  it('creates a FAN with a bcrypt hash, normalised email, and a valid token', async () => {
    const email = fresh();
    const r = await signup({ email: `  ${email.toUpperCase()} `, password: 'StrongPassword123!', name: '  Test User ' });
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ token: expect.any(String), user: { id: expect.any(String), email, name: 'Test User', role: 'FAN' } });
    expect(leaks(r.body)).toBe(false);
    const row = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(row.passwordHash).toMatch(/^\$2[aby]\$\d\d\$/);
    expect(row.passwordHash).not.toContain('StrongPassword123!');
    expect(row.role).toBe('FAN');
    expect((await me(r.body.token)).body.user).toEqual(r.body.user);
  });
  it('rejects a duplicate email, whatever its letter case', async () => {
    const email = fresh();
    await signup({ email, password: 'password123', name: 'First' });
    const r = await signup({ email: email.toUpperCase(), password: 'password123', name: 'Second' });
    expect([r.status, r.body.error.code]).toEqual([409, 'EMAIL_TAKEN']);
    expect(await prisma.user.count({ where: { email } })).toBe(1);
  });
  it.each([
    ['missing name', { email: 'x@example.com', password: 'password123' }, 'name'],
    ['missing email', { password: 'password123', name: 'No Email' }, 'email'],
    ['missing password', { email: 'x@example.com', name: 'No Password' }, 'password'],
    ['invalid email', { email: 'not-an-email', password: 'password123', name: 'Bad Email' }, 'email'],
    ['short password', { email: 'x@example.com', password: 'pass1', name: 'Short' }, 'password'],
    ['digits only', { email: 'x@example.com', password: '12345678', name: 'Digits' }, 'password'],
    ['letters only', { email: 'x@example.com', password: 'abcdefghij', name: 'Letters' }, 'password'],
    ['over 72 bytes', { email: 'x@example.com', password: `a1${'é'.repeat(40)}`, name: 'Long' }, 'password'],
    ['one-letter name', { email: 'x@example.com', password: 'password123', name: 'A' }, 'name'],
    ['wrong types', { email: 42, password: true, name: [] }, 'email'],
  ])('rejects %s with 400', async (_label, body, field) => {
    const r = await signup(body);
    expect([r.status, r.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    expect(r.body.error.details.map((d: { field: string }) => d.field)).toContain(field);
  });
  it('ignores any attempt to choose the role or other server-owned fields', async () => {
    const email = fresh();
    const r = await signup({ email, password: 'password123', name: 'Sneaky', role: 'ADMIN', id: 'chosen-id', tokenVersion: 99, passwordHash: 'x', notifyPrefs: {} });
    expect(r.status).toBe(201);
    expect(r.body.user.role).toBe('FAN');
    const row = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect([row.role, row.id === 'chosen-id', row.tokenVersion, row.passwordHash.startsWith('$2')]).toEqual(['FAN', false, 0, true]);
  });
  it('rejects malformed JSON and non-object bodies', async () => {
    expect((await app.call('POST', '/api/auth/signup', { raw: '{"email":' })).status).toBe(400);
    expect((await app.call('POST', '/api/auth/signup', { raw: '"just a string"' })).status).toBe(400);
  });
});

describe('login', () => {
  const email = fresh();
  beforeAll(async () => { await signup({ email, password: 'password123', name: 'Login Fan' }); });
  it('returns a token and the real role for a fan, with any email case', async () => {
    const r = await login({ email: email.toUpperCase(), password: 'password123' });
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ email, role: 'FAN' });
    expect(leaks(r.body)).toBe(false);
  });
  it('keeps an admin an admin', async () => {
    const token = await app.admin();
    expect((await me(token)).body.user.role).toBe('ADMIN');
    expect(claims(token).role).toBe('ADMIN');
  });
  it('gives the same answer for a wrong password and an unknown email', async () => {
    const wrong = await login({ email, password: 'wrong-password-1' });
    const unknown = await login({ email: fresh(), password: 'password123' });
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body).toEqual(unknown.body);
    expect(wrong.body.error.message).toBe('Incorrect email or password.');
  });
  it.each([
    ['missing email', { password: 'password123' }], ['missing password', { email: 'x@example.com' }],
    ['empty body', {}], ['array body', []], ['numbers', { email: 1, password: 2 }],
  ])('rejects %s with 400', async (_l, body) => { expect((await login(body)).status).toBe(400); });
  it('locks out repeated failures for that email', async () => {
    const target = fresh();
    await signup({ email: target, password: 'password123', name: 'Target' });
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await login({ email: target, password: `guess-${i}-x` })).status);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
  });
});

describe('JWT', () => {
  let token: string;
  let userId: string;
  beforeAll(async () => { const r = await signup({ email: fresh(), password: 'password123', name: 'Jwt Fan' }); token = r.body.token; userId = r.body.user.id; });
  it('is HS256, names the user, role and issuer, and expires', () => {
    const header = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString());
    const c = claims(token);
    expect(header.alg).toBe('HS256');
    expect(c).toMatchObject({ sub: userId, role: 'FAN', iss: 'krikbuzz-live', v: 0 });
    expect(c.exp - c.iat).toBe(7 * 86400);
  });
  it('accepts a valid token, with the Bearer scheme in any case', async () => {
    expect((await me(token)).status).toBe(200);
    expect((await me(undefined, { authorization: `bearer ${token}` })).status).toBe(200);
  });
  it.each([
    ['no header', undefined], ['empty', ''], ['wrong scheme', 'Token TOKEN'], ['Basic', 'Basic dXNlcjpwYXNz'],
    ['scheme only', 'Bearer'], ['no space', 'BearerTOKEN'], ['garbage', 'Bearer not.a.jwt'],
  ])('rejects %s with 401', async (_l, header) => {
    const r = await me(undefined, header === undefined ? {} : { authorization: header.replace('TOKEN', token) });
    expect(r.status).toBe(401);
  });
  const forge = (payload: object, secret = SECRET, opts: jwt.SignOptions = {}) => jwt.sign(payload, secret, { algorithm: 'HS256', issuer: 'krikbuzz-live', expiresIn: '1h', ...opts });
  it('rejects tampering: edited payload, other secret, alg none, other issuer', async () => {
    const [h, , s] = token.split('.');
    const edited = [h, Buffer.from(JSON.stringify({ ...claims(token), role: 'ADMIN' })).toString('base64url'), s].join('.');
    const none = [Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'), token.split('.')[1], ''].join('.');
    for (const bad of [edited, none, forge({ v: 0, role: 'ADMIN' }, 'a-different-secret-a-different-secret', { subject: userId }), forge({ v: 0 }, SECRET, { subject: userId, issuer: 'someone-else' })]) {
      const r = await me(bad);
      expect([r.status, r.body.error.code]).toEqual([401, 'INVALID_TOKEN']);
    }
  });
  it('rejects an expired token', async () => {
    const expired = jwt.sign({ v: 0, role: 'FAN', exp: Math.floor(Date.now() / 1000) - 60 }, SECRET, { algorithm: 'HS256', issuer: 'krikbuzz-live', subject: userId });
    expect((await me(expired)).body.error.code).toBe('INVALID_TOKEN');
  });
  it('never trusts the role in the token: a correctly signed ADMIN claim on a fan gets 403', async () => {
    const lying = forge({ v: 0, role: 'ADMIN' }, SECRET, { subject: userId });
    expect((await me(lying)).body.user.role).toBe('FAN');
    expect((await app.call('GET', '/api/admin/ai', { token: lying })).status).toBe(403);
  });
  it('rejects tokens of a deleted user, and tokens from before a password change', async () => {
    const a = await signup({ email: fresh(), password: 'password123', name: 'Gone Soon' });
    await prisma.user.delete({ where: { id: a.body.user.id } });
    expect((await me(a.body.token)).body.error.code).toBe('INVALID_TOKEN');
    const b = await signup({ email: fresh(), password: 'password123', name: 'Changer' });
    const changed = await app.call('PATCH', '/api/auth/me', { token: b.body.token, body: { currentPassword: 'password123', newPassword: 'newpassword456' } });
    expect((await me(b.body.token)).status).toBe(401);
    expect((await me(changed.body.token)).status).toBe(200);
  });
  it('signs out every other device on request, keeping this one', async () => {
    const email = fresh();
    const r = await signup({ email, password: 'password123', name: 'Many Devices' });
    const laptop = r.body.token;
    const phone = (await login({ email, password: 'password123' })).body.token;
    const out = await app.call('POST', '/api/auth/sign-out-everywhere', { token: laptop, body: {} });
    expect(out.status).toBe(200);
    expect([(await me(laptop)).status, (await me(phone)).status, (await me(out.body.token)).status]).toEqual([401, 401, 200]);
  });
  it('real-time connections check tokens too', async () => {
    const bad = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false, auth: { token: 'not.a.jwt' } });
    expect(await new Promise((r) => bad.on('connect_error', (e) => r(e.message)))).toBe('INVALID_TOKEN');
    bad.close();
    const ws = new WebSocket(`${app.ws}/ws?matchId=${matchId}&since=0&token=not.a.jwt`);
    expect(await new Promise((r) => ws.on('unexpected-response', (_q, res) => r(res.statusCode)))).toBe(401);
    const good = io(app.base, { transports: ['websocket'], forceNew: true, reconnection: false, auth: { token } });
    await new Promise((r) => good.on('connect', () => r(null)));
    good.close();
  });
});

describe('roles', () => {
  let fan: { token: string; id: string };
  let admin: string;
  beforeAll(async () => { fan = await app.fan('Role Fan'); admin = await app.admin(); });
  const FAN_ROUTES: [string, string, unknown?][] = [
    ['GET', '/api/auth/me'], ['GET', `/api/matches/${'MATCH'}/predictions/me`], ['POST', '/api/matches/MATCH/predictions', { innings: 1, over: 3, bucket: '6-10' }],
    ['POST', '/api/matches/MATCH/chat', { text: 'Fans can chat' }], ['POST', '/api/matches/MATCH/ask', { question: 'What is the score?' }],
    ['GET', '/api/notifications'], ['GET', '/api/follows'],
  ];
  const ADMIN_ROUTES: [string, string, unknown?][] = [
    ['POST', '/api/matches', {}], ['PATCH', '/api/matches/MATCH', { intervalMs: 5000 }], ['POST', '/api/matches/MATCH/simulate', { action: 'pause' }], ['GET', '/api/admin/ai'],
  ];
  const call = (m: string, p: string, body: unknown, token?: string) => app.call(m, p.replace('MATCH', matchId), { token, body });
  it.each(FAN_ROUTES)('a fan may %s %s', async (m, p, body) => { expect((await call(m, p, body, fan.token)).status).toBeLessThan(400); });
  it.each([...FAN_ROUTES, ...ADMIN_ROUTES])('no token: %s %s is 401', async (m, p, body) => { expect((await call(m, p, body)).status).toBe(401); });
  it.each(ADMIN_ROUTES)('a fan gets 403 on %s %s, and nothing changes', async (m, p, body) => {
    const before = await prisma.match.findUniqueOrThrow({ where: { id: matchId } });
    const r = await call(m, p, body, fan.token);
    expect([r.status, r.body.error.code]).toEqual([403, 'FORBIDDEN']);
    expect(await prisma.match.findUniqueOrThrow({ where: { id: matchId } })).toEqual(before);
  });
  it('an admin may use the admin routes', async () => {
    const [a, b] = await prisma.team.findMany({ take: 2 });
    const created = await app.call('POST', '/api/matches', { token: admin, body: { homeTeamId: a.id, awayTeamId: b.id, oversLimit: 2 } });
    expect(created.status).toBe(201);
    expect((await app.call('PATCH', `/api/matches/${created.body.match.id}`, { token: admin, body: { intervalMs: 5000 } })).status).toBe(200);
    expect((await app.call('POST', `/api/matches/${created.body.match.id}/simulate`, { token: admin, body: { action: 'stop' } })).status).toBe(200);
    expect((await app.call('GET', '/api/admin/ai', { token: admin })).status).toBe(200);
  });
  it('a user cannot change their own role, or anyone else\'s data, through the profile', async () => {
    const other = await app.fan('Other Fan');
    const r = await app.call('PATCH', '/api/auth/me', { token: fan.token, body: { name: 'Renamed Fan', role: 'ADMIN', id: other.id, userId: other.id, email: 'taken@example.com' } });
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ id: fan.id, name: 'Renamed Fan', role: 'FAN' });
    const them = await prisma.user.findUniqueOrThrow({ where: { id: other.id } });
    expect([them.name, them.role]).toEqual(['Other Fan', 'FAN']);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: fan.id } })).email).not.toBe('taken@example.com');
  });
  it('there is no API that changes roles at all', async () => {
    for (const [m, p] of [['PATCH', `/api/users/${fan.id}`], ['PUT', `/api/users/${fan.id}/role`], ['POST', '/api/admin/users'], ['PATCH', '/api/auth/role']]) {
      expect((await app.call(m, p, { token: admin, body: { role: 'ADMIN' } })).status).toBe(404);
    }
    expect((await prisma.user.findUniqueOrThrow({ where: { id: fan.id } })).role).toBe('FAN');
  });
  it('no response ever carries a password hash or email of other users', async () => {
    for (const p of ['/api/matches', `/api/matches/${matchId}`, `/api/matches/${matchId}/leaderboard`, `/api/matches/${matchId}/chat`, '/api/teams']) {
      const r = await app.call('GET', p, { token: fan.token });
      expect(leaks(r.body)).toBe(false);
      expect(JSON.stringify(r.body)).not.toMatch(/@example\.com/);
    }
  });
});

describe('database', () => {
  it('enforces lowercase, unique emails itself', async () => {
    const id = randomUUID();
    await expect(prisma.$executeRaw`INSERT INTO "User" (id, email, name, "passwordHash", "updatedAt") VALUES (${id}, 'Upper@Example.com', 'x', 'x', now())`).rejects.toThrow(/User_email_lowercase/);
    const email = fresh();
    await signup({ email, password: 'password123', name: 'Unique One' });
    await expect(prisma.user.create({ data: { email, name: 'Twin', passwordHash: 'x' } })).rejects.toThrow(/Unique constraint/);
  });
  it('defaults new users to FAN', async () => {
    const u = await prisma.user.create({ data: { email: fresh(), name: 'Default', passwordHash: 'x' } });
    expect(u.role).toBe('FAN');
  });
});
