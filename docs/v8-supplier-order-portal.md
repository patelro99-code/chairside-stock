# Chairside Stock v8: the supplier order portal

19 December 2026. Branch `claude/project-thread-jgzxrv`, built on `main` plus the open live-links branch (PR 5). See `docs/v8-reassessment.md` for the keep, refactor, cut and defer list.

## In one paragraph

A supplier now works an order the way a restaurant works a delivery-app tablet. The order desk accepts it or says what it cannot supply. The warehouse packs it, ships it and keeps the practice told: in transit, out for delivery, delayed with a new date and a reason, delivered. Billing sends the invoice and sees where the money is. Each person sees only their own step and only what their job needs; the warehouse never sees a price. The practice sees all of it on the order's tracker and timeline, and still decides every change to an order and books every box in itself.

## What changed

| Area | What | Where |
|---|---|---|
| Staff roles | `order_desk`, `dispatch`, `billing` join `supplier_rep` and `supplier_admin`. | `src/lib/permissions.ts`, `supplier_may()` in `0009` |
| Price visibility | Roles without `view_prices` get orders with no prices, totals or invoices, and no catalogue. | `listOrders()`, `catalogue()` in `src/lib/supplierPortal.ts`; `supplier_list_orders()` |
| Whose turn | An order waiting on a colleague shows "Waiting for your warehouse to dispatch" instead of a button. | `src/supplier/Orders.tsx` |
| Tracking | `postShipmentEvent()`; rules in `src/lib/shipments.ts`; forward only; a failed attempt reopens "out for delivery"; closed once delivered or booked in. | `supplier_post_shipment_event()` |
| Practice view | Tracker headline ("Out for delivery today", "Delayed to Tuesday: ...") and timeline entries. | `src/lib/feeds.ts`, `timeline.ts`, `simple/Track.tsx`, `pages/PODetail.tsx` |
| Retries | Dispatch and tracking updates carry a request id; the same id twice returns the first result. | device and SQL |
| Payment status | "Matches the delivery, due 14 Jan", "Approved for payment", "Paid 3 Jan", "Settled by Direct Debit". Never who approved or why it is queried. | `paymentText()` |
| Team | Admin sees the team and changes roles; never another org; never the last admin. | `listTeam()`, `setTeamRole()`, `src/supplier/More.tsx`; trigger in `0009` |
| Invitations (SQL only) | Admin issues a one-time token for an email and role; only its hash is stored; the invited person accepts while signed in with that email; practice staff cannot become supplier staff. | `supplier_invite_staff()`, `supplier_accept_invite()` |
| Proposals as rows | `po_line_proposals`, kept in step by trigger; decided proposals are immutable. | `0009` |
| Privileges | Supplier and practice functions taken from the signed-out role; internal helpers taken from both API roles. | `0009` |
| Use it before it expires | Suggests moving dated stock to a site that will use it in time; shows value at risk. | `src/lib/reallocate.ts`, `pages/Expiry.tsx` |
| Recall reach | For a recalled lot: units to pull, cases it was placed in, units used with no case. | `src/lib/recallReach.ts`, `pages/Expiry.tsx` |
| Shared devices | Settings > Shared device > "Sign out and clear this device". | `src/lib/device.ts` |

Demo sign-ins added (person switcher): Priya (Northfield order desk), Dan (Northfield warehouse), Asha (Northfield billing).

## Design decisions

1. **"Delivered" from a supplier never books stock in.** It tells the nurse to book the box in. Stock only changes when someone at the practice checks the box, because a courier's "delivered" is not a count.
2. **The warehouse gets no prices at all,** in the data as well as on screen. A picker does not need them, and it is the simplest answer to "who at the supplier saw our terms".
3. **Tracking only moves forward and nothing is edited.** A mistake is corrected by the next event, so the practice's timeline is an honest record.
4. **Joining a supplier org takes the invited person's own sign-in.** Admins can no longer add a membership row directly.
5. **Enum values go in their own migration** (0008), learning from the 0003 problem.

## Tests

521 pass (480 before). New: 14 database tests on real Postgres in-process (`src/test/db/supplier-portal.test.ts`) and 27 device and screen tests (`src/test/v8-*.test.*`). `npm run build` passes, including the scan that keeps provider key names out of the browser bundle. `npm run lint` reports three errors that were there before this work (functions named `use*` that are not hooks).

What the database tests prove: the device and SQL role matrices match action by action; each role is refused the other roles' steps; the warehouse's order list contains no price, total or invoice; nobody can raise their own role, move a membership or add themselves to an org; invitations cannot be issued by non-admins, reused, used by the wrong person, used after expiry or used by practice staff, and the token is not readable; a retried dispatch or update writes once; tracking cannot go backwards and closes on delivery or booking in; another supplier gets "Not found" and reads nothing; nobody can write tracking events or proposals directly; decided proposals cannot be altered or removed even with the internal flags set; signed-out callers reach no function; signed-in callers cannot reach the helpers that skip checks; a supplier still reads and writes no clinic table.

## Screenshots

`scripts/v8-click-through.cjs` (dev server on 5199). Saved to project files under `chairside-stock/screens/v8/`: order desk accept, waiting for warehouse, warehouse with no prices, tracking buttons, delay form, practice timeline with the delay, manager tracker, billing invoice, admin team, use it before it expires, sign out and clear.

## What is still simulated

- **Sign-in.** People are picked from the demo switcher. There is no real supplier login, and the invitation functions have no screen.
- **The server.** Supplier actions run against the device's own database. The SQL functions are tested in-process but the app does not call them, and no migration is applied anywhere.
- **"Live".** On one device the tracker updates at once. Across devices it will need the Supabase wiring and realtime on `shipment_events` and `purchase_orders`.
- **Email, PDF and payments** are mocks, as before. No invitation, order or invoice email is sent.
- **Carrier tracking** is what the supplier types or taps. There is no courier integration.
- **Reallocation** uses 60 days of recorded use per site. On demo data the numbers are illustrative.
- **Owner sign-off for large swaps** is enforced on the device only (as in v3).
- **Audit hash chain** is computed on the device; rows written by SQL functions are not chained (as in v3).

## Needs Rohit's go-ahead

See `docs/cutover-checklist.md`. In short: a Supabase project (the account is at its limit), the 0003 split, wiring the app to the server, real sign-in, an email provider, a payment or invoice provider, a model provider for photo checks, real-device scanning tests, and inviting any real supplier.
