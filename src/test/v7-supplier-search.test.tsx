// v7: live supplier search as links. The query never leaks a made-up REF, implants go to their makers, each link is
// a correctly encoded address on the supplier's own site (or a web search limited to it), and the product page shows
// the links as plain new-tab links that the app itself never fetches.

import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { setCurrentUser } from '../lib/repo'
import { ToastProvider } from '../components/ui'
import { ProductPage } from '../pages/Product'
import { pidV6 } from '../lib/seedCatalogue'
import { liveSearchLinks, searchQuery, SEARCH_TARGETS, SUPPLIER_TERMS } from '../lib/supplierSearch'

const base = { name: 'Venus Diamond A2 compule', brand: 'Kulzer', productLine: 'Venus Diamond', variantLabel: 'A2 · compule', category: 'consumable' as const }

describe('search words', () => {
  it('uses a real REF as is', () => {
    expect(searchQuery({ ...base, ref: '66037745', demo: false })).toBe('66037745')
  })
  it('never sends a demo REF; falls back to brand, line and variant without the dot', () => {
    expect(searchQuery({ ...base, ref: 'DEMO-KZ-001', demo: false })).toBe('Kulzer Venus Diamond A2 compule')
    expect(searchQuery({ ...base, ref: '66037745', demo: true })).toBe('Kulzer Venus Diamond A2 compule')
  })
  it('uses the name when there is no product line, without "(demo)"', () => {
    expect(searchQuery({ name: 'Cotton rolls (demo)', brand: '' })).toBe('Cotton rolls')
  })
})

describe('links', () => {
  it('consumables go to the distributors, implants and components to the makers', () => {
    const c = liveSearchLinks(base)
    expect(c.map((l) => l.supplierId)).toContain('sup-hs')
    expect(c.map((l) => l.supplierId)).not.toContain('sup-st')
    for (const cat of ['implant', 'component'] as const) {
      const m = liveSearchLinks({ ...base, brand: 'Unknown maker', category: cat })
      expect(m.map((l) => l.supplierId).sort()).toEqual(['sup-dsi', 'sup-nb', 'sup-os', 'sup-st'])
    }
    const blx = liveSearchLinks({ name: 'BLX implant 4.0 x 10mm', brand: 'Straumann', category: 'implant' })
    expect(blx.map((l) => l.supplierId)).toEqual(['sup-st'])
    expect(new URL(blx[0].href).searchParams.get('q')).toBe('site:straumann.com Straumann BLX implant 4.0 x 10mm')
  })
  it('direct links use the site search with the words encoded; others are a web search limited to the site', () => {
    const q = 'A2 & B/C'
    const p = { ...base, brand: '', productLine: undefined, name: q }
    const links = liveSearchLinks(p)
    const ds = links.find((l) => l.supplierId === 'sup-ds')!
    expect(ds.direct).toBe(true)
    expect(ds.href).toBe('https://www.dentalsky.com/catalogsearch/result/?q=A2%20%26%20B%2FC')
    const hs = links.find((l) => l.supplierId === 'sup-hs')!
    expect(hs.direct).toBe(false)
    expect(new URL(hs.href).searchParams.get('q')).toBe('site:henryschein.co.uk A2 & B/C')
    for (const l of links) expect(l.href.startsWith('https://')).toBe(true)
  })
  it('only suppliers the practice knows, and none it has turned off', () => {
    const links = liveSearchLinks(base, [{ id: 'sup-hs' }, { id: 'sup-ke' }, { id: 'sup-nf' }], { off: ['sup-ke'] })
    expect(links.map((l) => l.supplierId)).toEqual(['sup-hs'])
  })
  it('every target has a recorded terms finding', () => {
    for (const t of SEARCH_TARGETS) expect(SUPPLIER_TERMS[t.supplierId]).toBeTruthy()
  })
  it('the search module only builds addresses: no fetch, XHR or beacon', () => {
    const src = readFileSync(join(__dirname, '../lib/supplierSearch.ts'), 'utf8')
    expect(src).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|sendBeacon|axios/)
  })
})

let n = 0
beforeEach(async () => { useDatabase(`v7-${n++}`); await seedDemo(true) })

describe('product page', () => {
  it('shows "Check live prices" as new-tab links with no referrer, and keeps one primary action', async () => {
    setCurrentUser('u-dentist')
    const { container } = render(<ToastProvider><MemoryRouter initialEntries={[`/product/${pidV6('gd-a2')}`]}><Routes><Route path="/product/:id" element={<ProductPage />} /></Routes></MemoryRouter></ToastProvider>)
    const list = await screen.findByTestId('live-links')
    await waitFor(() => expect(list.querySelectorAll('a').length).toBeGreaterThan(3))
    for (const a of list.querySelectorAll('a')) {
      expect(a.getAttribute('target')).toBe('_blank')
      expect(a.getAttribute('rel')).toMatch(/noopener/)
      expect(a.getAttribute('rel')).toMatch(/noreferrer/)
      expect(a.getAttribute('href')).not.toMatch(/DEMO-/i)
    }
    expect(screen.getByText('Check live prices')).toBeTruthy()
    await screen.findByRole('button', { name: /Make this my usual/ })
    expect([...container.querySelectorAll('.action-bar .primary')].length).toBe(1)
  })
})
