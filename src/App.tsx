import { useEffect, useState } from 'react'
import { HashRouter, Link, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from './lib/db'
import { setCurrentUser } from './lib/repo'
import { ROLE_LABEL } from './lib/permissions'
import { REQUEST_OPEN } from './lib/machine'
import { applyGlove, gloveMode, setGloveMode } from './lib/feedback'
import { ToastProvider, usePrincipal, useUser } from './components/ui'
import { OnlineBadge, useSite } from './components/workflow'
import { Stocktake } from './pages/Stocktake'
import { Move } from './pages/Move'
import { Orders } from './pages/Orders'
import { PODetail } from './pages/PODetail'
import { GoodsIn } from './pages/GoodsIn'
import { Finance } from './pages/Finance'
import { Command } from './pages/Command'
import { MyRequests, RequestPage } from './pages/Request'
import { RequestFlow, RequestsQueue } from './pages/Requests'
import { Expiry } from './pages/Expiry'
import { Implants } from './pages/Implants'
import { Emergency } from './pages/Emergency'
import { Locations } from './pages/Locations'
import { Catalogue } from './pages/Catalogue'
import { ProductPage } from './pages/Product'
import { ImportWizard } from './pages/ImportWizard'
import { CatalogueChanges } from './pages/CatalogueChanges'
import { DataSourcesPage } from './pages/DataSources'
import { UsualProducts } from './pages/UsualProducts'
import { Audit, Settings } from './pages/Settings'
import { TestLabels } from './pages/TestLabels'
import { Home } from './simple/Home'
import { ScanPage } from './simple/Scan'
import { Approve, RunningLow, Spend } from './simple/Manager'
import { InvoicesToPay } from './simple/Invoices'
import { Desk } from './simple/Desk'
import { TomorrowPage } from './simple/Tomorrow'
import { OwnerReports } from './simple/Owner'
import { SetLevels } from './install/SetLevels'
import { InstallHub, InstallLabels, InstallRoom } from './install/InstallHub'
import { InstallerApp } from './install/InstallerApp'
import { CapturePage } from './install/Capture'
import { ReviewPage } from './install/Review'
import { InstallReportPage } from './install/Report'
import { LevelsPage } from './simple/Suggestions'
import { KitsPage } from './simple/Kits'
import { TodayPage } from './simple/Today'
import { ShelfCheckPage, ShelvesPage } from './simple/Shelves'
import { SupplierApp } from './supplier/SupplierApp'
import { TrackPage } from './simple/Track'
import { BottomSheet } from './ui/kit'
import { Welcome, setWelcomed, welcomed } from './simple/Welcome'
import { Icon, Title, Todo, type IconName } from './simple/kit'
import { supabase } from './lib/supabase'
import { dailyImageCheck } from './lib/images'
import type { Role } from './lib/types'

/** Glove mode is on by default for floor roles on this phone, until someone switches it off. */
function useGlove(role?: Role) {
  const pref = useLiveQuery(async () => gloveMode(), [role])
  useEffect(() => {
    const on = pref ?? (role === 'nurse' || role === 'dentist' || role === 'associate')
    applyGlove(!!on)
  }, [pref, role])
}

const initials = (name: string) => name.split(' (')[0].split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase()

function PersonSwitcher({ current }: { current?: { id: string; name: string } }) {
  const users = useLiveQuery(() => db.users.toArray(), [])
  const suppliers = useLiveQuery(() => db.supplierUsers.toArray(), [])
  const installers = useLiveQuery(() => db.installerUsers.toArray(), [])
  return (
    <label className="avatar" title="Switch person">
      <span aria-hidden="true">{current ? initials(current.name) : '?'}</span>
      <select aria-label="Signed in as" value={current?.id ?? ''} onChange={(e) => setCurrentUser(e.target.value)}>
        <optgroup label="Practice staff">
          {(users ?? []).map((u) => <option key={u.id} value={u.id}>{u.name.split(' (')[0]} · {ROLE_LABEL[u.role]}</option>)}
        </optgroup>
        {suppliers?.length ? (
          <optgroup label="Supplier demo">
            {suppliers.map((u) => <option key={u.id} value={u.id}>{u.name.split(' (')[0]} · {u.name.split(' (')[1]?.replace(')', '')}</option>)}
          </optgroup>
        ) : null}
        {installers?.length ? (
          <optgroup label="Install team (demo)">
            {installers.map((u) => <option key={u.id} value={u.id}>{u.name.split(' (')[0]} · Installer</option>)}
          </optgroup>
        ) : null}
      </select>
    </label>
  )
}

function TopBar() {
  const user = useUser()
  useGlove(user?.role)
  return (
    <div className="topbar">
      <Link to="/" className="brand" aria-label="Chairside Stock home"><span className="brand-mark"><Icon name="box" size={20} /></span><span className="brand-name">Chairside</span></Link>
      {!supabase ? <span className="demo-tag">Demo</span> : null}
      <OnlineBadge />
      <PersonSwitcher current={user} />
    </div>
  )
}

type MoreItem = { to: string; icon: IconName; title: string; sub: string; roles?: Role[] }
const FLOOR: Role[] = ['nurse', 'dentist', 'associate', 'manager', 'owner']
const BOSS: Role[] = ['manager', 'owner']
const MORE: MoreItem[] = [
  { to: '/desk', icon: 'desk', title: 'Detailed view', sub: 'Tables for a laptop', roles: [...BOSS, 'finance'] },
  { to: '/requests', icon: 'inbox', title: 'Requests', sub: 'Everything asked for at this site', roles: BOSS },
  { to: '/stocktake', icon: 'count', title: 'Count a shelf', sub: 'Scan the shelf label, count, done', roles: FLOOR },
  { to: '/move', icon: 'move', title: 'Move stock', sub: 'From one room to another', roles: BOSS },
  { to: '/goods-in', icon: 'truck', title: 'Delivered', sub: 'Check in a delivery', roles: ['nurse', 'manager', 'owner'] },
  { to: '/expiry', icon: 'calendar', title: 'Expiry and recalls', sub: 'What runs out soon', roles: FLOOR },
  { to: '/implants', icon: 'tooth', title: 'Implants', sub: 'Record and trace batches', roles: FLOOR },
  { to: '/emergency', icon: 'shield', title: 'Emergency kit', sub: 'Weekly check', roles: ['nurse', 'manager', 'owner'] },
  { to: '/orders', icon: 'cart', title: 'All orders and prices', sub: 'Every order and supplier', roles: BOSS },
  { to: '/low', icon: 'low', title: 'Running low', sub: 'Below the level you keep', roles: BOSS },
  { to: '/spend', icon: 'pound', title: 'Spend', sub: 'This month at a glance', roles: BOSS },
  { to: '/scan', icon: 'scan', title: 'Scan', sub: 'Use, count or check a box', roles: [...BOSS, 'dentist', 'associate'] },
  { to: '/move', icon: 'move', title: 'Move stock', sub: 'From one room to another', roles: ['nurse'] },
  { to: '/goods-in', icon: 'truck', title: 'Delivered', sub: 'Check in a delivery', roles: ['finance'] },
  { to: '/finance', icon: 'bill', title: 'Invoices and payments', sub: 'Add an invoice, full ledger', roles: [...BOSS, 'finance'] },
  { to: '/owner', icon: 'pound', title: 'Owner reports', sub: 'Stock value, waste, cost per clinician', roles: BOSS },
  { to: '/catalogue', icon: 'list', title: 'Items and prices', sub: 'Brands, prices per unit, price files', roles: BOSS },
  { to: '/catalogue/changes', icon: 'list', title: 'Catalogue changes to check', sub: 'Possible matches from price files', roles: BOSS },
  { to: '/data-sources', icon: 'shield', title: 'Data sources', sub: 'Where catalogue data and pictures come from', roles: BOSS },
  { to: '/settings/usual', icon: 'tooth', title: 'My usual products', sub: 'Your brands, and when another will do', roles: ['dentist', 'associate', 'owner'] },
  { to: '/levels', icon: 'low', title: 'Levels the app suggests', sub: 'Accept, change, or undo automatic changes', roles: BOSS },
  { to: '/install', icon: 'box', title: 'Install', sub: 'Photograph cupboards, opening stock', roles: [...BOSS, 'nurse'] },
  { to: '/levels/start', icon: 'low', title: 'Set levels', sub: 'Cupboard by cupboard, one item at a time', roles: BOSS },
  { to: '/locations', icon: 'label', title: 'Rooms and shelf labels', sub: 'Print QR labels', roles: BOSS },
  { to: '/audit', icon: 'shield', title: 'History', sub: 'Every action, tamper-proof', roles: [...BOSS, 'finance'] },
  { to: '/test-labels', icon: 'scan', title: 'Test barcodes', sub: 'Try the scanner', roles: FLOOR },
  { to: '/today', icon: 'calendar', title: 'Today', sub: 'Appointments and their kits', roles: [...BOSS, 'dentist', 'associate'] },
  { to: '/tomorrow', icon: 'calendar', title: 'Tomorrow', sub: 'Is every kit ready? Pick sheet', roles: [...BOSS, 'nurse'] },
  { to: '/shelves', icon: 'box', title: 'Top-up shelves', sub: 'Weekly check and restock', roles: BOSS },
  { to: '/settings/kits', icon: 'list', title: 'Kits', sub: 'What each treatment uses', roles: [...BOSS, 'dentist', 'associate', 'nurse'] },
  { to: '/settings', icon: 'gear', title: 'Settings', sub: 'Limits, data and sync' },
]

export const moreFor = (role?: Role) => MORE.filter((m) => !m.roles || (role && m.roles.includes(role)))

function MoreList({ onWelcome, onPick }: { onWelcome: () => void; onPick?: () => void }) {
  const user = useUser()
  const [glove, setGlove] = useState(() => document.documentElement.classList.contains('glove'))
  const items = moreFor(user?.role)
  return (
    <>
      <div className="s-list" onClick={onPick}>{items.map((m) => <Todo key={m.to} to={m.to} icon={m.icon} title={m.title} sub={m.sub} />)}</div>
      <h2 className="s-h2">This phone</h2>
      <button type="button" className={`switch-row${glove ? ' on' : ''}`} aria-pressed={glove} onClick={() => { setGloveMode(!glove); setGlove(!glove) }}>
        <span><b>Glove mode</b><small>Even bigger buttons and text</small></span>
        <span className="switch" aria-hidden="true"><span /></span>
      </button>
      <div className="s-list" style={{ marginTop: 12 }}>
        <Todo onClick={() => { onPick?.(); onWelcome() }} icon="sparkle" title="Show the welcome again" sub="A 30-second tour for your role" />
      </div>
      <p className="s-note">Demo version: practice data lives on this phone. Emails and payments are simulated.</p>
    </>
  )
}

function More({ onWelcome }: { onWelcome: () => void }) {
  return (
    <div className="screen">
      <Title>More</Title>
      <MoreList onWelcome={onWelcome} />
    </div>
  )
}

export type NavItem = { to: string; icon: IconName; label: string; end?: boolean; badge?: number }

/** Up to four tabs for the role, plus a floating Scan button for nurses. "More" opens a sheet. */
export function navFor(role?: Role, badges: { open?: number; toApprove?: number; toPay?: number } = {}): { items: NavItem[]; scan: boolean } {
  const home: NavItem = { to: '/', icon: 'home', label: 'Home', end: true }
  if (role === 'nurse') return { items: [{ ...home, label: 'Today' }, { to: '/requests', icon: 'inbox', label: 'Requests', badge: badges.open }, { to: '/shelves', icon: 'box', label: 'Shelves' }], scan: true }
  if (role === 'dentist' || role === 'associate') return { items: [{ ...home, label: 'My list' }, { to: '/request', icon: 'plus', label: 'Request' }, { to: '/my-requests', icon: 'list', label: 'My requests' }], scan: false }
  if (role === 'finance') return { items: [home, { to: '/invoices', icon: 'bill', label: 'Invoices', badge: badges.toPay }, { to: '/spend', icon: 'pound', label: 'Spend' }], scan: false }
  return { items: [home, { to: '/track', icon: 'truck', label: 'Orders' }, { to: '/approve', icon: 'check', label: 'Approve', badge: badges.toApprove }], scan: false }
}

function BottomNav({ onWelcome }: { onWelcome: () => void }) {
  const user = useUser()
  const [siteId] = useSite()
  const [sheet, setSheet] = useState(false)
  const { pathname } = useLocation()
  const open = useLiveQuery(async () => (await db.requests.where('siteId').equals(siteId).toArray()).filter((r) => REQUEST_OPEN.includes(r.status) && r.status !== 'out_of_stock').length, [siteId])
  const toApprove = useLiveQuery(async () => (await db.pos.toArray()).filter((p) => (p.status === 'draft' && p.lines.length) || p.status === 'pending_approval').length, [])
  const toPay = useLiveQuery(async () => (await db.invoices.toArray()).filter((i) => i.status === 'approved' || i.status === 'payment_failed').length, [])
  const { items, scan } = navFor(user?.role, { open, toApprove, toPay })
  return (
    <>
      {scan && pathname !== '/scan' ? (
        <Link to="/scan" className="scan-fab" aria-label="Scan"><Icon name="scan" size={30} /><span>Scan</span></Link>
      ) : null}
      <nav className="bottomnav" aria-label="Main">
        {items.map((i) => (
          <NavLink key={i.to} to={i.to} end={i.end}>
            <span className="ico"><Icon name={i.icon} size={26} />{i.badge ? <span className="badge">{i.badge}</span> : null}</span>
            <span className="nav-label">{i.label}</span>
          </NavLink>
        ))}
        <button type="button" className={`nav-more${sheet || pathname === '/more' ? ' active' : ''}`} aria-haspopup="dialog" aria-expanded={sheet} onClick={() => setSheet(true)}>
          <span className="ico"><Icon name="more" size={26} /></span>
          <span className="nav-label">More</span>
        </button>
      </nav>
      <BottomSheet open={sheet} onClose={() => setSheet(false)} title="More" testId="more-sheet">
        <MoreList onWelcome={onWelcome} onPick={() => setSheet(false)} />
      </BottomSheet>
    </>
  )
}

function ScrollTop() {
  const { pathname } = useLocation()
  useEffect(() => { window.scrollTo?.(0, 0) }, [pathname])
  // v6 (C5): once a day, licences past their end date stop their images showing.
  useEffect(() => { void dailyImageCheck() }, [])
  return null
}

function Shell() {
  const principal = usePrincipal()
  if (principal?.kind === 'supplier') return <SupplierApp user={principal.user} switcher={<PersonSwitcher current={principal.user} />} />
  if (principal?.kind === 'installer') return <InstallerApp switcher={<PersonSwitcher current={principal.user} />} />
  return <ClinicShell />
}

function ClinicShell() {
  const user = useUser()
  const [, force] = useState(0)
  const role = user?.role
  if (role && !welcomed(role)) return <Welcome role={role} onDone={() => force((n) => n + 1)} />
  const showWelcome = () => { if (role) setWelcomed(role, false); force((n) => n + 1) }
  return (
    <>
      <TopBar />
      <ScrollTop />
      <main className="app">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/scan" element={<ScanPage />} />
          <Route path="/tomorrow" element={<TomorrowPage />} />
          <Route path="/owner" element={<OwnerReports />} />
          <Route path="/levels/start" element={<SetLevels />} />
          <Route path="/install" element={<InstallHub />} />
          <Route path="/install/room/:id" element={<InstallRoom />} />
          <Route path="/install/labels" element={<InstallLabels />} />
          <Route path="/install/capture/:id" element={<CapturePage />} />
          <Route path="/install/review/:id" element={<ReviewPage />} />
          <Route path="/install/report" element={<InstallReportPage />} />
          <Route path="/levels" element={<LevelsPage />} />
          <Route path="/request" element={<RequestPage />} />
          <Route path="/my-requests" element={<MyRequests />} />
          <Route path="/requests" element={<RequestsQueue />} />
          <Route path="/requests/:id" element={<RequestFlow />} />
          <Route path="/approve" element={<Approve />} />
          <Route path="/low" element={<RunningLow />} />
          <Route path="/spend" element={<Spend />} />
          <Route path="/invoices" element={<InvoicesToPay />} />
          <Route path="/desk" element={<Desk />} />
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
          <Route path="/catalogue/import" element={<ImportWizard />} />
          <Route path="/catalogue/changes" element={<CatalogueChanges />} />
          <Route path="/data-sources" element={<DataSourcesPage />} />
          <Route path="/product/:id" element={<ProductPage />} />
          <Route path="/settings/usual" element={<UsualProducts />} />
          <Route path="/audit" element={<Audit />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/settings/kits" element={<KitsPage />} />
          <Route path="/today" element={<TodayPage />} />
          <Route path="/shelves" element={<ShelvesPage />} />
          <Route path="/shelves/:id/check" element={<ShelfCheckPage />} />
          <Route path="/more" element={<More onWelcome={showWelcome} />} />
          <Route path="/track" element={<TrackPage />} />
          <Route path="/test-labels" element={<TestLabels />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      <BottomNav onWelcome={showWelcome} />
    </>
  )
}

export default function App() {
  return (
    <HashRouter>
      <ToastProvider>
        <Shell />
      </ToastProvider>
    </HashRouter>
  )
}
