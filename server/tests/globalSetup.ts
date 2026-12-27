import { execSync } from 'node:child_process';
import { Redis } from 'ioredis';

/** Applies the real migrations to the test database and loads teams once. */
export default async function setup() {
  const url = process.env.TEST_DATABASE_URL ?? 'postgresql://krikbuzz@127.0.0.1:5544/krikbuzz_test';
  if (!/test/.test(new URL(url).pathname)) throw new Error('Refusing to run tests against a database whose name does not contain "test".');
  Object.assign(process.env, { DATABASE_URL: url, VITEST: 'true', NODE_ENV: 'test', JWT_SECRET: 'x'.repeat(40) });
  execSync('npx prisma migrate deploy', { stdio: 'pipe', env: { ...process.env, DATABASE_URL: url } });
  const { seedTeams } = await import('../src/prisma/seed');
  const { prisma } = await import('../src/utils/prisma');
  // Previous runs leave only throwaway matches and users in this database.
  await prisma.match.deleteMany();
  await prisma.user.deleteMany();
  await seedTeams();
  await prisma.$disconnect();
  return removeRedisNamespace;
}

/** Deletes only this run's keys (its own prefix), never anything else in that Redis. */
async function removeRedisNamespace() {
  const prefix = process.env.KRIKBUZZ_TEST_REDIS_PREFIX;
  if (!process.env.TEST_REDIS_URL || !prefix?.startsWith('krikbuzz-test:')) return;
  const redis = new Redis(process.env.TEST_REDIS_URL, { maxRetriesPerRequest: 2 });
  try {
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 500);
      if (keys.length) await redis.del(...keys);
      cursor = next;
    } while (cursor !== '0');
  } finally { redis.disconnect(); }
}
