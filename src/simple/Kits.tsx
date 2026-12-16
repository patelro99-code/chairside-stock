// Settings > Kits (v5): one card per treatment with its lines. Managers and dentists edit; everyone can look.
// Kits learn from end checks, but a person decides (A11): an edited kit says who changed it and stays as they left it.

import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { getSettings, resetKitTemplate, saveKitTemplate, saveSettings } from '../lib/repo'
import { lineLabel } from '../lib/kits'
import { can } from '../lib/permissions'
import { useToast, useUser } from '../components/ui'
import { Title } from './kit'
import { BottomSheet, Chip, ChipRow, DISCIPLINE_LABEL, Stepper } from '../ui/kit'
import type { Discipline, KitLineMode, KitTemplate, KitTemplateLine } from '../lib/types'

const MODE_WORD: Record<KitLineMode, string> = { deduct: 'taken off when done', scan: 'scanned', check: 'check it is on the tray' }

function Editor({ t, onClose }: { t: KitTemplate; onClose: () => void }) {
  const toast = useToast()
  const [lines, setLines] = useState<KitTemplateLine[]>(t.lines)
  const [match, setMatch] = useState('')
  const [mode, setMode] = useState<KitLineMode>('deduct')
  const [busy, setBusy] = useState(false)
  const set = (i: number, perCase: number) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, perCase } : l)))
  async function save() {
    setBusy(true)
    try { await saveKitTemplate(t.id, lines, t.version); toast('Kit saved'); onClose() } catch (e) { toast((e as Error).message) } finally { setBusy(false) }
  }
  async function reset() {
    setBusy(true)
    try { await resetKitTemplate(t.id); toast('Back to the standard kit'); onClose() } catch (e) { toast((e as Error).message) } finally { setBusy(false) }
  }
  return (
    <BottomSheet open onClose={onClose} title={t.treatment} footer={<button className="xl primary block" disabled={busy} onClick={save}>Save kit</button>}>
      <div className="v-list">
        {lines.map((l, i) => (
          <div key={`${l.match}-${i}`} className="kit-edit-row">
            <span className="v-card-text"><b>{lineLabel(l)}</b><small>{MODE_WORD[l.mode]}</small></span>
            <Stepper label={lineLabel(l)} value={l.perCase} min={0} max={20} onChange={(v) => set(i, v)} />
          </div>
        ))}
      </div>
      <h3 className="s-h2">Add a line</h3>
      <div className="row">
        <input aria-label="Item name contains" placeholder="e.g. paper point cell" value={match} onChange={(e) => setMatch(e.target.value)} />
        <select aria-label="How it is tracked" value={mode} onChange={(e) => setMode(e.target.value as KitLineMode)}>
          <option value="deduct">Taken off when done</option><option value="scan">Scanned</option><option value="check">Instrument check</option>
        </select>
        <button type="button" disabled={!match.trim()} onClick={() => { setLines((ls) => [...ls, { match: match.trim().toLowerCase(), perCase: 1, mode }]); setMatch('') }}>Add</button>
      </div>
      <button type="button" className="link-btn" disabled={busy} onClick={reset}>Reset to the standard kit</button>
    </BottomSheet>
  )
}

export function KitsPage() {
  const user = useUser()
  const templates = useLiveQuery(() => db.kitTemplates.toArray(), [])
  const users = useLiveQuery(() => db.users.toArray(), [])
  const [disc, setDisc] = useState<Discipline | 'all'>('all')
  const [params] = useSearchParams()
  const [open, setOpen] = useState<string | undefined>(params.get('kit') ?? undefined)
  if (!templates || !user) return null
  const editable = can(user.role, 'edit_kits')
  const shown = templates.filter((t) => disc === 'all' || t.discipline === disc).sort((a, b) => a.discipline.localeCompare(b.discipline) || a.treatment.localeCompare(b.treatment))
  const editing = templates.find((t) => t.id === open)
  return (
    <div className="screen">
      <Title back="/settings" sub="What each treatment uses. Kit items come off stock when an appointment is marked done.">Kits</Title>
      <ChipRow label="Discipline">
        <Chip on={disc === 'all'} onClick={() => setDisc('all')}>All</Chip>
        {(Object.keys(DISCIPLINE_LABEL) as Discipline[]).map((d) => <Chip key={d} on={disc === d} onClick={() => setDisc(d)}>{DISCIPLINE_LABEL[d]}</Chip>)}
      </ChipRow>
      <div className="v-list">
        {shown.map((t) => (
          <div key={t.id} className="v-card kit-card" data-testid="kit-card">
            <div className="v-card-head">
              <span className="v-card-text"><b>{t.treatment}</b><small>{DISCIPLINE_LABEL[t.discipline]}{t.editedBy ? ` · changed by ${users?.find((u) => u.id === t.editedBy)?.name.split(' (')[0] ?? 'someone'}` : ' · standard kit'}</small></span>
            </div>
            <ul className="kit-lines">
              {t.lines.map((l) => <li key={`${l.match}-${l.mode}`}><span>{l.perCase} × {lineLabel(l)}</span><small className={`mode ${l.mode}`}>{l.mode === 'deduct' ? 'kit' : l.mode === 'scan' ? 'scan' : 'check'}</small></li>)}
            </ul>
            {editable ? <button type="button" className="small" onClick={() => setOpen(t.id)}>Edit {t.treatment}</button> : null}
          </div>
        ))}
      </div>
      {!editable ? <p className="s-note">Only managers and dentists can change kits.</p> : null}
      {editing ? <Editor t={editing} onClose={() => setOpen(undefined)} /> : null}
    </div>
  )
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** Settings card for the chairside flow: kits, the shelf check day and the (off by default) tray check. */
export function ChairsideSettings() {
  const user = useUser()
  const toast = useToast()
  const s = useLiveQuery(() => getSettings(), [])
  if (!s || !user) return null
  const manager = can(user.role, 'edit_settings')
  const save = async (patch: Parameters<typeof saveSettings>[0]) => {
    try { await saveSettings(patch); toast('Saved') } catch (e) { toast((e as Error).message) }
  }
  return (
    <div className="card stack" data-testid="chairside-settings">
      <b>Chairside flow</b>
      <a className="btn block" href="#/settings/kits">Kits for each treatment</a>
      <label>Weekly shelf check day
        <select disabled={!manager} value={s.shelfCheckDay ?? 1} onChange={(e) => save({ shelfCheckDay: Number(e.target.value) })}>
          {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
        </select>
      </label>
      <button type="button" className={`switch-row${s.trayCheck ? ' on' : ''}`} aria-pressed={!!s.trayCheck} disabled={!manager} onClick={() => save({ trayCheck: !s.trayCheck })}>
        <span><b>Check the tray with a photo</b><small>Optional. The app suggests; a person confirms. Photos are deleted straight after the check.</small></span>
        <span className="switch" aria-hidden="true"><span /></span>
      </button>
    </div>
  )
}
