// AI photo checks (v4). Switched off: answers 501 until Rohit chooses a provider and sets, on the server only,
//   VISION_PROVIDER=anthropic   VISION_API_KEY=<key>   (optional) VISION_MODEL=<model id>
// The app then shows suggestions that a person must confirm. Keys never go to the browser (A6).
// The practice's monthly cap is checked in the app before every call (A7); when the cloud database is live,
// the same cap must also be enforced here against the vision_usage table (migration 0005). Until then this
// endpoint stays off.

import { anthropicVision, ProviderError } from './_providers/anthropic'
import { forProvider, MAX_CANDIDATES, parseIdentify, parseShelf, type VisionCandidate } from '../src/lib/visionSchema'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const MAX_IMAGE_CHARS = 2_800_000 // about 2 MB of JPEG: a 1600px photo is well under this

export function visionConfig(env: Record<string, string | undefined> = process.env) {
  const provider = env.VISION_PROVIDER
  const apiKey = env.VISION_API_KEY
  if (provider !== 'anthropic' || !apiKey) return undefined
  return { provider, apiKey, model: env.VISION_MODEL || undefined }
}

export async function handleVision(req: Request, env: Record<string, string | undefined> = process.env, fetchImpl?: typeof fetch): Promise<Response> {
  const cfg = visionConfig(env)
  if (!cfg) return json(501, { error: 'AI photo checks are off' })
  if (req.method !== 'POST') return json(405, { error: 'POST only' })
  if (!req.headers.get('authorization')?.startsWith('Bearer ')) return json(401, { error: 'Sign in first' })
  let body: { op?: string; image?: string; candidates?: VisionCandidate[] }
  try { body = await req.json() } catch { return json(400, { error: 'Bad request' }) }
  const { op, image, candidates } = body
  if ((op !== 'identify' && op !== 'shelf') || typeof image !== 'string' || image.length > MAX_IMAGE_CHARS || !/^[A-Za-z0-9+/=]+$/.test(image.slice(0, 200))) return json(400, { error: 'Bad request' })
  if (!Array.isArray(candidates) || candidates.length === 0 || candidates.length > MAX_CANDIDATES) return json(400, { error: 'Bad request' })
  const list = forProvider(candidates)
  const ids = new Set(list.map((c) => c.productId))
  try {
    const raw = await anthropicVision({ apiKey: cfg.apiKey, model: cfg.model, fetchImpl }, op, image, list)
    const parsed = op === 'shelf' ? parseShelf(raw, ids) : parseIdentify(raw, ids)
    // Invalid answers go back as 200 + the raw shape: the app validates again and retries once.
    return json(200, parsed.ok ? parsed.value : raw)
  } catch (e) {
    return json(e instanceof ProviderError && e.retryable ? 503 : 502, { error: "Can't tell from the picture" })
  }
}

export default function handler(req: Request): Promise<Response> {
  return handleVision(req)
}
export const config = { runtime: 'nodejs' }
