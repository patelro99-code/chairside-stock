// The supplier portal: its own route group. No clinic route is reachable from here; anything else goes to /supplier.
// Screens read and write only through src/lib/supplierPortal.ts (never src/lib/db; a test checks this).

import { useEffect, type ReactNode } from 'react'
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Icon, type IconName } from '../simple/kit'
import { SupplierHome } from './Home'
import { SupplierOrder, SupplierOrders } from './Orders'
import { SupplierCatalogue } from './Catalogue'
import { SupplierMore } from './More'
import { useHome } from './shared'
import type { SupplierUser } from '../lib/types'

function SupplierNav() {
  const h = useHome()
  const items: { to: string; icon: IconName; label: string; end?: boolean; badge?: number }[] = [
    { to: '/supplier', icon: 'home', label: 'Home', end: true },
    { to: '/supplier/orders', icon: 'inbox', label: 'Orders', badge: h?.newOrders },
    // v8: the catalogue carries prices, so it is only offered to roles that may see them.
    ...(h && !['dispatch'].includes(h.role) ? [{ to: '/supplier/catalogue', icon: 'list' as IconName, label: 'Catalogue' }] : []),
    { to: '/supplier/more', icon: 'more', label: 'More' },
  ]
  return (
    <nav className="bottomnav" aria-label="Supplier">
      {items.map((i) => (
        <NavLink key={i.to} to={i.to} end={i.end}>
          <span className="ico"><Icon name={i.icon} size={26} />{i.badge ? <span className="badge">{i.badge}</span> : null}</span>
          <span className="nav-label">{i.label}</span>
        </NavLink>
      ))}
    </nav>
  )
}

function ScrollTop() {
  const { pathname } = useLocation()
  useEffect(() => { window.scrollTo?.(0, 0) }, [pathname])
  return null
}

export function SupplierApp({ user, switcher }: { user: SupplierUser; switcher: ReactNode }) {
  return (
    <>
      <div className="topbar supplier">
        <span className="brand"><span className="brand-mark"><Icon name="truck" size={20} /></span><span className="brand-name">Supplier portal</span></span>
        <span className="demo-tag">Demo</span>
        {switcher}
      </div>
      <div className="demo-banner" role="note">Demo: in real use, suppliers sign in to their own portal and see only their own orders.</div>
      <ScrollTop />
      <main className="app" data-principal={user.id}>
        <Routes>
          <Route path="/supplier" element={<SupplierHome />} />
          <Route path="/supplier/orders" element={<SupplierOrders />} />
          <Route path="/supplier/orders/:id" element={<SupplierOrder />} />
          <Route path="/supplier/catalogue" element={<SupplierCatalogue />} />
          <Route path="/supplier/more" element={<SupplierMore />} />
          <Route path="*" element={<Navigate to="/supplier" replace />} />
        </Routes>
      </main>
      <SupplierNav />
    </>
  )
}
