// One small door to an AI model. Everything in the app that wants AI help asks this
// interface for a JSON answer, so the provider can be swapped without touching the
// features. With no key set, the app runs on its own rules and history instead.
//
// Settings (environment variables, never in the code):
//   AI_PROVIDER        anthropic | none        (default: anthropic when a key is set, else none)
//   ANTHROPIC_API_KEY  a pay-per-use API key from the provider's console
//   AI_MODEL           the model name to call  (required; there is no built-in default)
//   AI_TIMEOUT_MS      how long to wait for an answer (default 30000)

export interface AiImage { mediaType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif'; base64: string }

export interface AiRequest {
  /** What the model is for, in plain words. */
  system: string;
  /** The facts for this one request. */
  text: string;
  /** Photos to look at, already read from storage. */
  images?: AiImage[];
  /** JSON Schema the answer must follow. Objects need additionalProperties: false. */
  schema: Record<string, unknown>;
  maxTokens?: number;
}

export type AiResult = { ok: true; json: unknown } | { ok: false; reason: string };

export interface AiProvider {
  /** Shown to staff, e.g. "Claude (Anthropic)" or "Off". */
  name: string;
  available: boolean;
  /** Why it's off, when it is. */
  why?: string;
  json(req: AiRequest): Promise<AiResult>;
}

export function noAi(why = 'No AI key is set, so estimates use your own history and built-in rules.'): AiProvider {
  return { name: 'Off', available: false, why, json: async () => ({ ok: false, reason: why }) };
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

export interface AnthropicOptions {
  apiKey: string;
  model: string;
  /** Swapped out in tests. */
  fetch?: FetchLike;
  baseUrl?: string;
  apiVersion?: string;
  timeoutMs?: number;
}

/**
 * Anthropic's Messages API over plain HTTP. The app has no dependencies, so this is a
 * single fetch rather than the SDK. The answer is forced into the given JSON Schema
 * with structured output, then parsed. Refusals, errors and timeouts all come back
 * as { ok: false } so the caller falls back to rules.
 */
export function anthropicProvider(o: AnthropicOptions): AiProvider {
  const doFetch = o.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const url = `${(o.baseUrl ?? 'https://api.anthropic.com').replace(/\/$/, '')}/v1/messages`;
  return {
    name: 'Claude (Anthropic)',
    available: true,
    async json(req) {
      const content: unknown[] = [
        ...(req.images ?? []).map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.base64 } })),
        { type: 'text', text: req.text },
      ];
      const body = {
        model: o.model,
        max_tokens: req.maxTokens ?? 1024,
        system: req.system,
        messages: [{ role: 'user', content }],
        output_config: { format: { type: 'json_schema', schema: req.schema } },
      };
      let res;
      try {
        res = await doFetch(url, {
          method: 'POST',
          headers: { 'x-api-key': o.apiKey, 'anthropic-version': o.apiVersion ?? '2026-10-21', 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(o.timeoutMs ?? 30000),
        });
      } catch (e) {
        return { ok: false, reason: `Couldn't reach the AI service (${(e as Error).name === 'TimeoutError' ? 'timed out' : 'network error'}).` };
      }
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        const msg = /"message"\s*:\s*"([^"]{1,160})/.exec(detail)?.[1];
        return { ok: false, reason: `The AI service answered ${res.status}${msg ? `: ${msg}` : ''}.` };
      }
      const data = await res.json().catch(() => undefined) as { stop_reason?: string; content?: { type: string; text?: string }[] } | undefined;
      if (!data) return { ok: false, reason: 'The AI service sent an answer that wasn\'t JSON.' };
      if (data.stop_reason === 'refusal') return { ok: false, reason: 'The AI declined this one.' };
      if (data.stop_reason === 'max_tokens') return { ok: false, reason: 'The AI answer was cut off.' };
      const text = (data.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
      try { return { ok: true, json: JSON.parse(text) }; } catch { return { ok: false, reason: 'The AI answer wasn\'t in the expected shape.' }; }
    },
  };
}

/** Pick the provider from the environment. Never throws: a bad setup means AI is off, with the reason. */
export function aiFromEnv(env: Record<string, string | undefined> = process.env, fetchImpl?: FetchLike): AiProvider {
  const key = env.ANTHROPIC_API_KEY?.trim();
  const which = (env.AI_PROVIDER ?? (key ? 'anthropic' : 'none')).trim().toLowerCase();
  if (which === 'none' || which === 'off') return noAi();
  if (which !== 'anthropic') return noAi(`AI_PROVIDER "${which}" isn't supported yet. Use anthropic or none.`);
  if (!key) return noAi('AI_PROVIDER is anthropic but ANTHROPIC_API_KEY is empty, so AI is off.');
  const model = env.AI_MODEL?.trim();
  if (!model) return noAi('Set AI_MODEL to the model name to use. AI stays off until it is set.');
  return anthropicProvider({ apiKey: key, model, fetch: fetchImpl, timeoutMs: Number(env.AI_TIMEOUT_MS) || undefined });
}
