// Makes the demo sample photos (public/demo/*.jpg) and their fixture manifest (src/lib/visionDemo.json).
// In demo mode, "Use a sample photo" sends one of these to the stand-in, which answers from this manifest.
// Run: node scripts/vision-eval/make-demo-photos.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { chromium } from 'playwright'
import { scene } from './scenes.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const cat = Object.fromEntries(JSON.parse(readFileSync(join(here, 'catalogue.json'), 'utf8')).map((p) => [p.productId, p]))
const still = { angle: -3, tilt: 6, scale: 1, blur: 0.3, light: 1, overlap: 0 }
const PHOTOS = [
  { file: 'shelf-1.jpg', kind: 'shelf', label: 'Gloves, masks and bibs', items: [['prod-1', 3], ['prod-3', 2], ['prod-4', 1, true]], c: still, difficulty: 0.25 },
  { file: 'shelf-2.jpg', kind: 'shelf', label: 'Anaesthetic and pouches', items: [['prod-9', 2], ['prod-12', 3]], c: { ...still, angle: 4, blur: 1.4, light: 0.8 }, difficulty: 0.6 },
  { file: 'box-1.jpg', kind: 'identify', label: 'A box of gloves', items: [['prod-1', 1]], c: { ...still, angle: 8 }, difficulty: 0.1 },
  { file: 'box-2.jpg', kind: 'identify', label: 'A collagen membrane', items: [['prod-16', 1]], c: { ...still, angle: -6, blur: 0.8 }, difficulty: 0.3 },
]
mkdirSync(join(root, 'public/demo'), { recursive: true })
const b = await chromium.launch()
const page = await b.newPage({ viewport: { width: 1280, height: 960 } })
const manifest = {}
for (const ph of PHOTOS) {
  await page.setContent(scene(ph.kind, ph.items.map(([id, packs, hidden]) => ({ p: cat[id], packs, hidden: !!hidden })), ph.c))
  // Crop around the boxes (with a margin) and record where each product sits, as fractions of the photo.
  const rects = await page.$$eval('.box', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return { i: Number(e.dataset.i), x: r.left, y: r.top, w: r.width, h: r.height } }))
  const minX = Math.max(0, Math.min(...rects.map((r) => r.x)) - 60), minY = Math.max(0, Math.min(...rects.map((r) => r.y)) - 60)
  const maxX = Math.min(1280, Math.max(...rects.map((r) => r.x + r.w)) + 60), maxY = Math.min(960, Math.max(...rects.map((r) => r.y + r.h)) + 60)
  const clip = { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
  const boxFor = (i) => {
    const rs = rects.filter((r) => r.i === i)
    const x1 = Math.min(...rs.map((r) => r.x)), y1 = Math.min(...rs.map((r) => r.y)), x2 = Math.max(...rs.map((r) => r.x + r.w)), y2 = Math.max(...rs.map((r) => r.y + r.h))
    const f = (v) => Math.round(v * 1000) / 1000
    return { x: f((x1 - clip.x) / clip.width), y: f((y1 - clip.y) / clip.height), w: f((x2 - x1) / clip.width), h: f((y2 - y1) / clip.height) }
  }
  const buf = await page.screenshot({ type: 'jpeg', quality: 72, clip })
  writeFileSync(join(root, 'public/demo', ph.file), buf)
  // Same fingerprint the app computes: SHA-256 of the base64 text.
  const hash = createHash('sha256').update(buf.toString('base64')).digest('hex')
  manifest[hash] = { file: ph.file, kind: ph.kind, label: ph.label, items: ph.items.map(([productId, packs, hidden], i) => ({ productId, packs, hidden: !!hidden, box: boxFor(i) })), difficulty: ph.difficulty }
}
writeFileSync(join(root, 'src/lib/visionDemo.json'), JSON.stringify(manifest, null, 1) + '\n')
console.log(Object.values(manifest).map((m) => `${m.file}: ${m.label}`).join('\n'))
await b.close()
