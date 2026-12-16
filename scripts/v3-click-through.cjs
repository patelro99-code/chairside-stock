// v3 click-through at 390x844: clinic sends, supplier accepts and proposes a swap, manager accepts,
// supplier dispatches with lots, nurse books in from the ASN, supplier invoices, invoice matches.
const { chromium } = require('playwright')
const OUT = process.argv[2] || "/tmp/v3-shots"
require("fs").mkdirSync(OUT, { recursive: true })
const BASE = 'http://localhost:5199/#'
const check = (body) => { let t = 0; for (let i = 0; i < body.length; i++) t += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1); return (10 - (t % 10)) % 10 }
const gtin = (n) => { const body = `509900${String(n).padStart(6, '0')}`; return `0${body}${check(body)}` }
const gs1 = (n, lot, yymmdd) => `(01)${gtin(n)}(17)${yymmdd}(10)${lot}`

;(async () => {
  const b = await chromium.launch()
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  const p = await ctx.newPage()
  await p.addInitScript(() => { for (const r of ['nurse', 'dentist', 'associate', 'manager', 'owner', 'finance']) localStorage.setItem(`cs.welcomed.${r}`, '1') })
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const log = (...a) => console.log('•', ...a)
  const shot = async (name) => {
    await p.waitForTimeout(400)
    const h = await p.addStyleTag({ content: '.toast{display:none!important}' })
    await p.screenshot({ path: `${OUT}/${name}.png` }); log('screenshot', name)
    await h.evaluate((n) => n.remove())
  }
  const as = async (id, path = '/') => {
    await p.goto(`${BASE}/`); await p.waitForSelector('select[aria-label="Signed in as"]')
    await p.selectOption('select[aria-label="Signed in as"]', id); await p.waitForTimeout(600)
    await p.goto(`${BASE}${path}`); await p.waitForTimeout(900)
  }
  const toast = async () => (await p.locator('.toast').first().innerText({ timeout: 4000 }).catch(() => '')).trim()
  const scan = async (code) => { await p.fill('input[aria-label="Barcode"]', code); await p.press('input[aria-label="Barcode"]', 'Enter'); await p.waitForTimeout(400) }

  await p.goto(`${BASE}/`)
  await p.waitForSelector('select[aria-label="Signed in as"]')

  // 1. Nurse: tomorrow's shortfall on Home, and the pick sheet
  await as('u-nurse', '/')
  await p.waitForSelector('[data-testid="readiness-card"]')
  log('nurse home:', (await p.locator('[data-testid="readiness-card"]').innerText()).split('\n')[0])
  await shot('01-nurse-home-shortfall')
  await as('u-nurse', '/tomorrow'); await shot('02-tomorrow')

  // 2. Clinic sends: the manager orders what's running low at the best price; bibs go to Northfield
  await as('u-pm', '/low')
  await p.getByRole('button', { name: /Order all \d+ at the best price/ }).click(); await p.waitForTimeout(1200)
  await as('u-pm', '/approve')
  const nfCard = p.locator('.s-card.suggest', { hasText: 'Northfield' }).first()
  log('approve card:', (await nfCard.innerText()).split('\n').slice(0, 3).join(' | '))
  await nfCard.getByRole('button', { name: 'Approve' }).click()
  await p.waitForSelector('.done-sub'); log('approved:', await p.locator('.done-sub').first().innerText())

  // 3. Supplier (Northfield) accepts, then proposes a swap
  await as('su-nf-rep', '/supplier')
  await shot('05-supplier-home')
  log('supplier home:', (await p.locator('[data-testid="supplier-home"]').innerText()).replace(/\n/g, ' | ').slice(0, 200))
  await p.goto(`${BASE}/supplier/orders`); await p.waitForTimeout(700)
  const card = p.locator('[data-testid="supplier-order-card"]', { hasText: 'Southbank' }).filter({ hasNotText: 'RDG-S-0008' }).first()
  const ref = (await card.locator('b').first().innerText()).split(' · ')[0]
  log('order for Northfield:', ref)
  await card.getByRole('button', { name: 'Accept' }).click(); await p.waitForTimeout(600)
  await p.getByRole('button', { name: 'Accept' }).click(); log('accept:', await toast()); await p.waitForTimeout(600)
  await p.getByRole('button', { name: "Can't supply something?" }).click()
  const form = p.locator('[data-testid="changes-form"]')
  const opt = await form.locator('select').nth(1).locator('option', { hasText: 'Blue patient bibs' }).getAttribute('value')
  await form.locator('select').nth(1).selectOption(opt)
  log('swap to:', await form.locator('select').nth(1).locator('option:checked').innerText())
  await form.locator('input').last().fill('Out of stock at our warehouse this week')
  await form.getByRole('button', { name: 'Send to the practice' }).click(); log('proposed:', await toast())

  // 4. Manager accepts the change
  await as('u-pm', '/')
  await p.waitForSelector('[data-testid="changes-card"]')
  log('changes card:', (await p.locator('[data-testid="changes-card"] .change-line').innerText()))
  await p.locator('[data-testid="changes-card"]').evaluate((n) => n.scrollIntoView({ block: 'center' }))
  await shot('07-changes-to-check')
  await p.locator('[data-testid="changes-card"]').getByRole('button', { name: 'Accept' }).click(); log('decided:', await toast())

  // 5. Supplier dispatches (Northfield: plain items; Apex: implants with lots, filled by scanning)
  await as('su-nf-rep', '/supplier/orders')
  await p.locator('[data-testid="supplier-order-card"]', { hasText: ref }).getByRole('button', { name: 'Dispatch' }).click(); await p.waitForTimeout(600)
  const dnf = p.locator('[data-testid="dispatch-form"]')
  await dnf.getByLabel('Tracking number').fill('DPD 1550 2290 41')
  await dnf.getByLabel('Tracking link').fill('https://track.example.com/DPD15502290')
  await dnf.getByRole('button', { name: 'Dispatch' }).click(); log('northfield dispatch:', await toast())

  await as('su-ax-rep', '/supplier/orders/po-8')
  await p.getByRole('button', { name: 'Accept' }).click(); log('apex accept:', await toast()); await p.waitForTimeout(600)
  const dax = p.locator('[data-testid="dispatch-form"]')
  await dax.getByLabel('Tracking number').fill('RM 4482 1190 GB')
  await dax.locator('select').first().selectOption('Royal Mail')
  await dax.getByLabel('Tracking link').fill('https://track.example.com/RM44821190')
  await dax.getByRole('button', { name: /Scan a box/ }).click(); await p.waitForTimeout(500)
  await scan(gs1(43, 'IMP24A117', '310630')); log('scan implant box:', await toast())
  await scan(gs1(45, 'CAP24B032', '300131')); log('scan cap box:', await toast())
  await scan(gs1(47, 'XG24C771', '280331')); log('scan bone box:', await toast())
  await dax.getByRole('button', { name: 'Stop scanning' }).click()
  await dax.locator('.dispatch-line').first().evaluate((n) => n.scrollIntoView({ block: 'start' }))
  await p.evaluate(() => window.scrollBy(0, -130))
  await shot('06-supplier-dispatch')
  await dax.getByRole('button', { name: 'Dispatch' }).last().click(); log('apex dispatch:', await toast())

  // 6. Nurse books in from the shipping notice (Southbank)
  await as('u-nurse2', '/')
  await p.selectOption('select[aria-label="Site"]', 'site-s').catch(() => {})
  await p.goto(`${BASE}/goods-in`); await p.waitForTimeout(900)
  await p.locator('button.todo', { hasText: 'Apex' }).first().click(); await p.waitForTimeout(700)
  await scan(gs1(43, 'IMP24A117', '310630')); await scan(gs1(43, 'IMP24A117', '310630'))
  await scan(gs1(45, 'CAP24B032', '300131')); await scan(gs1(45, 'CAP24B032', '300131'))
  await scan(gs1(47, 'XG24C771', '280331'))
  await p.evaluate(() => window.scrollTo(0, 0))
  await shot('04-goods-in-from-asn')
  const bookAx = p.getByRole('button', { name: /^Book in \d+ units$/ })
  log('apex book button:', await bookAx.innerText())
  await bookAx.click(); await p.waitForSelector('text=Booked in'); log('apex booked in')
  await shot('04b-goods-in-put-away')
  await p.goto(`${BASE}/goods-in`); await p.waitForTimeout(900)
  await p.locator('button.todo', { hasText: 'Northfield' }).first().click(); await p.waitForTimeout(700)
  await p.getByRole('button', { name: 'Everything matches the box' }).click(); await p.waitForTimeout(400)
  await p.getByRole('button', { name: /^Book in \d+ units$/ }).click(); await p.waitForSelector('text=Booked in'); log('northfield booked in')

  // 7. Supplier invoices; the invoice matches
  await as('su-nf-rep', '/supplier/orders')
  await p.locator('[data-testid="supplier-order-card"]', { hasText: ref }).getByRole('button', { name: 'Send invoice' }).click(); await p.waitForTimeout(600)
  await p.getByLabel('Invoice number').fill('NF-INV-30001')
  await p.getByRole('button', { name: 'Send invoice' }).last().click(); log('invoice:', await toast())
  await p.waitForTimeout(600)
  log('supplier view:', (await p.locator('main').innerText()).match(/NF-INV-30001[^\n]*/)?.[0])

  // 8. The practice's order page: the whole story on one timeline
  await as('u-pm', '/orders')
  const poId = await p.evaluate(async (r) => {
    const dbs = await indexedDB.databases(); const name = dbs.find((d) => d.name?.startsWith('chairside'))?.name ?? 'chairside'
    return await new Promise((res) => { const req = indexedDB.open(name); req.onsuccess = () => { const t = req.result.transaction('pos').objectStore('pos').getAll(); t.onsuccess = () => res(t.result.find((x) => x.ref === r)?.id) } })
  }, ref)
  await p.goto(`${BASE}/po/${poId}`); await p.waitForTimeout(900)
  log('timeline:', (await p.locator('[data-testid="order-timeline"]').innerText()).replace(/\n+/g, ' | ').slice(0, 900))
  log('invoice pill:', (await p.locator('.card', { hasText: 'Invoices' }).last().innerText()).replace(/\n/g, ' | '))
  await p.locator('.timeline-card').scrollIntoViewIfNeeded()
  await shot('03-order-timeline')

  console.log('PAGE ERRORS:', errors.length ? errors : 'none')
  await b.close()
})().catch((e) => { console.error('FAILED', e.message); process.exit(1) })
