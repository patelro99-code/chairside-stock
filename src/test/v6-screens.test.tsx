// v6 milestone 6: the screens. One primary action each (at least 64px: the xl class), "Demo" on every demo price,
// the picker never offers "Any equivalent" for traceable items, and the import wizard runs end to end.

import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { setCurrentUser } from '../lib/repo'
import { routeToCupboard, startRoomCheck } from '../lib/requests'
import { ToastProvider } from '../components/ui'
import { VariantPicker } from '../ui/VariantPicker'
import { RequestPage } from '../pages/Request'
import { RequestFlow } from '../pages/Requests'
import { ProductPage } from '../pages/Product'
import { Catalogue } from '../pages/Catalogue'
import { ImportWizard } from '../pages/ImportWizard'
import { DataSourcesPage } from '../pages/DataSources'
import { CatalogueChanges } from '../pages/CatalogueChanges'
import { UsualProducts } from '../pages/UsualProducts'
import { familyAxes } from '../lib/picker'
import { GENERICS, pidV6 } from '../lib/seedCatalogue'
import type { GenericItem } from '../lib/types'
import { matchImport, stageRows, startImport } from '../lib/catalogueRepo'

const wrap = (ui: React.ReactNode, path = '/', route = '/') =>
  render(<ToastProvider><MemoryRouter initialEntries={[path]}><Routes><Route path={route} element={ui} /></Routes></MemoryRouter></ToastProvider>)

/** The screen's one primary action: exactly one big primary button. */
async function onePrimary(container: HTMLElement) {
  await waitFor(() => expect([...container.querySelectorAll('button.primary, .btn.primary')].filter((b) => b.closest('.action-bar')).length).toBe(1))
  const primary = [...container.querySelectorAll('button.primary, .btn.primary')].find((b) => b.closest('.action-bar'))!
  expect(primary.className).toMatch(/\bxl\b/)
}

/** C3: every price element with a pound sign on a demo screen says Demo. */
function demoOnEveryPrice(container: HTMLElement) {
  const prices = [...container.querySelectorAll('.unit-price')]
  expect(prices.length).toBeGreaterThan(0)
  for (const p of prices) expect(p.textContent).toMatch(/Demo/)
}

let n = 0
beforeEach(async () => { useDatabase(`v6s-${n++}`); await seedDemo(true) })

describe('picker model', () => {
  it('composite shades become one chip row; suture size and needle become two, needle shape and length merged', () => {
    const comp = GENERICS.filter((g) => g.family === 'Universal composite (compule)') as unknown as GenericItem[]
    expect(familyAxes(comp, comp[0]).map((a) => [a.label, a.values.map((v) => v.text)])).toEqual([['shade', ['A2', 'A3', 'OL']]])
    const sut = GENERICS.filter((g) => g.family === 'Absorbable braided suture') as unknown as GenericItem[]
    const axes = familyAxes(sut, sut[0])
    expect(axes).toHaveLength(2)
    expect(axes[1].keys.length).toBeGreaterThan(1)
  })
})

