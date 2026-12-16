// Vision provider: Anthropic Messages API (raw HTTPS, no SDK, to keep to the agreed dependency list).
// Switched off unless the server has VISION_PROVIDER=anthropic and VISION_API_KEY set. Choosing this
// provider, its model and turning it on are Rohit's decisions (A7); nothing here runs in the demo.
//
// The key is read on the server only and sent only to api.anthropic.com. The photo is sent as a base64
// JPEG that the app has already shrunk and stripped of metadata (A6). The answer is forced into a JSON
// schema and re-validated by the shared validator before the app sees it.

import {
  IDENTIFY_JSON_SCHEMA, SHELF_JSON_SCHEMA, identifyPrompt, shelfPrompt,
  type VisionCandidate,
} from '../../src/lib/visionSchema'

export interface ProviderConfig {
  apiKey: string
  /** Defaults to claude-opus-5-5. Cheaper models (for example claude-haiku-5-5) should be measured with scripts/vision-eval first. */
  model?: string
  fetchImpl?: typeof fetch
}

export class ProviderError extends Error {
  readonly retryable: boolean
  constructor(message: string, retryable = false) { super(message); this.retryable = retryable }
}

export const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages'
export const DEFAULT_MODEL = 'claude-opus-5-5'

export function buildRequest(op: 'identify' | 'shelf', imageBase64: string, candidates: VisionCandidate[], model = DEFAULT_MODEL) {
  return {
    model,
    max_tokens: 4096,
    // Extraction against a fixed list: low effort keeps cost and latency down. Re-measure before raising.
    output_config: { effort: 'low', format: { type: 'json_schema', schema: op === 'shelf' ? SHELF_JSON_SCHEMA : IDENTIFY_JSON_SCHEMA } },
    // If a safety classifier declines, let the API route to its default fallback model instead of failing.
    fallbacks: 'default',
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: imageBase64 } },
        { type: 'text', text: op === 'shelf' ? shelfPrompt(candidates) : identifyPrompt(candidates) },
      ],
    }],
  }
}

/** Calls the provider and returns its JSON answer (still to be validated by the caller). */
export async function anthropicVision(cfg: ProviderConfig, op: 'identify' | 'shelf', imageBase64: string, candidates: VisionCandidate[]): Promise<unknown> {
  const f = cfg.fetchImpl ?? fetch
  const res = await f(ANTHROPIC_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': cfg.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
    },
    body: JSON.stringify(buildRequest(op, imageBase64, candidates, cfg.model)),
  })
  if (!res.ok) throw new ProviderError(`provider answered ${res.status}`, res.status === 429 || res.status >= 500)
  return parseResponse(await res.json())
}

/** Pull the JSON answer out of a Messages API response. Refusals and cut-off answers are errors, never partial data. */
export function parseResponse(body: unknown): unknown {
  const b = body as { stop_reason?: string; content?: { type: string; text?: string }[] }
  if (b?.stop_reason === 'refusal') throw new ProviderError('provider declined this photo')
  if (b?.stop_reason === 'max_tokens') throw new ProviderError('answer was cut off', true)
  const text = b?.content?.find((c) => c.type === 'text')?.text
  if (!text) throw new ProviderError('no answer')
  try { return JSON.parse(text) } catch { throw new ProviderError('answer was not JSON', true) }
}
