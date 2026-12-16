// v6 milestone 7: which picture a product shows, licences, illustrations and the daily expiry check (C5, C6).

import { beforeEach, describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { setCurrentUser } from '../lib/repo'
import {
  addLicensedImage, expireImageLicences, illustrationSvg, licenceCovers, licenceUsable, photoRefusal, pictureFor, squareCrop, PEOPLE_REFUSAL,
} from '../lib/images'
import { pidV6 } from '../lib/seedCatalogue'
import type { ImageAsset, ImageLicence } from '../lib/types'

const NOW = '2026-12-16T12:00:00.000Z'
const lic = (over: Partial<ImageLicence> = {}): ImageLicence => ({ id: 'l1', grantor: 'Demo', scope: { practiceOnly: true, brands: ['Northfield (demo)'] }, evidence: { note: 'demo' }, attributionText: 'Image: Demo', status: 'active', addedBy: 'u', addedAt: NOW, ...over })
const asset = (over: Partial<ImageAsset>): ImageAsset => ({ id: 'a', productId: 'p', origin: 'licensed', hash: 'h', width: 1, height: 1, addedBy: 'u', addedAt: NOW, ...over })
const product = { id: 'p', name: 'Northfield suture 4-0', brand: 'Northfield (demo)', productLine: 'Northfield sutures (demo)', variantLabel: '4-0' }

describe('pictureFor: licensed > practice photo > generated > monogram', () => {
  it('a licensed image wins, with its credit line', () => {
    const p = pictureFor(product, { assets: [asset({ id: 'L', licenceId: 'l1', path: '/x.svg' }), asset({ id: 'P', origin: 'practice_photo', blobId: 'b' })], licences: [lic()], now: NOW })
    expect(p).toMatchObject({ origin: 'licensed', src: '/x.svg', credit: 'Image: Demo' })
  })
  it('an expired, withdrawn or non-covering licence falls through to the practice photo', () => {
    for (const l of [lic({ expiresAt: '2026-12-01' }), lic({ status: 'withdrawn' }), lic({ scope: { practiceOnly: true, brands: ['Other'] } })]) {
      const p = pictureFor(product, { assets: [asset({ licenceId: 'l1', path: '/x.svg' }), asset({ id: 'P', origin: 'practice_photo', blobId: 'b', thumbBlobId: 't' })], licences: [l], now: NOW })
      expect(p).toMatchObject({ origin: 'practice_photo', blobId: 't' })
    }
  })
  it('a hidden image is never shown', () => {
    const p = pictureFor(product, { assets: [asset({ licenceId: 'l1', path: '/x.svg', hiddenAt: NOW })], licences: [lic()], now: NOW })
    expect(p.origin).toBe('generated')
  })
  it('no image: a generated illustration labelled "Illustration", then a monogram', () => {
    const g = pictureFor(product, { assets: [], licences: [], now: NOW, discipline: 'oral_surgery' })
    expect(g).toMatchObject({ origin: 'generated', label: 'Illustration' })
    expect(g.src!.startsWith('data:image/svg+xml')).toBe(true)
    expect(pictureFor({ id: 'q', name: 'Gloves' }, { assets: [], licences: [], now: NOW })).toEqual({ origin: 'monogram' })
  })
  it('licence helpers', () => {
    expect(licenceUsable(lic({ expiresAt: '2026-12-16' }), NOW)).toBe(true)
    expect(licenceUsable(lic({ expiresAt: '2026-12-15' }), NOW)).toBe(false)
    expect(licenceCovers(lic({ scope: { practiceOnly: true, productIds: ['p'] } }), { id: 'p' })).toBe(true)
  })
})

describe('generated illustrations (C6)', () => {
  const svg = illustrationSvg({ line: 'Venus Diamond', variant: 'A2', discipline: 'restorative' })
  it('say Illustration, name the line and variant, and use the discipline colour', () => {
    expect(svg).toContain('ILLUSTRATION')
    expect(svg).toContain('Venus Diamond')
    expect(svg).toContain('A2')
    expect(svg).toContain('#4F2FE0')
  })
  it('have no external references, images or scripts', () => {
    expect(svg).not.toMatch(/<image|<script|href=|url\(|@import|https?:\/\/(?!www\.w3\.org\/2000\/svg)/)
  })
  it('escape text', () => {
    expect(illustrationSvg({ line: '<b>&' })).toContain('&lt;b&gt;&amp;')
  })
})

describe('practice photos', () => {
  it('a photo with a person in view is refused; with checks off the person must confirm', () => {
    expect(photoRefusal({ personalData: true }, true)).toBe(PEOPLE_REFUSAL)
    expect(photoRefusal(undefined, false)).toMatch(/confirm/)
    expect(photoRefusal(undefined, true)).toBeUndefined()
    expect(photoRefusal({ personalData: false }, false)).toBeUndefined()
  })
  it('crops to a centred square, or keeps a given crop inside the picture', () => {
    expect(squareCrop(400, 300)).toEqual({ x: 50, y: 0, w: 300, h: 300 })
    expect(squareCrop(400, 300, { x: 350, y: -10, w: 200, h: 200 })).toEqual({ x: 350, y: 0, w: 50, h: 200 })
  })
})

let n = 0
beforeEach(async () => { useDatabase(`v6i-${n++}`); await seedDemo(true) })

describe('with the demo data', () => {
  it('the Northfield demo suture shows its licensed image with the credit', async () => {
    const p = (await db.products.get(pidV6('nf-pg910-40-n1')))!
    const pic = pictureFor(p, { assets: await db.imageAssets.toArray(), licences: await db.imageLicences.toArray(), now: NOW })
    expect(pic).toMatchObject({ origin: 'licensed', credit: 'Image: Northfield (demo)' })
  })
  it('the daily check expires an ended licence and hides its images, without deleting them', async () => {
    const r = await expireImageLicences('2027-07-01T00:00:00Z')
    expect(r).toEqual({ expired: ['lic-demo-nf'], hidden: 1 })
    expect((await db.imageLicences.get('lic-demo-nf'))!.status).toBe('expired')
    const a = (await db.imageAssets.toArray())[0]
    expect(a.hiddenReason).toBe('Image licence ended')
    const p = (await db.products.get(pidV6('nf-pg910-40-n1')))!
    expect(pictureFor(p, { assets: await db.imageAssets.toArray(), licences: await db.imageLicences.toArray(), now: '2027-07-01T00:00:00Z' }).origin).toBe('generated')
    expect(await expireImageLicences('2027-07-02T00:00:00Z')).toEqual({ expired: [], hidden: 0 })
  })
  it('a licensed image needs an active licence that covers the product', async () => {
    setCurrentUser('u-pm')
    const file = new Blob(['<svg/>'], { type: 'image/svg+xml' })
    await expect(addLicensedImage(pidV6('vd-a2'), file, 'lic-demo-nf', { now: NOW })).rejects.toThrow(/does not cover/)
    const a = await addLicensedImage(pidV6('nf-pg910-40-n1'), file, 'lic-demo-nf', { now: NOW, sourceId: 'ds-demo-nf' })
    expect(a.attribution).toBe('Image: Northfield (demo)')
    await expect(addLicensedImage(pidV6('nf-pg910-40-n1'), file, 'lic-demo-nf', { now: NOW, sourceId: 'ds-real-hs' })).rejects.toThrow(/Waiting for approval/)
  })
  it('a nurse cannot add pictures', async () => {
    setCurrentUser('u-nurse')
    await expect(addLicensedImage(pidV6('nf-pg910-40-n1'), new Blob(['x']), 'lic-demo-nf')).rejects.toThrow()
  })
})
