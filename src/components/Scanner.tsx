import { useEffect, useRef, useState } from 'react'
import { getDetector, pickCentral, ReadConfirmer, RepeatGate, type Detector } from '../lib/scan'

// Camera barcode scanner built for gloved hands in a surgery.
// - Reads EAN/UPC, Code 128, QR and GS1 DataMatrix (GTIN, batch, expiry, serial).
// - Live camera at high resolution with continuous focus, torch and zoom where the phone allows.
// - Decodes the area inside the guide box first (faster, ignores neighbouring boxes), then the
//   whole frame every few frames as a fallback.
// - "Take a photo" fallback decodes a still picture (helps with tiny DataMatrix codes).
// - A text box accepts Bluetooth/USB scanners (they type and press Enter) and manual entry.

interface Props {
  onScan: (code: string) => void
  /** Pause camera decoding (e.g. while a dialog is open). */
  paused?: boolean
  hint?: string
  /** Open the camera straight away (the nurse's Scan screens). */
  autoStart?: boolean
  /** Fewer controls: no last-scan line, and the camera switch and photo fallback as small links. */
  compact?: boolean
}

const PREF = 'cs.camera'
type Caps = { torch?: boolean; zoom?: { min: number; max: number; step: number } }

let audio: AudioContext | undefined
function beep() {
  try {
    audio ??= new AudioContext()
    const o = audio.createOscillator(), g = audio.createGain()
    o.frequency.value = 1760
    g.gain.setValueAtTime(0.15, audio.currentTime)
    g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.12)
    o.connect(g).connect(audio.destination)
    o.start(); o.stop(audio.currentTime + 0.12)
  } catch { /* sound is optional */ }
}

function cameraError(e: unknown): string {
  const name = (e as { name?: string })?.name
  if (!window.isSecureContext) return 'the camera only works over https'
  if (name === 'NotAllowedError') return 'camera permission was refused. Allow the camera for this site in your browser settings, then try again'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no rear camera was found'
  if (name === 'NotReadableError') return 'another app is using the camera'
  return e instanceof Error ? e.message : 'camera not available'
}

