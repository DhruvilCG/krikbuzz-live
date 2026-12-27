import { Redis } from 'ioredis';
import { env } from '../config/env';
import { logger } from './logger';

/** Null when REDIS_URL is unset: every consumer has an in-process fallback. */
export const redis: Redis | null = env.REDIS_URL ? create('main') : null;

export function create(name: string): Redis {
  const client = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, ...(env.REDIS_KEY_PREFIX && { keyPrefix: env.REDIS_KEY_PREFIX }) });
  client.on('error', (err) => logger.warn({ err: err.message, name }, 'redis error'));
  return client;
}
