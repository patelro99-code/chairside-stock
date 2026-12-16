// v4 click-through at 390x844 (demo data, the demo stand-in for photo checks):
// start choice -> install day -> installer photographs a shelf (sample photo) -> review -> confirm -> install report;
// as-you-go first-scan level prompt; a learned level suggestion accepted; identify by photo in Scan.
// Run with the dev server on 5199: node scripts/v4-click-through.cjs /tmp/v4-shots
const { chromium } = require('playwright')
const OUT = process.argv[2] || '/tmp/v4-shots'
require('fs').mkdirSync(OUT, { recursive: true })
const BASE = 'http://localhost:5199/#'
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null

;(async () => {
  const b = await chromium.launch()
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
  const p = await ctx.newPage()
  await p.addInitScript(() => { for (const r of ['nurse', 'dentist', 'associate', 'manager', 'owner', 'finance', 'installer']) localStorage.setItem(`cs.welcomed.${r}`, '1') })
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('dialog', (d) => d.accept(d.type() === 'prompt' ? d.defaultValue() || 'Store room' : undefined))
  const log = (...a) => console.log('•', ...a)
  const shot = async (name, full = false, keepToast = false) => {
    await p.waitForTimeout(keepToast ? 150 : 500)
    const h = await p.addStyleTag({ content: (keepToast ? '.x{}' : '.toast{display:none!important}') + (full ? '.bottomnav{display:none!important}.sticky-bottom{position:static!important}' : '') })
    await p.screenshot({ path: `${OUT}/${name}.png`, fullPage: full }); log('screenshot', name)
    await h.evaluate((n) => n.remove())
  }
  const as = async (id, path = '/') => {
    await p.goto(`${BASE}/`); await p.waitForSelector('select[aria-label="Signed in as"]')
    await p.selectOption('select[aria-label="Signed in as"]', id); await p.waitForTimeout(700)
    await p.goto(`${BASE}${path}`); await p.waitForTimeout(900)
  }
  const toast = async () => (await p.locator('.toast').first().innerText({ timeout: 4000 }).catch(() => '')).trim()
  const step = (name) => !ONLY || ONLY.includes(name)

  await p.goto(`${BASE}/`)
  await p.waitForSelector('select[aria-label="Signed in as"]')

  if (step('learn')) {
    // A learned level suggestion on the manager's Home, accepted.
    await as('u-pm', '/')
    const card = p.locator('.s-card', { hasText: 'New level suggested' }).first()
    await card.waitFor({ timeout: 8000 })
    log('suggestion:', (await card.innerText()).replace(/\n/g, ' | ').slice(0, 200))
    await shot('05-level-suggestion')
    await card.getByRole('button', { name: 'Accept' }).click(); await p.waitForTimeout(300)
    await shot('06-level-suggestion-accepted', false, true)
    log('accept ->', await toast())
  }

  if (step('identify')) {
    // Identify by photo: the nurse's Scan offers a photo after 3 seconds with no barcode.
    await as('u-nurse', '/scan')
    await p.waitForTimeout(3600)
    await p.getByRole('button', { name: /No barcode\? Take a photo instead/ }).waitFor({ timeout: 4000 })
    await p.getByRole('button', { name: /Sample: A box of gloves/ }).click()
    await p.getByText('Which one is it?').waitFor({ timeout: 8000 })
    await shot('07-identify-by-photo')
    log('matches:', (await p.locator('.match b').allInnerTexts()).join(' | '))
    await p.locator('.match').first().click(); await p.waitForTimeout(1000)
    log('after pick:', (await p.locator('main').innerText()).split('\n').slice(0, 4).join(' | '))
    await shot('08-identify-picked')
  }

  if (step('install')) {
    // 1. Empty practice: the manager sees the start choice.
    await as('u-pm', '/settings')
    await p.getByRole('button', { name: 'Start an empty demo practice' }).click(); await p.waitForTimeout(1500)
    await as('u-pm', '/')
    await p.getByText('How do you want to start?').first().waitFor({ timeout: 5000 }).catch(() => undefined)
    await shot('01-start-choice')
    await p.getByRole('button', { name: /Book an install day/ }).click(); await p.waitForTimeout(400)
    await p.getByRole('button', { name: /Our installers/ }).click(); await p.waitForTimeout(1200)
    log('after start:', (await p.locator('h1').first().innerText()).trim())

    // 2. Installer: add a room, a cupboard, a shelf; photograph the shelf with a sample photo; review; confirm.
    await as('inst-robin', '/install')
    if (process.env.DEBUG) console.log((await p.locator('body').innerText()).slice(0, 800))
    await p.getByRole('button', { name: 'Add a room' }).click(); await p.waitForTimeout(700)
    if (process.env.DEBUG) console.log((await p.locator('body').innerText()).slice(0, 800))
    await p.locator('.todo', { hasText: 'Surgery 1' }).first().click(); await p.waitForTimeout(700)
    await p.getByRole('button', { name: 'Add a cupboard' }).click(); await p.waitForTimeout(700)
    await p.getByRole('button', { name: '+ shelf' }).first().click(); await p.waitForTimeout(700)
    await p.locator('.todo', { hasText: 'Shelf 1' }).first().click(); await p.waitForTimeout(900)
    await shot('02-install-capture')
    await p.getByRole('button', { name: /Sample: Gloves, masks and bibs/ }).click(); await p.waitForTimeout(900)
    await p.getByRole('button', { name: 'Use this photo' }).click()
    await p.waitForSelector('text=Confirm shelf', { timeout: 8000 })
    await p.waitForTimeout(1200)
    await shot('03-install-review', true)
    log('review lines:', (await p.locator('.line-card b').allInnerTexts()).join(' | '))
    // Try to confirm with a "check this" line untouched, if there is one.
    const checks = p.locator('.line-card', { has: p.locator('.conf.check') })
    if (await checks.count()) {
      await p.getByRole('button', { name: 'Confirm shelf' }).click(); log('confirm with unchecked line ->', await toast())
      await checks.first().getByRole('button', { name: /More:/ }).click()
    }
    for (const unknown of await p.locator('.line-card', { hasText: 'Unlabelled' }).all()) await unknown.getByRole('button', { name: 'Not this' }).click()
    await p.getByRole('button', { name: 'Confirm shelf' }).click(); await p.waitForTimeout(1000)
    log('confirm ->', await toast())

    // 3. Install report, as the manager (values shown).
    await as('u-pm', '/install/report')
    await shot('04-install-report', true)
  }

  if (step('asyougo')) {
    // As you go: empty practice, start now; the nurse scans gloves, taps Done, and is asked once how many to keep.
    await as('u-pm', '/settings')
    await p.getByRole('button', { name: 'Start an empty demo practice' }).click(); await p.waitForTimeout(1500)
    await as('u-pm', '/')
    await p.getByRole('button', { name: /Start now and set levels as you go/ }).click(); await p.waitForTimeout(400)
    await p.getByRole('button', { name: /Let the app learn them|We will/ }).first().click(); await p.waitForTimeout(1000)
    await as('u-nurse', '/scan')
    await p.fill('input[aria-label="Barcode"]', '05099000000016'); await p.press('input[aria-label="Barcode"]', 'Enter'); await p.waitForTimeout(900)
    await p.getByRole('button', { name: 'Done' }).click(); await p.waitForTimeout(1200)
    await p.locator('.sheet').waitFor({ timeout: 5000 })
    await shot('09-as-you-go-prompt')
    log('prompt:', (await p.locator('.sheet').innerText()).replace(/\n/g, ' | '))
  }

  log('page errors:', errors.length ? errors : 'none')
  await b.close()
})()
