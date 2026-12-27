/**
 * The AI services Krikbuzz may use, in order of preference. When one runs out of its free
 * allowance (or fails), requests move to the next one, and the first is tried again once its
 * limit has had time to reset. Callers never see which service answered.
 */
import { env } from '../../../config/env';
import { logger } from '../../../utils/logger';
import { GeminiProvider } from './gemini';
import { OpenAiCompatibleProvider } from './openai';
import { ProviderError, type GenerateOptions, type LlmProvider } from './types';

/** OpenAI-compatible services with free plans. Each uses <NAME>_API_KEY and <NAME>_MODEL. */
const COMPATIBLE: Record<string, string> = {
  groq: 'https://api.groq.com/openai/v1',
  cerebras: 'https://api.cerebras.ai/v1',
  mistral: 'https://api.mistral.ai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
};

function create(name: string): LlmProvider | null {
  const key = process.env[`${name.toUpperCase()}_API_KEY`]?.trim();
  const model = process.env[`${name.toUpperCase()}_MODEL`]?.trim();
  if (name === 'gemini') return env.GEMINI_API_KEY ? new GeminiProvider(env.GEMINI_API_KEY, env.GEMINI_MODEL) : null;
  if (name === 'openai') return env.OPENAI_MODEL ? new OpenAiCompatibleProvider('openai', env.OPENAI_API_KEY, env.OPENAI_BASE_URL, env.OPENAI_MODEL) : null;
  if (COMPATIBLE[name]) return key && model ? new OpenAiCompatibleProvider(name, key, COMPATIBLE[name], model) : null;
  return null;
}

export function configuredProviders(list = env.AI_PROVIDERS): LlmProvider[] {
  const names = list.split(',').map((s) => s.trim().toLowerCase()).filter((s) => s && s !== 'none');
  return names.flatMap((n) => {
    const p = create(n);
    if (!p) logger.warn({ provider: n }, 'AI provider listed but its key or model is missing; skipped');
    return p ? [p] : [];
  });
}

type Status = 'ready' | 'busy' | 'limit' | 'failing';
interface Slot { provider: LlmProvider; until: number; status: Status; failures: number; used: number; failed: number; day: string }
export interface ProviderUsage { name: string; model: string; status: Status; availableAt: string | null; usedToday: number; failedToday: number }

const today = () => new Date().toISOString().slice(0, 10);
/** Daily quotas reset at different times per provider; probing hourly is cheap and safe. */
const DAILY_RETRY_MS = 60 * 60_000;
const isDaily = (e: ProviderError) => /per.?day|daily|\bRPD\b|PerDay|requests per day|day limit|quota exceeded for metric.*day/i.test(e.message);

export class LlmChain {
  private slots: Slot[] = [];
  constructor(providers: LlmProvider[]) { this.use(providers); }

  /** Replaces the providers (also a test seam). */
  use(providers: LlmProvider | LlmProvider[] | null) {
    const list = providers === null ? [] : Array.isArray(providers) ? providers : [providers];
    this.slots = list.map((provider) => ({ provider, until: 0, status: 'ready', failures: 0, used: 0, failed: 0, day: today() }));
  }
  get configured() { return this.slots.length > 0; }
  get available() { const now = Date.now(); return this.slots.some((s) => s.until <= now); }
  get name() { return this.slots.map((s) => s.provider.name).join(' → ') || 'none'; }

  async generate(o: GenerateOptions): Promise<string> {
    if (!this.slots.length) throw new ProviderError('No AI provider configured');
    let last: unknown = new ProviderError('Every AI provider is resting');
    for (const slot of this.slots) {
      if (slot.until > Date.now()) continue;
      this.roll(slot);
      try {
        const text = await slot.provider.generate(o);
        Object.assign(slot, { failures: 0, status: 'ready', used: slot.used + 1 });
        return text;
      } catch (err) {
        last = err;
        slot.failed += 1;
        this.rest(slot, err);
      }
    }
    throw last;
  }

  private rest(slot: Slot, err: unknown) {
    const e = err instanceof ProviderError ? err : new ProviderError(String((err as Error)?.message ?? err));
    if (e.status === 429 || e.status === 402) {
      const daily = isDaily(e) || e.status === 402;
      slot.status = daily ? 'limit' : 'busy';
      slot.until = Date.now() + (daily ? Math.max(DAILY_RETRY_MS, e.retryAfterMs ?? 0) : e.retryAfterMs ?? 60_000);
    } else if (e.status === 401 || e.status === 403 || e.status === 404) {
      // A wrong key or model will not fix itself quickly.
      slot.status = 'failing';
      slot.until = Date.now() + 15 * 60_000;
    } else {
      slot.failures += 1;
      if (slot.failures >= 3) { slot.status = 'failing'; slot.until = Date.now() + 60_000; }
    }
    logger.warn({ provider: slot.provider.name, status: e.status, resting: slot.status, err: e.message.slice(0, 160) }, 'AI provider call failed; trying the next one');
  }

  private roll(slot: Slot) { if (slot.day !== today()) Object.assign(slot, { day: today(), used: 0, failed: 0 }); }

  usage(): ProviderUsage[] {
    const now = Date.now();
    return this.slots.map((s) => {
      this.roll(s);
      const resting = s.until > now;
      return { name: s.provider.name, model: s.provider.model ?? '', status: resting ? s.status : 'ready', availableAt: resting ? new Date(s.until).toISOString() : null, usedToday: s.used, failedToday: s.failed };
    });
  }
}

export const llm = new LlmChain(configuredProviders());
