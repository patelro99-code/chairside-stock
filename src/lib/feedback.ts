// Audio, haptic and visual cues that can be told apart without looking at the screen:
// ok = one short high beep + one buzz; warn = two mid beeps + double buzz; error = low long tone + long buzz.

let audio: AudioContext | undefined

function tone(freq: number, start: number, dur: number, vol = 0.18) {
  audio ??= new AudioContext()
  const o = audio.createOscillator(), g = audio.createGain()
  o.frequency.value = freq
  o.type = freq < 400 ? 'square' : 'sine'
  const t = audio.currentTime + start
  g.gain.setValueAtTime(vol, t)
  g.gain.exponentialRampToValueAtTime(0.001, t + dur)
  o.connect(g).connect(audio.destination)
  o.start(t); o.stop(t + dur)
}

export type Cue = 'ok' | 'warn' | 'error'

export const VIBRATION: Record<Cue, number[]> = { ok: [18], warn: [60, 80, 60], error: [300, 100, 300] }

export function cue(kind: Cue) {
  try { navigator.vibrate?.(VIBRATION[kind]) } catch { /* optional */ }
  try {
    if (kind === 'ok') tone(1568, 0, 0.12)
    else if (kind === 'warn') { tone(880, 0, 0.1); tone(880, 0.16, 0.1) }
    else tone(220, 0, 0.45, 0.22)
  } catch { /* sound is optional */ }
  try {
    document.documentElement.dataset.cue = kind
    setTimeout(() => { if (document.documentElement.dataset.cue === kind) delete document.documentElement.dataset.cue }, 700)
  } catch { /* no DOM in tests */ }
}

/** v5: a gentle haptic for taps and a fuller one for Done. Silent where the phone has no vibration. */
export const HAPTIC = { tap: [8], done: [14, 40, 22] } as const
export function haptic(kind: keyof typeof HAPTIC = 'tap') {
  try { navigator.vibrate?.([...HAPTIC[kind]]) } catch { /* optional */ }
}

// ---------- glove mode ----------

const GLOVE = 'cs.glove'

export function gloveMode(): boolean | undefined {
  try { const v = localStorage.getItem(GLOVE); return v === null ? undefined : v === 'on' } catch { return undefined }
}

export function setGloveMode(on: boolean) {
  try { localStorage.setItem(GLOVE, on ? 'on' : 'off') } catch { /* ignore */ }
  applyGlove(on)
}

export function applyGlove(on: boolean) {
  document.documentElement.classList.toggle('glove', on)
}
