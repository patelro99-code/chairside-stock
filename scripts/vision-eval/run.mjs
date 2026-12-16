// Vision evaluation harness (v4 milestone 5).
//
// Renders synthetic product boxes and shelves with Playwright, varying angle, scale, blur, lighting and overlap,
// runs them through an adapter, and reports:
//   identify: top-1 and top-3 accuracy
//   shelf:    mean count error (packs), share of lines marked "check this", confident-but-wrong (confidence >= 0.8 and wrong)
// Real photos can be added under eval/real/ (gitignored; never committed): one folder per photo set with
// truth.json = [{ "file": "a.jpg", "op": "identify" | "shelf", "items": [{ "productId": "prod-1", "packs": 3 }] }].
//
// Adapters:
//   --adapter mock         the demo stand-in (default). Its numbers only prove the harness works: it is not a model.
//   --adapter fingerprint  the on-device recogniser candidate (milestone 7): nearest reference by 8x8 colour fingerprint.
//   --adapter anthropic    a real provider. Costs money per photo. Refuses to run without VISION_API_KEY and --approved,
//                          which only Rohit can give (rule A7).
//
// Usage: node scripts/vision-eval/run.mjs [--n 60] [--adapter mock] [--seed 7]
// Output: scripts/vision-eval/out/report.json and report.md (gitignored), plus the rendered images.

import { mkdirSync, readFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? 'true' : all[i + 1]]] : acc), []))
const N = Number(args.n ?? 60)
const ADAPTER = args.adapter ?? 'mock'
const SEED = Number(args.seed ?? 7)
const OUT = resolve(root, args.out ?? 'scripts/vision-eval/out')
mkdirSync(join(OUT, 'img'), { recursive: true })

const catalogue = JSON.parse(readFileSync(join(here, 'catalogue.json'), 'utf8'))

