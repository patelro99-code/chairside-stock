// v5 click-through at 390x844 (demo data). Takes the screenshots for docs/v5-chairside-flow.md and measures taps
// and seconds for the four chairside tasks. Clock fixed at 17:30 so tonight's card shows.
//   after:  dev server of this branch on 5199:  node scripts/v5-click-through.cjs after /tmp/v5/after
//   before: dev server of main on 5198:         node scripts/v5-click-through.cjs before /tmp/v5/before
// Seconds here are the app's own time under a script (a person adds reading and reaching time): see the write-up.
const { chromium } = require('playwright')
const MODE = process.argv[2] || 'after'
const OUT = process.argv[3] || `/tmp/v5/${MODE}`
require('fs').mkdirSync(OUT, { recursive: true })
const BASE = `http://localhost:${MODE === 'before' ? 5198 : 5199}/#`
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null
const step = (n) => !ONLY || ONLY.includes(n)

;(async () => {
  const b = await chromium.launch()
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  const p = await ctx.newPage()
  await p.clock.setFixedTime(new Date(new Date().toISOString().slice(0, 10) + 'T17:30:00'))
  await p.addInitScript(() => { for (const r of ['nurse', 'dentist', 'associate', 'manager', 'owner', 'finance', 'installer']) localStorage.setItem(`cs.welcomed.${r}`, '1') })
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const log = (...a) => console.log('•', ...a)
  const shot = async (name) => {
    await p.waitForTimeout(450)
    const h = await p.addStyleTag({ content: '.toast{display:none!important}' })
    await p.screenshot({ path: `${OUT}/${name}.png` }); log('screenshot', name)
    await h.evaluate((n) => n.remove())
  }
  const as = async (id, path = '/') => {
    await p.goto(`${BASE}/`); await p.waitForSelector('select[aria-label="Signed in as"]')
    await p.selectOption('select[aria-label="Signed in as"]', id); await p.waitForTimeout(700)
    await p.goto(`${BASE}${path}`); await p.waitForTimeout(1000)
  }
  // Read the demo database straight from IndexedDB (for barcode strings a handheld scanner would type).
  const idb = (store) => p.evaluate((s) => new Promise((res, rej) => {
    const r = indexedDB.open('chairside-stock')
    r.onsuccess = () => { const t = r.result.transaction(s).objectStore(s).getAll(); t.onsuccess = () => res(t.result); t.onerror = rej }
    r.onerror = rej
  }), store)
  const timings = []
  const timed = async (task, fn) => {
    let taps = 0
    const tap = async (loc) => { taps++; await loc.click() }
    const t0 = Date.now()
    await fn(tap, () => { taps++ })
    timings.push({ task, taps, seconds: +((Date.now() - t0) / 1000).toFixed(1) })
    log('timing', task, taps, 'taps')
  }

  await p.goto(`${BASE}/`); await p.waitForSelector('select[aria-label="Signed in as"]')

  if (step('nurse')) {
    await as('u-nurse', '/'); await p.evaluate(() => window.scrollTo(0, 0))
    await shot('01-nurse-today')
  }

  if (MODE === 'after' && step('chairside')) {
    // 2 taps: Done, No changes.
    await as('u-nurse', '/today')
    await timed('No-change appointment', async (tap) => {
      await tap(p.locator('.appt', { hasText: 'Composite filling' }).first().getByRole('button', { name: 'Done', exact: true }))
      await tap(p.getByRole('button', { name: 'No changes' }))
      await p.locator('.v-sheet').waitFor({ state: 'detached', timeout: 5000 })
    })
    // 3 taps: Done, One more, Save changes. Screenshot with the extra item.
    await timed('One extra item', async (tap) => {
      await tap(p.locator('.appt', { hasText: 'Molar root canal' }).first().getByRole('button', { name: 'Done', exact: true }))
      await tap(p.locator('.v-sheet').getByRole('button', { name: /^One more / }).first())
      await p.locator('.v-sheet').evaluate((e) => { e.scrollTop = 0 })
      await shot('02-end-check-one-extra')
      await tap(p.getByRole('button', { name: /Save changes/ }))
      await p.locator('.v-sheet').waitFor({ state: 'detached', timeout: 5000 })
    })
    // Implant placement: Done, scan the implant, scan the abutment (handheld scanner types the GS1 string), membrane not used, Save.
    const [products, batches] = await Promise.all([idb('products'), idb('batches')])
    const gs1 = (match, cat) => {
      const prod = products.find((x) => x.name.toLowerCase().includes(match) && (!cat || x.category === cat) && batches.some((bb) => bb.productId === x.id && bb.expiry && !bb.recalled && bb.expiry > new Date().toISOString().slice(0, 10)))
      const bt = batches.find((bb) => bb.productId === prod.id && bb.expiry && !bb.recalled && bb.expiry > new Date().toISOString().slice(0, 10))
      return `(01)${prod.gtin}(17)${bt.expiry.slice(2, 4)}${bt.expiry.slice(5, 7)}${bt.expiry.slice(8, 10)}(10)${bt.lot}`
    }
    await timed('Implant placement, 2 scans', async (tap, scanned) => {
      await tap(p.locator('.appt', { hasText: 'Implant placement' }).first().getByRole('button', { name: 'Done', exact: true }))
      const sheet = p.locator('.v-sheet')
      for (const [label, match, cat] of [['implant', 'implant', 'implant'], ['healing abutment', 'healing abutment']]) {
        const row = sheet.locator('.end-row.trace', { hasText: new RegExp(`Scan the ${label}`, 'i') }).first()
        await tap(row.getByRole('button', { name: 'Scan' }))
        await row.getByLabel('Barcode').fill(gs1(match, cat)); scanned() // the scan itself counts as one action
        await row.getByLabel('Barcode').press('Enter')
        await p.waitForTimeout(500)
        const anyway = sheet.getByRole('button', { name: 'Use it anyway' })
        if (await anyway.count()) await tap(anyway.first())
      }
      const membrane = sheet.locator('.end-row.trace', { hasText: /membrane/i }).first()
      if (await membrane.count()) await tap(membrane.getByRole('button', { name: 'Not used today' }))
      const save = sheet.getByRole('button', { name: /No changes|Save changes/ }).first()
      await tap(save)
      await p.locator('.v-sheet').waitFor({ state: 'detached', timeout: 5000 }).catch(() => log('implant sheet still open:', errors.slice(-1)))
    })
  }

  if (MODE === 'after' && step('shelf')) {
    await as('u-nurse', '/shelves')
    await timed('Weekly shelf check (one shelf)', async (tap) => {
      await tap(p.getByRole('link', { name: 'Weekly check' }).first())
      await p.getByRole('button', { name: /Looks right/ }).waitFor()
      await shot('03-weekly-shelf-check')
      await tap(p.getByRole('button', { name: /Looks right/ }))
      await p.waitForTimeout(400)
    })
  }

  if (MODE === 'after' && step('tonight')) {
    await as('u-pm', '/'); await p.getByTestId('tonight-card').first().waitFor({ timeout: 5000 }).catch(() => {})
    await p.locator('.s-card', { hasText: /Tomorrow/ }).first().scrollIntoViewIfNeeded().catch(() => {})
    await shot('04-tonight-card')
  }

  if (MODE === 'after' && step('tray')) {
    await as('u-pm', '/settings')
    const sw = p.getByRole('button', { name: /Check the tray with a photo/ })
    if ((await sw.getAttribute('aria-pressed')) !== 'true') await sw.click()
    await as('u-nurse', '/today')
    const card = p.locator('.appt', { hasText: 'Crown fit' }).first()
    await card.getByRole('button', { name: /Check the tray with a photo/ }).click()
    await p.getByRole('button', { name: /Use a sample photo/ }).first().click()
    await p.waitForTimeout(1500)
    await shot('05-tray-suggestion')
    log('tray says:', (await p.locator('.v-sheet').innerText()).replace(/\n/g, ' | ').slice(0, 240))
    await as('u-pm', '/settings'); await p.getByRole('button', { name: /Check the tray with a photo/ }).click()
  }

  if (step('dentist')) {
    await as('u-dentist', '/request')
    if (MODE === 'after') {
      await p.getByRole('button', { name: 'Endodontic' }).click()
      const tiles = p.locator('.pick-tile'); await tiles.nth(0).click(); await tiles.nth(1).click()
    }
    await shot('06-dentist-basket')
  }

  if (step('track')) {
    await as('u-pm', MODE === 'after' ? '/track' : '/orders')
    await shot('07-manager-order-tracking')
  }

  if (step('approve')) {
    await as('u-pm', '/low')
    const order = p.getByRole('button', { name: /^Order/ })
    if (await order.count()) { await order.click(); await p.waitForTimeout(2500) }
    await as('u-pm', '/approve')
    await shot('08-manager-approve-basket')
  }

  if (step('command')) {
    await p.setViewportSize({ width: 1440, height: 900 })
    await as('u-pm', '/command')
    await shot('09-desktop-command')
    await p.setViewportSize({ width: 390, height: 844 })
  }

  require('fs').writeFileSync(`${OUT}/timings.json`, JSON.stringify(timings, null, 2))
  console.log(JSON.stringify(timings))
  if (errors.length) console.log('page errors:', errors)
  await b.close()
})()
