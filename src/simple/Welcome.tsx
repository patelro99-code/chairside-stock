// Three welcome screens per role, shown the first time someone in that role opens the app.

import { useState } from 'react'
import type { Role } from '../lib/types'
import { Icon, type IconName } from './kit'

type Slide = { icon: IconName; title: string; text: string }

const SLIDES: Record<'nurse' | 'dentist' | 'manager' | 'finance', Slide[]> = {
  nurse: [
    { icon: 'inbox', title: 'Requests come to you', text: 'When a dentist asks for something, it appears on your home screen and your phone buzzes. Tap it and it\'s yours.' },
    { icon: 'scan', title: 'Scan, tick, done', text: 'Tap Scan and point at the box. A green tick means it\'s fine to use. If anything is wrong, we\'ll say so in red.' },
    { icon: 'move', title: 'Moving stock? Scan it', text: 'Taking a box to another room? Use Move stock so the shelves stay right. Orders happen by themselves.' },
  ],
  dentist: [
    { icon: 'plus', title: 'Ask without leaving the chair', text: 'Tap Request item and pick what you need. The nurses see it straight away.' },
    { icon: 'bolt', title: 'Patient in the chair?', text: 'Switch on "Patient in the chair" and your request goes to the top of the list.' },
    { icon: 'list', title: 'See it coming', text: 'My requests shows who is bringing it, and tells you if it\'s out of stock.' },
  ],
  manager: [
    { icon: 'check', title: 'Orders draft themselves', text: 'When stock runs low we find the best price and draft the order. You just approve it.' },
    { icon: 'low', title: 'See what\'s running low', text: 'Running low shows what\'s below the level you keep, and whether it\'s already on its way.' },
    { icon: 'pound', title: 'Keep an eye on spend', text: 'Spend shows this month at a glance. On a laptop you also get the detailed tables.' },
  ],
  finance: [
    { icon: 'bill', title: 'Invoices arrive checked', text: 'The practice manager checks each invoice against what was delivered before it reaches you.' },
    { icon: 'pound', title: 'One tap to pay', text: 'Each invoice has one Pay button. A payment can never go through twice.' },
    { icon: 'shield', title: 'Every step is recorded', text: 'Who approved and who paid is logged and can\'t be changed. In this demo no money moves.' },
  ],
}

const deck = (role: Role) => role === 'nurse' ? SLIDES.nurse : role === 'dentist' || role === 'associate' ? SLIDES.dentist : role === 'finance' ? SLIDES.finance : SLIDES.manager

export const welcomed = (role: Role) => { try { return localStorage.getItem(`cs.welcomed.${role}`) === '1' } catch { return true } }
export const setWelcomed = (role: Role, on: boolean) => { try { if (on) localStorage.setItem(`cs.welcomed.${role}`, '1'); else localStorage.removeItem(`cs.welcomed.${role}`) } catch { /* ignore */ } }

export function Welcome({ role, onDone }: { role: Role; onDone: () => void }) {
  const slides = deck(role)
  const [i, setI] = useState(0)
  const s = slides[i]
  const last = i === slides.length - 1
  const finish = () => { setWelcomed(role, true); onDone() }
  return (
    <div className="welcome" role="dialog" aria-label="Welcome">
      <button className="link-btn welcome-skip" onClick={finish}>Skip</button>
      <div className="welcome-art" key={i}><Icon name={s.icon} size={72} /></div>
      <h1>{s.title}</h1>
      <p>{s.text}</p>
      <div className="dots" aria-hidden="true">{slides.map((_, k) => <span key={k} className={k === i ? 'on' : ''} />)}</div>
      <button className="xl primary block" onClick={() => (last ? finish() : setI(i + 1))}>{last ? 'Get started' : 'Next'}</button>
    </div>
  )
}
