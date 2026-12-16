// v4 milestone 2: the as-you-go question, and "Set levels" at the start, one item per card.

import { useEffect, useState } from 'react'
import { answerLevelPrompt, promptSuggestion } from '../lib/levels'
import { cue } from '../lib/feedback'
import { useToast } from '../components/ui'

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