// Load the app's own pure modules (schema, stand-in, fingerprint, hash) through Vite, so the harness tests the real code.
const vite = await createServer({ root, logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom' })
const schema = await vite.ssrLoadModule('/src/lib/visionSchema.ts')
const mockMod = await vite.ssrLoadModule('/src/lib/visionMock.ts')
const { sha256Hex } = await vite.ssrLoadModule('/src/lib/hash.ts')

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
const rnd = rng(SEED)
const pick = (arr) => arr[Math.floor(rnd() * arr.length)]
const hue = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)

function boxHtml(p, i, extra = '') {
  const h = hue(p.name)
  const bars = Array.from({ length: 28 }, (_, k) => `<i style="display:inline-block;width:${1 + ((k * 7 + h) % 3)}px;height:34px;background:#111;margin-right:${1 + ((k * 3) % 2)}px"></i>`).join('')
  return `<div class="box" style="width:230px;height:180px;background:hsl(${h},55%,92%);border-top:16px solid hsl(${h},60%,38%);border-radius:6px;padding:10px 12px;box-sizing:border-box;box-shadow:0 8px 18px rgba(0,0,0,.35);font-family:Arial;position:relative;${extra}" data-i="${i}">
    <div style="font-weight:bold;font-size:17px;color:#222;line-height:1.15">${p.brand ? `${p.brand}<br>` : ''}${p.name}</div>
    <div style="font-size:13px;color:#555;margin-top:4px">${p.unit}</div>
    <div style="position:absolute;bottom:10px;left:12px">${bars}</div>
    <div style="position:absolute;bottom:12px;right:12px;font-size:11px;color:#333;text-align:right">LOT ${String.fromCharCode(65 + (h % 26))}${1000 + h}<br>EXP 2027-0${1 + (h % 9)}</div></div>`
}

function conditions(level) {
  return {
    angle: (rnd() - 0.5) * 50 * level, tilt: (rnd() - 0.5) * 30 * level, scale: 1 - 0.45 * level * rnd(),
    blur: level * rnd() * 3.5, light: 1 - level * rnd() * 0.6 + (rnd() < 0.2 ? 0.25 : 0), overlap: level * rnd() * 0.45,
  }
}
const difficultyOf = (c) => Math.min(1, Math.abs(c.angle) / 50 + Math.abs(c.tilt) / 60 + (1 - c.scale) + c.blur / 5 + Math.abs(1 - c.light) + c.overlap) / 1.2

function scene(kind, products, c) {
  const wrap = `transform:perspective(900px) rotateY(${c.tilt}deg) rotate(${c.angle}deg) scale(${c.scale});filter:blur(${c.blur.toFixed(2)}px) brightness(${c.light.toFixed(2)})`
  const inner = kind === 'identify'
    ? boxHtml(products[0].p, 0) + (c.overlap > 0.05 ? boxHtml(pick(catalogue), 1, `position:absolute;left:${230 * (1 - c.overlap)}px;top:40px;z-index:-1`) : '')
    : products.map(({ p, packs, hidden }, i) => `<div style="display:flex;gap:6px;position:relative;margin-right:${-40 * c.overlap}px">${Array.from({ length: packs }, (_, k) => boxHtml(p, i, `width:92px;height:130px;font-size:9px;${hidden && k > 0 ? 'margin-left:-74px;filter:brightness(.7)' : ''}`)).join('')}</div>`).join('')
  return `<html><body style="margin:0;width:1280px;height:960px;overflow:hidden;background:linear-gradient(#cfc9bf,#8f8a82)">
    <div style="position:absolute;left:0;right:0;top:700px;height:260px;background:linear-gradient(#b9b2a6,#9c9589)"></div>
    <div style="position:absolute;left:40px;top:${kind === 'identify' ? 300 : 420}px;display:flex;gap:18px;align-items:flex-end;${wrap};transform-origin:50% 50%">${inner}</div></body></html>`
}

// ---------- render ----------
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 960 } })
const cases = []
for (let k = 0; k < N; k++) {
  const kind = k % 2 === 0 ? 'identify' : 'shelf'
  const level = (k % 10) / 9 // a spread from easy to hard
  const c = conditions(level)
  const products = kind === 'identify'
    ? [{ p: pick(catalogue), packs: 1, hidden: false }]
    : [...new Set(Array.from({ length: 2 + Math.floor(rnd() * 3) }, () => pick(catalogue)))].map((p) => ({ p, packs: 1 + Math.floor(rnd() * 4), hidden: rnd() < 0.2 }))
  await page.setContent(scene(kind, products, c))
  const buf = await page.screenshot({ type: 'jpeg', quality: 82 })
  const base64 = buf.toString('base64')
  const hash = sha256Hex(base64)
  writeFileSync(join(OUT, 'img', `${String(k).padStart(3, '0')}-${kind}.jpg`), buf)
  cases.push({ id: k, kind, base64, hash, difficulty: Math.round(difficultyOf(c) * 100) / 100, conditions: c, truth: products.map(({ p, packs, hidden }) => ({ productId: p.productId, packs, hidden })) })
}

// Reference renders for the on-device recogniser: one clean front view per product.
const references = []
if (ADAPTER === 'fingerprint') {
  for (const p of catalogue) {
    await page.setContent(scene('identify', [{ p, packs: 1 }], { angle: 0, tilt: 0, scale: 1, blur: 0, light: 1, overlap: 0 }))
    references.push({ productId: p.productId, base64: (await page.screenshot({ type: 'jpeg', quality: 82 })).toString('base64') })
  }
}

// Real photos, if any (never committed).
const realDir = resolve(root, 'eval/real')
if (existsSync(realDir)) {
  for (const set of readdirSync(realDir)) {
    const truthFile = join(realDir, set, 'truth.json')
    if (!existsSync(truthFile)) continue
    for (const t of JSON.parse(readFileSync(truthFile, 'utf8'))) {
      const base64 = readFileSync(join(realDir, set, t.file)).toString('base64')
      cases.push({ id: `${set}/${t.file}`, kind: t.op, base64, hash: sha256Hex(base64), difficulty: null, real: true, truth: t.items.map((i) => ({ productId: i.productId, packs: i.packs ?? 1, hidden: !!i.hidden })) })
    }
  }
}

