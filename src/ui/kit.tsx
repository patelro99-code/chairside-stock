// v5 design system components. Plain React and CSS classes from src/index.css (the "v5" section): no UI kit,
// no animation library. Every primary action is at least 64px tall (76px in glove mode), every colour pair is
// checked in src/ui/contrast.ts, and motion stays within 150-250 ms on transform and opacity only.

import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { Discipline } from '../lib/types'

// ---------- product picture: a rendered pack image, or an original monogram tile coloured by discipline ----------

export const DISCIPLINE_LABEL: Record<Discipline, string> = {
  restorative: 'Restorative', endodontic: 'Endodontic', prosthodontic: 'Prosthodontic', periodontal: 'Periodontal', oral_surgery: 'Oral surgery',
}

/** Two letters from a product name, skipping numbers and sizes: "NiTi rotary files 25/.06" → "NR". */
export function monogram(name: string): string {
  const words = name.replace(/\(.*?\)/g, '').split(/[\s/-]+/).filter((w) => /^[A-Za-z]/.test(w))
  return ((words[0]?.[0] ?? '?') + (words[1]?.[0] ?? '')).toUpperCase()
}

export function ProductPic({ name, image, discipline, size = 64 }: { name: string; image?: string; discipline?: Discipline | 'other'; size?: number }) {
  if (image) return <img className="pic" src={image} alt="" width={size} height={size} loading="lazy" />
  return <span className={`pic mono d-${discipline ?? 'other'}`} style={{ width: size, height: size }} aria-hidden="true">{monogram(name)}</span>
}

// ---------- cards and rails ----------

export function Card({ title, sub, pic, right, to, onClick, tone, children, testId }: {
  title: ReactNode; sub?: ReactNode; pic?: ReactNode; right?: ReactNode; to?: string; onClick?: () => void
  tone?: 'go' | 'wait' | 'bad'; children?: ReactNode; testId?: string
}) {
  const head = (
    <>
      {pic}
      <span className="v-card-text"><b>{title}</b>{sub ? <small>{sub}</small> : null}</span>
      {right}
    </>
  )
  const cls = `v-card${tone ? ` tone-${tone}` : ''}`
  if (to) return <Link to={to} className={cls} data-testid={testId}>{head}</Link>
  if (onClick) return <button type="button" className={cls} onClick={onClick} data-testid={testId}>{head}</button>
  return <div className={cls} data-testid={testId}><div className="v-card-head">{head}</div>{children}</div>
}

/** A horizontal list that scrolls sideways and snaps to each card. */
export function Rail({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  const id = useId()
  return (
    <section className="rail-wrap" aria-labelledby={id}>
      <div className="rail-head"><h2 id={id} className="s-h2 tight">{title}</h2>{action}</div>
      <div className="rail" role="list">{children}</div>
    </section>
  )
}
export function RailItem({ children }: { children: ReactNode }) { return <div className="rail-item" role="listitem">{children}</div> }

// ---------- live status ----------

export interface TrackStep { label: string; state: 'done' | 'now' | 'todo' }

/** Horizontal steps, a progress bar and one headline, like "Arrives Thursday" or "Kit ready". */
export function StatusTracker({ steps, headline, tone, label }: { steps: TrackStep[]; headline: string; tone?: 'go' | 'wait' | 'bad'; label?: string }) {
  const done = steps.filter((s) => s.state === 'done').length
  const now = steps.some((s) => s.state === 'now') ? 0.5 : 0
  const pct = Math.round(((done + now) / Math.max(1, steps.length)) * 100)
  return (
    <div className={`tracker${tone ? ` tone-${tone}` : ''}`}>
      <p className="tracker-head">{headline}</p>
      <div className="tracker-bar" role="progressbar" aria-label={label ?? headline} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><span style={{ transform: `scaleX(${pct / 100})` }} /></div>
      <ol className="tracker-steps">
        {steps.map((s) => <li key={s.label} className={`step-${s.state}`} aria-current={s.state === 'now' ? 'step' : undefined}>{s.label}</li>)}
      </ol>
    </div>
  )
}

// ---------- bottom sheet ----------

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * A sheet that rises from the bottom. Drag handle, swipe down or Escape closes it. Focus moves into it, Tab cycles
 * inside it (a focus trap), and focus goes back to whatever opened it when it closes.
 */
export function BottomSheet({ open, onClose, title, children, footer, testId }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; testId?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const opener = useRef<Element | null>(null)
  const drag = useRef<{ y: number; dy: number } | null>(null)
  const [dy, setDy] = useState(0)
  const titleId = useId()
  useEffect(() => {
    if (!open) return
    opener.current = document.activeElement
    const first = ref.current?.querySelector<HTMLElement>(FOCUSABLE)
    ;(first ?? ref.current)?.focus()
    return () => { (opener.current as HTMLElement | null)?.focus?.() }
  }, [open])
  if (!open) return null
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return }
    if (e.key !== 'Tab' || !ref.current) return
    const els = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)]
    if (!els.length) { e.preventDefault(); return }
    const first = els[0], last = els[els.length - 1]
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }
  const down = (e: PointerEvent) => { drag.current = { y: e.clientY, dy: 0 } }
  const move = (e: PointerEvent) => { if (!drag.current) return; drag.current.dy = Math.max(0, e.clientY - drag.current.y); setDy(drag.current.dy) }
  const up = () => { const d = drag.current?.dy ?? 0; drag.current = null; setDy(0); if (d > 90) onClose() }
  return (
    <div className="v-backdrop" onClick={onClose}>
      <div ref={ref} className="v-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} data-testid={testId}
        onKeyDown={onKey} onClick={(e) => e.stopPropagation()} style={dy ? { transform: `translateY(${dy}px)` } : undefined}>
        <button type="button" className="v-handle" aria-label="Close" onClick={onClose} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}><span /></button>
        <h2 id={titleId} className="v-sheet-title">{title}</h2>
        <div className="v-sheet-body">{children}</div>
        {footer ? <div className="v-sheet-foot">{footer}</div> : null}
      </div>
    </div>
  )
}

