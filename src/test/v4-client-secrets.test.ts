// @vitest-environment node
// v4 milestone 5 (A6): provider key names never appear in the client build output.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('client build', () => {
  it('contains no provider key names or server-only settings', async () => {
    const { build } = await import('vite')
    // @ts-expect-error plain .mjs helper without types
    const { scan, FORBIDDEN } = await import('../../scripts/check-client-secrets.mjs')
    const out = mkdtempSync(join(tmpdir(), 'cs-build-'))
    try {
      await build({ root: resolve(__dirname, '../..'), logLevel: 'silent', build: { outDir: out, emptyOutDir: true } })
      expect(FORBIDDEN).toContain('VISION_API_KEY')
      expect(scan(out)).toEqual([])
      // Sanity: the build really holds the vision code that was checked.
      const js = readdirSync(join(out, 'assets')).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(out, 'assets', f), 'utf8')).join('')
      expect(js).toContain('AI photo checks are off')
    } finally { rmSync(out, { recursive: true, force: true }) }
  }, 120_000)
})
