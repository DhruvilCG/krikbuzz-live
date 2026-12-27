export interface GenerateOptions { system: string; prompt: string; json?: boolean; temperature?: number; maxTokens?: number; timeoutMs?: number }

/** Any text model. Add a provider by implementing this and listing it in ./index. */
export interface LlmProvider { readonly name: string; readonly model?: string; generate(o: GenerateOptions): Promise<string> }

export class ProviderError extends Error {
  constructor(message: string, readonly status?: number, readonly retryAfterMs?: number) { super(message); }
}

export async function postJson<T>(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number): Promise<T> {
  const res = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const retry = Number(res.headers.get('retry-after'));
    throw new ProviderError(`HTTP ${res.status}: ${(await res.text()).slice(0, 400)}`, res.status, Number.isFinite(retry) && retry > 0 ? retry * 1000 : undefined);
  }
  return (await res.json()) as T;
}
