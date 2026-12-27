import { randomUUID } from 'node:crypto';
import { logger } from '../utils/logger';
import { redis } from '../utils/redis';

export interface LimitResult { allowed: boolean; remaining: number; retryAfterMs: number }

const windows = new Map<string, number[]>();
setInterval(() => {
  const cutoff = Date.now() - 15 * 60_000;
  for (const [k, hits] of windows) if ((hits[hits.length - 1] ?? 0) < cutoff) windows.delete(k);
}, 60_000).unref();

function inMemory(key: string, limit: number, windowMs: number): LimitResult {
  const now = Date.now();
  const hits = (windows.get(key) ?? []).filter((t) => t > now - windowMs);
  windows.set(key, hits);
  if (hits.length >= limit) return { allowed: false, remaining: 0, retryAfterMs: hits[0] + windowMs - now };
  hits.push(now);
  return { allowed: true, remaining: limit - hits.length, retryAfterMs: 0 };
}

// Atomic sliding window: trim, count, and add only when under the limit.
const SCRIPT = `
local now = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - tonumber(ARGV[2]))
local n = redis.call('ZCARD', KEYS[1])
if n >= tonumber(ARGV[3]) then
  local first = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return {0, 0, tonumber(first[2]) + tonumber(ARGV[2]) - now}
end
redis.call('ZADD', KEYS[1], now, ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return {1, tonumber(ARGV[3]) - n - 1, 0}`;

/** Sliding-window limiter. Shared through Redis when configured, per process otherwise. */
export async function hit(key: string, limit: number, windowMs: number): Promise<LimitResult> {
  if (redis) {
    try {
      const [ok, remaining, retry] = (await redis.eval(SCRIPT, 1, `rl:${key}`, Date.now(), windowMs, limit, randomUUID())) as number[];
      return { allowed: ok === 1, remaining, retryAfterMs: retry };
    } catch (err) {
      logger.warn({ err }, 'redis limiter unavailable; using in-process window');
    }
  }
  return inMemory(key, limit, windowMs);
}

/** Whether `key` has already used its `limit` in the window, without counting this call. */
export async function isLimited(key: string, limit: number, windowMs: number): Promise<boolean> {
  if (redis) {
    try {
      await redis.zremrangebyscore(`rl:${key}`, '-inf', Date.now() - windowMs);
      return (await redis.zcard(`rl:${key}`)) >= limit;
    } catch (err) {
      logger.warn({ err }, 'redis limiter unavailable; using in-process window');
    }
  }
  return (windows.get(key) ?? []).filter((t) => t > Date.now() - windowMs).length >= limit;
}
