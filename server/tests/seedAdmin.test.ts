import { describe, expect, it } from 'vitest';
import { seedAdmin } from '../src/prisma/seed';
import { prisma } from '../src/utils/prisma';

describe('admin seeding (runs on every container start)', () => {
  const email = `seed-admin-${Date.now()}@example.com`;
  const version = async () => (await prisma.user.findUniqueOrThrow({ where: { email } })).tokenVersion;
  it('creates the admin, leaves sessions alone when nothing changed, and rotates them on a new password', async () => {
    await seedAdmin(email, 'first-password-1');
    const created = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(created.role).toBe('ADMIN');
    await seedAdmin(email, 'first-password-1');
    await seedAdmin(email, 'first-password-1');
    expect(await version()).toBe(created.tokenVersion); // Restarts sign nobody out.
    await seedAdmin(email, 'second-password-2');
    expect(await version()).toBe(created.tokenVersion + 1); // A changed password does.
    await prisma.user.update({ where: { email }, data: { role: 'FAN' } });
    await seedAdmin(email, 'second-password-2');
    expect((await prisma.user.findUniqueOrThrow({ where: { email } })).role).toBe('ADMIN');
    expect(await version()).toBe(created.tokenVersion + 1);
  });
  it('refuses a short password', async () => {
    await expect(seedAdmin(email, 'short')).rejects.toThrow(/at least 8/);
  });
});
