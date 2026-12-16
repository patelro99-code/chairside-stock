// The pilot panel on the Desk: four numbers and a one-page PDF.

import { useLiveQuery } from 'dexie-react-hooks'
import { loadPilot, pilotPdf, pilotRows } from '../lib/pilot'

export function PilotPanel({ siteName }: { siteName?: string }) {
  const m = useLiveQuery(() => loadPilot(), [])
  if (!m) return null
  return (
    <div className="s-card pilot" data-testid="pilot-panel">
      <div className="pilot-head"><b>Pilot, last 30 days</b>
        <button className="small" onClick={() => {
          const bytes = pilotPdf(m, 'Riverside Dental Group (demo)', siteName ?? 'All sites')
          const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' })); a.download = `pilot-${new Date().toISOString().slice(0, 10)}.pdf`; a.click()
          setTimeout(() => URL.revokeObjectURL(a.href), 2000)
        }}>One-page PDF</button>
      </div>
      <div className="pilot-grid">
        {pilotRows(m).map((r) => <div key={r.label}><small>{r.label}</small><b>{r.value}</b><span className="muted">{r.note}</span></div>)}
      </div>
    </div>
  )
}
