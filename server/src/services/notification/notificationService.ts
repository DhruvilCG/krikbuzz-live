/**
 * Alerts modelled on the cricket apps fans already use:
 * - Nothing is sent unless the fan asked: they follow a match (bell) or a favourite team.
 * - A followed match sends every kind the fan has switched on. A favourite team only sends
 *   the big moments: toss, start, innings break, a close finish and the result.
 * - Nobody is alerted about a match they are watching right now.
 * - One notification per match sits in the tray and is replaced as the match moves on, and
 *   wickets and milestones are held to one push a minute per match.
 */
import * as webpush from 'web-push';
import type { AppNotification, BallEvent, NotificationKind, NotifyPrefs } from '@krikbuzz/shared';
import { env } from '../../config/env';
import { badRequest, notFound } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { Prisma, prisma } from '../../utils/prisma';
import { hit } from '../rateLimiter';
import { eventBus } from '../realtime/eventBus';
import { hub } from '../realtime';

export const KINDS: NotificationKind[] = ['TOSS', 'START', 'WICKET', 'MILESTONE', 'INNINGS', 'CLOSE', 'RESULT'];
export const DEFAULT_PREFS: NotifyPrefs = { TOSS: true, START: true, WICKET: true, MILESTONE: true, INNINGS: true, CLOSE: true, RESULT: true };
/** What following a team (rather than the match itself) brings. */
const TEAM_KINDS = new Set<NotificationKind>(['TOSS', 'START', 'INNINGS', 'CLOSE', 'RESULT']);
/** Frequent kinds share a per-match budget, so a collapse is one buzz, not five. */
const THROTTLED = new Set<NotificationKind>(['WICKET', 'MILESTONE']);
const THROTTLE_MS = 60_000;

export const prefsOf = (raw: Prisma.JsonValue | null): NotifyPrefs => ({ ...DEFAULT_PREFS, ...((raw as Partial<NotifyPrefs> | null) ?? {}) });

let publicKey: string | null = null;

/** Uses configured VAPID keys, or generates a pair once and keeps it in the database. */
export async function initPush() {
  let pair = env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY } : null;
  if (!pair) {
    await prisma.appSetting.createMany({ data: [{ key: 'vapid', value: JSON.stringify(webpush.generateVAPIDKeys()) }], skipDuplicates: true });
    pair = JSON.parse((await prisma.appSetting.findUniqueOrThrow({ where: { key: 'vapid' } })).value);
  }
  webpush.setVapidDetails(env.VAPID_SUBJECT, pair!.publicKey, pair!.privateKey);
  publicKey = pair!.publicKey;
}
export const vapidPublicKey = () => publicKey;

