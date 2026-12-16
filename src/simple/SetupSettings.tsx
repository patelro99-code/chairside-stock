// v4 Settings: how the practice started (changeable), how level suggestions are handled, and AI photo check usage.

import { useLiveQuery } from 'dexie-react-hooks'
import { useNavigate } from 'react-router-dom'
import { getSettings, saveSettings } from '../lib/repo'
import { choosePracticeSetup, getPracticeSetup, LEVELS_LABEL, MODE_LABEL } from '../lib/setup'
import { seedEmptyPractice } from '../lib/seed'
import { monthUsage } from '../lib/vision'
import { useCan, useToast } from '../components/ui'
import type { LevelPolicy, LevelsAtStart, SetupMode } from '../lib/types'

const POLICY_LABEL: Record<LevelPolicy, string> = {
  ask: 'Ask us about each change',
  auto_small: 'Change small amounts automatically',
  off: 'Don’t suggest level changes',
}

export function SetupSettings() {
  const toast = useToast()
  const nav = useNavigate()
  const canEdit = useCan('edit_settings')
  const data = useLiveQuery(async () => ({ setup: await getPracticeSetup(), s: await getSettings(), usage: await monthUsage() }), [])
  if (!data) return null
  const { setup, s, usage } = data
  const num = (k: 'autoSmallPct' | 'reviewPeriodDays' | 'visionMonthlyCap', labelText: string) => (
    <div style={{ flex: 1, minWidth: 150 }}>
      <label>{labelText}</label>
      <input inputMode="numeric" disabled={!canEdit} defaultValue={String(s[k])}
        onBlur={async (e) => { const v = Math.round(Number(e.target.value.replace(/[^\d.]/g, ''))); if (!Number.isFinite(v)) return; await saveSettings({ [k]: v }); toast('Saved') }} />
    </div>
  )
  return (
    <>
      <div className="card stack">
        <b>How you started</b>
        <p className="small-text">Status: {setup.status === 'live' ? 'live' : setup.status === 'in_progress' ? 'install in progress' : 'not started yet'}</p>
        <label>Way of starting</label>
        <select disabled={!canEdit} value={setup.mode} onChange={async (e) => { await choosePracticeSetup({ mode: e.target.value as SetupMode }); toast('Saved') }}>
          {(Object.keys(MODE_LABEL) as SetupMode[]).map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
        </select>
        <label>Minimum levels at the start</label>
        <select disabled={!canEdit} value={setup.levelsAtStart} onChange={async (e) => { await choosePracticeSetup({ levelsAtStart: e.target.value as LevelsAtStart }); toast('Saved') }}>
          {(Object.keys(LEVELS_LABEL) as LevelsAtStart[]).map((m) => <option key={m} value={m}>{LEVELS_LABEL[m]}</option>)}
        </select>
        {setup.status !== 'live' && canEdit ? <button className="small" onClick={() => nav('/install')}>Open the install</button> : null}
        <p className="muted small-text">A practice that started as you go can book an install later: the install's confirmed counts simply become new counts.</p>
      </div>
      <div className="card stack">
        <b>Learning stock levels</b>
        <label>When the app suggests a new level</label>
        <select disabled={!canEdit} value={s.levelPolicy} onChange={async (e) => { await saveSettings({ levelPolicy: e.target.value as LevelPolicy }); toast('Saved') }}>
          {(Object.keys(POLICY_LABEL) as LevelPolicy[]).map((m) => <option key={m} value={m}>{POLICY_LABEL[m]}</option>)}
        </select>
        <div className="row">
          {num('autoSmallPct', 'Small change: up to %')}
          {num('reviewPeriodDays', 'We check stock every (days)')}
        </div>
        <p className="muted small-text">Automatic changes never touch emergency drugs and kit, implants, components, biomaterials or medicines. Every automatic change shows in "Levels changed" with Undo.</p>
      </div>
      <div className="card stack">
        <b>AI photo checks</b>
        <p className="usage-line">AI photo checks this month: <b>{usage.photos} of {s.visionMonthlyCap}</b></p>
        <div className="progress-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, s.visionMonthlyCap ? (usage.photos / s.visionMonthlyCap) * 100 : 100)}%` }} /></div>
        <div className="row">{num('visionMonthlyCap', 'Monthly limit (photos)')}</div>
        <label className="row" style={{ alignItems: 'center', gap: 10 }}><input type="checkbox" disabled={!canEdit} checked={s.cloudPhotoChecks} onChange={async (e) => { await saveSettings({ cloudPhotoChecks: e.target.checked }); toast('Saved') }} style={{ width: 28, height: 28 }} /> Send photos for a check when the app doesn't know the item</label>
        <label className="row" style={{ alignItems: 'center', gap: 10 }}><input type="checkbox" disabled={!canEdit} checked={s.onDeviceRecogniser} onChange={async (e) => { await saveSettings({ onDeviceRecogniser: e.target.checked }); toast('Saved') }} style={{ width: 28, height: 28 }} /> Try recognising items on this phone (experimental, often wrong)</label>
        <p className="muted small-text">{usage.provider === 'mock' ? 'AI photo checks are off in this demo. A built-in demo stand-in answers instead, at no cost.' : `Provider: ${usage.provider}`}</p>
      </div>
      {canEdit ? (
        <div className="card stack">
          <b>Demo</b>
          <button className="small" onClick={async () => { if (confirm('Replace the demo data on this device with an empty practice?')) { await seedEmptyPractice(); toast('Empty demo practice ready'); nav('/') } }}>Start an empty demo practice</button>
          <p className="muted small-text">Same staff, catalogue and suppliers, but no rooms, shelves or stock, so you can try the start screen.</p>
        </div>
      ) : null}
    </>
  )
}
