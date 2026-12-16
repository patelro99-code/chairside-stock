// The simple UI kit: friendly line icons, big buttons, to-do rows, empty states and the green tick.
// Everything here is sized for gloved thumbs: rows and buttons are at least 64px tall.

import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { PickIssue } from '../lib/stock'

const PATHS: Record<string, ReactNode> = {
  home: <path d="M3 11.5 12 4l9 7.5M5.5 9.5V20h13V9.5" />,
  scan: <><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16" /><path d="M7 12h10" /></>,
  inbox: <><path d="M4 13.5 6.5 5h11l2.5 8.5V19H4z" /><path d="M4 13.5h5l1 2h4l1-2h5" /></>,
  move: <><path d="M7 7h11l-3-3M17 17H6l3 3" /></>,
  more: <><circle cx="5.5" cy="12" r="1.3" /><circle cx="12" cy="12" r="1.3" /><circle cx="18.5" cy="12" r="1.3" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  list: <><path d="M9 6h11M9 12h11M9 18h11" /><circle cx="4.5" cy="6" r="1" /><circle cx="4.5" cy="12" r="1" /><circle cx="4.5" cy="18" r="1" /></>,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  cart: <><path d="M3.5 4.5h2l2.2 10.5h10l2-7.5H7" /><circle cx="9" cy="19" r="1.4" /><circle cx="17" cy="19" r="1.4" /></>,
  low: <><path d="M4 20h16" /><path d="M7 20v-4M12 20v-7M17 20V9" /><path d="m15 5 2 2 3-3" /></>,
  pound: <><path d="M16.5 6.5A3.5 3.5 0 0 0 10 8v4.5c0 3-1 5-3 6.5h11M7.5 12.5h7" /></>,
  bill: <><path d="M6 3.5h12v17l-2.5-1.5-2 1.5-2-1.5-2 1.5-2-1.5L6 20.5z" /><path d="M9 8h6M9 12h6M9 16h3" /></>,
  truck: <><path d="M3 6.5h11v9H3zM14 9.5h4l3 3v3h-7" /><circle cx="7" cy="17.5" r="1.6" /><circle cx="17.5" cy="17.5" r="1.6" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  alert: <><path d="M12 3.5 21 19.5H3z" /><path d="M12 10v4M12 17v.01" /></>,
  box: <><path d="M3.5 7.5 12 3.5l8.5 4v9L12 20.5l-8.5-4z" /><path d="M3.5 7.5 12 11.5l8.5-4M12 11.5v9" /></>,
  count: <><rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8 9h8M8 13h5" /></>,
  tooth: <path d="M8 4c-2.5 0-4 2-4 4.5 0 3 1.5 4 2 7 .4 2.5 1 4.5 2.2 4.5 1.5 0 1.3-4.5 3.8-4.5s2.3 4.5 3.8 4.5c1.2 0 1.8-2 2.2-4.5.5-3 2-4 2-7C20 6 18.5 4 16 4c-1.6 0-2.6 1-4 1S9.6 4 8 4z" />,
  shield: <><path d="M12 3.5 19 6v6c0 4.5-3 7.5-7 8.5-4-1-7-4-7-8.5V6z" /><path d="m9 12 2 2 4-4" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M12 3.5v2.5M12 18v2.5M3.5 12H6M18 12h2.5M6 6l1.8 1.8M16.2 16.2 18 18M6 18l1.8-1.8M16.2 7.8 18 6" /></>,
  user: <><circle cx="12" cy="8.5" r="3.5" /><path d="M5 20c.8-3.5 3.6-5.5 7-5.5s6.2 2 7 5.5" /></>,
  desk: <><rect x="3.5" y="4.5" width="17" height="11" rx="2" /><path d="M9 19.5h6M12 15.5v4" /></>,
  glove: <path d="M8 21v-5L5.5 12.5c-.8-1.1.6-2.4 1.6-1.6L8.5 12V5.5a1.2 1.2 0 0 1 2.4 0V11V4.2a1.2 1.2 0 0 1 2.4 0V11V5a1.2 1.2 0 0 1 2.4 0v6.5V7.5a1.2 1.2 0 0 1 2.4 0V15c0 2.5-1.3 4-2.6 4.5V21" />,
  chevron: <path d="m9.5 6 6 6-6 6" />,
  back: <path d="m14.5 6-6 6 6 6" />,
  search: <><circle cx="11" cy="11" r="6" /><path d="m20 20-4.5-4.5" /></>,
  bolt: <path d="M13 3 5 13.5h6L10.5 21 19 10h-6z" />,
  label: <><path d="M3.5 12.5V4.5h8l9 9-8 8z" /><circle cx="8" cy="9" r="1.3" /></>,
  calendar: <><rect x="4" y="5.5" width="16" height="14" rx="2" /><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4" /></>,
  sparkle: <path d="M12 4v4M12 16v4M4 12h4M16 12h4M6.5 6.5l2.5 2.5M15 15l2.5 2.5M6.5 17.5 9 15M15 9l2.5-2.5" />,
}

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 26, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={`ico-svg${className ? ` ${className}` : ''}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  )
}

/** A screen title with an optional back link, and an optional line underneath. */
export function Title({ children, sub, back }: { children: ReactNode; sub?: ReactNode; back?: string }) {
  return (
    <header className="s-title">
      {back ? <Link to={back} className="s-back" aria-label="Back"><Icon name="back" size={28} /></Link> : null}
      <div>
        <h1>{children}</h1>
        {sub ? <p className="s-sub">{sub}</p> : null}
      </div>
    </header>
  )
}

/** One row of a to-do list: an icon, what needs doing, and a count. The whole row is the button. */
export function Todo({ to, onClick, icon, title, sub, count, tone }: {
  to?: string; onClick?: () => void; icon: IconName; title: ReactNode; sub?: ReactNode; count?: number; tone?: 'urgent' | 'calm'
}) {
  const body = (
    <>
      <span className={`todo-ico${tone === 'urgent' ? ' urgent' : ''}`}><Icon name={icon} /></span>
      <span className="todo-text"><b>{title}</b>{sub ? <small>{sub}</small> : null}</span>
      {count !== undefined ? <span className={`todo-count${tone === 'urgent' ? ' urgent' : ''}`}>{count}</span> : null}
      <Icon name="chevron" size={22} className="todo-chev" />
    </>
  )
  if (to) return <Link to={to} className={`todo${tone === 'urgent' ? ' urgent' : ''}`}>{body}</Link>
  return <button type="button" className={`todo${tone === 'urgent' ? ' urgent' : ''}`} onClick={onClick}>{body}</button>
}

export function Empty({ icon, title, children, action }: { icon: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="s-empty">
      <span className="s-empty-ico"><Icon name={icon} size={36} /></span>
      <h2>{title}</h2>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  )
}

export function BigTick({ tone = 'ok' }: { tone?: 'ok' | 'bad' }) {
  return (
    <div className={`big-tick ${tone}`} aria-hidden="true">
      <Icon name={tone === 'ok' ? 'check' : 'alert'} size={64} />
    </div>
  )
}

/** A red card that says what is wrong in plain English. */
export function Problem({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="s-problem" role="alert">
      <Icon name="alert" size={30} />
      <div><b>{title}</b>{children ? <div>{children}</div> : null}</div>
    </div>
  )
}

const niceDate = (iso: string) => new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })

/** Pick checks, rewritten for someone holding the box. */
export function plainIssue(i: PickIssue): { title: string; detail?: string } {
  const lot = /Batch (\S+)/.exec(i.message)?.[1]
  const date = /(\d{4}-\d{2}-\d{2})/.exec(i.message)?.[1]
  switch (i.code) {
    case 'expired': return { title: 'Don\'t use this box. It has expired.', detail: date ? `It expired on ${niceDate(date)}. Put it aside for disposal.` : undefined }
    case 'recalled': return { title: 'Don\'t use this box. The maker has recalled it.', detail: `Put it in the quarantine box${lot ? ` (batch ${lot})` : ''}.` }
    case 'quarantined': return { title: 'Don\'t use this box. It has been set aside.', detail: i.message.replace(/^Batch \S+ is quarantined:?\s*/, '') || undefined }
    case 'wrong_item': return { title: 'This is a different item from the one asked for.', detail: 'Check the box and scan the right one.' }
    case 'short_dated': return { title: 'This box runs out very soon.', detail: i.message.replace(/^Batch \S+ /, 'It ') + '.' }
    case 'not_fefo': return { title: 'There is an older box to use first.', detail: date ? `Another box runs out sooner (${niceDate(date)}). Use that one if you can.` : undefined }
    case 'no_batch_photo': return { title: 'Scan the barcode before using it.', detail: 'The picture found the item, but a picture can\'t tell the batch.' }
    case 'no_batch': return { title: 'The batch wasn\'t picked up.', detail: 'Scan the square code on the box so we can track it.' }
  }
}

/** Days from now to the next weekday the supplier could deliver, skipping weekends. */
export function arrivalDay(leadDays = 2, from = new Date()): string {
  const d = new Date(from)
  let left = Math.max(1, leadDays)
  while (left > 0) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0 && d.getDay() !== 6) left-- }
  const days = Math.round((d.getTime() - from.getTime()) / 86400000)
  if (days <= 1) return 'tomorrow'
  if (days < 7) return d.toLocaleDateString('en-GB', { weekday: 'long' })
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
}

export const money = (pence: number) => `£${(pence / 100).toLocaleString('en-GB', { minimumFractionDigits: pence % 100 ? 2 : 0, maximumFractionDigits: 2 })}`

export const firstName = (name?: string) => {
  const words = (name ?? '').split(' (')[0].split(' ')
  return /^Dr\.?$/i.test(words[0]) && words[1] ? `${words[0]} ${words[1]}` : words[0]
}

/** True on a laptop or desktop-sized window. */
export function useWide(min = 1024) {
  const get = () => typeof window !== 'undefined' && window.matchMedia?.(`(min-width: ${min}px)`).matches
  const [wide, setWide] = useState(get)
  useEffect(() => {
    const m = window.matchMedia?.(`(min-width: ${min}px)`)
    if (!m) return
    const on = () => setWide(m.matches)
    m.addEventListener?.('change', on)
    return () => m.removeEventListener?.('change', on)
  }, [min])
  return !!wide
}
