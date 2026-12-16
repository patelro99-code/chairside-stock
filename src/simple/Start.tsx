// v4 milestone 1: the first screen for a manager or owner when the practice has not started yet.
// One question per screen: how to start, then who sets minimum levels. Both can be changed later in Settings.

import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { choosePracticeSetup } from '../lib/setup'
import { startInstall } from '../lib/install'
import { cue } from '../lib/feedback'
import { useToast } from '../components/ui'
import { Icon, Title, type IconName } from './kit'
import type { LevelsAtStart, SetupMode } from '../lib/types'

const MODES: { mode: SetupMode; icon: IconName; title: string; sub: string }[] = [
  { mode: 'install_assisted', icon: 'user', title: 'Book an install day', sub: 'Our team photographs every cupboard' },
  { mode: 'install_self', icon: 'scan', title: 'Do it yourselves with the camera', sub: 'The app guides you cupboard by cupboard' },
  { mode: 'as_you_go', icon: 'bolt', title: 'Start now and set levels as you go', sub: 'Each item joins the first time you scan it' },
]

const LEVELS: { value: LevelsAtStart; title: string; sub: string; onlyFor?: SetupMode }[] = [
  { value: 'installers', title: 'Our installers', sub: 'They suggest levels on the day; you can change any of them', onlyFor: 'install_assisted' },
  { value: 'practice', title: 'We will', sub: 'You set a "keep at least" for each item' },
  { value: 'learn', title: 'Let the app learn them', sub: 'It watches what you use and suggests levels for you to accept' },
]

export function StartChoice() {
  const toast = useToast()
  const nav = useNavigate()
  const [mode, setMode] = useState<SetupMode>()
  const [busy, setBusy] = useState(false)

  async function finish(levels: LevelsAtStart) {
    if (!mode) return
    setBusy(true)
    try {
      await choosePracticeSetup({ mode, levelsAtStart: levels })
      cue('ok')
      if (mode === 'as_you_go') { toast('You are live. Scan items as you use them.'); return }
      await startInstall(mode === 'install_assisted' ? 'assisted' : 'self')
      nav('/install')
    } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }

  if (!mode) {
    return (
      <div className="screen">
        <Title sub="You can change this later in Settings.">How would you like to start?</Title>
        <div className="choice-list">
          {MODES.map((m) => (
            <button key={m.mode} type="button" className="choice" onClick={() => setMode(m.mode)}>
              <span className="choice-ico"><Icon name={m.icon} size={30} /></span>
              <span className="choice-text"><b>{m.title}</b><small>{m.sub}</small></span>
              <Icon name="chevron" size={22} className="todo-chev" />
            </button>
          ))}
        </div>
      </div>
    )
  }
  return (
    <div className="screen">
      <Title sub="You can change this later in Settings.">Minimum levels: who sets them?</Title>
      <div className="choice-list">
        {LEVELS.filter((l) => !l.onlyFor || l.onlyFor === mode).map((l) => (
          <button key={l.value} type="button" className="choice" disabled={busy} onClick={() => finish(l.value)}>
            <span className="choice-text"><b>{l.title}</b><small>{l.sub}</small></span>
            <Icon name="chevron" size={22} className="todo-chev" />
          </button>
        ))}
      </div>
      <button type="button" className="link-btn" onClick={() => setMode(undefined)}>Back</button>
    </div>
  )
}
