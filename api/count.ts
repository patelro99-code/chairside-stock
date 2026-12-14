// AI shelf counting endpoint. Switched off until an AI provider key is configured,
// because it costs money per photo. Returns 501 so the app falls back to manual counting.
// When switched on, it should send the photo to a vision model and return { count, note },
// and the app always asks a person to confirm the count before saving.
export default function handler(): Response {
  return new Response(JSON.stringify({ error: 'AI counting not enabled' }), {
    status: 501, headers: { 'content-type': 'application/json' },
  })
}
export const config = { runtime: 'nodejs' }
