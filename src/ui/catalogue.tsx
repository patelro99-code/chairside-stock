// v6 shared pieces for branded products: the picture with its right to be shown (C5, C6), the per-unit price with
// where it came from and "Demo" (C3), and stock dots per site.

import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { pictureFor, type Picture } from '../lib/images'
import { perUnitText, type Provenance } from '../lib/pricing'
import { ProductPic } from './kit'
import type { Discipline, Product } from '../lib/types'

/** C3: every demo price carries this tag, on every screen. */
export function DemoTag() {
  return <span className="demo-tag" title="Made-up price for the demo, not a quote">Demo</span>
}

/** "£2.13 per compule · Demo" and, when old, "Price from 4 Sept, may have changed". */
export function UnitPrice({ pence, unit, provenance, testId }: { pence: number; unit?: string; provenance: Provenance; testId?: string }) {
  return (
    <span className="unit-price" data-testid={testId}>
      <b>{perUnitText(pence, unit, false)}</b>{provenance.demo ? <> <DemoTag /></> : null}
      <small className={provenance.stale ? 'stale' : undefined}>{provenance.stale ? provenance.text : provenance.demo ? `Demo price · ${provenance.date.slice(0, 10)}` : provenance.text}</small>
    </span>
  )
}

/** Pictures for every product, resolved once per screen. */
export function usePictures(discipline?: (p: Product) => Discipline | 'other' | undefined) {
  const data = useLiveQuery(async () => {
    const [assets, licences] = await Promise.all([db.imageAssets.toArray(), db.imageLicences.toArray()])
    return { assets, licences }
  }, [])
  const now = useMemo(() => new Date().toISOString(), [])
  return (p: Product): Picture => (data ? pictureFor(p, { ...data, now, discipline: discipline?.(p) }) : { origin: 'monogram' })
}

/** A practice photo lives as a Blob on this phone: turn it into a URL while the picture is on screen. */
function useBlobUrl(blobId?: string) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (!blobId) { setUrl(undefined); return }
    let alive = true, made: string | undefined
    db.photos.get(blobId).then((row) => {
      if (!alive || !row?.blob || typeof URL.createObjectURL !== 'function') return
      made = URL.createObjectURL(row.blob)
      setUrl(made)
    })
    return () => { alive = false; if (made) URL.revokeObjectURL(made) }
  }, [blobId])
  return url
}

/** ProductPic with a v6 picture: licensed, practice photo, illustration (labelled), or monogram. */
export function Pic({ product, picture, size = 64, discipline, showCredit }: { product: Pick<Product, 'name'>; picture: Picture; size?: number; discipline?: Discipline | 'other'; showCredit?: boolean }) {
  const blobUrl = useBlobUrl(picture.blobId)
  const src = picture.src ?? blobUrl
  return (
    <span className="pic-wrap" data-origin={picture.origin}>
      <ProductPic name={product.name} image={src} discipline={discipline} size={size} />
      {picture.label && size >= 96 ? <span className="pic-label">{picture.label}</span> : null}
      {showCredit && picture.credit ? <small className="pic-credit">{picture.credit}</small> : null}
    </span>
  )
}

/** Stock per site as dots: filled = has some, hollow = none. Text says the same for screen readers. */
export function StockDots({ sites }: { sites: { name: string; qty: number }[] }) {
  return (
    <span className="stock-dots" aria-label={sites.map((s) => `${s.name} ${s.qty > 0 ? s.qty : 'none'}`).join(', ')}>
      {sites.map((s) => <span key={s.name} className={`dot${s.qty > 0 ? ' on' : ''}`} aria-hidden="true" title={`${s.name}: ${s.qty}`}><i />{s.name.split(' ')[0]}</span>)}
    </span>
  )
}

/** "Venus Diamond A2" for branded products, the plain name otherwise. */
export const displayName = (p: Pick<Product, 'name'> & Partial<Pick<Product, 'productLine' | 'variantLabel'>>) =>
  p.productLine && p.variantLabel && !p.variantLabel.includes('·') ? `${p.productLine} ${p.variantLabel}` : p.name
