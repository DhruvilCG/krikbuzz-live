import { z } from 'zod';
import { BUCKETS } from '@krikbuzz/shared';
import { PRESETS } from '../config/probabilities';

/** Strips control and invisible formatting characters and trims. React escapes on output. */
const clean = (s: string) => s.replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060\ufeff]/g, '').trim();
const cleanText = (min: number, max: number, label: string) =>
  z.string({ error: `${label} is required.` }).transform(clean).pipe(z.string().min(min, min > 1 ? `${label} must be at least ${min} characters.` : `${label} is required.`).max(max, `${label} must be at most ${max} characters.`));

const email = z.string({ error: 'Email is required.' }).trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address.'));
// bcrypt ignores everything past 72 bytes, so longer passwords are refused rather than truncated.
const password = z.string({ error: 'Password is required.' }).min(8, 'Password must be at least 8 characters.')
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), 'Password must include at least one letter and one number.')
  .refine((p) => Buffer.byteLength(p) <= 72, 'Password must be at most 72 bytes.');

export const signupBody = z.object({ email, password, name: cleanText(2, 60, 'Name') });
export const loginBody = z.object({ email, password: z.string({ error: 'Password is required.' }).min(1, 'Password is required.').max(200) });
export const profileBody = z.object({ name: cleanText(2, 60, 'Name').optional(), currentPassword: z.string().max(200).optional(), newPassword: password.optional() })
  .refine((b) => b.name || b.newPassword, 'Nothing to update.');

export const sinceQuery = z.object({ since: z.coerce.number({ error: 'since must be a number.' }).int('since must be a whole number.').min(0, 'since cannot be negative.').max(2 ** 31 - 1).default(0) });
export const predictionBody = z.object({
  innings: z.number({ error: 'innings must be 1 or 2.' }).int().min(1, 'innings must be 1 or 2.').max(2, 'innings must be 1 or 2.'),
  over: z.number({ error: 'over must be a number.' }).int('over must be a whole number.').min(1, 'over starts at 1.').max(50),
  bucket: z.enum(BUCKETS, { error: `bucket must be one of ${BUCKETS.join(', ')}.` }),
});
export const chatBody = z.object({ text: cleanText(1, 280, 'Message') });
export const askBody = z.object({ question: cleanText(2, 300, 'Question') });

export const simulateBody = z.object({ action: z.enum(['start', 'pause', 'resume', 'stop', 'restart']).default('start') });
const teamId = (side: string) => z.string({ error: `Choose the ${side} team.` }).trim().min(1, `Choose the ${side} team.`);
/** A start time: a real date, at most 5 minutes ago (clock drift) and at most a year ahead. */
const startTime = z.coerce.date({ error: 'Enter a valid date and time.' })
  .refine((d) => d.getTime() >= Date.now() - 5 * 60_000, 'The start time is in the past. Choose a later time.')
  .refine((d) => d.getTime() <= Date.now() + 366 * 86_400_000, 'Schedule matches at most a year ahead.');
const settings = {
  homeTeamId: teamId('home'), awayTeamId: teamId('away'),
  oversLimit: z.number({ error: 'Overs must be a whole number from 1 to 50.' }).int('Overs must be a whole number from 1 to 50.').min(1, 'Overs must be a whole number from 1 to 50.').max(50, 'Overs must be a whole number from 1 to 50.'),
  intervalMs: z.number({ error: 'The interval must be a number of milliseconds.' }).int().min(1000, 'The interval must be at least 1000 ms.').max(30_000, 'The interval must be at most 30000 ms.'),
  preset: z.enum(PRESETS, { error: `Conditions must be one of ${PRESETS.join(', ')}.` }), venue: cleanText(2, 80, 'Venue'),
  scheduledAt: startTime,
};
/** Fields the API does not accept, such as status, are refused rather than silently dropped. */
const onlyKnown = { error: (iss: { code?: string; keys?: string[] }) => iss.code === 'unrecognized_keys' ? `Unknown field${iss.keys!.length > 1 ? 's' : ''}: ${iss.keys!.join(', ')}.${iss.keys!.includes('status') ? ' Status changes through start, pause and stop (POST /api/matches/:id/simulate).' : ''}` : undefined };
export const createMatchBody = z.strictObject({
  ...settings, oversLimit: settings.oversLimit.default(20), intervalMs: settings.intervalMs.default(10_000), preset: settings.preset.default('BALANCED'),
  venue: settings.venue.optional(), scheduledAt: settings.scheduledAt.optional(),
}, onlyKnown);
export const updateMatchBody = z.strictObject(settings, onlyKnown).partial().refine((b) => Object.values(b).some((v) => v !== undefined), 'Nothing to update.');
const kindFlags = z.object({ TOSS: z.boolean(), START: z.boolean(), WICKET: z.boolean(), MILESTONE: z.boolean(), INNINGS: z.boolean(), CLOSE: z.boolean(), RESULT: z.boolean() }).partial().strict();
export const prefsBody = kindFlags.refine((p) => Object.keys(p).length > 0, 'Nothing to update.');
export const followBody = z.object({ kind: z.enum(['MATCH', 'TEAM']), targetId: z.string().min(1).max(64), on: z.boolean() });
export const pushBody = z.object({ endpoint: z.url().max(1000), keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }) });
