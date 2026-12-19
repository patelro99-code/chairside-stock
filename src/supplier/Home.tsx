// Supplier Home: a short to-do list, like the practice's.

import { Empty, Todo } from '../simple/kit'
import { useHome } from './shared'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function SupplierHome() {
  const h = useHome()
  if (!h) return null
  const rows = [
    h.newOrders ? <Todo key="new" to="/supplier/orders" icon="inbox" tone="urgent" title={`${plural(h.newOrders, 'new order')} to accept`} sub={h.urgent ? `${h.urgent} marked urgent` : 'Pick a delivery date'} count={h.newOrders} /> : null,
    h.waitingForPractice ? <Todo key="wait" to="/supplier/orders" icon="clock" title={`${plural(h.waitingForPractice, 'change')} waiting for the practice`} sub="They'll answer in the app" count={h.waitingForPractice} /> : null,
    h.readyToDispatch ? <Todo key="disp" to="/supplier/orders" icon="truck" title={`${h.readyToDispatch} ready to dispatch`} sub="Add tracking and lots" count={h.readyToDispatch} /> : null,
    h.inTransit ? <Todo key="track" to="/supplier/orders" icon="truck" title={`${plural(h.inTransit, 'shipment')} on the road`} sub="Mark out for delivery, delivered or delayed" count={h.inTransit} /> : null,
    h.toInvoice ? <Todo key="inv" to="/supplier/orders" icon="bill" title={`${plural(h.toInvoice, 'invoice')} to send`} sub="For orders you've shipped" count={h.toInvoice} /> : null,
    h.returnsToAuthorise ? <Todo key="ret" to="/supplier/more" icon="move" title={`${plural(h.returnsToAuthorise, 'return')} to authorise`} sub="Give a returns number or say no" count={h.returnsToAuthorise} /> : null,
  ].filter(Boolean)
  return (
    <div className="screen" data-testid="supplier-home">
      <header className="s-hello">
        <p>{h.orgName}</p>
        <h1>Hello, {h.name.split(' (')[0]}</h1>
      </header>
      {rows.length ? <div className="s-list">{rows}</div> : <Empty icon="check" title="You're all caught up">New orders from your practices show up here.</Empty>}
      {h.role === 'dispatch' ? null : (
        <div className="s-list" style={{ marginTop: 12 }}>
          <Todo to="/supplier/catalogue" icon="list" title="Your catalogue" sub="Stock, lead times and price lists" />
        </div>
      )}
    </div>
  )
}