describe('variant picker', () => {
  it('composite: brands with per-compule prices marked Demo, usual first, the toggle on by default for Dr Shah', async () => {
    setCurrentUser('u-dentist')
    render(<ToastProvider><MemoryRouter><VariantPicker open genericId="gen-comp-a2-cpl" userId="u-dentist" onClose={() => {}} onPick={() => {}} /></MemoryRouter></ToastProvider>)
    const sheet = await screen.findByTestId('variant-picker')
    const cards = await within(sheet).findAllByTestId('variant-card')
    expect(cards[0].textContent).toMatch(/Venus Diamond A2/)
    expect(cards[0].textContent).toMatch(/your usual/)
    expect(cards.some((c) => /Gradia Direct A2/.test(c.textContent ?? ''))).toBe(true)
    demoOnEveryPrice(sheet)
    expect(within(sheet).getByTestId('any-equivalent').getAttribute('aria-pressed')).toBe('true')
    expect(within(sheet).getByRole('button', { name: 'A3' })).toBeTruthy()
    await onePrimary(sheet)
  })
  it('sutures: size and needle chips, Vicryl and the Northfield own brand', async () => {
    render(<ToastProvider><MemoryRouter><VariantPicker open genericId="gen-sut-abs-braid-40-n1" userId="u-dentist" onClose={() => {}} onPick={() => {}} /></MemoryRouter></ToastProvider>)
    const sheet = await screen.findByTestId('variant-picker')
    const cards = await within(sheet).findAllByTestId('variant-card')
    expect(cards.map((c) => c.textContent).join(' ')).toMatch(/Vicryl/)
    expect(cards.map((c) => c.textContent).join(' ')).toMatch(/Northfield/)
    expect(within(sheet).getByRole('group', { name: /USP/ })).toBeTruthy()
  })
  it('never offers "Any equivalent" for a medicine', async () => {
    render(<ToastProvider><MemoryRouter><VariantPicker open genericId="gen-la-mepi-3" userId="u-dentist" onClose={() => {}} onPick={() => {}} /></MemoryRouter></ToastProvider>)
    const sheet = await screen.findByTestId('variant-picker')
    await within(sheet).findAllByTestId('variant-card')
    expect(within(sheet).queryByTestId('any-equivalent')).toBeNull()
    expect(within(sheet).getByText(/Only this exact one/)).toBeTruthy()
  })
})

describe('dentist and nurse', () => {
  it('searching a brand and tapping it asks "Which one?"', async () => {
    setCurrentUser('u-dentist')
    render(<ToastProvider><MemoryRouter><RequestPage /></MemoryRouter></ToastProvider>)
    fireEvent.change(await screen.findByLabelText('Search items'), { target: { value: 'venus diamond' } })
    const rows = await screen.findAllByRole('button', { name: /Venus Diamond/ })
    fireEvent.click(rows[0])
    expect(await screen.findByTestId('variant-picker')).toBeTruthy()
  })
  it('the nurse sees what the dentist allows instead, and where it is', async () => {
    setCurrentUser('u-nurse')
    await startRoomCheck('rq-v6-1')
    await routeToCupboard('rq-v6-1')
    wrap(<RequestFlow />, '/requests/rq-v6-1', '/requests/:id')
    const list = await screen.findByTestId('equivalents')
    expect(list.textContent).toMatch(/Venus Diamond A2 \(asked for\)/)
    expect(list.textContent).toMatch(/None on this site/)
    expect(list.textContent).toMatch(/Gradia Direct A2/)
  })
})

