import { postJson, ProviderError, type GenerateOptions, type LlmProvider } from './types';

interface GeminiResponse { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] }

export class GeminiProvider implements LlmProvider {
  readonly name = 'gemini';
  constructor(private key: string, readonly model: string) {}

  async generate(o: GenerateOptions): Promise<string> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;
    const data = await postJson<GeminiResponse>(url, { 'x-goog-api-key': this.key }, {
      systemInstruction: { parts: [{ text: o.system }] },
      contents: [{ role: 'user', parts: [{ text: o.prompt }] }],
      generationConfig: { temperature: o.temperature ?? 0.7, maxOutputTokens: o.maxTokens ?? 1024, ...(o.json && { responseMimeType: 'application/json' }) },
    }, o.timeoutMs ?? 8000);
    const text = data.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? '').join('').trim();
    if (!text) throw new ProviderError('Empty response');
    return text;
  }
}
