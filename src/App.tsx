import { useEffect } from 'react'
import { HashRouter, Link, NavLink, Route, Routes } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from './lib/db'
import { setCurrentUser } from './lib/repo'
import { ROLE_LABEL } from './lib/permissions'
import { REQUEST_OPEN } from './lib/machine'
import { applyGlove, gloveMode, setGloveMode } from './lib/feedback'
import { ToastProvider, useUser } from './components/ui'
import { OnlineBadge, useSite } from './components/workflow'
import { Home } from './pages/Home'
import { Stocktake } from './pages/Stocktake'
import { Move } from './pages/Move'
import { Orders } from './pages/Orders'
import { PODetail } from './pages/PODetail'
import { GoodsIn } from './pages/GoodsIn'
import { Finance } from './pages/Finance'
import { Command } from './pages/Command'
import { RequestPage } from './pages/Request'
import { RequestFlow, RequestsQueue } from './pages/Requests'
import { Expiry } from './pages/Expiry'
import { Implants } from './pages/Implants'
import { Emergency } from './pages/Emergency'
import { Locations } from './pages/Locations'
import { Catalogue } from './pages/Catalogue'
import { Audit, Settings } from './pages/Settings'
import { TestLabels } from './pages/TestLabels'
import { supabase } from './lib/supabase'
import type { Role } from './lib/types'

/** Glove mode is on by default for floor roles on this phone, until someone switches it off. */
function useGlove(role?: Role) {
  const pref = useLiveQuery(async () => gloveMode(), [role])
  useEffect(() => {
    const on = pref ?? (role === 'nurse' || role === 'dentist' || role === 'associate')
    applyGlove(!!on)
  }, [pref, role])
}

function TopBar() {
  const user = useUser()
  const users = useLiveQuery(() => db.users.toArray(), [])
  useGlove(user?.role)
  return (
    <div className="topbar">
      <Link to="/" className="title" style={{ color: 'inherit', textDecoration: 'none' }}>Chairside Stock</Link>
      {!supabase ? <span className="pill warn">Demo</span> : null}
      <OnlineBadge />
      <button className="glove-btn" aria-label="Glove mode: bigger buttons" title="Glove mode: bigger buttons and text"
        onClick={() => setGloveMode(!document.documentElement.classList.contains('glove'))}>🧤</button>
      <select aria-label="Signed in as" value={user?.id ?? ''} onChange={(e) => setCurrentUser(e.target.value)}>
        {(users ?? []).map((u) => <option key={u.id} value={u.id}>{u.name.split(' (')[0]} · {ROLE_LABEL[u.role]}</option>)}
      </select>
    </div>
  )
}

function More() {
  return (
    <div>
      <h1>More</h1>
      <div className="grid">
        <Link className="tile" to="/request">Chairside request</Link>
        <Link className="tile" to="/requests">Requests queue</Link>
        <Link className="tile" to="/command">Command view</Link>
        <Link className="tile" to="/orders">Orders &amp; prices</Link>
        <Link className="tile" to="/goods-in">Goods in</Link>
        <Link className="tile" to="/finance">Invoices &amp; payments</Link>
        <Link className="tile" to="/stocktake">Stock-take</Link>
        <Link className="tile" to="/move">Move stock</Link>
        <Link className="tile" to="/locations">Locations &amp; QR labels</Link>
        <Link className="tile" to="/catalogue">Catalogue &amp; prices</Link>
        <Link className="tile" to="/expiry">Expiry, batches &amp; recalls</Link>
        <Link className="tile" to="/implants">Implants</Link>
        <Link className="tile" to="/emergency">Emergency kit check</Link>
        <Link className="tile" to="/audit">Audit log</Link>
        <Link className="tile" to="/test-labels">Test barcodes</Link>
        <Link className="tile" to="/settings">Settings</Link>
      </div>
    </div>
  )
}

function BottomNav() {
  const user = useUser()
  const [siteId] = useSite()
  const open = useLiveQuery(async () => (await db.requests.where('siteId').equals(siteId).toArray()).filter((r) => REQUEST_OPEN.includes(r.status) && r.status !== 'out_of_stock').length, [siteId])
  const badge = open ? <span className="badge">{open}</span> : null
  const role = user?.role
  const desk = role === 'manager' || role === 'owner' || role === 'finance'
  return (
    <nav className="bottomnav">
      <NavLink to="/" end><span className="ico">🏠</span>Home</NavLink>
      {role === 'dentist' || role === 'associate' ? <NavLink to="/request"><span className="ico">🙋</span>Request</NavLink> : null}
      {role !== 'finance' ? <NavLink to="/requests"><span className="ico">📥{badge}</span>Requests</NavLink> : null}
      {desk ? <NavLink to="/command"><span className="ico">🖥️</span>Command</NavLink> : <NavLink to="/stocktake"><span className="ico">🔍</span>Count</NavLink>}
      {role === 'finance' ? <NavLink to="/finance"><span className="ico">💷</span>Finance</NavLink> : <NavLink to="/orders"><span className="ico">🛒</span>Orders</NavLink>}
      <NavLink to="/more"><span className="ico">☰</span>More</NavLink>
    </nav>
  )
}

export default function App() {
  return (
    <HashRouter>
      <ToastProvider>
        <TopBar />
        <main className="app">
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/request" element={<RequestPage />} />
            <Route path="/requests" element={<RequestsQueue />} />
            <Route path="/requests/:id" element={<RequestFlow />} />
            <Route path="/command" element={<Command />} />
            <Route path="/orders" element={<Orders />} />
            <Route path="/shopping" element={<Orders />} />
            <Route path="/po/:id" element={<PODetail />} />
            <Route path="/goods-in" element={<GoodsIn />} />
            <Route path="/finance" element={<Finance />} />
            <Route path="/stocktake" element={<Stocktake />} />
            <Route path="/move" element={<Move />} />
            <Route path="/expiry" element={<Expiry />} />
            <Route path="/implants" element={<Implants />} />
            <Route path="/emergency" element={<Emergency />} />
            <Route path="/locations" element={<Locations />} />
            <Route path="/catalogue" element={<Catalogue />} />
            <Route path="/audit" element={<Audit />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/more" element={<More />} />
            <Route path="/test-labels" element={<TestLabels />} />
          </Routes>
        </main>
        <BottomNav />
      </ToastProvider>
    </HashRouter>
  )
}
