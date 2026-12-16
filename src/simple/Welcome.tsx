// Three welcome screens per role, shown the first time someone in that role opens the app.

import { useState } from 'react'
import type { Role } from '../lib/types'
import { Icon, type IconName } from './kit'

type Slide = { icon: IconName; title: string; text: string }

const SLIDES: Record<'nurse' | 'dentist' | 'manager' | 'finance', Slide[]> = {
  nurse: [
    { icon: 'calendar', title: 'Today, one tap each', text: 'Each appointment has its kit. Tap Done when the patient leaves and the kit comes off stock. Nothing to write down per patient.' },
    { icon: 'scan', title: 'Scan only what\'s traceable', text: 'Implants, bone and medicines get scanned. A green tick means it\'s fine to use. If anything is wrong, we say so in red.' },
    { icon: 'box', title: 'Shelves top themselves up', text: 'Gloves, bibs and cups live on the top-up shelf. Once a week, a 30-second check keeps the numbers honest.' },
  ],
  dentist: [
    { icon: 'plus', title: 'Pick it, send it', text: 'Browse by discipline or search, tap what you need, then one button sends the lot to the nurses.' },
    { icon: 'bolt', title: 'Patient in the chair?', text: 'Switch on "Patient in the chair" and your request goes to the top of the list.' },
    { icon: 'list', title: 'Watch it arrive', text: 'Each request shows a live tracker: sent, nurse on it, brought. And it tells you if it\'s out of stock.' },
  ],
  manager: [
    { icon: 'check', title: 'Orders draft themselves', text: 'When stock runs low we find the best price and draft the order. You just approve it.' },
    { icon: 'truck', title: 'Track every order', text: 'Orders shows each delivery like a parcel tracker: sent, confirmed, on its way, delivered.' },
    { icon: 'pound', title: 'Keep an eye on spend', text: 'Spend shows this month at a glance. On a laptop you also get the detailed tables.' },
  ],
  finance: [
    { icon: 'bill', title: 'Invoices arrive checked', text: 'The practice manager checks each invoice against what was delivered before it reaches you.' },
    { icon: 'pound', title: 'Pay the matched ones together', text: 'Invoices that match their order and delivery can be paid in one go. A payment can never go through twice.' },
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
    <div className={`welcome w-${role === 'associate' ? 'dentist' : role}`} role="dialog" aria-label="Welcome">
      <button className="link-btn welcome-skip" onClick={finish}>Skip</button>
      <div className="welcome-art" key={i}><Icon name={s.icon} size={80} /></div>
      <p className="welcome-step">{i + 1} of {slides.length}</p>
      <h1>{s.title}</h1>
      <p>{s.text}</p>
      <div className="dots" aria-hidden="true">{slides.map((_, k) => <span key={k} className={k === i ? 'on' : ''} />)}</div>
      <button className="xl primary block" onClick={() => (last ? finish() : setI(i + 1))}>{last ? 'Get started' : 'Next'}</button>
    </div>
  )
}
