import { describe, expect, it } from 'vitest'
import { RepeatGate, pickCentral } from '../lib/scan'
import { parseBarcode } from '../lib/gs1'

describe('scan gating', () => {
  it('counts a held code once, then again after it leaves the frame', () => {
    const g = new RepeatGate(700, 2000)
    expect(g.accept('A', 0)).toBe(true)
    expect(g.accept('A', 100)).toBe(false)
    expect(g.accept('A', 400)).toBe(false)
    // box taken away for 800ms, next box brought in
    expect(g.accept('A', 1300)).toBe(true)
  })
  it('counts a different code immediately', () => {
    const g = new RepeatGate()
    expect(g.accept('A', 0)).toBe(true)
    expect(g.accept('B', 50)).toBe(true)
  })
  it('re-counts a code held in view past the hold time', () => {
    const g = new RepeatGate(700, 2000)
    expect(g.accept('A', 0)).toBe(true)
    for (let t = 100; t < 2000; t += 100) expect(g.accept('A', t)).toBe(false)
    expect(g.accept('A', 2100)).toBe(true)
  })
  it('picks the code nearest the centre', () => {
    const hit = pickCentral([
      { rawValue: 'edge', format: 'ean_13', boundingBox: { x: 0, y: 0, width: 50, height: 20 } },
      { rawValue: 'middle', format: 'ean_13', boundingBox: { x: 180, y: 140, width: 60, height: 20 } },
    ], 400, 300)
    expect(hit?.rawValue).toBe('middle')
  })
})

describe('decoder output formats', () => {
  it('reads ZXing plain GS1 DataMatrix text (FNC1 as GS separator)', () => {
    const r = parseBarcode('01050990000000161727123110LOT42A\u001d21SN9')
    expect(r.kind).toBe('gs1')
    if (r.kind === 'gs1') {
      expect(r.gtin).toBe('05099000000016')
      expect(r.expiry).toBe('2027-12-31')
      expect(r.lot).toBe('LOT42A')
      expect(r.serial).toBe('SN9')
    }
  })
  it('reads native detector output with a symbology prefix', () => {
    const r = parseBarcode(']d201050990000000161727123110LOT42A')
    expect(r.kind).toBe('gs1')
  })
})

describe('scan gating defaults', () => {
  it('never double-counts a box held steadily in view', () => {
    const g = new RepeatGate()
    expect(g.accept('A', 0)).toBe(true)
    for (let t = 100; t < 10000; t += 100) expect(g.accept('A', t)).toBe(false)
  })
})

import { ReadConfirmer } from '../lib/scan'
describe('misread protection', () => {
  it('needs two matching frames for an EAN', () => {
    const c = new ReadConfirmer(800)
    expect(c.confirm('0066106000016', 'ean_13', 0)).toBe(false)
    expect(c.confirm('5099000000016', 'ean_13', 100)).toBe(false)
    expect(c.confirm('5099000000016', 'ean_13', 200)).toBe(true)
  })
  it('accepts a DataMatrix on the first read', () => {
    expect(new ReadConfirmer().confirm('01...', 'data_matrix', 0)).toBe(true)
  })
})
