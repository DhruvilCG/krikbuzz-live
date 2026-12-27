import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_ACCOUNTS } from '@krikbuzz/shared';
import { env } from '../src/config/env';
import { seedDemoAccounts } from '../src/prisma/seed';
import { hashPassword } from '../src/services/auth/authService';
import { prisma } from '../src/utils/prisma';
import { boot } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
const demoMode = (on: boolean) => { (env as { DEMO_MODE: boolean }).DEMO_MODE = on; };
beforeAll(async () => { app = await boot(); demoMode(true); await seedDemoAccounts(); });
afterEach(() => demoMode(true));
afterAll(async () => { demoMode(false); await app.close(); });
const login = (email: string, password: string) => app.call('POST', '/api/auth/login', { body: { email, password } });

describe('demo accounts (demo mode)', () => {
  it('both sign in with the published details, as a fan and as an admin', async () => {
    for (const a of DEMO_ACCOUNTS) {
      const r = await login(a.email, a.password);
      expect([r.status, r.body.user.role, r.body.user.name]).toEqual([200, a.role, a.name]);
    }
    const admin = (await login(DEMO_ACCOUNTS[1].email, DEMO_ACCOUNTS[1].password)).body.token;
    const fan = (await login(DEMO_ACCOUNTS[0].email, DEMO_ACCOUNTS[0].password)).body.token;
    expect((await app.call('GET', '/api/admin/ai', { token: admin })).status).toBe(200);
    expect((await app.call('GET', '/api/admin/ai', { token: fan })).status).toBe(403);
  });
  it('their password, name and sessions cannot be changed through the app', async () => {
    const a = DEMO_ACCOUNTS[0];
    const token = (await login(a.email, a.password)).body.token;
    for (const body of [{ currentPassword: a.password, newPassword: 'Hijacked123' }, { name: 'Renamed' }]) {
      const r = await app.call('PATCH', '/api/auth/me', { token, body });
      expect([r.status, r.body.error.code]).toEqual([403, 'DEMO_ACCOUNT']);
    }
    expect((await app.call('POST', '/api/auth/sign-out-everywhere', { token, body: {} })).status).toBe(403);
    expect((await login(a.email, a.password)).status).toBe(200);
    expect((await app.call('GET', '/api/auth/me', { token })).status).toBe(200); // still signed in
  });
  it('each start restores them as published (role, name, password), and leaves sessions alone when nothing changed', async () => {
    const [fan, admin] = DEMO_ACCOUNTS;
    const version = async (email: string) => (await prisma.user.findUniqueOrThrow({ where: { email } })).tokenVersion;
    const before = await version(admin.email);
    await seedDemoAccounts();
    expect(await version(admin.email)).toBe(before);
    await prisma.user.update({ where: { email: admin.email }, data: { role: 'FAN', name: 'Changed', passwordHash: await hashPassword('Other1234') } });
    await prisma.user.update({ where: { email: fan.email }, data: { role: 'ADMIN' } });
    await seedDemoAccounts();
    expect((await login(admin.email, admin.password)).body.user).toMatchObject({ role: 'ADMIN', name: 'Demo Admin' });
    expect((await login(fan.email, fan.password)).body.user.role).toBe('FAN');
  });
  it('with demo mode off, they are ordinary accounts: the protection does not apply', async () => {
    demoMode(false);
    const token = (await login(DEMO_ACCOUNTS[0].email, DEMO_ACCOUNTS[0].password)).body.token;
    expect((await app.call('PATCH', '/api/auth/me', { token, body: { name: 'Demo Fan' } })).status).toBe(200);
  });
  it('the public config says whether demo mode is on, so the sign-in page knows whether to list them', async () => {
    expect((await app.call('GET', '/api/config')).body.demo).toBe(true);
    demoMode(false);
    expect((await app.call('GET', '/api/config')).body.demo).toBe(false);
  });
});
