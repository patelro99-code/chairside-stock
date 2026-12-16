// Tray-check evaluation harness (v5 milestone 6), an extension of run.mjs.
//
// Renders synthetic used trays with Playwright for every standard kit (17 treatment types across five disciplines),
// varying angle, blur, lighting, clutter and what is missing, runs each through an adapter and the app's own tray
// code (parseTray, trayDecision with the 0.9 booking prior), and reports:
//   top-1 treatment accuracy (photo alone) and the decision after the prior,
//   a confusion matrix (true treatment × photo's top treatment),
//   presence precision and recall by item kind (kit item, traceable, instrument),
//   confident-but-wrong: the photo's top treatment is wrong with confidence >= 0.8,
//   the gate: top-1 >= 95% and confident-but-wrong < 1%, which a real provider must pass on consented real photos too.
//
// --adapter mock (default) is the demo stand-in: its numbers only prove the harness works. It is not a model.
// A real provider is refused here: no tray provider is wired (the server refuses op 'tray') and any paid run needs
// Rohit's go-ahead (A7).
// --demo also writes two sample tray photos to public/demo and adds them to src/lib/visionDemo.json.
//
// Usage: node scripts/vision-eval/tray.mjs [--per 6] [--seed 11] [--demo]
// Output: scripts/vision-eval/out/tray-report.json and tray-report.md (gitignored).

import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { hue } from './scenes.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? 'true' : all[i + 1]]] : acc), []))
const PER = Number(args.per ?? 6)
const SEED = Number(args.seed ?? 11)
const ADAPTER = args.adapter ?? 'mock'
const OUT = resolve(root, args.out ?? 'scripts/vision-eval/out')
mkdirSync(join(OUT, 'tray'), { recursive: true })
if (ADAPTER !== 'mock') { console.error('Refusing: no tray provider is wired, and a paid run needs Rohit\'s go-ahead (A7).'); process.exit(2) }

