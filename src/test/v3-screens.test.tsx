// Milestone 5 screens: the readiness card, "Changes to check" and goods-in from an ASN each put one big button in front of you.
// Plus the supplier boundary: nothing under src/supplier/ may import src/lib/db.

import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { setCurrentUser } from '../lib/repo'
import { ToastProvider } from '../components/ui'
import { ReadinessCard, useReadiness } from '../simple/Tomorrow'
import { ChangesCard, useChanges } from '../components/Changes'
import { GoodsIn } from '../pages/GoodsIn'
import { acknowledgeOrder, dispatchWithAsn, listOrders, proposeChanges } from '../lib/supplierPortal'
import { isoDay } from '../lib/readiness'
import { SupplierApp } from '../supplier/SupplierApp'
import type { SupplierUser } from '../lib/types'

let n = 0
beforeEach(async () => {
  cleanup()
  try { localStorage.clear() } catch { /* ignore */ }
  useDatabase(`v3ui-${n++}`)
  await seedDemo(true)
})

const wrap = (ui: React.ReactNode, at = '/') => render(<ToastProvider><MemoryRouter initialEntries={[at]}>{ui}</MemoryRouter></ToastProvider>)

function Readiness() { const v = useReadiness('site-n'); return <ReadinessCard view={v} role="nurse" /> }
function Changes() { const c = useChanges(); return <ChangesCard changes={c} /> }

describe('v3 screens', () => {
  it('the readiness card names the shortfall and has one xl button', async () => {
    await setCurrentUser('u-nurse')
    wrap(<Readiness />)
    const card = await screen.findByTestId('readiness-card', {}, { timeout: 3000 })
    expect(card.textContent).toMatch(/short 1 healing abutment/)
    expect(card.querySelectorAll('button.xl.primary')).toHaveLength(1)
  })

  it('"Changes to check" shows one decision with Accept and Keep original as xl buttons, and Accept answers it', async () => {
    await setCurrentUser('su-nf-rep')
    const p = await acknowledgeOrder('po-7', isoDay(3))
    await proposeChanges('po-7', [{ kind: 'backorder', lineIndex: 0, proposed: { eta: isoDay(9) }, reason: 'Bibs arrive at our warehouse next week' }], p.version)
    await setCurrentUser('u-pm')
    wrap(<Changes />)
    const card = await screen.findByTestId('changes-card', {}, { timeout: 3000 })
    expect(card.textContent).toMatch(/Northfield can't send .* yet\. Back-ordered until/)
    expect([...card.querySelectorAll('button.xl')].map((b) => b.textContent)).toEqual(['Accept', 'Keep original'])
    fireEvent.click(screen.getByText('Accept'))
    await waitFor(async () => expect((await db.pos.get('po-7'))!.status).toBe('acknowledged'))
  })

  it('goods-in from an ASN: pick the shipment, lines pre-filled, put-away shelf in large type, one xl button', async () => {
    await setCurrentUser('su-nf-rep')
    await acknowledgeOrder('po-7', isoDay(2))
    const o = (await listOrders()).find((x) => x.id === 'po-7')!
    const { asn } = await dispatchWithAsn('po-7', { carrier: 'DPD', expectedDate: isoDay(2), lines: o.lines.map((l) => ({ supplierItemId: l.supplierItemId, units: l.units })) })
    await setCurrentUser('u-nurse')
    wrap(<Routes><Route path="/goods-in" element={<GoodsIn />} /></Routes>, '/goods-in')
    fireEvent.click(await screen.findByText(/Northfield Dental Supply · \d+ items/, {}, { timeout: 3000 }))
    const page = await screen.findByTestId('asn-goods-in')
    expect(page.querySelectorAll('[data-testid="put-away"]').length).toBe(2)
    const primary = () => [...page.querySelectorAll('button.xl.primary')]
    expect(primary().map((b) => b.textContent)).toEqual(['Everything matches the box'])
    fireEvent.click(primary()[0])
    await waitFor(() => expect(primary()[0].textContent).toMatch(/^Book in \d+ units$/))
    fireEvent.click(primary()[0])
    await screen.findByText('Booked in', {}, { timeout: 3000 })
    expect((await db.asns.get(asn.id))!.status).toBe('received')
    expect((await db.pos.get('po-7'))!.status).toBe('received')
  })

  it('the supplier portal sends any clinic route back to /supplier', async () => {
    await setCurrentUser('su-nf-rep')
    const user = (await db.supplierUsers.get('su-nf-rep')) as SupplierUser
    wrap(<SupplierApp user={user} switcher={null} />, '/approve')
    expect(await screen.findByTestId('supplier-home', {}, { timeout: 3000 })).toBeTruthy()
    expect((await screen.findByText(/new order to accept/)).textContent).toMatch(/1 new order to accept/)
  })
})

describe('supplier boundary', () => {
  it('no file under src/supplier/ imports src/lib/db', () => {
    const dir = resolve(process.cwd(), 'src/supplier')
    const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.(t|j)sx?$/.test(f))
    expect(files.length).toBeGreaterThan(3)
    for (const f of files) {
      const src = readFileSync(join(dir, f), 'utf8')
      const imports = [...src.matchAll(/(?:import|export)[^'"]*from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1] ?? m[2])
      for (const spec of imports) expect(spec, `${f} imports ${spec}`).not.toMatch(/(^|\/)lib\/db(\.ts)?$/)
    }
  })
})
