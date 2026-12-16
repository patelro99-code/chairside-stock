// Home is a short to-do list for the person holding the phone, not a dashboard.

import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { useUser } from '../components/ui'
import { useSite, useTick } from '../components/workflow'
import { RequestCard, useOpenRequests, useTake } from '../pages/Requests'
import { Empty, Icon, Todo, firstName, money, useWide } from './kit'
import { loadTodo } from './data'
import { Desk } from './Desk'
import { ReadinessCard, TonightCard, TomorrowRow, useReadiness, READINESS_ROLES, TONIGHT_FROM_HOUR } from './Tomorrow'
import type { Role } from '../lib/types'
import { ChangesCard, useChanges } from '../components/Changes'
import { loadClinicExtras } from './data'
import { StartChoice } from './Start'
import { KitLearningCard, LearningTodos, SuggestionCard, useDailyRecompute } from './Suggestions'
import { getPracticeSetup } from '../lib/setup'
import { TodayFeed } from './Today'
import { ShelvesRail, useShelves } from './Shelves'
import { OrdersRail } from './Track'
import { RequestTrackList } from '../pages/Request'
import { WeekCard } from './Owner'
import { loadOwnerReports } from '../lib/ownerReports'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function Greeting({ name, site }: { name?: string; site?: string }) {
  const h = new Date().getHours()
  const hello = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
  const day = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
  return (
    <header className="s-hello">
      <p>{day}{site ? ` · ${site}` : ''}</p>
      <h1>{hello}{name ? `, ${firstName(name)}` : ''}</h1>
    </header>
  )
}

