// v4: the installer's app. Chairside Stock install staff see only the install screens: no prices, orders, invoices,
// payments, requests, implant records, staff details or audit log. Anything else goes to /install.

import { useEffect, type ReactNode } from 'react'
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Icon, type IconName } from '../simple/kit'
import { InstallHub, InstallLabels, InstallRoom } from './InstallHub'
import { SetLevels } from './SetLevels'
import { CapturePage } from './Capture'
import { ReviewPage } from './Review'
import { InstallReportPage } from './Report'

function Nav() {
  const items: { to: string; icon: IconName; label: string; end?: boolean }[] = [
    { to: '/install', icon: 'home', label: 'Install', end: true },
    { to: '/install/labels', icon: 'label', label: 'Labels' },
    { to: '/levels/start', icon: 'low', label: 'Levels' },
    { to: '/install/report', icon: 'list', label: 'Report' },
  ]
  return (
    <nav className="bottomnav" aria-label="Install">
      {items.map((i) => <NavLink key={i.to} to={i.to} end={i.end}><span className="ico"><Icon name={i.icon} size={26} /></span><span className="nav-label">{i.label}</span></NavLink>)}
    </nav>
  )
}

export function InstallerApp({ switcher }: { switcher: ReactNode }) {
  const { pathname } = useLocation()
  useEffect(() => { window.scrollTo?.(0, 0) }, [pathname])
  return (
    <>
      <div className="topbar">
        <span className="brand"><span className="brand-mark"><Icon name="box" size={20} /></span><span className="brand-name">Chairside install</span></span>
        <span className="demo-tag">Demo</span>
        {switcher}
      </div>
      <main className="app">
        <Routes>
          <Route path="/install" element={<InstallHub />} />
          <Route path="/install/room/:id" element={<InstallRoom />} />
          <Route path="/install/labels" element={<InstallLabels />} />
          <Route path="/install/capture/:id" element={<CapturePage />} />
          <Route path="/install/review/:id" element={<ReviewPage />} />
          <Route path="/install/report" element={<InstallReportPage />} />
          <Route path="/levels/start" element={<SetLevels />} />
          <Route path="*" element={<Navigate to="/install" replace />} />
        </Routes>
      </main>
      <Nav />
    </>
  )
}
