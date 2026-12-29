/**
 * Idempotent seed: teams, players, the admin account from ADMIN_EMAIL / ADMIN_PASSWORD, two
 * finished matches (played ball by ball through the real engine) and upcoming fixtures.
 */
import bcrypt from 'bcrypt';
import { templateCommentary } from '../services/ai/commentaryTemplates';
import { summariseInnings } from '../services/ai/summaryService';
import { hashPassword } from '../services/auth/authService';
import { ballsSince } from '../services/match/ballRepository';
import { createMatch, ensureToss } from '../services/match/matchService';
import { finishMatch } from '../services/simulator/ceremonyService';
import { ensureDemoFixtures } from '../services/simulator/demoFixtures';
import { loadLiveMatch, playDelivery } from '../services/simulator/deliveryService';
import { prisma } from '../utils/prisma';
import { redis } from '../utils/redis';
import { eventBus } from '../services/realtime/eventBus';
import { DEMO_ACCOUNTS } from '@krikbuzz/shared';
import { env } from '../config/env';
import { CAPTAINS, ROLES, TEAMS } from './seedData';

export async function seedTeams() {
  for (const t of TEAMS) {
    const { players, ...fields } = t;
    const team = await prisma.team.upsert({ where: { short: t.short }, update: fields, create: fields });
    await prisma.player.createMany({
      data: players.map(([name, role, hand, bowlingStyle, battingSkill, bowlingSkill], i) => ({
        teamId: team.id, name, role: ROLES[role], hand: hand === 'L' ? 'LEFT' : 'RIGHT', bowlingStyle, battingSkill, bowlingSkill, battingOrder: i + 1,
      })),
      skipDuplicates: true,
    });
    await prisma.player.updateMany({ where: { teamId: team.id }, data: { isCaptain: false } });
    await prisma.player.updateMany({ where: { teamId: team.id, battingOrder: CAPTAINS[t.short] + 1 }, data: { isCaptain: true } });
  }
}

export async function seedAdmin(email: string | undefined, password: string | undefined) {
  if (!email || !password) return void console.log('ADMIN_EMAIL / ADMIN_PASSWORD not set: no admin account created.');
  if (password.length < 8) throw new Error('ADMIN_PASSWORD must be at least 8 characters.');
  const e = email.trim().toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email: e } });
  if (!existing) {
    await prisma.user.create({ data: { email: e, name: 'Match Admin', role: 'ADMIN', passwordHash: await hashPassword(password) } });
  } else if (!(await bcrypt.compare(password, existing.passwordHash))) {
    // A new password: store it and sign out every session that used the old one.
    await prisma.user.update({ where: { id: existing.id }, data: { role: 'ADMIN', passwordHash: await hashPassword(password), tokenVersion: { increment: 1 } } });
  } else if (existing.role !== 'ADMIN') {
    await prisma.user.update({ where: { id: existing.id }, data: { role: 'ADMIN' } });
  }
  // Unchanged credentials leave the account, and everyone signed in to it, alone. The seed
  // runs on every container start, so this is what keeps a redeploy from signing admins out.
  console.log(`Admin account ready: ${e}`);
}

/**
 * The shared demo logins (demo mode only). Each start puts them back as published: right role,
 * name and password, so testers are never locked out. Sessions are left alone when nothing changed.
 */
export async function seedDemoAccounts() {
  for (const a of DEMO_ACCOUNTS) {
    const existing = await prisma.user.findUnique({ where: { email: a.email } });
    if (!existing) {
      await prisma.user.create({ data: { email: a.email, name: a.name, role: a.role, passwordHash: await hashPassword(a.password) } });
    } else {
      const samePassword = await bcrypt.compare(a.password, existing.passwordHash);
      if (!samePassword || existing.role !== a.role || existing.name !== a.name) {
        await prisma.user.update({ where: { id: existing.id }, data: { role: a.role, name: a.name, ...(samePassword ? {} : { passwordHash: await hashPassword(a.password), tokenVersion: { increment: 1 } }) } });
      }
    }
    console.log(`Demo account ready: ${a.email} (${a.role})`);
  }
}

/** Plays a full match at database speed. */
export async function playToCompletion(matchId: string, startedAt: Date) {
  await ensureToss(matchId);
  await prisma.match.update({ where: { id: matchId }, data: { status: 'LIVE', startedAt } });
  await prisma.matchState.update({ where: { matchId }, data: { phase: 'PLAY' } });
  let live = await loadLiveMatch(matchId);
  while (!live.state.matchComplete) {
    const r = await playDelivery(live, null);
    if ('stopped' in r) throw new Error(`Seed match stopped: ${r.stopped}`);
    live = r.match;
  }
  const rows = await prisma.ball.findMany({ where: { matchId }, select: { id: true, seq: true } });
  const ids = new Map(rows.map((r) => [r.seq, r.id]));
  await prisma.commentary.createMany({ data: (await ballsSince(matchId)).map((b) => ({ matchId, ballId: ids.get(b.seq)!, seq: b.seq, text: templateCommentary(b), source: 'template' })) });
  await prisma.match.update({ where: { id: matchId }, data: { completedAt: new Date(startedAt.getTime() + 80 * 60_000) } });
  await summariseInnings(matchId, 1);
  await summariseInnings(matchId, 2);
  await finishMatch(matchId, false);
}

async function main() {
  await seedTeams();
  await seedAdmin(process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
  if (env.DEMO_MODE) await seedDemoAccounts();
  if ((await prisma.match.count()) === 0) {
    const team = async (short: string) => (await prisma.team.findUniqueOrThrow({ where: { short } })).id;
    const results: [string, string, number, number][] = [['CHE', 'KOL', 20, 26], ['HYD', 'MUM', 7, 3]];
    await Promise.all(results.map(async ([h, a, seed, hoursAgo]) => {
      const at = new Date(Date.now() - hoursAgo * 3_600_000);
      const m = await createMatch({ homeTeamId: await team(h), awayTeamId: await team(a), oversLimit: 20, intervalMs: 3000, preset: 'BALANCED', isDemo: true, scheduledAt: at, seed });
      await playToCompletion(m.id, at);
      console.log(`Played ${h} vs ${a}`);
    }));
    await ensureDemoFixtures();
  }
  console.log('Seed complete.');
}

// Runs only when started as a script (tsx src/prisma/seed.ts, node dist/seed.js): importing this module has no side effects.
const startedDirectly = /[\\/]seed\.(ts|js)$/.test(process.argv[1] ?? '');
if (process.env.VITEST === undefined && startedDirectly) {
  let code = 0;
  try { await main(); } catch (err) { console.error(err); code = 1; } finally {
    // Every connection opened while seeding is closed, or Node would keep running and the
    // server started after the seed (as in the Docker image) would never start.
    await Promise.allSettled([prisma.$disconnect(), eventBus.close()]);
    redis?.disconnect();
  }
  process.exit(code);
}
