import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MatchEvent, PhaseEvent } from '@krikbuzz/shared';
import { env } from '../src/config/env';
import { ensureToss } from '../src/services/match/matchService';
import { audience, notifyBall } from '../src/services/notification/notificationService';
import { eventBus, hub } from '../src/services/realtime';
import { pauseMatch, startMatch } from '../src/services/simulator/simulatorService';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch, outcome, play, runs, until } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
beforeAll(async () => { app = await boot(); });
afterAll(() => app.close());

describe('broadcast phases', () => {
  it('line-ups, toss, walk-out, then cricket in the order the toss decided; then a break and a result', async () => {
    Object.assign(env, { CEREMONY: true, CEREMONY_SPEED: 0.012 });
    try {
      const id = await newMatch({ overs: 1, intervalMs: 20 });
      const seen: MatchEvent[] = [];
      const off = eventBus.on((e) => { if (e.matchId === id) seen.push(e); });
      const pre = await app.call('GET', `/api/matches/${id}`);
      expect(pre.body.match.tossText).toBeNull(); // Nobody knows the toss before it happens.
      await startMatch(id);
      await until(async () => (await prisma.match.findUniqueOrThrow({ where: { id } })).status === 'COMPLETED', 15_000);
      await until(() => seen.some((e) => e.type === 'phase' && e.phase === 'RESULT'));
      off();
      const order = seen.flatMap((e) => (e.type === 'phase' ? [e.phase] : e.type === 'ball' && (e.seq === 1 || e.state.inningsComplete) ? [`ball:${e.innings}`] : []));
      // One-over innings: the first and last balls of innings 1 may be the same event kind.
      const phases = order.filter((x) => !x.startsWith('ball'));
      expect(phases).toEqual(['LINEUPS_HOME', 'LINEUPS_AWAY', 'TOSS', 'TOSS_RESULT', 'WALKOUT', 'PLAY', 'INNINGS_BREAK', 'PLAY', 'RESULT']);
      expect(order.indexOf('ball:1')).toBe(order.indexOf('PLAY') + 1);
      expect(order.lastIndexOf('ball:1')).toBeLessThan(order.indexOf('INNINGS_BREAK'));
      expect(order.indexOf('ball:2')).toBeGreaterThan(order.lastIndexOf('PLAY'));
      const toss = seen.find((e): e is PhaseEvent => e.type === 'phase' && e.phase === 'TOSS_RESULT')!.data;
      const firstBall = seen.find((e) => e.type === 'ball')!;
      expect(firstBall.type === 'ball' && firstBall.state.battingTeamId).toBe(toss.battingTeamId);
      expect(toss.lines![0]).toMatch(/calls (heads|tails)\.\.\. and it's (heads|tails)! .+ win the toss and will (bat|bowl) first\./);
      const lineup = seen.find((e): e is PhaseEvent => e.type === 'phase' && e.phase === 'LINEUPS_HOME')!.data.lineup!;
      expect(lineup).toHaveLength(11);
      expect(lineup.filter((p) => p.isCaptain)).toHaveLength(1);
      const detail = (await app.call('GET', `/api/matches/${id}`)).body.match;
      expect(detail.phase.phase).toBe('RESULT');
      expect(detail.playerOfMatch?.name).toBeTruthy();
      expect(detail.phase.data.lines[1]).toContain(detail.playerOfMatch.name);
    } finally { Object.assign(env, { CEREMONY: false, CEREMONY_SPEED: 1 }); }
  });
  it('a paused pre-match resumes where it stopped instead of starting over', async () => {
    Object.assign(env, { CEREMONY: true, CEREMONY_SPEED: 0.03 });
    try {
      const id = await newMatch({ overs: 1, intervalMs: 20 });
      await startMatch(id);
      await until(async () => (await prisma.matchState.findUniqueOrThrow({ where: { matchId: id } })).phase === 'TOSS', 8000);
      await pauseMatch(id);
      const phases: string[] = [];
      const off = eventBus.on((e) => { if (e.matchId === id && e.type === 'phase') phases.push(e.phase); });
      await startMatch(id);
      await until(() => phases.includes('PLAY'), 8000);
      off();
      expect(phases[0]).toBe('TOSS_RESULT');
      await pauseMatch(id);
    } finally { Object.assign(env, { CEREMONY: false, CEREMONY_SPEED: 1 }); }
  });
  it('the toss is fixed once and cannot change', async () => {
    const id = await newMatch();
    const a = await ensureToss(id);
    const b = await ensureToss(id);
    expect([b.tossWinnerId, b.tossDecision, b.tossCall]).toEqual([a.tossWinnerId, a.tossDecision, a.tossCall]);
  });
});

describe('smart notifications', () => {
  it('reach only fans who follow the match or one of its teams, by kind and preference', async () => {
    const id = await newMatch();
    const m = await prisma.match.findUniqueOrThrow({ where: { id } });
    const [matchFan, teamFan, quiet, other] = await Promise.all([app.fan(), app.fan(), app.fan(), app.fan()]);
    const follow = (f: { token: string }, kind: string, targetId: string) => app.call('PUT', '/api/follows', { token: f.token, body: { kind, targetId, on: true } });
    await follow(matchFan, 'MATCH', id); await follow(teamFan, 'TEAM', m.homeTeamId); await follow(quiet, 'MATCH', id);
    expect((await app.call('PATCH', '/api/notifications/prefs', { token: quiet.token, body: { WICKET: false } })).body.prefs).toMatchObject({ WICKET: false, RESULT: true });
    const ids = async (kind: Parameters<typeof audience>[1]) => (await audience(id, kind)).sort();
    expect(await ids('WICKET')).toEqual([matchFan.id].sort());
    expect(await ids('RESULT')).toEqual([matchFan.id, teamFan.id, quiet.id].sort());
    expect(await ids('START')).not.toContain(other.id);
  });
  it('alerts only on moments that matter, and the feed shows only what the fan follows', async () => {
    const id = await newMatch({ live: true });
    const fan = await app.fan();
    const stranger = await app.fan();
    await app.call('PUT', '/api/follows', { token: fan.token, body: { kind: 'MATCH', targetId: id, on: true } });
    const { events, live } = await play(id, [runs(4), runs(0), runs(1), runs(6)]);
    const out = await play(id, [outcome({ wicketType: 'BOWLED', dismissedId: live.state.strikerId })]);
    for (const b of [...events, ...out.events]) await notifyBall(b);
    const kinds = (await prisma.notification.findMany({ where: { matchId: id }, orderBy: { createdAt: 'asc' } })).map((n) => n.kind);
    expect(kinds).toEqual(['START', 'WICKET']); // Fours, sixes and singles are not alerts.
    const feed = (await app.call('GET', '/api/notifications', { token: fan.token })).body;
    expect(feed.notifications.map((n: { kind: string }) => n.kind)).toEqual(['WICKET', 'START']);
    expect(feed.unread).toBe(2);
    expect((await app.call('GET', '/api/notifications', { token: stranger.token })).body.notifications).toEqual([]);
  });
  it('knows who is watching, so they are not buzzed about the match in front of them', async () => {
    const id = await newMatch();
    const fan = await app.fan();
    const sub = hub.subscribe(id, 0, () => {}, fan.id);
    expect(hub.watchers(id).has(fan.id)).toBe(true);
    sub.close();
    expect(hub.watchers(id).has(fan.id)).toBe(false);
  });
  it('rejects unknown targets and bad preferences', async () => {
    const fan = await app.fan();
    expect((await app.call('PUT', '/api/follows', { token: fan.token, body: { kind: 'TEAM', targetId: 'nope', on: true } })).status).toBe(404);
    expect((await app.call('PATCH', '/api/notifications/prefs', { token: fan.token, body: { SIX_SPAM: true } })).status).toBe(400);
    expect((await app.call('GET', '/api/follows')).status).toBe(401);
  });
});