// ---------- fingerprints in the browser (same code as the app) ----------
async function fingerprint(base64) {
  return page.evaluate(async ({ b64, src }) => {
    // eslint-disable-next-line no-new-func
    const fp = new Function(`return (${src})`)()
    const img = new Image(); img.src = `data:image/jpeg;base64,${b64}`; await img.decode()
    const cv = document.createElement('canvas'); cv.width = 64; cv.height = 48
    const g = cv.getContext('2d'); g.drawImage(img, 0, 0, 64, 48)
    return fp(g.getImageData(0, 0, 64, 48).data, 64, 48)
  }, { b64: base64, src: fingerprintSource })
}
const refsMod = ADAPTER === 'fingerprint' ? await vite.ssrLoadModule('/src/lib/references.ts').catch(() => null) : null
const fingerprintSource = refsMod ? `function(rgba,w,h){ ${'const unit=' + refsMod.unit.toString()}; return (${refsMod.tinyFingerprint.toString().replace(/^function tinyFingerprint/, 'function')})(rgba,w,h) }` : ''

// ---------- adapters ----------
const candidatesFor = (truth) => {
  // A realistic candidate list: the truth plus 12 other products, as a shelf's room would hold.
  const ids = new Set(truth.map((t) => t.productId))
  const others = catalogue.filter((c) => !ids.has(c.productId))
  const extra = []
  const r = rng(truth.length * 977 + truth[0].packs)
  while (extra.length < 12 && others.length) extra.push(others.splice(Math.floor(r() * others.length), 1)[0])
  return [...catalogue.filter((c) => ids.has(c.productId)), ...extra].sort((a, b) => a.productId.localeCompare(b.productId))
}

let adapter
if (ADAPTER === 'mock') {
  const manifest = Object.fromEntries(cases.map((c) => [c.hash, { items: c.truth, difficulty: c.difficulty ?? 0.5 }]))
  writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(Object.fromEntries(Object.entries(manifest).map(([h, t]) => [h, t])), null, 1))
  adapter = new mockMod.MockVisionAdapter(manifest)
} else if (ADAPTER === 'fingerprint') {
  const refVecs = []
  for (const r of references) refVecs.push({ productId: r.productId, v: await fingerprint(r.base64) })
  adapter = {
    name: 'fingerprint',
    async call(op, image, candidates) {
      const v = await fingerprint(image.base64)
      const ids = new Set(candidates.map((c) => c.productId))
      const scored = refVecs.filter((r) => ids.has(r.productId)).map((r) => ({ productId: r.productId, s: r.v.reduce((acc, x, i) => acc + x * v[i], 0) })).sort((a, b) => b.s - a.s)
      const toConf = (s) => Math.max(0, Math.min(1, (s - 0.5) * 2))
      if (op === 'identify') return { matches: scored.slice(0, 3).map((m) => ({ productId: m.productId, name: catalogue.find((c) => c.productId === m.productId).name, confidence: Math.round(toConf(m.s) * 100) / 100 })), personalData: false, quality: 'ok', labelLot: null, labelExpiry: null }
      return { items: [], personalData: false, quality: 'ok' } // the fingerprint recogniser cannot count shelves
    },
  }
} else if (ADAPTER === 'anthropic') {
  if (!process.env.VISION_API_KEY || args.approved !== 'true') {
    console.error('Refusing: a real provider costs money per photo. Needs VISION_API_KEY and --approved (Rohit\'s go-ahead, rule A7).')
    process.exit(2)
  }
  const prov = await vite.ssrLoadModule('/api/_providers/anthropic.ts')
  adapter = { name: 'anthropic', call: (op, image, candidates) => prov.anthropicVision({ apiKey: process.env.VISION_API_KEY, model: process.env.VISION_MODEL }, op, image.base64, schema.forProvider(candidates)) }
} else {
  console.error(`Unknown adapter ${ADAPTER}`); process.exit(2)
}

