// Owner reports: what the stock is worth, what was thrown away, and what materials each clinician and procedure uses.

import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { loadOwnerReports } from '../lib/ownerReports'
import { useUser } from '../components/ui'
import { Title, money } from './kit'

/** The owner's weekly summary: four plain sentences, newest week first. */
export function WeekCard({ lines }: { lines: string[] }) {
  return (
    <div className="v-card week-card" data-testid="week-card">
      <p className="eyebrow">This week</p>
      <ul className="week-lines">{lines.map((l) => <li key={l}>{l}</li>)}</ul>
    </div>
  )
}

const monthName = (m: string) => new Date(m + '-15T12:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })

export function OwnerReports() {
  const user = useUser()
  const r = useLiveQuery(() => loadOwnerReports(), [])
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7))
  if (!user || !r) return null
  if (user.role !== 'owner' && user.role !== 'manager') return <div className="screen"><Title>Owner reports</Title><p>These are for the owner and practice manager.</p></div>
  const site = (id?: string) => r.sites.find((s) => s.id === id)?.name ?? id ?? ''
  const who = (id?: string) => (id ? r.users.find((u) => u.id === id)?.name.split(' (')[0] ?? id : 'Not linked to a clinician')
  const total = r.valuation.reduce((s, v) => s + v.valuePence, 0)
  return (
    <div className="screen" data-testid="owner-reports">
      <Title sub="At what you paid. Estimates are marked.">Owner reports</Title>

      <WeekCard lines={r.week.lines} />

      <div className="s-card">
        <b>Stock on the shelves</b>
        <p className="big-number">{money(total)}</p>
        {r.valuation.map((v) => <div key={v.siteId} className="sup-line"><span>{site(v.siteId)} · {v.units} units</span><b>{money(v.valuePence)}</b></div>)}
        <p className="muted small-text">Valued at your most recent delivery prices first (oldest-dated stock is used first, so what's left is what you bought last), then the catalogue price.</p>
      </div>

      <div className="s-card">
        <b>Thrown away</b>
        {r.waste.length ? r.waste.slice(0, 6).map((w) => <div key={w.month} className="sup-line"><span>{monthName(w.month)} · {w.units} units</span><b>{money(w.valuePence)}</b></div>)
          : <p className="muted">Nothing written off yet.</p>}
      </div>

      <div className="s-card">
        <b>Materials per clinician</b>
        {r.byClinician.length ? r.byClinician.map((c) => <div key={c.clinicianId ?? 'none'} className="sup-line"><span>{who(c.clinicianId)} · {c.units} items</span><b>{money(c.valuePence)}</b></div>)
          : <p className="muted">Fills in as dentists request items and implants are recorded.</p>}
      </div>

      <div className="s-card">
        <b>Materials per procedure <span className="muted">(estimate)</span></b>
        {r.byProcedure.length ? r.byProcedure.map((p) => <div key={p.treatment} className="sup-line"><span>{p.treatment}{p.procedures ? ` · ${p.procedures} done · ${money(p.perProcedurePence)} each` : ''}</span><b>{money(p.valuePence)}</b></div>)
          : <p className="muted">Fills in as stock is used on days with appointments.</p>}
        <p className="muted small-text">A clinician's materials on a day are shared equally across their appointments that day.</p>
      </div>

      <div className="s-card">
        <b>Associate material recharge</b>
        <label>Month<input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
        <button className="xl primary block" onClick={() => {
          const blob = new Blob([r.recharge(month)], { type: 'text/csv' })
          const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `associate-recharge-${month}.csv`; a.click()
          setTimeout(() => URL.revokeObjectURL(a.href), 2000)
        }}>Download recharge CSV</button>
      </div>
    </div>
  )
}
