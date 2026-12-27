import { postJson, ProviderError, type GenerateOptions, type LlmProvider } from './types';

interface ChatResponse { choices?: { message?: { content?: string } }[] }

/** Works with any endpoint that implements the OpenAI chat-completions format. */
export class OpenAiCompatibleProvider implements LlmProvider {
  constructor(readonly name: string, private key: string, private baseUrl: string, readonly model: string) {}

  async generate(o: GenerateOptions): Promise<string> {
    const data = await postJson<ChatResponse>(`${this.baseUrl.replace(/\/$/, '')}/chat/completions`, { authorization: `Bearer ${this.key}` }, {
      model: this.model,
      messages: [{ role: 'system', content: o.system }, { role: 'user', content: o.prompt }],
      ...(o.json && { response_format: { type: 'json_object' } }),
    }, o.timeoutMs ?? 8000);
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new ProviderError('Empty response');
    return text;
  }
}
