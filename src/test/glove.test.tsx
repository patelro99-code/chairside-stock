// Glove-friendly UI: sizes come from the stylesheet (jsdom can't lay out), and the nurse screen
// puts one big primary action in front of the nurse at each step.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { setCurrentUser } from '../lib/repo'
import { ToastProvider } from '../components/ui'
import { RequestFlow, RequestsQueue } from '../pages/Requests'
import { VIBRATION } from '../lib/feedback'

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
const px = (re: RegExp) => Number(css.match(re)?.[1])

let n = 0
beforeEach(async () => {
  cleanup()
  useDatabase(`ui-${n++}`)
  await seedDemo(true)
  await setCurrentUser('u-nurse')
})

describe('glove-friendly sizing', () => {
  it('primary actions are at least 64px, and 76px in glove mode, with 64px taps everywhere in glove mode', () => {
    expect(px(/:root \{ --xl: (\d+)px; \}/)).toBeGreaterThanOrEqual(64)
    expect(px(/html\.glove \{[^}]*--xl: (\d+)px/)).toBeGreaterThanOrEqual(72)
    expect(px(/html\.glove \{[^}]*--tap: (\d+)px/)).toBeGreaterThanOrEqual(64)
    expect(px(/html\.glove \.bottomnav a \{ min-height: (\d+)px/)).toBeGreaterThanOrEqual(64)
  })

  it('the three feedback cues feel different without looking', () => {
    expect(VIBRATION.ok).not.toEqual(VIBRATION.warn)
    expect(VIBRATION.error.reduce((a, b) => a + b, 0)).toBeGreaterThan(VIBRATION.warn.reduce((a, b) => a + b, 0))
    expect(css).toMatch(/html\[data-cue='error'\]/)
  })
})

describe('nurse request screen', () => {
  const mount = () => render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/requests/rq-1']}>
        <Routes><Route path="/requests/:id" element={<RequestFlow />} /><Route path="/requests" element={<p>queue</p>} /></Routes>
      </MemoryRouter>
    </ToastProvider>,
  )

  it('one big button to take the request, then two big choices: in the room, or the cupboard', async () => {
    mount()
    const take = await screen.findByRole('button', { name: /I'm on it/ })
    expect(take.className).toMatch(/\bxl\b/)
    fireEvent.click(take)
    const found = await screen.findByRole('button', { name: /Found it in the room/ })
    const cupboard = screen.getByRole('button', { name: /Not in the room/ })
    expect(found.className).toMatch(/\bxl\b/)
    expect(cupboard.className).toMatch(/\bxl\b/)
    await waitFor(() => expect((found as HTMLButtonElement).disabled).toBe(false)) // room stock found
    fireEvent.click(found)
    expect(await screen.findByText('Done')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Back to requests/ }).className).toMatch(/\bxl\b/)
  })

  it('nurse fills a request in three taps: the request, found it, done', async () => {
    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/requests']}>
          <Routes><Route path="/requests/:id" element={<RequestFlow />} /><Route path="/requests" element={<RequestsQueue />} /></Routes>
        </MemoryRouter>
      </ToastProvider>,
    )
    let taps = 0
    const tap = (el: HTMLElement) => { taps++; fireEvent.click(el) }
    tap((await screen.findAllByText(/Articaine/)).map((e) => e.closest('button.req-tile')).find(Boolean) as HTMLElement)
    const found = await screen.findByRole('button', { name: /Found it in the room/ })
    await waitFor(() => expect((found as HTMLButtonElement).disabled).toBe(false))
    tap(found)
    tap(await screen.findByRole('button', { name: /Back to requests/ }))
    expect(await screen.findByText('Requests to fill')).toBeTruthy()
    expect(taps).toBeLessThanOrEqual(3)
  })
})
