// v7 click-through at 390x844 (demo data only): the "Check live prices" links on the product page.
// Needs the dev server of this branch on 5199. Run: node scripts/v7-click-through.cjs /tmp/v7
// It never opens the supplier links themselves; it only reads their addresses.
const { chromium } = require('playwright')
const OUT = process.argv[2] || '/tmp/v7'
require('fs').mkdirSync(OUT, { recursive: true })
const BASE = 'http://localhost:5199/#'

;(async () => {
  const b = await chromium.launch()
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  const p = await ctx.newPage()
  await p.addInitScript(() => { for (const r of ['nurse', 'dentist', 'associate', 'manager', 'owner', 'finance', 'installer']) localStorage.setItem(`cs.welcomed.${r}`, '1') })
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.goto(`${BASE}/`); await p.waitForSelector('select[aria-label="Signed in as"]')
  for (const [user, prod, name] of [['u-dentist', 'prod-v6-gd-a2', '01-product-live-links-composite'], ['u-dentist', 'prod-v6-vicryl-40-n1', '02-product-live-links-suture'], ['u-dentist', 'prod-19', '03-product-live-links-implant']]) {
    await p.selectOption('select[aria-label="Signed in as"]', user); await p.waitForTimeout(500)
    await p.goto(`${BASE}/product/${prod}`); await p.waitForTimeout(1200)
    const list = p.getByTestId('live-links')
    if (!(await list.count())) { console.log('• no links on', prod); continue }
    await p.getByRole('heading', { name: 'Check live prices' }).scrollIntoViewIfNeeded()
    await p.getByRole('heading', { name: 'Check live prices' }).evaluate((h) => h.scrollIntoView({ block: 'start' }))
    await p.evaluate(() => window.scrollBy(0, -90))
    await p.waitForTimeout(400)
    await p.screenshot({ path: `${OUT}/${name}.png` })
    const hrefs = await list.locator('a').evaluateAll((as) => as.map((a) => `${a.textContent.trim()} -> ${a.getAttribute('href')}`))
    console.log('•', name); for (const h of hrefs) console.log('   ', h)
    await p.goto(`${BASE}/`); await p.waitForSelector('select[aria-label="Signed in as"]')
  }
  console.log('errors:', errors.length ? errors : 'none')
  await b.close()
})()
