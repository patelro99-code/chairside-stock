// v5 milestone 1: the design foundation. Colour pairs meet WCAG, the stylesheet and contrast.ts agree, the bottom sheet
// traps focus and closes on Escape, primary buttons are at least 64px, and the font is self-hosted and small.

import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AA, contrast, GLOVE_MIN, GLOVE_PAIRS, GLOVE_TOKENS, luminance, PAIRS, pairRatio, TOKENS } from '../ui/contrast'
import { ActionBar, BottomSheet, StatusTracker, Stepper, monogram } from '../ui/kit'

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
const kebab = (k: string) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
afterEach(() => cleanup())

describe('contrast maths', () => {
  it('matches the WCAG reference values', () => {
    expect(luminance('#FFFFFF')).toBeCloseTo(1, 5)
    expect(luminance('#000000')).toBe(0)
    expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 5)
    expect(contrast('#777777', '#FFFFFF')).toBeCloseTo(4.48, 2)
    expect(contrast('#FFFFFF', TOKENS.brand)).toBeGreaterThan(7.4)
  })

  it('every text and background pair the components use meets AA (4.5:1 text, 3:1 large text and icons)', () => {
    const fails = PAIRS.filter((p) => pairRatio(p) < AA[p.size]).map((p) => `${p.use}: ${pairRatio(p).toFixed(2)}`)
    expect(fails).toEqual([])
  })

  it('glove mode pairs are at least 7:1', () => {
    const fails = GLOVE_PAIRS.filter((p) => pairRatio(p, GLOVE_TOKENS) < GLOVE_MIN).map((p) => `${p.use}: ${pairRatio(p, GLOVE_TOKENS).toFixed(2)}`)
    expect(fails).toEqual([])
  })

  it('the stylesheet uses the same tokens, glove overrides included', () => {
    const root = css.match(/:root \{([\s\S]*?)\n\}/)![1]
    for (const [k, v] of Object.entries(TOKENS)) expect(root, k).toMatch(new RegExp(`--${kebab(k)}: ${v};`, 'i'))
    const glove = css.match(/html\.glove \{([^}]*)\}/)![1]
    for (const [k, v] of Object.entries(GLOVE_TOKENS)) if (v !== TOKENS[k as keyof typeof TOKENS]) expect(glove, k).toMatch(new RegExp(`--${kebab(k)}: ${v};`, 'i'))
  })

  it('one accent, and none of the old teal or the delivery apps\' colours', () => {
    for (const banned of ['#0f766e', '#0d6e6e', '#00ccbc', '#06c167']) expect(css.toLowerCase()).not.toContain(banned)
    expect(css).toMatch(/\.topbar \{ position: sticky; top: 0; z-index: 5; background: var\(--bg\); color: var\(--ink\);/)
  })
})

describe('components', () => {
  function Harness() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button onClick={() => setOpen(true)}>Open sheet</button>
        <BottomSheet open={open} onClose={() => setOpen(false)} title="Anything extra or not used?">
          <button>First</button><button>Last</button>
        </BottomSheet>
      </>
    )
  }

  it('the bottom sheet takes focus, traps Tab, closes on Escape and gives focus back', () => {
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'Open sheet' })
    opener.focus()
    fireEvent.click(opener)
    const dialog = screen.getByRole('dialog', { name: 'Anything extra or not used?' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    const close = screen.getByRole('button', { name: 'Close' })
    expect(document.activeElement).toBe(close)
    screen.getByRole('button', { name: 'Last' }).focus()
    fireEvent.keyDown(dialog, { key: 'Tab' })
    expect(document.activeElement).toBe(close) // wrapped round to the first
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Last' }))
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('no primary button renders under 64px (76px in glove mode)', () => {
    const xl = Number(css.match(/:root \{ --xl: (\d+)px; \}/)![1])
    expect(xl).toBeGreaterThanOrEqual(64)
    expect(Number(css.match(/html\.glove \{[^}]*--xl: (\d+)px/)![1])).toBeGreaterThanOrEqual(76)
    expect(css).toMatch(/button\.primary, \.btn\.primary \{ min-height: var\(--xl\); \}/)
    // any later rule that sets a primary button's height uses --xl or at least 64px
    for (const m of css.matchAll(/([^{}]*\.primary[^{}]*)\{([^}]*min-height:\s*([^;]+);[^}]*)\}/g)) {
      const v = m[3].trim()
      expect(v === 'var(--xl)' || v.startsWith('var(--xl)') || Number(v.replace(/px.*/, '')) >= 64, `${m[1].trim()} → ${v}`).toBe(true)
    }
    render(<ActionBar label="Approve all" summary="4 orders · £612" onClick={() => {}} />)
    const b = screen.getByRole('button', { name: /Approve all/ })
    expect(b.className).toMatch(/\bxl\b/)
    expect(b.className).toMatch(/\bprimary\b/)
  })

  it('stepper targets are 64px pills, and steps clamp at the limits', () => {
    expect(css).toMatch(/\.v-stepper button \{ width: 64px; min-height: 64px; border-radius: var\(--pill\)/)
    let v = 0
    render(<Stepper label="paper points" value={0} min={-2} max={3} onChange={(n) => { v = n }} />)
    fireEvent.click(screen.getByRole('button', { name: 'One more paper points' }))
    expect(v).toBe(1)
  })

  it('the status tracker has one headline, a progress bar and marks the current step', () => {
    render(<StatusTracker headline="Kit ready" steps={[{ label: 'Kit ready', state: 'done' }, { label: 'In chair', state: 'now' }, { label: 'Done', state: 'todo' }, { label: 'Logged', state: 'todo' }]} />)
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('38')
    expect(screen.getByText('In chair').getAttribute('aria-current')).toBe('step')
  })

  it('monogram tiles skip sizes and numbers', () => {
    expect(monogram('NiTi rotary files 25/.06 21mm')).toBe('NR')
    expect(monogram('Universal composite A2')).toBe('UC')
  })

  it('motion is off under prefers-reduced-motion, and only transform and opacity animate', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\n  \.v-sheet/)
    const v5 = css.slice(css.indexOf('v5 design system (the chairside flow)'))
    for (const m of v5.matchAll(/transition: ([^;]+);/g)) expect(m[1]).toMatch(/^(transform|opacity|none)/)
  })
})

describe('font', () => {
  it('one OFL variable font, self-hosted, under 120 KB, never from a font CDN', () => {
    const f = resolve(process.cwd(), 'public/fonts/manrope-latin-wght.woff2')
    expect(statSync(f).size).toBeLessThan(120 * 1024)
    expect(readFileSync(resolve(process.cwd(), 'public/fonts/Manrope-OFL.txt'), 'utf8')).toMatch(/SIL Open Font License/)
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')
    expect(css + html).not.toMatch(/fonts\.(googleapis|gstatic)\.com|use\.typekit|fonts\.bunny/)
  })
})
