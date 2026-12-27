/** Audit 3: match management through the real HTTP API and database. */
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/utils/prisma';
import { boot } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
let admin: string;
let fan: { token: string; id: string };
let teams: { id: string; short: string; city: string }[];
beforeAll(async () => {
  app = await boot();
  admin = await app.admin();
  fan = await app.fan('Match Fan');
  teams = await prisma.team.findMany({ orderBy: { short: 'asc' }, select: { id: true, short: true, city: true } });
});
afterAll(() => app.close());

/**
 * Start times far ahead (other test files create theirs around now), a day apart. Tests add at most
 * 10 hours to a slot, so two fixtures from different slots are never within the 2-hour duplicate window.
 */
let slots = 0;
const BASE = Date.now() + 40 * 86_400_000;
const slot = () => new Date(BASE + slots++ * 86_400_000);
const create = (body: Record<string, unknown>, token = admin) => app.call('POST', '/api/matches', { token, body });
const patch = (id: string, body: Record<string, unknown>, token = admin) => app.call('PATCH', `/api/matches/${id}`, { token, body });
const sim = (id: string, action: string, token = admin) => app.call('POST', `/api/matches/${id}/simulate`, { token, body: { action } });
const fixture = (over: Record<string, unknown> = {}) => create({ homeTeamId: teams[0].id, awayTeamId: teams[1].id, oversLimit: 5, intervalMs: 5000, scheduledAt: slot().toISOString(), ...over });
const fields = (r: { body: { error: { details?: { field: string }[] } } }) => (r.body.error.details ?? []).map((d) => d.field);

