import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { errorHandler, isDatabaseUnavailable } from '../src/middleware/errors';
import { Prisma } from '../src/utils/prisma';

const response = () => {
  const res = { headersSent: false, statusCode: 0, body: null as unknown, headers: {} as Record<string, unknown> };
  return Object.assign(res, {
    status: vi.fn((c: number) => { res.statusCode = c; return res; }), json: vi.fn((b: unknown) => { res.body = b; return res; }),
    setHeader: vi.fn((k: string, v: unknown) => { res.headers[k] = v; }),
  });
};
const handle = (err: unknown) => { const res = response(); errorHandler(err, { path: '/api/x' } as Request, res as unknown as Response, () => {}); return res; };

describe('database outages', () => {
  const unreachable = new Prisma.PrismaClientKnownRequestError("Can't reach database server at 127.0.0.1:5544", { code: 'P1001', clientVersion: '6' });
  it('are recognised, and only they', () => {
    expect(isDatabaseUnavailable(unreachable)).toBe(true);
    expect(isDatabaseUnavailable(new Prisma.PrismaClientInitializationError('Connection refused', '6'))).toBe(true);
    expect(isDatabaseUnavailable(new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: '6' }))).toBe(false);
    expect(isDatabaseUnavailable(new Error('undefined is not a function'))).toBe(false);
  });
  it('become a 503 with Retry-After, while real bugs stay a 500', () => {
    const down = handle(unreachable);
    expect(down.statusCode).toBe(503);
    expect(down.body).toEqual({ error: { code: 'DATABASE_UNAVAILABLE', message: expect.stringMatching(/temporarily unavailable/) } });
    expect(down.headers['Retry-After']).toBe(5);
    expect(handle(new Error('boom')).statusCode).toBe(500);
  });
});