export function Scanner({ onScan, paused, hint, autoStart, compact }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const trackRef = useRef<MediaStreamTrack | undefined>(undefined)
  const [camera, setCamera] = useState(() => { if (autoStart) return true; try { return localStorage.getItem(PREF) === 'on' } catch { return false } })
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string>()
  const [manual, setManual] = useState('')
  const [flash, setFlash] = useState(0)
  const [lastCode, setLastCode] = useState<string>()
  const [caps, setCaps] = useState<Caps>({})
  const [torch, setTorch] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [busy, setBusy] = useState(false)
  const gate = useRef(new RepeatGate())
  const confirmer = useRef(new ReadConfirmer())
  const cb = useRef(onScan)
  const pausedRef = useRef(paused)
  useEffect(() => { cb.current = onScan; pausedRef.current = paused })

  const emit = (code: string, fromCamera: boolean) => {
    if (fromCamera && !gate.current.accept(code, performance.now())) return
    navigator.vibrate?.(60)
    beep()
    setFlash((f) => f + 1)
    setLastCode(code)
    cb.current(code)
  }

  const toggleCamera = (on: boolean) => {
    setError(undefined)
    setCamera(on)
    try { localStorage.setItem(PREF, on ? 'on' : 'off') } catch { /* ignore */ }
  }

  useEffect(() => {
    if (!camera) return
    let stop = false
    let stream: MediaStream | undefined
    let detector: Detector | undefined
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    let frame = 0

    const loop = async () => {
      const v = videoRef.current
      if (stop || !v) return
      if (!pausedRef.current && !document.hidden && v.readyState >= 2 && detector && ctx) {
        const vw = v.videoWidth, vh = v.videoHeight
        frame++
        // Centre region matches the guide box; every 4th frame looks at the whole picture.
        const full = frame % 4 === 0
        const w = full ? vw : Math.round(vw * 0.76), h = full ? vh : Math.round(vh * 0.64)
        const x = Math.round((vw - w) / 2), y = Math.round((vh - h) / 2)
        canvas.width = w; canvas.height = h
        ctx.drawImage(v, x, y, w, h, 0, 0, w, h)
        try {
          const found = await detector.detect(canvas)
          const hit = pickCentral(found, w, h)
          if (hit?.rawValue) { if (confirmer.current.confirm(hit.rawValue, hit.format, performance.now())) emit(hit.rawValue, true) }
          else gate.current.clear(performance.now())
        } catch { /* a bad frame; carry on */ }
      }
      if (!stop) setTimeout(loop, detector?.engine === 'native' ? 60 : 90)
    }

    ;(async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(''), { name: window.isSecureContext ? 'NotFoundError' : 'Insecure' })
        const detectorP = getDetector()
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        })
        if (stop) { stream.getTracks().forEach((t) => t.stop()); return }
        const track = stream.getVideoTracks()[0]
        trackRef.current = track
        const c = (track.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { torch?: boolean; zoom?: { min: number; max: number; step: number }; focusMode?: string[] }
        if (c.focusMode?.includes('continuous')) {
          await track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => {})
        }
        setCaps({ torch: !!c.torch, zoom: c.zoom && c.zoom.max > c.zoom.min ? c.zoom : undefined })
        setZoom(1); setTorch(false)
        const v = videoRef.current!
        v.srcObject = stream
        await v.play()
        detector = await detectorP
        setReady(true)
        loop()
      } catch (e) {
        setError(cameraError(e))
        setCamera(false)
      }
    })()

    // Release the camera when the app is in the background; pick it up again on return.
    const onVisible = () => { if (!document.hidden && videoRef.current?.paused) videoRef.current.play().catch(() => {}) }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stop = true
      setReady(false)
      document.removeEventListener('visibilitychange', onVisible)
      stream?.getTracks().forEach((t) => t.stop())
      trackRef.current = undefined
    }
  }, [camera])

  const setTrack = (s: MediaTrackConstraintSet) => trackRef.current?.applyConstraints({ advanced: [s] }).catch(() => {})
  const toggleTorch = () => { const on = !torch; setTorch(on); setTrack({ torch: on } as MediaTrackConstraintSet) }
  const stepZoom = (dir: 1 | -1) => {
    const z = caps.zoom
    if (!z) return
    const next = Math.min(z.max, Math.max(z.min, +(zoom + dir * Math.max(z.step, 0.5)).toFixed(2)))
    setZoom(next)
    setTrack({ zoom: next } as MediaTrackConstraintSet)
  }

  const fromPhoto = async (file?: File) => {
    if (!file) return
    setBusy(true); setError(undefined)
    try {
      const d = await getDetector()
      const bmp = await createImageBitmap(file)
      const found = await d.detect(bmp)
      const hit = pickCentral(found, bmp.width, bmp.height)
      if (hit?.rawValue) emit(hit.rawValue, false)
      else setError('no barcode found in that photo. Fill the frame with the label and keep it sharp')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'could not read that photo')
    } finally { setBusy(false) }
  }

  return (
    <div className="stack">
      {camera ? (
        <div className="scanner">
          <video ref={videoRef} muted playsInline autoPlay />
          <div className={`frame${flash ? ' hit' : ''}`} key={flash} />
          {!ready ? <div className="scan-status">Starting camera…</div> : <div className="scan-status">{hint ?? 'Point at a barcode'}</div>}
          <div className="scan-tools">
            {caps.torch ? <button type="button" className={torch ? 'on' : ''} onClick={toggleTorch} aria-pressed={torch}>{torch ? 'Light on' : 'Light'}</button> : null}
            {caps.zoom ? <>
              <button type="button" onClick={() => stepZoom(-1)} aria-label="Zoom out" disabled={zoom <= caps.zoom.min}>−</button>
              <span className="zoom">{zoom.toFixed(1)}×</span>
              <button type="button" onClick={() => stepZoom(1)} aria-label="Zoom in" disabled={zoom >= caps.zoom.max}>+</button>
            </> : null}
          </div>
        </div>
      ) : null}
      <div className={compact ? 'row scan-mini' : 'row'}>
        <button type="button" className={camera || compact ? '' : 'primary'} onClick={() => toggleCamera(!camera)} style={{ flex: 1 }}>
          {camera ? 'Stop camera' : 'Scan with camera'}
        </button>
        <label className={`btn photo${busy ? ' busy' : ''}`}>
          {busy ? 'Reading…' : 'Photo'}
          <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => { fromPhoto(e.target.files?.[0]); e.target.value = '' }} />
        </label>
      </div>
      {lastCode && !compact ? <div className="muted scan-last" aria-live="polite">Last scan: <code>{lastCode.replace(/\u001d/g, '␝')}</code></div> : null}
      {error ? <div className="banner">Camera: {error}. You can also type the code or use a handheld scanner.</div> : null}
      <form className={compact ? 'row scan-mini' : 'row'} onSubmit={(e) => { e.preventDefault(); if (manual.trim()) { emit(manual.trim(), false); setManual('') } }}>
        <input aria-label="Barcode" placeholder={camera ? 'Or type / handheld scanner' : (hint ?? 'Scan or type a barcode, then Enter')} value={manual} onChange={(e) => setManual(e.target.value)} style={{ flex: 1 }} inputMode="text" autoCapitalize="characters" autoComplete="off" />
        <button className="small" type="submit">Add</button>
      </form>
    </div>
  )
}
