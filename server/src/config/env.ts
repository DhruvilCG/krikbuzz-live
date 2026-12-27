import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

// Load the repository-level .env both from src/ (tsx) and dist/ (built).
let dir = dirname(fileURLToPath(import.meta.url));
for (let i = 0; i < 4; i++) {
  const file = join(dir, '.env');
  if (existsSync(file)) { dotenv.config({ path: file, quiet: true }); break; }
  dir = dirname(dir);
}

const flag = (fallback: boolean) => z.string().optional().transform((v) => (v === undefined || v === '' ? fallback : /^(1|true|yes)$/i.test(v)));
const text = (fallback = '') => z.string().optional().transform((v) => v?.trim() || fallback);
const int = (fallback: number, min = 0) => z.string().optional().transform((v) => (v ? Number(v) : fallback)).pipe(z.number().int().min(min));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // Hosting platforms inject PORT; SERVER_PORT wins when both are present.
  SERVER_PORT: int(Number(process.env.PORT) || 4100),
  CLIENT_URL: text('http://localhost:5173'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters (run `npm run setup`)'),
  JWT_EXPIRES_IN: text('7d'),
  LOG_LEVEL: text('info'),
  TRUST_PROXY: int(0),
  /** false: this instance serves the API and live updates but never runs matches (extra web replicas). */
  SIMULATOR: flag(true),
  DEMO_MODE: flag(true),
  DEMO_BALL_INTERVAL_MS: int(10_000, 500),
  DEMO_OVERS: int(20, 1),
  BROADCAST_DWELL: flag(true),
  /** Line-ups, toss, walk-out and innings break around the cricket. */
  CEREMONY: flag(true),
  CEREMONY_SPEED: z.string().optional().transform((v) => (v ? Number(v) : 1)).pipe(z.number().positive()),
  MAX_LIVE_MATCHES: int(2, 1),
  ARCHIVE_AFTER_MINUTES: int(60),
  /** Comma-separated, in order of preference, e.g. "gemini,groq". AI_PROVIDER is the older single-value name. */
  AI_PROVIDERS: text(process.env.AI_PROVIDER ?? 'none'),
  /** false: chat is checked by the built-in filter only, saving the AI allowance for commentary. */
  MODERATION_USE_AI: flag(true),
  GEMINI_API_KEY: text(),
  GEMINI_MODEL: text('gemini-flash-lite-latest'),
  OPENAI_API_KEY: text(),
  OPENAI_BASE_URL: text('https://api.openai.com/v1'),
  OPENAI_MODEL: text(),
  AI_COMMENTARY_RPM: int(30),
  /** What happens when AI moderation is configured but gives no verdict: "closed" refuses the message (503), "local" accepts the local rules' verdict. */
  MODERATION_FALLBACK: z.enum(['local', 'closed']).catch('closed'),
  TTS_PROVIDER: z.enum(['browser', 'local', 'google', 'openai']).catch('browser'),
  TTS_API_KEY: text(),
  TTS_VOICE: text(),
  TTS_MODEL: text(),
  TTS_THREADS: int(4, 1),
  REDIS_URL: text(),
  /** Optional namespace for every Redis key, for Redis instances shared with other apps or test runs. */
  REDIS_KEY_PREFIX: text(),
  VAPID_PUBLIC_KEY: text(),
  VAPID_PRIVATE_KEY: text(),
  VAPID_SUBJECT: text('mailto:admin@example.com'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  throw new Error(`Invalid environment:\n${parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n')}`);
}
export const env = parsed.data;
export const isProd = env.NODE_ENV === 'production';
// Hosts such as Render announce the site's own address; it is always allowed alongside CLIENT_URL.
export const allowedOrigins = [env.CLIENT_URL, process.env.RENDER_EXTERNAL_URL ?? ''].join(',').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
