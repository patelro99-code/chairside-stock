// The pilot panel on the Desk: four numbers and a one-page PDF.

import { useLiveQuery } from 'dexie-react-hooks'
import { loadEffort, loadPilot, pilotPdf, pilotRows } from '../lib/pilot'
import { DISCIPLINE_LABEL } from '../ui/kit'
import type { Discipline } from '../lib/types'

export function PilotPanel({ siteName }: { siteName?: string }) {
  const m = useLiveQuery(() => loadPilot(), [])
  const effort = useLiveQuery(() => loadEffort(), [])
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
      {effort?.length ? (
        <div className="pilot-effort" data-testid="pilot-effort">
          <b>Effort per appointment (Done to logged)</b>
          <table className="kv">
            <thead><tr><th>Treatment type</th><th>Appointments</th><th>Median time</th><th>Median taps</th><th>No changes</th></tr></thead>
            <tbody>{effort.map((e) => (
              <tr key={e.discipline}><td>{DISCIPLINE_LABEL[e.discipline as Discipline] ?? 'Other'}</td><td>{e.appointments}</td>
                <td>{e.medianSeconds !== undefined ? `${e.medianSeconds} s` : '–'}</td><td>{e.medianTaps ?? '–'}</td><td>{Math.round(e.noChangeShare * 100)}%</td></tr>
            ))}</tbody>
          </table>
        </div>
      ) : null}
    </div>
  )
}