export function SiteChip() {
  const user = useUser()
  const [siteId, setSiteId] = useSite()
  const sites = useLiveQuery(() => db.locations.where('kind').equals('site').toArray(), [])
  const mine = (sites ?? []).filter((s) => !user || user.siteIds.includes(s.id))
  if (mine.length < 2) return null
  return (
    <label className="room-chip small">
      <Icon name="home" size={20} />
      <select aria-label="Site" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
        {mine.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
    </label>
  )
}

function NurseHome({ siteId }: { siteId: string }) {
  const reqs = useOpenRequests(siteId)
  const take = useTake()
  if (!reqs) return null
  const room = (id: string) => reqs.locations.find((l) => l.id === id)?.name ?? id
  const top = reqs.open.slice(0, 8)
  return (
    <>
      {top.length ? (
        <>
          <h2 className="s-h2">{plural(reqs.open.length, 'request')} waiting</h2>
          <div className="s-list">
            {top.map((r) => <RequestCard key={r.id} r={r} product={reqs.products.get(r.productId)} room={room(r.roomId)} by={r.assignedTo ? reqs.users.get(r.assignedTo) : undefined} onTake={() => take(r)} />)}
          </div>
          {reqs.open.length > 8 ? <Link className="link-btn" to="/requests">See all {reqs.open.length}</Link> : null}
        </>
      ) : <Empty icon="inbox" title="No requests waiting">When a dentist asks for something, it shows here and your phone buzzes.</Empty>}
    </>
  )
}

export function TodoList({ role, siteId }: { role: Role; siteId: string }) {
  const user = useUser()
  const t = useLiveQuery(() => loadTodo(user, siteId), [user?.id, siteId])
  const tomorrow = useReadiness(siteId)
  const x = useLiveQuery(() => loadClinicExtras(user, siteId), [user?.id, siteId])
  const shelves = useShelves(siteId)
  if (!t) return null
  const shelvesDue = shelves?.shelves.filter((s) => s.due).length ?? 0
  const shelvesLow = shelves?.shelves.filter((s) => s.belowHalf).length ?? 0
  const manager = role === 'manager' || role === 'owner'
  const payer = role === 'finance' || role === 'owner'
  const rows = [
    x?.install && (manager || role === 'nurse') ? <Todo key="install" to="/install" icon="box" tone="urgent" title="Install in progress" sub={x.install} /> : null,
    READINESS_ROLES.includes(role) && tomorrow?.r.appointments.length ? <TomorrowRow key="tmrw" view={tomorrow} /> : null,
    role === 'dentist' || role === 'associate' ? <Todo key="mine" to="/my-requests" icon="list" title={t.myOpen ? `${plural(t.myOpen, 'request')} on the way` : 'My requests'} sub={t.myOpen ? 'See who is bringing them' : 'Nothing on the way'} count={t.myOpen || undefined} /> : null,
    manager && t.ordersToApprove ? <Todo key="ord" to="/approve" icon="check" tone="urgent" title={`${plural(t.ordersToApprove, 'order')} to approve`} sub="Best prices already found" count={t.ordersToApprove} /> : null,
    manager && x?.priceLists ? <Todo key="prices" to="/catalogue" icon="pound" title={`${plural(x.priceLists, 'price list')} to review`} sub="New prices from a supplier" count={x.priceLists} /> : null,
    (manager || role === 'nurse') && x?.returnsToSend ? <Todo key="ret" to={`/po/${x.returnPoId}`} icon="truck" title={`${plural(x.returnsToSend, 'return')} to hand over`} sub="The supplier agreed to collect" count={x.returnsToSend} /> : null,
    manager && t.invoicesToCheck ? <Todo key="chk" to="/approve" icon="bill" title={`${plural(t.invoicesToCheck, 'invoice')} to check`} sub="Against what was delivered" count={t.invoicesToCheck} /> : null,
    payer && t.invoicesToPay ? <Todo key="pay" to="/invoices" icon="pound" tone="urgent" title={`${plural(t.invoicesToPay, 'invoice')} to pay`} sub="Checked and ready" count={t.invoicesToPay} /> : null,
    role === 'finance' && t.waitingForManager ? <Todo key="wait" to="/invoices" icon="clock" title={`${plural(t.waitingForManager, 'invoice')} with the manager`} sub="You'll see them once checked" count={t.waitingForManager} /> : null,
    manager && t.runningLow ? <Todo key="low" to="/low" icon="low" title={`${plural(t.runningLow, 'item')} running low`} sub={t.notOrdered ? `${t.notOrdered} not ordered yet` : 'All already on order'} count={t.runningLow} tone={t.notOrdered ? 'urgent' : undefined} /> : null,
    role !== 'finance' && role !== 'dentist' && role !== 'associate' && t.deliveries ? <Todo key="del" to="/goods-in" icon="truck" title={`${plural(t.deliveries, 'delivery', 'deliveries')} to check in`} sub="Scan boxes as they arrive" count={t.deliveries} /> : null,
    role === 'nurse' && shelvesDue ? <Todo key="shelf" to="/shelves" icon="box" title={`Weekly shelf check: ${plural(shelvesDue, 'shelf', 'shelves')}`} sub="About 30 seconds each" count={shelvesDue} /> : null,
    (role === 'nurse' || manager) && shelvesLow ? <Todo key="low-shelf" to="/shelves" icon="low" tone="urgent" title={`${plural(shelvesLow, 'top-up shelf', 'top-up shelves')} below half`} sub="Top up from the store" count={shelvesLow} /> : null,
    role === 'nurse' && t.expiring ? <Todo key="exp" to="/expiry" icon="calendar" title={`${plural(t.expiring, 'batch', 'batches')} running out this week`} sub="Use these first" count={t.expiring} /> : null,
    manager || role === 'finance' ? <Todo key="spend" to="/spend" icon="pound" title="Spend this month" sub={money(t.spendThisMonthPence)} /> : null,
  ].filter(Boolean)
  if (manager) rows.unshift(<LearningTodos key="learning" siteIds={user?.siteIds ?? []} />)
  if (!rows.length && role !== 'nurse') return <Empty icon="check" title="You're all caught up">Nothing needs you right now. We'll show it here when it does.</Empty>
  return rows.length ? <div className="s-list">{rows}</div> : null
}

export function Home() {
  useTick()
  const user = useUser()
  const [siteId] = useSite()
  const wide = useWide()
  const site = useLiveQuery(() => db.locations.get(siteId), [siteId])
  const tomorrow = useReadiness(siteId)
  const clinician = user?.role === 'dentist' || user?.role === 'associate'
  const changes = useChanges({ clinicalOnly: clinician })
  const setup = useLiveQuery(() => getPracticeSetup(), [])
  const boss = user?.role === 'manager' || user?.role === 'owner'
  useDailyRecompute(boss ? user?.siteIds : undefined)
  if (!user || !setup) return null
  const role = user.role
  if (setup.status === 'not_started' && (role === 'manager' || role === 'owner')) return <StartChoice />
  if (wide && (role === 'manager' || role === 'owner' || role === 'finance')) return <Desk />
  return (
    <div className={`screen home-${role}`}>
      <Greeting name={user.name} site={site?.name} />
      <SiteChip />
      {role === 'owner' ? <OwnerWeek /> : null}
      {new Date().getHours() >= TONIGHT_FROM_HOUR ? <TonightCard view={tomorrow} role={role} /> : <ReadinessCard view={tomorrow} role={role} />}
      {boss ? <KitLearningCard siteIds={user.siteIds} /> : null}
      {boss ? <SuggestionCard siteIds={user.siteIds} /> : null}
      {role !== 'nurse' && role !== 'finance' ? <ChangesCard changes={changes} title={clinician ? 'A swap needs you' : 'Changes to check'} /> : null}
      {clinician ? <Link to="/request" className="btn xl primary block hero-btn"><Icon name="plus" size={30} /> Request item</Link> : null}
      {clinician ? <DentistList /> : null}
      {role === 'nurse' ? <TodayFeed siteId={siteId} limit={3} /> : null}
      {role === 'nurse' ? <ShelvesRail siteId={siteId} /> : null}
      {boss ? <OrdersRail /> : null}
      {role === 'nurse' ? <NurseHome siteId={siteId} /> : null}
      <TodoList role={role} siteId={siteId} />
    </div>
  )
}

/** Dentist home: "My list", the open requests with a live tracker each. */
function DentistList() {
  return (
    <section className="my-list" data-testid="my-list">
      <h2 className="s-h2">My list</h2>
      <RequestTrackList openOnly limit={4} />
    </section>
  )
}

function OwnerWeek() {
  const r = useLiveQuery(() => loadOwnerReports(), [])
  return r ? <WeekCard lines={r.week.lines} /> : null
}
