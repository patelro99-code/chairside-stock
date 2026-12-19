// v8 click-through at 390x844 (demo data only): the supplier order portal by role, live tracking, and the
// practice's side. Takes the screenshots for docs/v8-supplier-order-portal.md.
// Needs the dev server of this branch on 5199.  Run: node scripts/v8-click-through.cjs /tmp/v8
const { chromium } = require('playwright')
const OUT = process.argv[2] || '/tmp/v8'
require('fs').mkdirSync(OUT, { recursive: true })
const BASE = 'http://localhost:5199/#'

;(async () => {
  const b = await chromium.launch()
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  const p = await ctx.newPage()
  await p.addInitScript(() => { for (const r of ['nurse', 'dentist', 'associate', 'manager', 'owner', 'finance', 'installer']) localStorage.setItem(`cs.welcomed.${r}`, '1') })
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const shot = async (name, full = false) => {
    await p.waitForTimeout(600)
    const h = await p.addStyleTag({ content: '.toast{display:none!important}' })
    await p.screenshot({ path: `${OUT}/${name}.png`, fullPage: full }); console.log('• screenshot', name)
    await h.evaluate((n) => n.remove())
  }
  const as = async (id, path = '/') => {
    await p.goto(`${BASE}/`); await p.waitForSelector('select[aria-label="Signed in as"]')
    await p.selectOption('select[aria-label="Signed in as"]', id); await p.waitForTimeout(700)
    await p.goto(`${BASE}${path}`); await p.waitForTimeout(1000)
  }

  await as('su-nf-desk', '/supplier/orders/po-7')
  await shot('01-order-desk-accept', true)
  await p.getByRole('button', { name: 'Accept', exact: true }).click(); await p.waitForTimeout(600)
  await shot('02-order-desk-waiting-for-warehouse', true)

  await as('su-nf-wh', '/supplier/orders/po-7')
  await shot('03-warehouse-no-prices', true)
  await p.getByRole('button', { name: 'Dispatch', exact: true }).click(); await p.waitForTimeout(800)
  await shot('04-warehouse-tracking', true)
  await p.getByRole('button', { name: 'In transit' }).click(); await p.waitForTimeout(500)
  await p.getByRole('button', { name: 'Delayed', exact: true }).click()
  await p.getByLabel('Reason for the practice').fill('Missed the courier collection')
  await shot('05-warehouse-delay-form', true)
  await p.getByRole('button', { name: 'Tell the practice' }).click(); await p.waitForTimeout(600)

  await as('u-pm', '/po/po-7')
  await shot('06-practice-timeline-delay', true)
  await as('u-pm', '/')
  await shot('07-manager-home-tracker')

  await as('su-nf-wh', '/supplier/orders/po-7')
  await p.getByRole('button', { name: 'Out for delivery' }).click(); await p.waitForTimeout(500)
  await p.getByRole('button', { name: 'Delivered', exact: true }).click(); await p.waitForTimeout(500)
  await as('su-nf-bill', '/supplier/orders/po-7')
  await shot('08-billing-invoice', true)
  await as('su-nf-admin', '/supplier/more')
  await shot('09-admin-team', true)
  await as('u-pm', '/expiry')
  await shot('10-use-it-before-it-expires')
  await as('u-pm', '/settings')
  await p.getByTestId('sign-out-card').scrollIntoViewIfNeeded()
  await shot('11-sign-out-clear-device')

  if (errors.length) { console.log('PAGE ERRORS', errors); process.exitCode = 1 }
  await b.close()
})()