// ---------- run and score ----------
const rows = []
for (const c of cases) {
  const cands = candidatesFor(c.truth)
  const ids = new Set(cands.map((x) => x.productId))
  let parsed
  for (let attempt = 0; attempt < 2 && !parsed?.ok; attempt++) {
    const raw = await adapter.call(c.kind, { base64: c.base64, hash: c.hash }, cands).catch((e) => ({ error: String(e) }))
    parsed = c.kind === 'identify' ? schema.parseIdentify(raw, ids) : schema.parseShelf(raw, ids)
  }
  if (!parsed.ok) { rows.push({ id: c.id, kind: c.kind, difficulty: c.difficulty, invalid: true }); continue }
  if (c.kind === 'identify') {
    const want = c.truth[0].productId
    const got = parsed.value.matches
    const top = got[0]
    rows.push({ id: c.id, kind: 'identify', difficulty: c.difficulty, top1: top?.productId === want, top3: got.some((m) => m.productId === want), check: !top || schema.confidenceWord(top.confidence) === 'check', confidentWrong: !!top && top.confidence >= 0.8 && top.productId !== want })
  } else {
    if (ADAPTER === 'fingerprint') continue
    for (const t of c.truth) {
      const line = parsed.value.items.find((i) => i.productId === t.productId)
      const err = line ? Math.abs(line.packsVisible - t.packs) : t.packs
      rows.push({ id: c.id, kind: 'shelf', difficulty: c.difficulty, countError: err, found: !!line, check: !line || schema.confidenceWord(line.confidence) === 'check', confidentWrong: !!line && line.confidence >= 0.8 && err > 0 })
    }
    for (const extra of parsed.value.items.filter((i) => i.productId && !c.truth.some((t) => t.productId === i.productId))) {
      rows.push({ id: c.id, kind: 'shelf', difficulty: c.difficulty, countError: extra.packsVisible, found: false, check: schema.confidenceWord(extra.confidence) === 'check', confidentWrong: extra.confidence >= 0.8, phantom: true })
    }
  }
}

const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null)
const id = rows.filter((r) => r.kind === 'identify' && !r.invalid)
const sh = rows.filter((r) => r.kind === 'shelf' && !r.invalid)
const band = (rs, lo, hi) => rs.filter((r) => r.difficulty !== null && r.difficulty >= lo && r.difficulty < hi)
const summary = (rs) => ({
  identify: { photos: rs.filter((r) => r.kind === 'identify').length, top1: pct(rs.filter((r) => r.top1).length, rs.filter((r) => r.kind === 'identify').length), top3: pct(rs.filter((r) => r.top3).length, rs.filter((r) => r.kind === 'identify').length) },
  shelf: { lines: rs.filter((r) => r.kind === 'shelf').length, meanCountError: rs.filter((r) => r.kind === 'shelf').length ? Math.round((rs.filter((r) => r.kind === 'shelf').reduce((s, r) => s + r.countError, 0) / rs.filter((r) => r.kind === 'shelf').length) * 100) / 100 : null },
  checkThisShare: pct(rs.filter((r) => r.check).length, rs.length),
  confidentButWrong: pct(rs.filter((r) => r.confidentWrong).length, rs.length),
})
const report = {
  adapter: ADAPTER, seed: SEED, photos: cases.length, synthetic: cases.filter((c) => !c.real).length, real: cases.filter((c) => c.real).length,
  invalidAfterRetry: rows.filter((r) => r.invalid).length,
  overall: summary([...id, ...sh]),
  easy: summary(band([...id, ...sh], 0, 0.34)), medium: summary(band([...id, ...sh], 0.34, 0.67)), hard: summary(band([...id, ...sh], 0.67, 1.01)),
  note: ADAPTER === 'mock' ? 'Demo stand-in: these numbers only show the harness works. They say nothing about any real model.' : undefined,
}
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ ...report, rows }, null, 1))
const line = (name, s) => `| ${name} | ${s.identify.photos} | ${s.identify.top1 ?? '-'}% | ${s.identify.top3 ?? '-'}% | ${s.shelf.lines} | ${s.shelf.meanCountError ?? '-'} | ${s.checkThisShare ?? '-'}% | ${s.confidentButWrong ?? '-'}% |`
const md = `# Vision evaluation: ${ADAPTER}\n\n${report.note ? `> ${report.note}\n\n` : ''}${report.photos} photos (${report.synthetic} synthetic, ${report.real} real), seed ${SEED}. Invalid after one retry: ${report.invalidAfterRetry}.\n\n| Band | Identify photos | Top-1 | Top-3 | Shelf lines | Mean count error (packs) | "Check this" | Confident but wrong (>= 0.8) |\n|---|---|---|---|---|---|---|---|\n${line('All', report.overall)}\n${line('Easy', report.easy)}\n${line('Medium', report.medium)}\n${line('Hard', report.hard)}\n`
writeFileSync(join(OUT, 'report.md'), md)
console.log(md)
await browser.close()
await vite.close()