/** The server posts to these URLs, so only the browsers' own push services are accepted. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^(.+\.)?push\.services\.mozilla\.com$/, /^(.+\.)?notify\.windows\.com$/, /^(.+\.)?push\.apple\.com$/];

export async function subscribePush(userId: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }) {
  const url = URL.canParse(sub.endpoint) ? new URL(sub.endpoint) : null;
  if (!url || url.protocol !== 'https:' || url.port || !PUSH_HOSTS.some((h) => h.test(url.hostname))) throw badRequest('Unsupported push service.', 'INVALID_PUSH_ENDPOINT');
  const data = { userId, p256dh: sub.keys.p256dh, auth: sub.keys.auth };
  await prisma.pushSubscription.upsert({ where: { endpoint: sub.endpoint }, update: data, create: { endpoint: sub.endpoint, ...data } });
}
export const unsubscribePush = (userId: string, endpoint: string) => prisma.pushSubscription.deleteMany({ where: { userId, endpoint } });

// ---------- Following ----------

export type FollowKind = 'MATCH' | 'TEAM';
export async function listFollows(userId: string) {
  const rows = await prisma.follow.findMany({ where: { userId }, select: { kind: true, targetId: true } });
  return { matches: rows.filter((r) => r.kind === 'MATCH').map((r) => r.targetId), teams: rows.filter((r) => r.kind === 'TEAM').map((r) => r.targetId) };
}
export async function setFollow(userId: string, kind: FollowKind, targetId: string, on: boolean) {
  const exists = kind === 'MATCH' ? await prisma.match.count({ where: { id: targetId } }) : await prisma.team.count({ where: { id: targetId } });
  if (!exists) throw notFound(kind === 'MATCH' ? 'Match' : 'Team');
  if (on) await prisma.follow.upsert({ where: { userId_kind_targetId: { userId, kind, targetId } }, update: {}, create: { userId, kind, targetId } });
  else await prisma.follow.deleteMany({ where: { userId, kind, targetId } });
  return listFollows(userId);
}

/** Fans who should hear about this kind of event in this match. */
export async function audience(matchId: string, kind: NotificationKind): Promise<string[]> {
  const m = await prisma.match.findUniqueOrThrow({ where: { id: matchId }, select: { homeTeamId: true, awayTeamId: true } });
  const follows = await prisma.follow.findMany({
    where: { OR: [{ kind: 'MATCH', targetId: matchId }, ...(TEAM_KINDS.has(kind) ? [{ kind: 'TEAM', targetId: { in: [m.homeTeamId, m.awayTeamId] } }] : [])] },
    select: { userId: true, user: { select: { notifyPrefs: true } } },
  });
  return [...new Set(follows.filter((f) => prefsOf(f.user.notifyPrefs)[kind]).map((f) => f.userId))];
}

// ---------- Sending ----------

async function notify(matchId: string, kind: NotificationKind, title: string, body: string) {
  const row = await prisma.notification.create({ data: { matchId, kind, title, body } });
  const notification: AppNotification = { id: row.id, matchId, kind, title, body, createdAt: row.createdAt.toISOString() };
  eventBus.publish({ type: 'notification', matchId, notification });

  const watching = hub.watchers(matchId);
  const recipients = [];
  for (const userId of await audience(matchId, kind)) {
    if (watching.has(userId)) continue;
    if (THROTTLED.has(kind) && !(await hit(`push:${userId}:${matchId}`, 1, THROTTLE_MS)).allowed) continue;
    recipients.push(userId);
  }
  if (!recipients.length) return;
  const subs = await prisma.pushSubscription.findMany({ where: { userId: { in: recipients } } });
  // Same tag: the new alert replaces this match's previous one in the tray.
  const payload = JSON.stringify({ title, body, url: `/matches/${matchId}`, tag: `match:${matchId}`, renotify: kind !== 'MILESTONE' });
  await Promise.all(subs.map((s) =>
    webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: kind === 'RESULT' ? 3600 : 120, timeout: 5000 }).catch(async (err) => {
      if (err.statusCode === 404 || err.statusCode === 410) await prisma.pushSubscription.deleteMany({ where: { id: s.id } });
      else logger.warn({ status: err.statusCode, err: err.message }, 'web push failed');
    })));
}

const short = (name: string) => name.split(' ').slice(-1)[0];
async function titleOf(matchId: string) { return (await prisma.match.findUniqueOrThrow({ where: { id: matchId }, select: { title: true } })).title; }
const scoreLine = (b: BallEvent) => `${b.state.runs}/${b.state.wickets} (${b.state.overs} ov)`;

export async function notifyToss(matchId: string, text: string) {
  await notify(matchId, 'TOSS', `Toss: ${await titleOf(matchId)}`, text);
}

