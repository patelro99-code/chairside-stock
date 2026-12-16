import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { currentPrincipal, currentUser } from '../lib/repo'
import { can, type Action } from '../lib/permissions'
import type { Location, User } from '../lib/types'

const ToastCtx = createContext<(msg: string) => void>(() => {})
const UndoCtx = createContext<(msg: string, undo: () => void) => void>(() => {})

/** Toasts. A plain one stays 3.2 s; one with Undo stays 5 s (v5). */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<{ text: string; undo?: () => void }>()
  const show = useCallback((m: string) => {
    const t = { text: m }
    setMsg(t)
    setTimeout(() => setMsg((cur) => (cur === t ? undefined : cur)), 3200)
  }, [])
  const showUndo = useCallback((m: string, undo: () => void) => {
    const t = { text: m, undo }
    setMsg(t)
    setTimeout(() => setMsg((cur) => (cur === t ? undefined : cur)), 5000)
  }, [])
  return (
    <ToastCtx.Provider value={show}>
      <UndoCtx.Provider value={showUndo}>
        {children}
        {msg ? (
          <div className="toast" role="status">
            <span>{msg.text}</span>
            {msg.undo ? <button type="button" className="toast-undo" onClick={() => { msg.undo?.(); setMsg(undefined) }}>Undo</button> : null}
          </div>
        ) : null}
      </UndoCtx.Provider>
    </ToastCtx.Provider>
  )
}
export const useToast = () => useContext(ToastCtx)
export const useUndoToast = () => useContext(UndoCtx)

export function useUser(): User | undefined {
  return useLiveQuery(() => currentUser(), [])
}

/** Practice staff or a supplier portal user (demo switcher). */
export function usePrincipal() {
  return useLiveQuery(() => currentPrincipal(), [])
}

export function useCan(action: Action): boolean {
  const u = useUser()
  return !!u && can(u.role, action)
}

export function Counter({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <div className="counter">
      <button aria-label="One less" onClick={() => onChange(Math.max(0, value - 1))}>−</button>
      <input inputMode="numeric" aria-label="Count" value={value} onChange={(e) => onChange(Math.max(0, Number(e.target.value.replace(/\D/g, '')) || 0))} />
      <button aria-label="One more" onClick={() => onChange(value + 1)}>+</button>
    </div>
  )
}

export function locationPath(locations: Location[] | undefined, id: string | undefined): string {
  if (!locations || !id) return ''
  const byId = new Map(locations.map((l) => [l.id, l]))
  const parts: string[] = []
  let cur = byId.get(id)
  while (cur && cur.kind !== 'practice') { parts.unshift(cur.name); cur = cur.parentId ? byId.get(cur.parentId) : undefined }
  return parts.join(' › ')
}

export function LocationPicker({ value, onChange, kinds = ['shelf', 'drawer', 'cupboard', 'room'], label }: {
  value?: string; onChange: (id: string) => void; kinds?: Location['kind'][]; label?: string
}) {
  const locations = useLiveQuery(() => db.locations.toArray(), [])
  const options = (locations ?? []).filter((l) => kinds.includes(l.kind))
    .map((l) => ({ id: l.id, path: locationPath(locations, l.id) }))
    .sort((a, b) => a.path.localeCompare(b.path))
  return (
    <div>
      {label ? <label>{label}</label> : null}
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose…</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.path}</option>)}
      </select>
    </div>
  )
}

export function PhotoButton({ onPhoto, label = '📸 Take shelf photo' }: { onPhoto: (id: string, url: string) => void; label?: string }) {
  return (
    <label className="btn" style={{ color: 'var(--ink)', fontSize: '1rem', marginBottom: 0 }}>
      {label}
      <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={async (e) => {
        const f = e.target.files?.[0]
        if (!f) return
        const id = globalThis.crypto?.randomUUID?.() ?? String(Date.now())
        await db.photos.put({ id, blob: f, takenAt: new Date().toISOString() })
        onPhoto(id, URL.createObjectURL(f))
        e.target.value = ''
      }} />
    </label>
  )
}

/** Spoken counts: "twelve", "12", "a dozen". Returns undefined if no number heard. */
export function parseSpokenNumber(s: string): number | undefined {
  const digits = s.match(/\d+/)
  if (digits) return Number(digits[0])
  const words: Record<string, number> = {
    zero: 0, none: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, dozen: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
    eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  }
  let total: number | undefined
  for (const w of s.toLowerCase().split(/[\s-]+/)) if (w in words) total = (total ?? 0) + words[w]
  return total
}

export function VoiceButton({ onNumber }: { onNumber: (n: number) => void }) {
  const SR = (globalThis as unknown as { webkitSpeechRecognition?: new () => SpeechRec; SpeechRecognition?: new () => SpeechRec })
  const Ctor = SR.SpeechRecognition ?? SR.webkitSpeechRecognition
  const toast = useToast()
  if (!Ctor) return null
  return (
    <button className="small" aria-label="Say the count" onClick={() => {
      const r = new Ctor()
      r.lang = 'en-GB'
      r.onresult = (e) => {
        const n = parseSpokenNumber(e.results[0][0].transcript)
        if (n === undefined) toast(`Didn't catch a number: "${e.results[0][0].transcript}"`)
        else onNumber(n)
      }
      r.start()
    }}>🎙️</button>
  )
}

interface SpeechRec {
  lang: string
  onresult: (e: { results: { [i: number]: { [j: number]: { transcript: string } } } }) => void
  start: () => void
}
