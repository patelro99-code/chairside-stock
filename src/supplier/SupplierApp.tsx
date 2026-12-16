// The supplier portal: its own route group. No clinic route is reachable from here; anything else goes to /supplier.
// Screens read and write only through src/lib/supplierPortal.ts (never src/lib/db).

import type { ReactNode } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import type { SupplierUser } from '../lib/types'

export function SupplierApp({ user, switcher }: { user: SupplierUser; switcher: ReactNode }) {
  return (
    <>
      <div className="topbar supplier">
        <span className="brand"><span className="brand-name">Supplier portal</span></span>
        {switcher}
      </div>
      <div className="demo-banner" role="note">Demo: in real use, suppliers sign in to their own portal and see only their own orders.</div>
      <main className="app">
        <Routes>
          <Route path="/supplier" element={<div className="screen"><h1>Hello, {user.name.split(' (')[0]}</h1></div>} />
          <Route path="*" element={<Navigate to="/supplier" replace />} />
        </Routes>
      </main>
    </>
  )
}