describe('creating a match', () => {
  it('saves a valid match in PostgreSQL and lists it as upcoming', async () => {
    const at = slot();
    const r = await create({ homeTeamId: teams[2].id, awayTeamId: teams[3].id, oversLimit: 20, intervalMs: 8000, preset: 'BATTING', venue: '  Audit Oval ', scheduledAt: at.toISOString() });
    expect(r.status).toBe(201);
    expect(r.body.match).toMatchObject({ title: `${teams[2].short} vs ${teams[3].short}`, venue: 'Audit Oval', status: 'UPCOMING', oversLimit: 20, intervalMs: 8000, preset: 'BATTING', scheduledAt: at.toISOString(), home: { id: teams[2].id }, away: { id: teams[3].id }, lastSeq: 0 });
    const row = await prisma.match.findUniqueOrThrow({ where: { id: r.body.match.id }, include: { state: true } });
    expect([row.status, row.venue, row.homeTeamId, row.awayTeamId, row.scheduledAt.toISOString(), row.isDemo, row.state?.lastSeq]).toEqual(['UPCOMING', 'Audit Oval', teams[2].id, teams[3].id, at.toISOString(), false, 0]);
    expect(row.createdAt).toBeInstanceOf(Date);
    const list = await app.call('GET', '/api/matches');
    expect(list.body.matches.find((m: { id: string }) => m.id === r.body.match.id)?.status).toBe('UPCOMING');
  });
  it('fills in defaults: home city ground, 20 overs, balanced conditions', async () => {
    const r = await create({ homeTeamId: teams[4].id, awayTeamId: teams[5].id, scheduledAt: slot().toISOString() });
    expect(r.body.match).toMatchObject({ venue: `${teams[4].city} Arena`, oversLimit: 20, intervalMs: 10_000, preset: 'BALANCED' });
  });
  it('refuses the same team on both sides', async () => {
    const r = await create({ homeTeamId: teams[0].id, awayTeamId: teams[0].id, scheduledAt: slot().toISOString() });
    expect([r.status, r.body.error.message]).toEqual([400, 'Choose two different teams.']);
  });
  it('refuses team ids that do not exist, naming the field, and saves nothing', async () => {
    const before = await prisma.match.count();
    const r = await create({ homeTeamId: teams[0].id, awayTeamId: 'no-such-team', scheduledAt: slot().toISOString() });
    expect([r.status, r.body.error.code, fields(r)]).toEqual([400, 'UNKNOWN_TEAM', ['awayTeamId']]);
    expect(await prisma.match.count()).toBeLessThanOrEqual(before + 4); // other files may add theirs; ours added none
    expect(await prisma.match.count({ where: { awayTeamId: 'no-such-team' } })).toBe(0);
  });
  it.each([
    ['no teams', {}, 'homeTeamId', 'Choose the home team.'],
    ['no away team', { homeTeamId: 'HOME' }, 'awayTeamId', 'Choose the away team.'],
    ['an empty team id', { homeTeamId: ' ', awayTeamId: 'AWAY' }, 'homeTeamId', 'Choose the home team.'],
    ['an invalid date', { scheduledAt: 'not-a-date' }, 'scheduledAt', 'Enter a valid date and time.'],
    ['a date in the past', { scheduledAt: '1990-01-01T00:00:00Z' }, 'scheduledAt', 'The start time is in the past. Choose a later time.'],
    ['a date years ahead', { scheduledAt: '2099-01-01T00:00:00Z' }, 'scheduledAt', 'Schedule matches at most a year ahead.'],
    ['0 overs', { oversLimit: 0 }, 'oversLimit', 'Overs must be a whole number from 1 to 50.'],
    ['51 overs', { oversLimit: 51 }, 'oversLimit', 'Overs must be a whole number from 1 to 50.'],
    ['overs as text', { oversLimit: '20' }, 'oversLimit', 'Overs must be a whole number from 1 to 50.'],
    ['2.5 overs', { oversLimit: 2.5 }, 'oversLimit', 'Overs must be a whole number from 1 to 50.'],
    ['an unknown preset', { preset: 'CHAOS' }, 'preset', 'Conditions must be one of BALANCED, BATTING, BOWLING.'],
    ['a one-letter venue', { venue: 'X' }, 'venue', undefined],
    ['a 200 ms interval', { intervalMs: 200 }, 'intervalMs', 'The interval must be at least 1000 ms.'],
  ])('refuses %s with 400 and a clear message', async (_l, over, field, message) => {
    const body: Record<string, unknown> = { homeTeamId: teams[0].id, awayTeamId: teams[1].id, scheduledAt: slot().toISOString(), ...over };
    if (body.homeTeamId === 'HOME') { body.homeTeamId = teams[0].id; delete body.awayTeamId; }
    if (body.awayTeamId === 'AWAY') body.awayTeamId = teams[1].id;
    if (!('homeTeamId' in over) && Object.keys(over).length === 0) { delete body.homeTeamId; delete body.awayTeamId; }
    const r = await create(body);
    expect([r.status, r.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    expect(fields(r)).toContain(field);
    if (message) expect(r.body.error.details.find((d: { field: string }) => d.field === field).message).toBe(message);
  });
  it('refuses fields it does not accept, such as status, instead of ignoring them', async () => {
    const r = await fixture({ status: 'COMPLETED', seed: 7 });
    expect([r.status, r.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    expect(r.body.error.message).toMatch(/^Unknown fields: status, seed\. Status changes through start, pause and stop/);
  });
  it('refuses a duplicate fixture: same teams (either way round) within two hours', async () => {
    const at = slot();
    const first = await fixture({ scheduledAt: at.toISOString() });
    expect(first.status).toBe(201);
    const same = await fixture({ scheduledAt: new Date(at.getTime() + 30 * 60_000).toISOString() });
    const swapped = await fixture({ homeTeamId: teams[1].id, awayTeamId: teams[0].id, scheduledAt: at.toISOString() });
    for (const r of [same, swapped]) expect([r.status, r.body.error.code, r.body.error.details.matchId]).toEqual([409, 'DUPLICATE_MATCH', first.body.match.id]);
    expect((await fixture({ scheduledAt: new Date(at.getTime() + 3 * 3_600_000).toISOString() })).status).toBe(201);
    expect(await prisma.match.count({ where: { homeTeamId: teams[0].id, awayTeamId: teams[1].id, scheduledAt: at } })).toBe(1);
  });
  it('two identical requests at the same moment create exactly one match', async () => {
    const body = { homeTeamId: teams[2].id, awayTeamId: teams[5].id, scheduledAt: slot().toISOString() };
    const results = await Promise.all(Array.from({ length: 5 }, () => create(body)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
  });
  it('a finished fixture does not block a new one', async () => {
    const at = slot();
    const m = await fixture({ homeTeamId: teams[3].id, awayTeamId: teams[4].id, scheduledAt: at.toISOString() });
    expect((await sim(m.body.match.id, 'stop')).status).toBe(200);
    expect((await fixture({ homeTeamId: teams[3].id, awayTeamId: teams[4].id, scheduledAt: at.toISOString() })).status).toBe(201);
  });
});

describe('editing a match', () => {
  it('changes only the fields sent, leaving the rest and other matches untouched', async () => {
    const a = (await fixture({ venue: 'First Ground', preset: 'BOWLING' })).body.match;
    const b = (await fixture({ homeTeamId: teams[2].id, awayTeamId: teams[4].id, venue: 'Other Ground' })).body.match;
    const otherBefore = await prisma.match.findUniqueOrThrow({ where: { id: b.id } });
    const r = await patch(a.id, { venue: 'Renamed Ground' });
    expect(r.status).toBe(200);
    expect(r.body.match).toMatchObject({ ...a, venue: 'Renamed Ground', viewers: 0 });
    expect(await prisma.match.findUniqueOrThrow({ where: { id: b.id } })).toEqual(otherBefore);
  });
  it('reschedules, changes teams (with a new title), overs and pace before the start', async () => {
    const m = (await fixture()).body.match;
    const at = slot();
    const r = await patch(m.id, { scheduledAt: at.toISOString(), homeTeamId: teams[5].id, awayTeamId: teams[3].id, oversLimit: 10, intervalMs: 4000 });
    expect(r.status).toBe(200);
    expect(r.body.match).toMatchObject({ scheduledAt: at.toISOString(), title: `${teams[5].short} vs ${teams[3].short}`, oversLimit: 10, intervalMs: 4000, status: 'UPCOMING' });
    const fresh = await app.call('GET', `/api/matches/${m.id}`);
    expect(fresh.body.match).toMatchObject({ scheduledAt: at.toISOString(), oversLimit: 10 });
  });
  it('refuses a reschedule onto a duplicate fixture, but not onto itself', async () => {
    const at = slot();
    const first = (await fixture({ homeTeamId: teams[1].id, awayTeamId: teams[5].id, scheduledAt: at.toISOString() })).body.match;
    const second = (await fixture({ homeTeamId: teams[1].id, awayTeamId: teams[5].id, scheduledAt: new Date(at.getTime() + 10 * 3_600_000).toISOString() })).body.match;
    expect((await patch(second.id, { scheduledAt: new Date(at.getTime() + 3_600_000).toISOString() })).body.error.code).toBe('DUPLICATE_MATCH');
    expect((await patch(first.id, { scheduledAt: new Date(at.getTime() + 60_000).toISOString() })).status).toBe(200);
  });
  it.each([
    ['nothing', {}, 'Nothing to update.'], ['only a status', { status: 'LIVE' }, 'Unknown field: status. Status changes through start, pause and stop (POST /api/matches/:id/simulate).'],
    ['a status with a venue', { venue: 'Good Ground', status: 'COMPLETED' }, undefined], ['a past start', { scheduledAt: '2000-01-01T00:00:00Z' }, 'The start time is in the past. Choose a later time.'],
    ['an unknown team', { homeTeamId: 'nope' }, 'That team does not exist.'], ['one team on both sides', { awayTeamId: 'HOME' }, 'Choose two different teams.'],
    ['an empty venue', { venue: '' }, undefined], ['overs as text', { oversLimit: 'ten' }, 'Overs must be a whole number from 1 to 50.'],
  ])('refuses %s, changing nothing', async (_l, body: Record<string, unknown>, message) => {
    const m = (await fixture({ venue: 'Steady Ground' })).body.match;
    if (body.awayTeamId === 'HOME') body.awayTeamId = m.home.id;
    const before = await prisma.match.findUniqueOrThrow({ where: { id: m.id } });
    const r = await patch(m.id, body);
    expect(r.status).toBe(400);
    if (message) expect(r.body.error.message).toBe(message);
    expect(await prisma.match.findUniqueOrThrow({ where: { id: m.id } })).toEqual(before);
  });
  it('answers 404 for a match that does not exist', async () => {
    expect((await patch('no-such-match', { venue: 'Any Ground' })).status).toBe(404);
    expect((await app.call('GET', '/api/matches/no-such-match')).body.error).toEqual({ code: 'NOT_FOUND', message: 'Match not found.' });
    expect((await sim('no-such-match', 'start')).status).toBe(404);
  });
  it('once live: venue and pace may change; teams, overs and start time may not', async () => {
    const m = (await fixture()).body.match;
    expect((await sim(m.id, 'start')).status).toBe(200);
    expect((await sim(m.id, 'pause')).status).toBe(200);
    for (const body of [{ oversLimit: 6 }, { homeTeamId: teams[4].id }, { scheduledAt: slot().toISOString() }]) {
      expect((await patch(m.id, body)).body.error.code).toBe('MATCH_STARTED');
    }
    const ok = await patch(m.id, { venue: 'Moved Ground', intervalMs: 6000 });
    expect(ok.body.match).toMatchObject({ venue: 'Moved Ground', intervalMs: 6000, status: 'PAUSED', oversLimit: 5 });
    expect((await sim(m.id, 'stop')).status).toBe(200);
    expect((await patch(m.id, { venue: 'Too Late Ground' })).body.error.code).toBe('MATCH_FINISHED');
  });
});

describe('status and lifecycle', () => {
  it('moves UPCOMING → LIVE → PAUSED → LIVE → ABANDONED, persisted and listed each time', async () => {
    const m = (await fixture()).body.match;
    const status = async () => (await prisma.match.findUniqueOrThrow({ where: { id: m.id } })).status;
    const listed = async () => (await app.call('GET', '/api/matches')).body.matches.find((x: { id: string }) => x.id === m.id)?.status;
    for (const [action, expected] of [['start', 'LIVE'], ['pause', 'PAUSED'], ['resume', 'LIVE'], ['pause', 'PAUSED'], ['stop', 'ABANDONED']] as const) {
      const r = await sim(m.id, action);
      expect([r.status, r.body.simulation.status]).toEqual([200, expected]);
      expect([await status(), await listed()]).toEqual([expected, expected]);
    }
    const row = await prisma.match.findUniqueOrThrow({ where: { id: m.id } });
    expect([row.result, row.startedAt instanceof Date, row.completedAt instanceof Date]).toEqual(['Match abandoned', true, true]);
  });
  it('refuses transitions that make no sense', async () => {
    const m = (await fixture()).body.match;
    expect((await sim(m.id, 'pause')).body.error.code).toBe('NOT_LIVE');
    expect((await sim(m.id, 'restart')).body.error.code).toBe('NOT_STARTED');
    expect((await sim(m.id, 'stop')).status).toBe(200);
    expect((await sim(m.id, 'start')).body.error.code).toBe('MATCH_FINISHED');
    expect((await sim(m.id, 'stop')).body.error.code).toBe('MATCH_FINISHED');
    expect((await sim(m.id, 'fly')).status).toBe(400);
  });
  it('editing a match never starts it or bowls a ball', async () => {
    const m = (await fixture()).body.match;
    await patch(m.id, { venue: 'Quiet Ground', intervalMs: 1000, oversLimit: 1 });
    await new Promise((r) => setTimeout(r, 1500));
    const row = await prisma.match.findUniqueOrThrow({ where: { id: m.id }, include: { state: true, _count: { select: { balls: true } } } });
    expect([row.status, row.startedAt, row.state?.lastSeq, row._count.balls]).toEqual(['UPCOMING', null, 0, 0]);
  });
  it('a scheduled time arriving does not start a match without the scheduler', async () => {
    // The scheduler (off in tests) starts due fixtures; nothing else does.
    const m = (await fixture()).body.match;
    await prisma.match.update({ where: { id: m.id }, data: { scheduledAt: new Date(Date.now() - 60_000) } });
    await new Promise((r) => setTimeout(r, 500));
    expect((await prisma.match.findUniqueOrThrow({ where: { id: m.id } })).status).toBe('UPCOMING');
  });
});

describe('listing and details', () => {
  it('GET /api/matches: valid JSON, live first, then upcoming by start time, then results; no secrets', async () => {
    const r = await app.call('GET', '/api/matches');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/application\/json/);
    const order = { LIVE: 0, PAUSED: 0, UPCOMING: 1, COMPLETED: 2, ABANDONED: 2 } as Record<string, number>;
    const ranks = r.body.matches.map((m: { status: string }) => order[m.status]);
    expect(ranks).toEqual([...ranks].sort());
    const upcoming = r.body.matches.filter((m: { status: string }) => m.status === 'UPCOMING').map((m: { scheduledAt: string }) => m.scheduledAt);
    expect(upcoming).toEqual([...upcoming].sort());
    const text = JSON.stringify(r.body);
    expect(text).not.toMatch(/"seed"|passwordHash|battingSkill|bowlingSkill|runnerId|tokenVersion|@/);
    for (const m of r.body.matches) expect(Object.keys(m.home).sort()).toEqual(['city', 'id', 'name', 'primary', 'secondary', 'short']);
  });
  it('shows a live and a completed match with their statuses', async () => {
    const live = (await fixture()).body.match;
    await sim(live.id, 'start'); await sim(live.id, 'pause'); await sim(live.id, 'resume');
    const done = (await fixture({ homeTeamId: teams[3].id, awayTeamId: teams[0].id })).body.match;
    await prisma.match.update({ where: { id: done.id }, data: { status: 'COMPLETED', completedAt: new Date(), result: 'Audit won by 5 runs', winnerTeamId: teams[3].id } });
    const list = (await app.call('GET', '/api/matches')).body.matches;
    expect(list.find((m: { id: string }) => m.id === live.id)?.status).toBe('LIVE');
    expect(list.find((m: { id: string }) => m.id === done.id)).toMatchObject({ status: 'COMPLETED', result: 'Audit won by 5 runs', winnerTeamId: teams[3].id });
    await sim(live.id, 'stop');
  });
  it('details are for the match asked for, with both squads and no simulation ratings', async () => {
    const a = (await fixture({ venue: 'Detail Ground A' })).body.match;
    const b = (await fixture({ homeTeamId: teams[4].id, awayTeamId: teams[2].id, venue: 'Detail Ground B' })).body.match;
    const r = await app.call('GET', `/api/matches/${b.id}`);
    expect(r.body.match).toMatchObject({ id: b.id, venue: 'Detail Ground B', home: { id: teams[4].id }, away: { id: teams[2].id } });
    expect(Object.keys(r.body.match.squads).sort()).toEqual([teams[2].id, teams[4].id].sort());
    expect(Object.values(r.body.match.squads).every((s) => (s as unknown[]).length === 11)).toBe(true);
    expect(JSON.stringify(r.body)).not.toMatch(/battingSkill|bowlingSkill|"seed"|Detail Ground A/);
    expect((await app.call('GET', `/api/matches/${a.id}`)).body.match.venue).toBe('Detail Ground A');
  });
  it('match data survives a server restart', async () => {
    const m = (await fixture({ venue: 'Restart Ground' })).body.match;
    await app.close();
    app = await boot();
    const r = await app.call('GET', `/api/matches/${m.id}`);
    expect(r.body.match).toMatchObject({ id: m.id, venue: 'Restart Ground', scheduledAt: m.scheduledAt, status: 'UPCOMING' });
  });
});

describe('who may do what', () => {
  let id: string;
  beforeAll(async () => { id = (await fixture()).body.match.id; });
  const expired = () => jwt.sign({ v: 0, role: 'ADMIN', exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET!, { algorithm: 'HS256', issuer: 'krikbuzz-live', subject: 'x' });
  const ACTIONS: [string, (t?: string) => Promise<{ status: number }>][] = [
    // app.call directly: the helpers above default to the admin token when none is given.
    ['create', (token) => app.call('POST', '/api/matches', { token, body: { homeTeamId: teams[0].id, awayTeamId: teams[1].id, scheduledAt: slot().toISOString(), venue: 'Hacked Ground' } })],
    ['edit', (token) => app.call('PATCH', `/api/matches/${id}`, { token, body: { venue: 'Hacked Ground' } })],
    ['change status', (token) => app.call('POST', `/api/matches/${id}/simulate`, { token, body: { action: 'start' } })],
  ];
  it('anyone, signed in or not, may list and open matches', async () => {
    for (const token of [undefined, fan.token, admin]) {
      expect((await app.call('GET', '/api/matches', { token })).status).toBe(200);
      expect((await app.call('GET', `/api/matches/${id}`, { token })).status).toBe(200);
    }
  });
  it.each(ACTIONS)('%s: no token, a bad token and an expired token get 401; a fan gets 403; nothing changes', async (_l, act) => {
    const before = await prisma.match.findUniqueOrThrow({ where: { id } });
    const count = await prisma.match.count({ where: { venue: 'Hacked Ground' } });
    for (const t of [undefined, 'not.a.jwt', expired()]) expect((await act(t)).status).toBe(401);
    expect((await act(fan.token)).status).toBe(403);
    expect(await prisma.match.findUniqueOrThrow({ where: { id } })).toEqual(before);
    expect(await prisma.match.count({ where: { venue: 'Hacked Ground' } })).toBe(count);
  });
  it('a fan token signed with the real secret but claiming ADMIN is still refused', async () => {
    const lying = jwt.sign({ v: 0, role: 'ADMIN' }, process.env.JWT_SECRET!, { algorithm: 'HS256', issuer: 'krikbuzz-live', subject: fan.id, expiresIn: '1h' });
    expect((await create({ homeTeamId: teams[0].id, awayTeamId: teams[1].id, scheduledAt: slot().toISOString() }, lying)).status).toBe(403);
  });
  it('there is no delete endpoint: DELETE answers 404 for everyone', async () => {
    expect((await app.call('DELETE', `/api/matches/${id}`, { token: admin })).status).toBe(404);
    expect(await prisma.match.count({ where: { id } })).toBe(1);
  });
});
