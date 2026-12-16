// v4 milestone 2: "Set levels" at the start, room by room and cupboard by cupboard, one item per card.
// For installers (if the practice chose "Our installers") and for managers. Data only via levels.ts and installPortal.ts.

import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { cupboardLevelCards, saveStartLevel, siteCupboards, useSuggestionsForCupboard, type StartLevelCard } from '../lib/levels'
import { installView } from '../lib/installPortal'
import { cue } from '../lib/feedback'
import { useToast } from '../components/ui'
import { useSite } from '../components/workflow'
import { Empty, Title } from '../simple/kit'
import { Stepper } from '../simple/Levels'

/** Set levels, room by room and cupboard by cupboard. One item per card; after a cupboard's list, use the suggestions in one go. */
export function SetLevels() {
  const toast = useToast()
  const [chosenSite] = useSite()
  const install = useLiveQuery(async () => (await installView().catch(() => undefined)) ?? null, [])
  const siteId = install?.session.siteId ?? chosenSite
  const order = useLiveQuery(() => siteCupboards(siteId).catch(() => []), [siteId])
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
