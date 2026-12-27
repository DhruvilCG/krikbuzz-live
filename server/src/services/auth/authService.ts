import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { isDemoAccount, type Role } from '@krikbuzz/shared';
import { env } from '../../config/env';
import { AppError, badRequest, conflict, tooMany, unauthorized } from '../../utils/errors';
import { isUniqueViolation, prisma } from '../../utils/prisma';
import { hit, isLimited } from '../rateLimiter';

const ROUNDS = env.NODE_ENV === 'test' ? 4 : 11;
export interface PublicUser { id: string; email: string; name: string; role: Role }
/**
 * Token claims. `role` is informational for clients only: every request re-reads the user and
 * their role from the database, so a stale or forged role in a token grants nothing.
 */
interface Claims { sub: string; v: number; role: Role }
const ISSUER = 'krikbuzz-live';

const publicUser = (u: PublicUser): PublicUser => ({ id: u.id, email: u.email, name: u.name, role: u.role });
export const hashPassword = (p: string) => bcrypt.hash(p, ROUNDS);
const sign = (u: { id: string; tokenVersion: number; role: Role }) =>
  jwt.sign({ v: u.tokenVersion, role: u.role }, env.JWT_SECRET, { subject: u.id, issuer: ISSUER, algorithm: 'HS256', expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'] });

// A malformed JWT_EXPIRES_IN would otherwise only fail at the first sign-in.
try { sign({ id: 'startup-check', tokenVersion: 0, role: 'FAN' }); } catch (err) {
  throw new Error(`Invalid JWT_EXPIRES_IN "${env.JWT_EXPIRES_IN}": use a duration such as 7d, 12h or 3600 (${(err as Error).message})`);
}

/** New accounts are always fans. Role is never read from the request. */
export async function signup(input: { email: string; password: string; name: string }) {
  try {
    const user = await prisma.user.create({ data: { email: input.email, name: input.name, passwordHash: await hashPassword(input.password) } });
    return { token: sign(user), user: publicUser(user) };
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict('An account with this email already exists.', 'EMAIL_TAKEN');
    throw err;
  }
}

const DUMMY_HASH = bcrypt.hashSync('timing-equaliser', ROUNDS);

const LOGIN_FAILURES = { limit: 10, windowMs: 15 * 60_000 };

export async function login(email: string, password: string, ip: string) {
  // Once a client has failed too often for this email, it is refused before the password is
  // checked, so further guesses (even a right one) tell it nothing. Other clients are unaffected.
  const key = `login:${ip}:${email}`;
  if (await isLimited(key, LOGIN_FAILURES.limit, LOGIN_FAILURES.windowMs)) throw tooMany('Too many failed attempts. Try again later.', LOGIN_FAILURES.windowMs);
  const user = await prisma.user.findUnique({ where: { email } });
  // Compare even when the account is unknown so timing does not reveal which emails exist.
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) {
    const limit = await hit(key, LOGIN_FAILURES.limit, LOGIN_FAILURES.windowMs);
    if (!limit.allowed) throw tooMany('Too many failed attempts. Try again later.', limit.retryAfterMs);
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.');
  }
  return { token: sign(user), user: publicUser(user) };
}

/** Verifies the token and reads the role from the database, so stale claims carry no power. */
export async function authenticate(token: string): Promise<PublicUser> {
  let claims: Claims;
  try {
    claims = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'], issuer: ISSUER }) as unknown as Claims;
  } catch {
    throw unauthorized('Your session is invalid or has expired. Sign in again.', 'INVALID_TOKEN');
  }
  if (typeof claims.sub !== 'string' || typeof claims.v !== 'number') throw unauthorized('Your session is invalid or has expired. Sign in again.', 'INVALID_TOKEN');
  const user = await prisma.user.findUnique({ where: { id: claims.sub } });
  if (!user || user.tokenVersion !== claims.v) throw unauthorized('Your session is no longer valid. Sign in again.', 'INVALID_TOKEN');
  return publicUser(user);
}

/** The shared demo logins stay usable for every tester: their profile and sessions cannot be changed. */
async function refuseDemo(id: string) {
  if (!env.DEMO_MODE) return;
  const user = await prisma.user.findUnique({ where: { id }, select: { email: true } });
  if (user && isDemoAccount(user.email)) throw new AppError(403, 'DEMO_ACCOUNT', 'This is a shared demo account, so its name, password and sessions cannot be changed. Create your own account to try that.');
}

export async function updateProfile(id: string, input: { name?: string; currentPassword?: string; newPassword?: string }) {
  await refuseDemo(id);
  const data: { name?: string; passwordHash?: string; tokenVersion?: { increment: number } } = {};
  if (input.name) data.name = input.name;
  if (input.newPassword) {
    const user = await prisma.user.findUniqueOrThrow({ where: { id } });
    if (!(await bcrypt.compare(input.currentPassword ?? '', user.passwordHash))) throw badRequest('Your current password is incorrect.', 'WRONG_PASSWORD');
    data.passwordHash = await hashPassword(input.newPassword);
    data.tokenVersion = { increment: 1 };
  }
  const user = await prisma.user.update({ where: { id }, data });
  return { token: sign(user), user: publicUser(user) };
}

/** Signs out every device: tokens issued before now stop working. Returns a fresh one for this device. */
export async function signOutEverywhere(id: string) {
  await refuseDemo(id);
  const user = await prisma.user.update({ where: { id }, data: { tokenVersion: { increment: 1 } } });
  return { token: sign(user), user: publicUser(user) };
}

export async function profileStats(userId: string) {
  const [scores, predictions, messages] = await Promise.all([
    prisma.predictionScore.findMany({ where: { prediction: { userId } }, select: { points: true } }),
    prisma.prediction.count({ where: { userId } }),
    prisma.chatMessage.count({ where: { userId } }),
  ]);
  return { predictions, settled: scores.length, points: scores.reduce((t, s) => t + s.points, 0), exact: scores.filter((s) => s.points === 10).length, messages };
}
