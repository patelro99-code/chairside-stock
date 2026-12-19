// v8 screens: the supplier portal looks different to each role, and tracking is one big button.
// The supplier boundary still holds: nothing under src/supplier/ imports src/lib/db (checked in v3-screens).

import { beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { setCurrentUser } from '../lib/repo'
import { ToastProvider } from '../components/ui'
import { acknowledgeOrder, dispatchWithAsn, listOrders } from '../lib/supplierPortal'
import { isoDay } from '../lib/readiness'
import { SupplierApp } from '../supplier/SupplierApp'
import type { SupplierUser } from '../lib/types'

let n = 0
beforeEach(async () => {
  cleanup()
  try { localStorage.clear() } catch { /* ignore */ }
  useDatabase(`v8ui-${n++}`)
  await seedDemo(true)
})

async function portal(userId: string, at: string) {
  await setCurrentUser(userId)
  const user = (await db.supplierUsers.get(userId)) as SupplierUser
  return render(<ToastProvider><MemoryRouter initialEntries={[at]}><SupplierApp user={user} switcher={null} /></MemoryRouter></ToastProvider>)
}

describe('v8 supplier screens', () => {
  it('the warehouse sees what to pack and no money anywhere, and has no Catalogue tab', async () => {
    await setCurrentUser('su-nf-desk')
    await acknowledgeOrder('po-7', isoDay(2))
    const view = await portal('su-nf-wh', '/supplier/orders/po-7')
    await screen.findByTestId('dispatch-form', {}, { timeout: 3000 })
    expect(view.container.textContent).not.toMatch(/£/)
    expect(view.container.textContent).not.toMatch(/Can't supply something/)
    await waitFor(() => expect(view.container.querySelector('nav')!.textContent).not.toMatch(/Catalogue/))
  })

  it('the order desk sees prices and the accept step, and a waiting line once it is the warehouse\'s turn', async () => {
    const view = await portal('su-nf-desk', '/supplier/orders/po-7')
    await screen.findByText('Accept', {}, { timeout: 3000 })
    expect(view.container.textContent).toMatch(/£/)
    fireEvent.click(screen.getByText('Accept'))
    await screen.findByText('Waiting for your warehouse to dispatch', {}, { timeout: 3000 })
    expect(view.container.querySelector('[data-testid="dispatch-form"]')).toBeNull()
  })

  it('tracking: one primary button for the next step, and a delay asks for a date and a reason', async () => {
    await setCurrentUser('su-nf-desk')
    await acknowledgeOrder('po-7', isoDay(2))
    await setCurrentUser('su-nf-wh')
    const o = (await listOrders()).find((x) => x.id === 'po-7')!
    const { asn } = await dispatchWithAsn('po-7', { carrier: 'DPD', expectedDate: isoDay(2), lines: o.lines.map((l) => ({ supplierItemId: l.supplierItemId, units: l.units })) })
    await portal('su-nf-wh', '/supplier/orders/po-7')
    const card = await screen.findByTestId('shipment-card', {}, { timeout: 3000 })
    expect([...card.querySelectorAll('button.xl.primary')].map((b) => b.textContent)).toEqual(['In transit'])
    fireEvent.click(screen.getByText('In transit'))
    await waitFor(async () => expect((await db.shipmentEvents.where('asnId').equals(asn.id).toArray()).map((e) => e.kind).sort()).toEqual(['dispatched', 'in_transit']))
    await waitFor(() => expect([...screen.getByTestId('shipment-card').querySelectorAll('button.xl.primary')].map((b) => b.textContent)).toEqual(['Out for delivery']))
    fireEvent.click(screen.getByText('Delayed'))
    const send = await screen.findByText('Tell the practice')
    expect((send as HTMLButtonElement).disabled).toBe(true) // no reason yet
    fireEvent.change(screen.getByLabelText('Reason for the practice'), { target: { value: 'Missed the collection' } })
    fireEvent.click(send)
    await waitFor(async () => expect((await db.shipmentEvents.where('asnId').equals(asn.id).toArray()).some((e) => e.kind === 'delayed' && e.note === 'Missed the collection')).toBe(true))
  })

  it('only the admin gets the team card', async () => {
    const admin = await portal('su-nf-admin', '/supplier/more')
    const team = await screen.findByTestId('supplier-team', {}, { timeout: 3000 })
    expect(team.querySelectorAll('select')).toHaveLength(5)
    admin.unmount()
    const desk = await portal('su-nf-desk', '/supplier/more')
    await screen.findByText('You')
    await new Promise((r) => setTimeout(r, 200))
    expect(desk.container.querySelector('[data-testid="supplier-team"]')).toBeNull()
  })
})