const vite = await createServer({ root, logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom' })
const kits = await vite.ssrLoadModule('/src/lib/kits.ts')
const tray = await vite.ssrLoadModule('/src/lib/tray.ts')
const mockMod = await vite.ssrLoadModule('/src/lib/visionMock.ts')
const chair = await vite.ssrLoadModule('/src/lib/seedChairside.ts')
const { sha256Hex } = await vite.ssrLoadModule('/src/lib/hash.ts')

// A small catalogue: the v5 unit-dose kit items and instruments, plus the traceable items the oral surgery kits scan.
const extras = [
  { name: 'Fixture implant 4.0 x 10mm (demo)', cat: 'implant' }, { name: 'Healing abutment 4.5 x 3mm', cat: 'component' },
  { name: 'Collagen membrane 25x30', cat: 'biomaterial' }, { name: 'Xenograft granules 0.5g', cat: 'biomaterial' },
]
const catalogue = [...chair.V5_PRODUCTS, ...extras].map((p, i) => ({ id: `t-${i}`, name: p.name, category: p.cat, usageMode: p.mode, unit: p.unit ?? 'each' }))
const kindOf = (p) => kits.usageModeOf(p) // kit | traceable | instrument | top_up
const truthFor = (std) => std.lines.map((l) => kits.lineProducts(l, catalogue)[0]).filter(Boolean)
const STD = kits.STANDARD_KITS.filter((k) => truthFor(k).length >= 2)
const TREATMENTS = STD.map((k) => k.treatment)

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
const rnd = rng(SEED)

function item(p, i) {
  const h = hue(p.name)
  const instrument = kindOf(p) === 'instrument'
  const w = instrument ? 300 : 120, ht = instrument ? 46 : 84
  return `<div class="it" data-i="${i}" style="width:${w}px;height:${ht}px;background:hsl(${h},50%,88%);border-left:10px solid hsl(${h},60%,40%);border-radius:${instrument ? 22 : 8}px;padding:6px 8px;box-sizing:border-box;font:bold 12px Arial;color:#222;box-shadow:0 4px 8px rgba(0,0,0,.35);transform:rotate(${Math.round((rnd() - 0.5) * 50)}deg)">${p.name}</div>`
}
function trayScene(products, c) {
  const wrap = `transform:perspective(900px) rotateX(${c.tilt}deg) rotate(${c.angle}deg) scale(${c.scale});filter:blur(${c.blur.toFixed(2)}px) brightness(${c.light.toFixed(2)})`
  const clutter = Array.from({ length: Math.round(c.clutter * 8) }, () => `<div style="width:${30 + rnd() * 60}px;height:${20 + rnd() * 40}px;background:rgba(240,240,240,.85);border-radius:40%;transform:rotate(${rnd() * 180}deg)"></div>`).join('')
  return `<html><body style="margin:0;width:1280px;height:960px;overflow:hidden;background:#5b6770">
    <div style="position:absolute;left:140px;top:150px;width:1000px;height:640px;border-radius:28px;background:linear-gradient(135deg,#d7dce0,#9aa3ab);box-shadow:inset 0 0 30px rgba(0,0,0,.4);${wrap}">
      <div style="display:flex;flex-wrap:wrap;gap:22px;padding:50px;align-items:center">${products.map((p, i) => item(p, i)).join('')}${clutter}</div>
    </div></body></html>`
}
function conditions(level) {
  return { angle: (rnd() - 0.5) * 40 * level, tilt: rnd() * 30 * level, scale: 1 - 0.35 * level * rnd(), blur: level * rnd() * 3, light: 1 - level * rnd() * 0.5, clutter: level * rnd() }
}
const difficultyOf = (c, missing) => Math.min(1, (Math.abs(c.angle) / 40 + c.tilt / 60 + (1 - c.scale) + c.blur / 4 + Math.abs(1 - c.light) + c.clutter * 0.5 + missing * 0.15) / 1.3)

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 960 } })
const cases = []
let k = 0
for (const std of STD) {
  for (let j = 0; j < PER; j++, k++) {
    const level = (j % PER) / Math.max(1, PER - 1)
    const c = conditions(level)
    const all = truthFor(std)
    const missing = level > 0.6 && all.length > 3 ? 1 : 0 // a used item thrown away before the photo
    const shown = all.slice(0, all.length - missing)
    await page.setContent(trayScene(shown, c))
    const buf = await page.screenshot({ type: 'jpeg', quality: 80 })
    const base64 = buf.toString('base64')
    writeFileSync(join(OUT, 'tray', `${String(k).padStart(3, '0')}.jpg`), buf)
    cases.push({ id: k, treatment: std.treatment, base64, hash: sha256Hex(base64), difficulty: Math.round(difficultyOf(c, missing) * 100) / 100, shown: shown.map((p) => p.id), all: all.map((p) => p.id) })
  }
}

// Real photos, if any (consented, never committed): eval/real-trays/<set>/truth.json = [{ "file": "a.jpg", "treatment": "Molar root canal", "items": ["Paper point cell", ...] }]
const realDir = resolve(root, 'eval/real-trays')
let realCount = 0
if (existsSync(realDir)) for (const set of readdirSync(realDir)) {
  const f = join(realDir, set, 'truth.json')
  if (!existsSync(f)) continue
  for (const t of JSON.parse(readFileSync(f, 'utf8'))) {
    const base64 = readFileSync(join(realDir, set, t.file)).toString('base64')
    const ids = catalogue.filter((p) => (t.items ?? []).includes(p.name)).map((p) => p.id)
    cases.push({ id: `${set}/${t.file}`, treatment: t.treatment, base64, hash: sha256Hex(base64), difficulty: null, shown: ids, all: ids, real: true }); realCount++
  }
}

// The stand-in knows the truth of synthetic trays (that is what makes it a stand-in, not a model).
const manifest = Object.fromEntries(cases.map((c) => [c.hash, { treatment: c.treatment, items: c.shown.map((productId) => ({ productId, packs: 1 })), difficulty: c.difficulty ?? 0.5 }]))
const adapter = new mockMod.MockVisionAdapter(manifest)

// Candidates as the app builds them: the booked kit first, then other kits, top-up items never, at most 60.
function candidatesFor(booked) {
  const order = [STD.find((s) => s.treatment === booked), ...STD.filter((s) => s.treatment !== booked)]
  const seen = new Set(); const out = []
  for (const s of order) for (const p of truthFor(s)) if (!seen.has(p.id) && out.length < 60 && kindOf(p) !== 'top_up') { seen.add(p.id); out.push({ productId: p.id, name: p.name, unit: p.unit, unitsPerPack: 1, category: p.category, hintPacks: s.treatment === booked ? 1 : undefined }) }
  return out
}

