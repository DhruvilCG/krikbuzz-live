import { randomUUID } from 'node:crypto';
import { defineConfig } from 'vitest/config';

/** One Redis namespace per test run: state such as rate-limit counters never carries over between runs. */
const redisPrefix = `krikbuzz-test:${randomUUID()}:`;
// The global setup runs in this same process and removes this run's keys afterwards.
process.env.KRIKBUZZ_TEST_REDIS_PREFIX = redisPrefix;

export default defineConfig({
  test: {
    globalSetup: './tests/globalSetup.ts',
    testTimeout: 20_000,
    hookTimeout: 30_000,
    maxWorkers: 4,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://krikbuzz@127.0.0.1:5544/krikbuzz_test',
      JWT_SECRET: 'test-secret-test-secret-test-secret-test',
      DEMO_MODE: 'false', BROADCAST_DWELL: 'false', AI_PROVIDER: 'none', AI_PROVIDERS: 'none', GEMINI_API_KEY: '', GROQ_API_KEY: '', CEREBRAS_API_KEY: '', MISTRAL_API_KEY: '', OPENROUTER_API_KEY: '', OPENAI_API_KEY: '', OPENAI_MODEL: '', TTS_PROVIDER: 'browser', REDIS_URL: process.env.TEST_REDIS_URL ?? '', REDIS_KEY_PREFIX: redisPrefix, CLIENT_URL: 'http://localhost:5173',
      MODERATION_FALLBACK: 'local', TTS_API_KEY: '', CEREMONY: 'false',
    },
  },
});