// ---------- the one bold action ----------

/** Sticky bottom bar with the screen's one primary action and a short summary, e.g. "3 items · £84.20". */
export function ActionBar({ summary, label, onClick, disabled, busy, secondary, inline }: {
  summary?: ReactNode; label: string; onClick: () => void; disabled?: boolean; busy?: boolean; secondary?: ReactNode; inline?: boolean
}) {
  return (
    <div className={`action-bar${inline ? ' inline' : ''}`}>
      {secondary}
      <button type="button" className="xl primary block action-main" onClick={onClick} disabled={disabled || busy}>
        <span>{label}</span>{summary ? <span className="action-sum">{summary}</span> : null}
      </button>
    </div>
  )
}

// ---------- stepper, chips, skeletons ----------

export function Stepper({ value, onChange, min = 0, max = 999, label, onTap }: { value: number; onChange: (n: number) => void; min?: number; max?: number; label: string; onTap?: () => void }) {
  const set = (n: number) => { onTap?.(); onChange(Math.min(max, Math.max(min, n))) }
  return (
    <div className="v-stepper" role="group" aria-label={label}>
      <button type="button" aria-label={`One less ${label}`} onClick={() => set(value - 1)} disabled={value <= min}>−</button>
      <output aria-live="polite">{value > 0 && min < 0 ? `+${value}` : value}</output>
      <button type="button" aria-label={`One more ${label}`} onClick={() => set(value + 1)} disabled={value >= max}>+</button>
    </div>
  )
}

export function Chip({ on, onClick, children }: { on?: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" className={`v-chip${on ? ' on' : ''}`} aria-pressed={!!on} onClick={onClick}>{children}</button>
}
export function ChipRow({ children, label }: { children: ReactNode; label: string }) {
  return <div className="v-chips" role="group" aria-label={label}>{children}</div>
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return <div className="skeleton-list" aria-hidden="true">{Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton" />)}</div>
}

// ---------- the Done tick ----------

/** Mint circle with a tick that draws itself in 250 ms (still under reduced motion). */
export function DoneCheck({ label = 'Done' }: { label?: string }) {
  return (
    <div className="done-check" role="img" aria-label={label}>
      <svg viewBox="0 0 52 52" width="96" height="96" aria-hidden="true"><circle cx="26" cy="26" r="25" /><path d="M14 27l8 8 16-17" /></svg>
    </div>
  )
}

// ---------- empty states with original illustrations ----------

const ART: Record<string, ReactNode> = {
  tray: <><rect x="10" y="40" width="100" height="44" rx="10" /><path d="M24 52h22M24 62h34M24 72h16" /><circle cx="86" cy="60" r="12" /><path d="M80 60l4 4 8-8" /></>,
  shelf: <><path d="M12 30h96M12 62h96M12 94h96" /><rect x="20" y="40" width="18" height="22" rx="3" /><rect x="42" y="44" width="14" height="18" rx="3" /><rect x="70" y="72" width="22" height="22" rx="3" /></>,
  basket: <><path d="M20 46h80l-8 44H28z" /><path d="M40 46l14-22M80 46L66 24" /><path d="M44 60v18M60 60v18M76 60v18" /></>,
  calendar: <><rect x="16" y="24" width="88" height="70" rx="10" /><path d="M16 44h88M38 16v16M82 16v16" /><path d="M48 66l8 8 16-16" /></>,
  truck: <><rect x="10" y="34" width="62" height="40" rx="6" /><path d="M72 46h20l16 16v12H72z" /><circle cx="32" cy="80" r="9" /><circle cx="90" cy="80" r="9" /></>,
}
export type ArtName = keyof typeof ART

export function EmptyState({ art, title, children, action }: { art: ArtName; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="v-empty">
      <svg className="v-empty-art" viewBox="0 0 120 110" width="140" height="128" aria-hidden="true">{ART[art]}</svg>
      <h2>{title}</h2>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  )
}

/** "sure", "probably" or "check this", in words, as everywhere since v4. */
export function SureWord({ word }: { word: 'sure' | 'probably' | 'check' }) {
  return <span className={`conf ${word}`}>{word === 'check' ? 'check this' : word}</span>
}