describe('catalogue screens', () => {
  it('product page: codes by level, offers per unit with Demo, one primary action', async () => {
    setCurrentUser('u-dentist')
    const { container } = wrap(<ProductPage />, `/product/${pidV6('gd-a2')}`, '/product/:id')
    await screen.findByTestId('product-page')
    await screen.findByTestId('offers')
    await screen.findByRole('button', { name: /Make this my usual/ })
    expect(container.textContent).toMatch(/GTIN · Box of 20/)
    expect(container.textContent).toMatch(/REF/)
    demoOnEveryPrice(container)
    await onePrimary(container)
    expect(screen.getByRole('button', { name: /Make this my usual/ })).toBeTruthy()
  })
  it('catalogue: rails, Demo on every price, one primary action for a manager', async () => {
    setCurrentUser('u-pm')
    const { container } = wrap(<Catalogue />)
    await screen.findByTestId('catalogue-list')
    await waitFor(() => expect(container.querySelectorAll('.unit-price').length).toBeGreaterThan(3))
    demoOnEveryPrice(container)
    await onePrimary(container)
    expect(screen.getByText('Changes to check')).toBeTruthy()
    expect(screen.getByText('Prices going stale')).toBeTruthy()
  })
  it('data sources: real suppliers wait for Rohit and cannot be approved; an owner approves a demo one', async () => {
    setCurrentUser('u-owner')
    const { container } = wrap(<DataSourcesPage />)
    await screen.findByText('Waiting for Rohit')
    const rohit = screen.getByText('Waiting for Rohit').closest('section')!
    expect(rohit.textContent).toMatch(/Henry Schein/)
    expect(within(rohit).queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Approve' }).length).toBeGreaterThan(0)
    await onePrimary(container)
  })
  it('import wizard: Northfield demo file, read, match report', async () => {
    setCurrentUser('u-pm')
    wrap(<ImportWizard />)
    fireEvent.click(await screen.findByRole('button', { name: /Northfield Dental Supply \(demo\)/ }))
    fireEvent.click(await screen.findByRole('button', { name: /Northfield Dental Supply \(demo\): price file/ }))
    const csv = 'Supplier code,Description,Manufacturer,Manufacturer REF,GTIN,Units per pack,Price ex VAT\nNF-1,Gradia Direct A2 compule,GC,,,20,41.00\nNF-2,Brand new thing,Demo,,,1,3.00\n'
    fireEvent.change(await screen.findByTestId('import-file-input'), { target: { files: [new File([csv], 'nf.csv', { type: 'text/csv' })] } })
    await screen.findByText('nf.csv chosen')
    fireEvent.click(await screen.findByRole('button', { name: /Next: check the columns/ }))
    fireEvent.click(await screen.findByRole('button', { name: /Read the file/ }))
    expect(await screen.findByTestId('preview', {}, { timeout: 4000 })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Match with the catalogue/ }))
    const report = await screen.findByTestId('match-report', {}, { timeout: 4000 })
    expect(report.textContent).toMatch(/New to the catalogue/)
    expect(screen.getByRole('button', { name: /Apply \d+ matched prices/ })).toBeTruthy()
  })
  it('a source waiting for approval keeps its rows in staging', async () => {
    setCurrentUser('u-pm')
    wrap(<ImportWizard />)
    fireEvent.click(await screen.findByRole('button', { name: /Apex Implant Co/ }))
    fireEvent.click(await screen.findByRole('button', { name: /Apex Implant Co. \(demo\): price file/ }))
    expect(await screen.findByText(/Waiting for approval of this source/)).toBeTruthy()
  })
  it('changes to check: one decision at a time', async () => {
    setCurrentUser('u-pm')
    const imp = await startImport({ dataSourceId: 'ds-demo-nf', supplierId: 'sup-nf', fileName: 'x.csv', format: 'supplier_file' })
    await stageRows(imp.id, [
      { rowNo: 2, sku: 'Z1', description: 'Gradia Direct A2 compule 20 pack', manufacturer: 'GC', pricePence: 4100 },
      { rowNo: 3, sku: 'Z2', description: 'Venus Diamond A3 compule', manufacturer: 'Kulzer', pricePence: 5000 },
    ], [])
    await matchImport(imp.id)
    const open = await db.matchSuggestions.where('status').equals('open').count()
    expect(open).toBeGreaterThan(0)
    const { container } = wrap(<CatalogueChanges />)
    await screen.findByTestId('change-row')
    expect(container.querySelectorAll('[data-testid="change-row"]').length).toBe(1)
    await onePrimary(container)
    fireEvent.click(container.querySelector('.action-bar button')!)
    await waitFor(async () => expect(await db.matchSuggestions.where('status').equals('open').count()).toBe(open - 1))
  })
  it('my usual products lists the needs with more than one brand', async () => {
    setCurrentUser('u-dentist')
    wrap(<UsualProducts />)
    const page = await screen.findByTestId('usual-products')
    await waitFor(() => expect(page.textContent).toMatch(/Universal composite, A2, compule/))
    expect(page.textContent).toMatch(/Venus Diamond A2/)
  })
})
