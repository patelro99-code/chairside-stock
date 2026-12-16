// v4 milestone 3: level suggestions on the manager's Home, one decision per screen, and the weekly "Levels changed" list.

import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { acceptSuggestion, changeSuggestion, dismissSuggestion, levelsChangedThisWeek, openSuggestions, recomputeSuggestions, undoAutoChange } from '../lib/learning'
import { plainName } from '../lib/forecast'
import { cue } from '../lib/feedback'
import { useCan, useToast, useUser } from '../components/ui'
import { acceptKitSuggestion, dismissKitSuggestion, markKitSuggestionChanged, openKitSuggestions, recomputeKitSuggestions } from '../lib/kitLearning'
import { Empty, Title, Todo } from './kit'
import { Stepper } from './Levels'
import type { LevelSuggestion } from '../lib/types'

/** When the app opens, recompute suggestions for the manager's sites, at most once a day. */
export function useDailyRecompute(siteIds: string[] | undefined) {
  useEffect(() => {
    if (!siteIds?.length) return
    let live = true
    ;(async () => { for (const s of siteIds) { if (!live) return; await recomputeSuggestions(s).catch(() => undefined) } })()
    return () => { live = false }
  }, [siteIds?.join(',')])
}

export function suggestionSentence(s: LevelSuggestion, productName: string) {
  return `${plainName(productName)}: keep at least ${s.min}${s.currentMin !== undefined ? ` (now ${s.currentMin})` : ''}.`
}

/** The card on Home: the oldest open suggestion, with Accept, Change and Not now. */
export function SuggestionCard({ siteIds }: { siteIds: string[] }) {
  const toast = useToast()
  const data = useLiveQuery(async () => {
    const open = await openSuggestions(siteIds)
    const s = open[0]
    return { s, n: open.length, product: s ? await db.products.get(s.productId) : undefined, site: s ? await db.locations.get(s.siteId) : undefined }
  }, [siteIds.join(',')])
  const [editing, setEditing] = useState(false)
  const [min, setMin] = useState(0)
  const [max, setMax] = useState(0)
  if (!data?.s || !data.product) return null
  const { s, product, site } = data
  const act = async (fn: () => Promise<unknown>, msg: string) => { try { await fn(); cue('ok'); toast(msg); setEditing(false) } catch (e) { cue('error'); toast((e as Error).message) } }
  return (
    <div className="s-card changes" style={{ marginBottom: 14 }}>
      <div className="alarm-head"><b>New level suggested{data.n > 1 ? ` (1 of ${data.n})` : ''}</b></div>
      <p style={{ fontSize: '1.1rem', margin: '8px 0 4px' }}><b>{suggestionSentence(s, product.name)}</b></p>
      <p style={{ margin: '0 0 12px' }}>{s.reason}{site ? ` ${site.name}.` : ''}</p>
      {editing ? (
        <>
          <p className="muted">Keep at least</p><Stepper value={min} onChange={(n) => { setMin(n); if (max < n) setMax(n) }} label="Keep at least" />
          <p className="muted">Top up to</p><Stepper value={max} onChange={(n) => setMax(Math.max(n, min))} label="Top up to" />
          <button className="xl primary block" onClick={() => act(() => changeSuggestion(s.id, min, max), 'Saved your level')}>Save my level</button>
          <button className="link-btn block" onClick={() => setEditing(false)}>Back</button>
        </>
      ) : (
        <>
          <button className="xl primary block" onClick={() => act(() => acceptSuggestion(s.id), 'Level updated')}>Accept</button>
          <button className="xl block" onClick={() => { setMin(s.min); setMax(s.max); setEditing(true) }}>Change</button>
          <button className="link-btn block" onClick={() => act(() => dismissSuggestion(s.id), 'OK, not now')}>Not now</button>
        </>
      )}
    </div>
  )
}

/** Home rows: automatic level changes this week, and neutral recount to-dos. */
export function LearningTodos({ siteIds }: { siteIds: string[] }) {
  const nav = useNavigate()
  const data = useLiveQuery(async () => ({
    changed: (await levelsChangedThisWeek()).filter((s) => siteIds.includes(s.siteId)).length,
    drops: (await db.notifications.where('audience').equals('role:manager').toArray()).filter((n) => n.kind === 'unusual_drop' && !n.readAt),
  }), [siteIds.join(',')])
  if (!data) return null
  return (
    <>
      {data.drops.map((n) => <Todo key={n.id} icon="count" title={n.text} sub="Count the shelf again to check" onClick={async () => { await db.notifications.update(n.id, { readAt: new Date().toISOString() }); nav('/stocktake') }} />)}
      {data.changed ? <Todo to="/levels" icon="low" title={`${data.changed} level${data.changed === 1 ? '' : 's'} changed this week`} sub="Small changes made automatically. Undo any of them." count={data.changed} /> : null}
    </>
  )
}

