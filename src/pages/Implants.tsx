import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { resolveScan } from '../lib/lookup'
import { recordImplant, validCaseRef } from '../lib/repo'
import { Scanner } from '../components/Scanner'
import { LocationPicker, useCan, useToast } from '../components/ui'
import type { Batch, Product } from '../lib/types'

export function Implants() {
  const canRecord = useCan('record_implant')
  const canExport = useCan('export_implants')
  const toast = useToast()
  const [item, setItem] = useState<{ product: Product; batch?: Batch }>()
  const [caseRef, setCaseRef] = useState('')
  const [tooth, setTooth] = useState('')
  const [from, setFrom] = useState<string>()
  const [filter, setFilter] = useState('')
  const records = useLiveQuery(async () => {
    const [recs, products, batches, users] = await Promise.all([db.implants.orderBy('placedAt').reverse().toArray(), db.products.toArray(), db.batches.toArray(), db.users.toArray()])
    return recs.map((r) => ({ r, p: products.find((p) => p.id === r.productId), b: batches.find((b) => b.id === r.batchId), u: users.find((u) => u.id === r.clinicianId) }))
  }, [])
  const shown = (records ?? []).filter((x) => !filter || x.r.caseRef.includes(filter.toUpperCase()))

  async function onScan(code: string) {
    const r = await resolveScan(code)
    if (r.kind !== 'product') { toast('Scan the implant or component box (GS1 DataMatrix)'); return }
    if (!['implant', 'component', 'biomaterial'].includes(r.product.category)) toast('Note: this is not an implant, component or biomaterial')
    if (!r.batch) toast('No lot number in that barcode. Scan the DataMatrix, not the EAN.')
    setItem({ product: r.product, batch: r.batch })
  }

  async function save() {
    if (!item?.batch) return
    try {
      await recordImplant({ caseRef: caseRef.trim().toUpperCase(), productId: item.product.id, batchId: item.batch.id, tooth: tooth || undefined, siteId: 'site-n' }, from)
      toast('Recorded'); setItem(undefined); setTooth('')
    } catch (e) { toast((e as Error).message) }
  }

  function exportCsv(rows: typeof shown) {
    const head = 'Case ref,Placed,Product,Brand,GTIN,Lot,Expiry,Tooth,Clinician'
    const body = rows.map(({ r, p, b, u }) => [r.caseRef, r.placedAt.slice(0, 10), p?.name, p?.brand ?? '', p?.gtin ?? '', b?.lot, b?.expiry ?? '', r.tooth ?? '', u?.name ?? '']
      .map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
    const url = URL.createObjectURL(new Blob([[head, ...body].join('\n')], { type: 'text/csv' }))
    const a = document.createElement('a'); a.href = url; a.download = `implant-traceability${filter ? `-${filter}` : ''}.csv`; a.click()
  }

  return (
    <div>
      <h1>Implant traceability</h1>
      <div className="banner">Use a pseudonymised case reference from your practice system (e.g. IMP-2026-014). Never a patient name or NHS number. The export goes into the patient's notes in your practice system.</div>
      {canRecord ? (
        <div className="card stack">
          <b>Record an implant, component or graft</b>
          <Scanner onScan={onScan} hint="Scan the box DataMatrix" />
          {item ? <div className="row"><span className="pill info">{item.product.name}</span>{item.batch ? <span className="pill">Lot {item.batch.lot} · exp {item.batch.expiry ?? '—'}</span> : <span className="pill bad">No lot</span>}
            {item.batch?.quarantined ? <span className="pill bad">QUARANTINED – do not use</span> : null}</div> : null}
          <div className="row">
            <div style={{ flex: 2, minWidth: 180 }}><label>Case reference</label><input value={caseRef} onChange={(e) => setCaseRef(e.target.value)} placeholder="IMP-2026-014" />
              {caseRef && !validCaseRef(caseRef.trim().toUpperCase()) ? <span className="pill bad">Not a valid pseudonymised ref</span> : null}</div>
            <div style={{ flex: 1, minWidth: 100 }}><label>Tooth (FDI)</label><input value={tooth} onChange={(e) => setTooth(e.target.value)} placeholder="36" /></div>
          </div>
          <LocationPicker label="Taken from (deducts stock)" value={from} onChange={setFrom} kinds={['shelf', 'drawer']} />
          <button className="primary" disabled={!item?.batch || !validCaseRef(caseRef.trim().toUpperCase())} onClick={save}>Save record</button>
        </div>
      ) : null}
      <h2>Records</h2>
      <div className="row noprint"><input placeholder="Filter by case ref" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ flex: 1 }} />
        {canExport ? <><button className="small" onClick={() => exportCsv(shown)}>Export CSV</button><button className="small" onClick={() => window.print()}>Print</button></> : null}</div>
      <div className="card">
        <table>
          <thead><tr><th>Case</th><th>Date</th><th>Item</th><th>Lot / expiry</th><th>Tooth</th><th>Clinician</th></tr></thead>
          <tbody>{shown.map(({ r, p, b, u }) => (
            <tr key={r.id}><td>{r.caseRef}</td><td>{r.placedAt.slice(0, 10)}</td><td>{p?.name}</td><td>{b?.lot}<div className="muted">{b?.expiry}</div></td><td>{r.tooth}</td><td>{u?.name}</td></tr>
          ))}</tbody>
        </table>
        {!shown.length ? <p className="muted">No records yet.</p> : null}
      </div>
    </div>
  )
}
