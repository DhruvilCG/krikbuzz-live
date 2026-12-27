/**
 * Audit 15: per-visitor limits behind a proxy. Behind Render's load balancer every request comes
 * from the proxy's address; only with TRUST_PROXY=1 does each visitor keep their own IP, so that
 * one visitor's failed logins cannot lock another visitor out.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { boot } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
const config = env as { TRUST_PROXY: number };
let original: number;
const loginFrom = (ip: string, email: string, password: string) => app.call('POST', '/api/auth/login', { body: { email, password }, headers: { 'x-forwarded-for': ip } });
const lockFrom = async (ip: string, email: string) => { for (let i = 0; i < 11; i++) await loginFrom(ip, email, `wrong-${i}`); };

describe('behind one proxy (TRUST_PROXY=1)', () => {
  beforeAll(async () => { original = config.TRUST_PROXY; config.TRUST_PROXY = 1; app = await boot(); });
  afterAll(async () => { await app.close(); config.TRUST_PROXY = original; });
  it('one visitor failing for an account does not lock that account for another visitor', async () => {
    const victim = await app.fan('Proxy Victim');
    await lockFrom('203.0.113.7', victim.email);
    expect((await loginFrom('203.0.113.7', victim.email, 'password123')).status).toBe(429);
    expect((await loginFrom('198.51.100.9', victim.email, 'password123')).status).toBe(200);
  });
  it('a forged X-Forwarded-For cannot pose as another visitor: the proxy\'s own last entry counts', async () => {
    const victim = await app.fan('Spoof Victim');
    await lockFrom('203.0.113.50', victim.email);
    // The attacker prepends someone else's address; the proxy appends the real one last.
    expect((await loginFrom('198.51.100.20, 203.0.113.50', victim.email, 'password123')).status).toBe(429);
  });
});

describe('the deployment sets it', () => {
  it('render.yaml trusts exactly one proxy', () => {
    expect(readFileSync('../render.yaml', 'utf8')).toMatch(/- key: TRUST_PROXY\s+value: "1"/);
  });
});
