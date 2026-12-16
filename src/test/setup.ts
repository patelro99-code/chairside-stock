import 'fake-indexeddb/auto'
import { afterEach } from 'vitest'

// Unmount rendered trees after every test so React has no work scheduled when jsdom is torn down
// (otherwise a late render can throw "window is not defined" after the last UI test).
afterEach(async () => {
  if (typeof window === 'undefined') return
  const { cleanup } = await import('@testing-library/react')
  cleanup()
})
