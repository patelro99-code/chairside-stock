import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import type { Batch, Product } from '../lib/types'

// Printable sheet of demo barcodes, so scanning can be tried on a real phone before any real
// stock is set up: EAN-13 for every demo product, and a GS1 DataMatrix (GTIN + expiry + lot)
// for each demo batch. The codes are invented and belong to no real product.

interface Label { key: string; title: string; detail: string; svg: string }

async function makeLabels(products: Product[], batches: Batch[]): Promise<Label[]> {
  const [{ writeBarcode, prepareZXingModule }, { default: wasmUrl }] = await Promise.all([
    import('zxing-wasm/writer'),
    import('zxing-wasm/writer/zxing_writer.wasm?url'),
  ])
  prepareZXingModule({
    overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) },
    fireImmediately: true,
  })
  const out: Label[] = []
  for (const p of products) {
    if (!p.gtin) continue
    const ean = p.gtin.replace(/^0/, '')
    if (ean.length === 13) {
      const r = await writeBarcode(ean, { format: 'EAN13', scale: 2 })
      if (!r.error) out.push({ key: `${p.id}-ean`, title: p.name, detail: `EAN ${ean}`, svg: r.svg })
    }
    for (const b of batches.filter((x) => x.productId === p.id && x.expiry)) {
      const yymmdd = b.expiry!.slice(2).replace(/-/g, '')
      const r = await writeBarcode(`(01)${p.gtin}(17)${yymmdd}(10)${b.lot}`, { format: 'DataMatrix', options: 'gs1', scale: 3 })
      if (!r.error) out.push({ key: `${b.id}-dm`, title: p.name, detail: `GS1 · lot ${b.lot} · exp ${b.expiry}`, svg: r.svg })
    }
  }
  return out
}

const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

export function TestLabels() {
  const products = useLiveQuery(() => db.products.toArray(), [])
  const batches = useLiveQuery(() => db.batches.toArray(), [])
  const [labels, setLabels] = useState<Label[]>()
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (!products || !batches) return
    makeLabels(products, batches).then(setLabels, (e) => setError(String(e)))
  }, [products, batches])

  return (
    <div className="">
      <h1>Test barcodes</h1>
      <p className="muted noprint">
        Print this page, or show it on a second screen, and scan the codes with Stock-take or Implants to try
        the scanner. These demo codes are invented and match only the demo products.
      </p>
      <div className="row noprint"><button className="primary" onClick={() => window.print()}>Print</button></div>
      {error ? <div className="banner">Could not draw the barcodes: {error}</div> : null}
      {!labels && !error ? <p className="muted">Drawing barcodes…</p> : null}
      <div className="labels">
        {labels?.map((l) => (
          <div className="label test-label" key={l.key}>
            <img src={svgUrl(l.svg)} alt={`${l.title} ${l.detail}`} />
            <strong>{l.title}</strong>
            <span>{l.detail}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
