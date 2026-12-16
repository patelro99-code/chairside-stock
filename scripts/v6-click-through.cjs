// v6 click-through at 390x844 (demo data only), plus one desktop catalogue shot. Takes the screenshots for
// docs/v6-branded-catalogue.md. Needs the dev server of this branch on 5199 and the dry-run file from
//   DRY_RUN_OUT=/tmp/dryrun npx vitest run src/test/v6-dry-run.test.ts
// Run: node scripts/v6-click-through.cjs /tmp/v6 /tmp/dryrun/synthetic-distributor-5000.csv
const { chromium } = require('playwright')
const OUT = process.argv[2] || '/tmp/v6'
const FILE = process.argv[3] || '/tmp/dryrun/synthetic-distributor-5000.csv'
require('fs').mkdirSync(OUT, { recursive: true })
const BASE = 'http://localhost:5199/#'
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
  const shot = async (name, page = p) => {
    await page.waitForTimeout(500)
    const h = await page.addStyleTag({ content: '.toast{display:none!important}' })
    await page.screenshot({ path: `${OUT}/${name}.png` }); log('screenshot', name)
    await h.evaluate((n) => n.remove())
  }
  const as = async (id, path = '/', page = p) => {
    await page.goto(`${BASE}/`); await page.waitForSelector('select[aria-label="Signed in as"]')
    await page.selectOption('select[aria-label="Signed in as"]', id); await page.waitForTimeout(700)
    await page.goto(`${BASE}${path}`); await page.waitForTimeout(1000)
  }
  await p.goto(`${BASE}/`); await p.waitForSelector('select[aria-label="Signed in as"]')

  if (step('picker')) {
    await as('u-dentist', '/request')
    await p.getByLabel('Search items').fill('venus diamond')
    await p.getByRole('button', { name: /Venus Diamond/ }).first().click()
    await p.getByTestId('variant-picker').waitFor()
    await shot('01-dentist-picker-composite')
    await p.keyboard.press('Escape'); await p.waitForTimeout(300)
    await as('u-dentist', '/request')
    await p.getByLabel('Search items').fill('vicryl')
    await p.getByRole('button', { name: /Vicryl 4-0 3\/8/ }).first().click()
    await p.getByTestId('variant-picker').waitFor()
    await shot('02-dentist-picker-sutures')
  }

  if (step('product')) {
    await as('u-dentist', '/product/prod-v6-gd-a2')
    await shot('03-product-page')
  }

  if (step('nurse')) {
    await as('u-nurse', '/requests/rq-v6-1')
    // Walk the request to the cupboard step, where the allowed equivalents show.
    for (let i = 0; i < 3; i++) {
      if (await p.getByTestId('equivalents').count()) break
      const btn = p.getByRole('button', { name: /I'm on it|Not here|cupboard/ }).first()
      if (await btn.count()) { await btn.click(); await p.waitForTimeout(600) } else break
    }
    await p.getByTestId('equivalents').waitFor({ timeout: 5000 })
    await shot('04-nurse-any-equivalent')
  }

  if (step('endcheck')) {
    await as('u-nurse', '/today')
    await p.locator('.appt', { hasText: /Composite/ }).first().getByRole('button', { name: 'Done', exact: true }).click()
    await p.locator('.v-sheet').waitFor()
    await p.locator('.v-sheet').evaluate((e) => { e.scrollTop = 0 })
    await shot('05-end-check-equivalent-used')
    const insteadShown = await p.locator('.v-instead').count()
    log('instead lines', insteadShown)
  }

  if (step('import')) {
    await as('u-pm', '/catalogue/import')
    await p.getByRole('button', { name: /Northfield Dental Supply \(demo\)/ }).first().click()
    await p.getByRole('button', { name: /Northfield Dental Supply \(demo\): price file/ }).click()
    await p.getByTestId('import-file-input').setInputFiles(FILE)
    await p.getByRole('button', { name: /Next: check the columns/ }).click()
    const t0 = Date.now()
    await p.getByRole('button', { name: /Read the file/ }).click()
    await p.getByTestId('preview').waitFor({ timeout: 60000 })
    const t1 = Date.now()
    await p.getByRole('button', { name: /Match with the catalogue/ }).click()
    await p.getByTestId('match-report').waitFor({ timeout: 120000 })
    const t2 = Date.now()
    log(`browser timings: read ${(t1 - t0) / 1000}s, match ${(t2 - t1) / 1000}s`)
    require('fs').writeFileSync(`${OUT}/browser-timings.json`, JSON.stringify({ readSeconds: (t1 - t0) / 1000, matchSeconds: (t2 - t1) / 1000 }))
    await p.evaluate(() => window.scrollTo(0, 0))
    await shot('06-import-match-report')
  }

  if (step('changes')) {
    await as('u-pm', '/catalogue/changes')
    await shot('07-manager-changes-to-check')
  }

  if (step('sources')) {
    await as('u-owner', '/data-sources')
    await shot('08-data-sources')
  }

  if (step('desktop')) {
    const d = await ctx.newPage()
    await d.setViewportSize({ width: 1440, height: 900 })
    await as('u-pm', '/catalogue', d)
    await shot('09-desktop-catalogue', d)
  }

  if (errors.length) console.log('page errors:', errors)
  await b.close()
})()