/** Picks out what is worth an alert in a delivery. Most balls are not. */
export async function notifyBall(b: BallEvent) {
  const title = await titleOf(b.matchId);
  const s = b.state;
  if (b.seq === 1) await notify(b.matchId, 'START', `${title} is under way`, `${b.bowler.name} to ${b.striker.name}. Follow it live.`);
  if (b.isWicket && b.dismissed) {
    const line = [s.striker, s.nonStriker].find((p) => p?.id === b.dismissed!.id);
    await notify(b.matchId, 'WICKET', `Wicket! ${b.dismissed.name}`, `${title}: ${scoreLine(b)}${line ? `. Out for ${line.runs}` : ''}`);
  }
  const batter = [s.striker, s.nonStriker].find((p) => p?.id === b.striker.id);
  for (const mark of [100, 50]) {
    if (batter && batter.runs >= mark && batter.runs - b.batterRuns < mark) { await notify(b.matchId, 'MILESTONE', `${mark === 100 ? 'Hundred' : 'Fifty'} for ${short(b.striker.name)}!`, `${b.striker.name} ${batter.runs} off ${batter.balls}. ${title}: ${scoreLine(b)}`); break; }
  }
  if (b.isWicket && b.wicketType !== 'RUN_OUT' && s.bowler && (s.bowler.wickets === 3 || s.bowler.wickets === 5)) {
    await notify(b.matchId, 'MILESTONE', `${s.bowler.wickets} wickets for ${short(b.bowler.name)}`, `${b.bowler.name}: ${s.bowler.wickets}/${s.bowler.runs}. ${title}: ${scoreLine(b)}`);
  }
  if (s.inningsComplete && s.innings === 1) await notify(b.matchId, 'INNINGS', `Innings break: ${title}`, `${scoreLine(b)}. Target ${s.runs + 1}.`);
  // Once per match: the chase is on in the last two overs and either side can win.
  if (s.required && !s.inningsComplete && s.required.balls <= 12 && s.required.runs <= s.required.balls * 2 && s.wickets < 9) {
    const already = await prisma.notification.count({ where: { matchId: b.matchId, kind: 'CLOSE' } });
    if (!already) await notify(b.matchId, 'CLOSE', `Close finish: ${title}`, `${s.required.runs} needed from ${s.required.balls} balls. Come and watch!`);
  }
  if (s.matchComplete) await notify(b.matchId, 'RESULT', s.result!, `${title}: ${scoreLine(b)}`);
}

// ---------- Feed ----------

/** The fan's own alerts: their followed matches and teams, kinds they have switched on. */
export async function listNotifications(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { notificationsReadAt: true, notifyPrefs: true } });
  const prefs = prefsOf(user.notifyPrefs);
  const { matches, teams } = await listFollows(userId);
  const on = KINDS.filter((k) => prefs[k]);
  const where: Prisma.NotificationWhereInput = {
    kind: { in: on },
    OR: [
      { matchId: { in: matches } },
      { kind: { in: on.filter((k) => TEAM_KINDS.has(k)) }, match: { OR: [{ homeTeamId: { in: teams } }, { awayTeamId: { in: teams } }] } },
    ],
  };
  const [rows, unread] = await Promise.all([
    matches.length || teams.length ? prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, take: 30 }) : [],
    matches.length || teams.length ? prisma.notification.count({ where: { ...where, createdAt: { gt: user.notificationsReadAt } } }) : 0,
  ]);
  return { notifications: rows.map((r) => ({ id: r.id, matchId: r.matchId, kind: r.kind, title: r.title, body: r.body, createdAt: r.createdAt.toISOString() })), unread, follows: { matches, teams }, prefs };
}
export const markNotificationsRead = (userId: string) => prisma.user.update({ where: { id: userId }, data: { notificationsReadAt: new Date() } });
export const savePrefs = (userId: string, prefs: Partial<NotifyPrefs>) =>
  prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { notifyPrefs: true } })
    .then((u) => prisma.user.update({ where: { id: userId }, data: { notifyPrefs: { ...prefsOf(u.notifyPrefs), ...prefs } }, select: { notifyPrefs: true } }))
    .then((u) => prefsOf(u.notifyPrefs));

/** Finished matches stop being followed a day later. */
export async function pruneFollows() {
  const old = await prisma.match.findMany({ where: { status: { in: ['COMPLETED', 'ABANDONED'] }, completedAt: { lt: new Date(Date.now() - 86_400_000) } }, select: { id: true } });
  if (old.length) await prisma.follow.deleteMany({ where: { kind: 'MATCH', targetId: { in: old.map((m) => m.id) } } });
}
