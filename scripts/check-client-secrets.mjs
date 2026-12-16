// A6: provider key names and server-only settings must never appear in the app the browser downloads.
// Run after `vite build` (npm run build does this). Exits 1 if any are found.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const FORBIDDEN = ['VISION_API_KEY', 'VISION_PROVIDER', 'VISION_MODEL', 'ANTHROPIC_API_KEY', 'x-api-key', 'api.anthropic.com', 'SUPABASE_SERVICE_ROLE']

export function scan(dir) {
  const hits = []
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name)
      if (statSync(p).isDirectory()) walk(p)
      else if (/\.(js|mjs|html|css|json|webmanifest|map)$/.test(name)) {
        const text = readFileSync(p, 'utf8')
        for (const f of FORBIDDEN) if (text.includes(f)) hits.push(`${p}: ${f}`)
      }
    }
  }
  walk(dir)
  return hits
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const hits = scan(process.argv[2] ?? 'dist')
  if (hits.length) { console.error('Server-only names found in the client build:\n' + hits.join('\n')); process.exit(1) }
  console.log('Client build is clean of provider key names.')
}
