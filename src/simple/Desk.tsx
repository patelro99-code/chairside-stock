// Desktop view for managers and finance: opens on a short summary; the detailed tables sit behind tabs.

import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { useUser } from '../components/ui'
import { useSite } from '../components/workflow'
import { RequestsQueue } from '../pages/Requests'
import { Orders } from '../pages/Orders'
import { GoodsIn } from '../pages/GoodsIn'
import { Finance } from '../pages/Finance'
import { Command } from '../pages/Command'
import { Approve, RunningLow, Spend } from './Manager'
import { InvoicesToPay } from './Invoices'
import { TodoList } from './Home'
import { TrackPage } from './Track'
import { Icon, firstName, type IconName } from './kit'
import { PilotPanel } from '../components/PilotPanel'
import { SyncCard } from '../components/SyncCard'

type Tab = { id: string; label: string; icon: IconName; el: () => React.ReactNode }

export function Desk() {
  const user = useUser()
  const [siteId] = useSite()
  const site = useLiveQuery(() => db.locations.get(siteId), [siteId])
  const finance = user?.role === 'finance'
  const tabs: Tab[] = finance ? [
    { id: 'sum', label: 'Summary', icon: 'home', el: () => null },
    { id: 'pay', label: 'Invoices to pay', icon: 'bill', el: () => <InvoicesToPay /> },
    { id: 'spend', label: 'Spend', icon: 'pound', el: () => <Spend /> },
    { id: 'ledger', label: 'Ledger', icon: 'list', el: () => <Finance /> },
  ] : [
    { id: 'sum', label: 'Summary', icon: 'home', el: () => null },
    { id: 'approve', label: 'Approve', icon: 'check', el: () => <Approve /> },
    { id: 'track', label: 'Orders on the way', icon: 'truck', el: () => <TrackPage /> },
    { id: 'low', label: 'Running low', icon: 'low', el: () => <RunningLow /> },
    { id: 'orders', label: 'Orders and prices', icon: 'cart', el: () => <Orders /> },
    { id: 'in', label: 'Delivered', icon: 'truck', el: () => <GoodsIn /> },
    { id: 'money', label: 'Invoices and payments', icon: 'bill', el: () => <Finance /> },
    { id: 'live', label: 'Live board', icon: 'desk', el: () => <Command /> },
  ]
  const [tab, setTab] = useState('sum')
  const cur = tabs.find((t) => t.id === tab) ?? tabs[0]
  return (
    <div className="desk">
      <nav className="desk-tabs" aria-label="Sections">
        {tabs.map((t) => (
          <button key={t.id} className={t.id === tab ? 'on' : ''} aria-current={t.id === tab} onClick={() => setTab(t.id)}><Icon name={t.icon} size={22} /> {t.label}</button>
        ))}
      </nav>
      <section className="desk-body">
        {cur.id === 'sum' ? (
          <div className="desk-summary">
            <SyncCard />
            {!finance ? <PilotPanel siteName={site?.name} /> : null}
            <header className="s-hello"><p>{new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}{site ? ` · ${site.name}` : ''}</p><h1>Hello, {firstName(user?.name)}</h1></header>
            <div className="desk-cols">
              <div><h2 className="s-h2">Needs you</h2>{user ? <TodoList role={user.role} siteId={siteId} /> : null}</div>
              <div><h2 className="s-h2">Requests at {site?.name ?? 'this site'}</h2><div className="desk-embed"><RequestsQueue /></div></div>
            </div>
          </div>
        ) : cur.el()}
      </section>
    </div>
  )
}