const rows = []
const confusion = Object.fromEntries(TREATMENTS.map((t) => [t, Object.fromEntries(TREATMENTS.map((u) => [u, 0]))]))
const presence = { kit: { tp: 0, fp: 0, fn: 0 }, traceable: { tp: 0, fp: 0, fn: 0 }, instrument: { tp: 0, fp: 0, fn: 0 } }
for (const c of cases) {
  // Half the cases are booked correctly; half are booked as another treatment, to test whether the prior hides the truth.
  const wrongBooking = Number(c.id) % 2 === 1 || (typeof c.id === 'string' && c.id.length % 2 === 1)
  const booked = wrongBooking ? TREATMENTS[(TREATMENTS.indexOf(c.treatment) + 1) % TREATMENTS.length] : c.treatment
  const cands = candidatesFor(booked)
  const ids = new Set(cands.map((x) => x.productId))
  let parsed
  for (let attempt = 0; attempt < 2 && !parsed?.ok; attempt++) {
    const raw = await adapter.call('tray', { base64: c.base64, hash: c.hash }, cands, { treatments: TREATMENTS, booked })
    parsed = tray.parseTray(raw, new Set(TREATMENTS), ids)
  }
  if (!parsed.ok) { rows.push({ id: c.id, invalid: true }); continue }
  const r = parsed.value
  const top = r.treatments[0]
  if (top && confusion[c.treatment]) confusion[c.treatment][top.treatment]++
  const d = tray.trayDecision(booked, TREATMENTS, r)
  const shown = new Set(c.shown)
  for (const it of r.items) {
    if (!it.productId || !ids.has(it.productId)) continue
    const p = catalogue.find((x) => x.id === it.productId)
    const kind = kindOf(p)
    if (!presence[kind]) continue
    if (it.present && shown.has(it.productId)) presence[kind].tp++
    else if (it.present) presence[kind].fp++
    else if (shown.has(it.productId)) presence[kind].fn++
  }
  for (const id of shown) if (!r.items.some((i) => i.productId === id)) { const kind = kindOf(catalogue.find((x) => x.id === id)); if (presence[kind]) presence[kind].fn++ }
  rows.push({
    id: c.id, real: !!c.real, truth: c.treatment, booked, top: top?.treatment, conf: top?.confidence, correct: top?.treatment === c.treatment,
    confidentWrong: !!top && top.treatment !== c.treatment && top.confidence >= 0.8, decision: d.kind,
    // after the prior: did the app end up on the truth (agree on a right booking, or ask "which" naming the truth)?
    rightAfterPrior: (d.kind === 'agree' && booked === c.treatment) || (d.kind === 'which' && d.suggested === c.treatment) || (d.kind === 'nothing' && booked === c.treatment),
    silentOnWrongBooking: booked !== c.treatment && d.kind !== 'which',
  })
}
await browser.close(); await vite.close()

