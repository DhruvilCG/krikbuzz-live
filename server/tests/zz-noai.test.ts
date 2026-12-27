import { expect, it } from 'vitest';
import { configuredProviders, llm } from '../src/services/ai/providers';
it('tests never use a real AI key, whatever .env contains', () => {
  expect(llm.configured).toBe(false);
  expect(configuredProviders('gemini,groq')).toEqual([]);
});
