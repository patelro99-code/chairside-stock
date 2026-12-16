// v4 milestone 2: the as-you-go question, and "Set levels" at the start, one item per card.

import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { answerLevelPrompt, cupboardLevelCards, cupboardsInOrder, promptSuggestion, saveStartLevel, useSuggestionsForCupboard, type StartLevelCard } from '../lib/levels'
import { cue } from '../lib/feedback'
import { useToast } from '../components/ui'
import { useSite } from '../components/workflow'
import { Empty, Title } from './kit'

export function Stepper({ value, onChange, label }: { value: number; onChange: (n: number) => void; label: string }) {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" aria-label={`Fewer: ${label}`} onClick={() => onChange(Math.max(0, value - 1))}>−</button>
      <output aria-live="polite">{value}</output>
      <button type="button" aria-label={`More: ${label}`} onClick={() => onChange(value + 1)}>+</button>
    </div>
  )
}

/** Bottom sheet: "How many should you keep here?" with the suggested number, Save, and Skip. Asked once per item per site. */
export function LevelPromptSheet({ siteId, productId, productName, locationId, onDone }: {
  siteId: string; productId: string; productName: string; locationId?: string; onDone: () => void
}) {
  const toast = useToast()
  const [n, setN] = useState<number>()
  const [busy, setBusy] = useState(false)
  useEffect(() => { promptSuggestion(productId).then((m) => setN(m.keepAtLeast)).catch(() => setN(1)) }, [productId])
  async function answer(a: Parameters<typeof answerLevelPrompt>[2]) {
    setBusy(true)
    try {
      await answerLevelPrompt(siteId, productId, a)
      cue('ok')
      toast(a === 'skip' ? 'OK. The app will learn how many you use.' : `Saved. We'll suggest an order below ${(a as { keepAtLeast: number }).keepAtLeast}.`)
      onDone()
    } catch (e) { cue('error'); toast((e as Error).message); onDone() } finally { setBusy(false) }
  }
  if (n === undefined) return null
  return (
    <div className="sheet-backdrop" role="dialog" aria-modal="true" aria-label="How many should you keep here?">
      <div className="sheet">
        <h2>How many should you keep here?</h2>
        <p className="muted">{productName}. We'll suggest an order when you have fewer than this.</p>
        <Stepper value={n} onChange={setN} label="Keep at least" />
        <button className="xl primary block" disabled={busy} onClick={() => answer({ keepAtLeast: n, locationId })}>Save</button>
        <button className="link-btn block" disabled={busy} onClick={() => answer('skip')}>Skip, let the app learn</button>
      </div>
    </div>
  )
}

/** Set levels, room by room and cupboard by cupboard. One item per card; after a cupboard's list, use the suggestions in one go. */
export function SetLevels() {
  const toast = useToast()
  const [siteId] = useSite()
  const order = useLiveQuery(async () => cupboardsInOrder(await db.locations.toArray(), siteId), [siteId])
  const [cIdx, setCIdx] = useState(0)
  const [cards, setCards] = useState<StartLevelCard[]>()
  const [i, setI] = useState<number>()
  const [keep, setKeep] = useState(0)
  const [top, setTop] = useState(0)
  const cur = order?.[cIdx]
  useEffect(() => { setCards(undefined); setI(undefined); if (cur) cupboardLevelCards(cur.cupboard.id).then(setCards) }, [cur?.cupboard.id])
  useEffect(() => { const c = i !== undefined ? cards?.[i] : undefined; if (c) { setKeep(c.keepAtLeast); setTop(c.topUpTo) } }, [i, cards])
  if (!order) return null
  if (!order.length) return <div className="screen"><Title back="/more">Set levels</Title><Empty icon="label" title="No cupboards yet">Add rooms and cupboards first, then set levels here.</Empty></div>
  if (!cur) return <div className="screen"><Title back="/more">Set levels</Title><Empty icon="check" title="All cupboards done">Items you skipped will get levels as the app learns how many you use.</Empty></div>
  const next = () => { if (cards && i !== undefined && i + 1 < cards.length) setI(i + 1); else { setCIdx(cIdx + 1) } }
  const where = `${cur.room.name}, ${cur.cupboard.name}`
  if (!cards) return null
  if (i === undefined) {
    return (
      <div className="screen">
        <Title back="/more" sub={`Cupboard ${cIdx + 1} of ${order.length}`}>{where}</Title>
        {cards.length ? (
          <>
            <div className="s-card quiet">
              {cards.map((c) => <div key={c.product.id} className="line"><div className="name"><b>{c.product.name}</b><small className="muted">Here now: {c.onHand} · suggest keep at least {c.keepAtLeast}, top up to {c.topUpTo}</small></div></div>)}
            </div>
            <button className="xl primary block" onClick={() => setI(0)}>Go through them one by one</button>
            <button className="xl block" onClick={async () => { const r = await useSuggestionsForCupboard(cur.cupboard.id); cue('ok'); toast(`Saved ${r.length} levels`); setCIdx(cIdx + 1) }}>Use suggestions for this cupboard</button>
          </>
        ) : <><Empty icon="check" title="Nothing to set here">Every item here already has a level, or the cupboard is empty.</Empty><button className="xl primary block" onClick={() => setCIdx(cIdx + 1)}>Next cupboard</button></>}
      </div>
    )
  }
  const c = cards[i]
  return (
    <div className="screen">
      <Title sub={`${where} · item ${i + 1} of ${cards.length}`}>{c.product.name}</Title>
      <div className="s-card center"><p className="done-sub">Here now: <b>{c.onHand}</b></p></div>
      <h2 className="s-h2">Keep at least</h2>
      <Stepper value={keep} onChange={(n) => { setKeep(n); if (top < n) setTop(n) }} label="Keep at least" />
      <h2 className="s-h2">Top up to</h2>
      <Stepper value={top} onChange={(n) => setTop(Math.max(n, keep))} label="Top up to" />
      <button className="xl primary block" onClick={async () => { try { await saveStartLevel(c.locationId, c.product.id, keep, top); cue('ok'); next() } catch (e) { cue('error'); toast((e as Error).message) } }}>Save</button>
      <button className="link-btn block" onClick={next}>Skip, let the app learn</button>
    </div>
  )
}