const ok = rows.filter((r) => !r.invalid)
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0)
const synth = ok.filter((r) => !r.real), real = ok.filter((r) => r.real)
const pr = (x) => ({ precision: pct(x.tp, x.tp + x.fp), recall: pct(x.tp, x.tp + x.fn), tp: x.tp, fp: x.fp, fn: x.fn })
const metrics = (set) => ({
  n: set.length, top1: pct(set.filter((r) => r.correct).length, set.length), confidentButWrong: pct(set.filter((r) => r.confidentWrong).length, set.length),
  rightAfterPrior: pct(set.filter((r) => r.rightAfterPrior).length, set.length),
  wrongBookingsCaught: pct(set.filter((r) => r.booked !== r.truth && !r.silentOnWrongBooking).length, set.filter((r) => r.booked !== r.truth).length),
  decisions: set.reduce((m, r) => ({ ...m, [r.decision]: (m[r.decision] ?? 0) + 1 }), {}),
})
const report = {
  adapter: ADAPTER, seed: SEED, treatments: TREATMENTS.length, cases: rows.length, invalid: rows.filter((r) => r.invalid).length,
  synthetic: metrics(synth), real: real.length ? metrics(real) : null, realPhotos: realCount,
  presence: Object.fromEntries(Object.entries(presence).map(([k, v]) => [k, pr(v)])),
  confusion,
  gate: { top1Needed: 95, confidentWrongBelow: 1, synthetic: metrics(synth).top1 >= 95 && metrics(synth).confidentButWrong < 1, real: real.length ? metrics(real).top1 >= 95 && metrics(real).confidentButWrong < 1 : 'no consented real photos yet', note: 'mock numbers are harness checks only; the gate is for a real provider' },
}
writeFileSync(join(OUT, 'tray-report.json'), JSON.stringify(report, null, 1))
writeFileSync(join(OUT, 'tray-rows.json'), JSON.stringify(rows, null, 1))
const short = (t) => t.replace(/[()]/g, '').split(' ').map((w, i) => (i === 0 ? w.slice(0, 2) : w[0])).join('').toUpperCase()
const md = [
  `# Tray check evaluation (${ADAPTER})`, '',
  `${TREATMENTS.length} treatment types, ${report.cases} trays (${realCount} real). Seed ${SEED}. Mock numbers prove the harness only.`, '',
  `| | Synthetic |${real.length ? ' Real |' : ''}`, `|---|---|${real.length ? '---|' : ''}`,
  ...['n', 'top1', 'confidentButWrong', 'rightAfterPrior', 'wrongBookingsCaught'].map((k) => `| ${k} | ${report.synthetic[k]} |${real.length ? ` ${report.real[k]} |` : ''}`), '',
  '| Item kind | Precision % | Recall % |', '|---|---|---|', ...Object.entries(report.presence).map(([k, v]) => `| ${k} | ${v.precision} | ${v.recall} |`), '',
  `Gate (top-1 >= 95% and confident-but-wrong < 1%): synthetic ${report.gate.synthetic ? 'pass' : 'fail'}; real: ${report.gate.real}.`, '',
  '## Confusion (rows: true, columns: photo top)', '', `| | ${TREATMENTS.map(short).join(' | ')} |`, `|---|${TREATMENTS.map(() => '---').join('|')}|`,
  ...TREATMENTS.map((t) => `| ${short(t)} | ${TREATMENTS.map((u) => confusion[t][u] || '').join(' | ')} |`), '',
  TREATMENTS.map((t) => `${short(t)} = ${t}`).join('; '),
].join('\n')
writeFileSync(join(OUT, 'tray-report.md'), md + '\n')
console.log(md)

// ---------- demo sample photos ----------
if (args.demo === 'true') {
  const b = await chromium.launch(); const pg = await b.newPage({ viewport: { width: 1280, height: 960 } })
  const still = { angle: -4, tilt: 8, scale: 1, blur: 0.3, light: 1, clutter: 0.2 }
  const SAMPLES = [
    { file: 'tray-1.jpg', treatment: 'Composite filling (posterior)', label: 'A posterior filling tray', difficulty: 0.1 },
    { file: 'tray-2.jpg', treatment: 'Simple extraction', label: 'An extraction tray', difficulty: 0.05 },
  ]
  const demoPath = join(root, 'src/lib/visionDemo.json')
  const demo = JSON.parse(readFileSync(demoPath, 'utf8'))
  for (const [h, e] of Object.entries(demo)) if (e.kind === 'tray') delete demo[h]
  // In the app the tray candidates are seed product ids, so demo items are stored by name and matched to the seed in the app.
  for (const s of SAMPLES) {
    const std = STD.find((x) => x.treatment === s.treatment)
    await pg.setContent(trayScene(truthFor(std), still))
    const buf = await pg.screenshot({ type: 'jpeg', quality: 72 })
    writeFileSync(join(root, 'public/demo', s.file), buf)
    const hash = createHash('sha256').update(buf.toString('base64')).digest('hex')
    demo[hash] = { file: s.file, kind: 'tray', label: s.label, treatment: s.treatment, items: [], difficulty: s.difficulty }
  }
  writeFileSync(demoPath, JSON.stringify(demo, null, 1) + '\n')
  await b.close()
  console.log('Demo tray photos written.')
}
