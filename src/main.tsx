import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { seedDemo } from './lib/seed'
import { supabase } from './lib/supabase'
import { syncNow } from './lib/sync'

seedDemo().then(() => {
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
})

// Background sync when connectivity returns (cloud mode only).
if (supabase) {
  const run = () => syncNow(supabase).catch(() => {})
  window.addEventListener('online', run)
  setInterval(run, 60_000)
}
