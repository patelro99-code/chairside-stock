// v4 milestone 6: the install report. Totals, by room, quarantined and short-dated lots, new items to check,
// and the stock value for owners and managers only. Download as PDF.

import { Fragment } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { installView } from '../lib/installPortal'
import { installReport, installReportPdf } from '../lib/capture'
import { setInstallStatus } from '../lib/install'
import { useToast } from '../components/ui'
import { Empty, money, Title } from '../simple/kit'

export function InstallReportPage() {
  const toast = useToast()
  const v = useLiveQuery(async () => (await installView().catch(() => undefined)) ?? null, [])
  const r = useLiveQuery(() => (v ? installReport(v.session.id).catch(() => undefined) : Promise.resolve(undefined)), [v?.session.id, v?.confirmed.length])
  if (v === undefined) return null
  if (!v || !r) return <div className="screen"><Title back="/install">Install report</Title><Empty icon="list" title="No install yet" /></div>
  async function download() {
    const pdf = await installReportPdf(r!, 'Install report')
    const url = URL.createObjectURL(new Blob([pdf.slice().buffer], { type: 'application/pdf' }))
    const a = document.createElement('a'); a.href = url; a.download = `install-report-${r!.siteName.replace(/\W+/g, '-').toLowerCase()}.pdf`; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  }
  const rows: [string, string | number][] = [
    ['Places counted', `${r.placesConfirmed} of ${r.places}`],
    ['Photos kept', r.photos],
    ['Lines confirmed', r.linesConfirmed],
    ['From photos', r.linesFromPhotos],
    ['Changed by a person', r.linesChanged],
    ['Added by hand', r.linesAdded],
    ['"Check this" lines checked', r.checkThisResolved],
    ['Units counted', r.units],
  ]
  if (r.photosRetaken) rows.splice(2, 0, ['Retaken (person or paperwork)', r.photosRetaken])
  return (
    <div className="screen">
      <Title back="/install" sub={r.siteName}>Install report</Title>
      <div className="s-card report-grid">{rows.map(([k, val]) => <Fragment key={k}><span>{k}</span><b>{val}</b></Fragment>)}
        {r.valuePence !== undefined ? <><span>Stock value (ex VAT)</span><b>{money(r.valuePence)}</b></> : null}
      </div>
      <h2 className="s-h2">By room</h2>
      <div className="s-card report-grid">{r.byRoom.map((b) => <Fragment key={b.room}><span>{b.room}</span><b>{b.confirmed} of {b.places} · {b.units} units</b></Fragment>)}</div>
      <h2 className="s-h2">Taken off the shelf</h2>
      <div className="s-card">{r.quarantined.length ? r.quarantined.map((q) => <p key={q.lot}><b>{q.name}</b>, lot {q.lot}: {q.reason}</p>) : <p className="muted">Nothing expired or recalled was found.</p>}</div>
      <h2 className="s-h2">Use soon</h2>
      <div className="s-card">{r.shortDated.length ? r.shortDated.map((s) => <p key={s.lot}><b>{s.name}</b>, lot {s.lot}: use by {s.expiry} ({s.days} days)</p>) : <p className="muted">Nothing runs out in the next 90 days.</p>}</div>
      {r.newItems.length ? <><h2 className="s-h2">New items for the manager to check</h2><div className="s-card">{r.newItems.map((n) => <p key={n}>{n}</p>)}</div></> : null}
      <button className="xl primary block" style={{ marginTop: 16 }} onClick={download}>Download the report (PDF)</button>
      {v.session.status === 'capturing' && r.placesConfirmed === r.places && r.places > 0 ? <button className="link-btn block" onClick={async () => { await setInstallStatus(v.session.id, 'reviewing'); toast('Ready for the practice to finish') }}>Everything is counted: hand over to the practice</button> : null}
    </div>
  )
}