/** All open suggestions and this week's automatic changes. */
export function LevelsPage() {
  const toast = useToast()
  const user = useUser()
  const data = useLiveQuery(async () => {
    const [open, changed, products] = await Promise.all([openSuggestions(user?.siteIds), levelsChangedThisWeek(), db.products.toArray()])
    return { open, changed, name: (id: string) => products.find((p) => p.id === id)?.name ?? id }
  }, [user?.id])
  if (!data) return null
  return (
    <div className="screen">
      <Title back="/more">Levels</Title>
      <SuggestionCard siteIds={user?.siteIds ?? []} />
      <h2 className="s-h2">Levels changed this week</h2>
      {data.changed.length ? (
        <div className="s-list">{data.changed.map((s) => (
          <div key={s.id} className="s-card quiet line">
            <div className="name"><b>{plainName(data.name(s.productId))}</b><small className="muted">Keep at least {s.previous?.min ?? '?'} → {s.min}. {s.reason}</small></div>
            <button className="small" onClick={async () => { await undoAutoChange(s.id); cue('ok'); toast('Put back') }}>Undo</button>
          </div>
        ))}</div>
      ) : <Empty icon="check" title="No automatic changes">With "Change small amounts automatically" on in Settings, small changes show here with Undo.</Empty>}
      {!data.open.length ? <p className="s-note">No suggestions waiting. <Link to="/settings">Settings</Link></p> : null}
    </div>
  )
}

// ---------- v5: kit learning (A11: kits learn, a person decides) ----------

/** One kit suggestion at a time for managers: Accept, Change or Not now. Never changes a kit by itself. */
export function KitLearningCard({ siteIds }: { siteIds: string[] }) {
  const toast = useToast()
  const nav = useNavigate()
  const canEdit = useCan('edit_kits')
  useEffect(() => { if (canEdit && siteIds.length) recomputeKitSuggestions(siteIds).catch(() => undefined) }, [canEdit, siteIds.join(',')])
  const data = useLiveQuery(async () => { const open = await openKitSuggestions(siteIds); return { s: open[0], n: open.length } }, [siteIds.join(',')])
  if (!canEdit || !data?.s) return null
  const { s } = data
  const act = async (fn: () => Promise<unknown>, msg: string) => { try { await fn(); cue('ok'); toast(msg) } catch (e) { cue('error'); toast((e as Error).message) } }
  const title = s.kind === 'per_case' ? 'A kit may need updating' : s.kind === 'review' ? 'Kits may be out of date' : 'Something to look at'
  return (
    <div className={`s-card ${s.kind === 'review' ? 'alarm' : 'changes'} kit-learning`} style={{ marginBottom: 14 }} data-testid="kit-learning">
      <div className="alarm-head"><b>{title}{data.n > 1 ? ` (1 of ${data.n})` : ''}</b></div>
      <p style={{ fontSize: '1.1rem', margin: '8px 0 12px' }}><b>{s.reason}</b></p>
      {s.kind === 'review' ? <p className="muted">Most drift: {s.match}. {s.current}% of end checks said "No changes" this month.</p> : null}
      {s.kind === 'per_case' ? (
        <>
          <button className="xl primary block" onClick={() => act(() => acceptKitSuggestion(s.id), 'Kit updated')}>Accept</button>
          <button className="xl block" onClick={() => act(async () => { await markKitSuggestionChanged(s.id); nav(`/settings/kits?kit=${s.kitTemplateId}`) }, 'Change it your way')}>Change</button>
        </>
      ) : (
        <button className="xl primary block" onClick={() => act(async () => { await markKitSuggestionChanged(s.id); nav(s.kitTemplateId ? `/settings/kits?kit=${s.kitTemplateId}` : '/settings/kits') }, 'Opening the kits')}>Review the kits</button>
      )}
      <button className="link-btn block" onClick={() => act(() => dismissKitSuggestion(s.id), 'OK, not now')}>Not now</button>
    </div>
  )
}
