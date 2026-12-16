# Chairside Stock v3: clinic value first, then the supplier network

Branch `v3-supplier-network`, built from `main` at 4181c51. Nothing here is merged or deployed to production. All data is demo data.

## In one paragraph

v3 makes the app pay for itself inside the clinic before it asks any supplier to do anything. Clinics get tomorrow's readiness check, returns and credit notes, a visible stuck-sync card, finance reconciliation, owner cost reports and pilot numbers. On top of that sits a supplier portal for two clearly fictional suppliers, Northfield Dental Supply (demo) and Apex Implant Co. (demo). They can accept orders, propose swaps, dispatch with tracking and lots, invoice, authorise returns and send credit notes. The clinic stays in charge: every order still needs a person to approve it, every swap needs the clinic to say yes, and goods are still scanned in at the door. Real UK suppliers stay as directory entries with no portal users.

## What changed and why, by milestone

| Milestone | Commit | What it adds | Why |
|---|---|---|---|
| 1. Readiness | b5a7637 | `lib/readiness.ts`, Tomorrow screen (`/tomorrow`), shortfall card on the nurse Home, "Order now" puts the fastest offer on an urgent draft. Kits moved to `lib/kits.ts` (still re-exported from `seed.ts`). | The single most useful thing for a surgical clinic: know tonight that tomorrow's implant list is short a healing abutment. |
| 2. Returns, credits, stuck sync | 85d30dc | `lib/returns.ts`, return requests (request, authorise, collect, credit note), damaged/expired delivery lines turn into return lines, `SyncCard` shows a stuck outbox row after 10 minutes with Retry and (for catalogue rows only) Discard. | Money the clinic is owed was invisible; a silent stuck sync was a Phase 1 review point. |
| 3. Supplier identity | ab11de0 | `SupplierUser` principal kept separate from practice `User`, supplier orgs, practice supplier accounts (portal on/off, verified), `canSupplier()`, seed v6 with the two demo suppliers and their four users, Dexie schema bump with migration test. | A supplier must never be "a user with a supplier role" inside the practice. |
| 4. Order loop | 0d5353f | `lib/supplierPortal.ts` (the only module supplier screens may use), statuses `acknowledged`, `changes_proposed`, amendments with sign-offs, ASNs, split shipments, supplier invoices with lines, stock levels with a 48-hour freshness rule, price lists the practice must accept. | The full send, accept, swap, ship, book in, invoice loop with every step audited. |
| 5. Screens | 0cf5cb1 | Clinic: order timeline, "Changes to check" card, goods-in from a shipment (ASN), price changes, "stock not confirmed" pills. Supplier app at `/supplier` (Home, Orders, Catalogue, More). | Banking-app style: one screen, one job, one primary button. |
| 6. Database | d247d78 | `supabase/migrations/0004_supplier_network.sql` and a PGlite test harness that runs 0001 to 0004 in-process and checks isolation (13 tests). | Proves the supplier boundary in Postgres, not just in the browser. |
| 7. Finance, owner, pilot | 5157012, b4f158b, 7037f53 | Statement CSV reconciliation, goods received not invoiced, bills CSV by cost centre, "Paid by Direct Debit or on account"; owner reports (stock value, waste by month, cost by clinician and by procedure, recharge CSV); stocktake sessions timed and a pilot panel (median minutes, before/after) with PDF. | What a practice owner and finance lead need to judge the pilot. |
| Click-through fixes | 2015cbc | A like-for-like demo product (blue bibs) for the swap example, amendments remember what was there before (`was`), timeline wording. | Found while driving the full flow at phone size. |

## Five design decisions

1. **A supplier is a separate kind of user.** Supplier staff are `SupplierUser` records tied to a supplier org, never rows in the practice `users` table. In the database they sit in `supplier_memberships`, have no policies on any clinic table, and reach orders only through security-definer functions (`supplier_list_orders`, `supplier_acknowledge`, `supplier_dispatch`, and so on) that check the org, the role and that the practice has the portal switched on for that account. The curated order view leaves out who raised the order, approval reasons and staff ids. A boundary test fails if any file under `src/supplier/` imports the clinic database module.
2. **There is no `asn_sent` order status.** A shipment notice is its own record (`asns`) linked to an order, because one order can ship in several boxes. The order moves to `in_transit` on the first dispatch and to `delivered` when the clinic books goods in. This keeps the order state machine small and lets split shipments work without new states.
3. **Supplier changes are amendments that need re-approval, and clinical swaps need a clinician.** A supplier cannot edit order lines. It proposes amendments (swap, quantity, price, back-order, date); the order goes to `changes_proposed` and dispatch is refused until the practice answers. A swap that raises the order over the approval limit needs a manager; a swap of a clinical item (component, biomaterial) needs a clinician as well; implants accept no substitutes by default. Lines change only inside `practice_respond_to_changes`, guarded by a transaction-local flag in the trigger.
4. **A shipment notice never replaces scanning for batch-tracked items.** Implants, components and biomaterials must be scanned unit by unit at goods-in. Other batch-tracked items need one scan per lot, then the count confirmed. A scanned lot that differs from the notice shows as a red card. "Everything matches the box" applies only to items with no batch tracking (gloves, bibs). Booking a batch item in without a scan is refused in code, not just hidden in the UI.
5. **No paid placement.** Price comparison ranks by price, delivery and confirmed stock only. A supplier being on the portal gives it no ranking boost; the portal only makes its stock "confirmed" if the stock was updated in the last 48 hours. Suppliers can propose price lists but nothing changes until the practice accepts, and approved orders keep their prices.

## Tests

`npm test` runs 124 tests in 15 files, all passing. `npm run build` (tsc then Vite) has no type errors.

- **The 63 original tests are unchanged and pass:** `logic.test.ts` (26), `workflow.test.ts` (20), `scan.test.ts` (9), `glove.test.tsx` (4), `repo.test.ts` (4).
- **61 new tests:**
  - `readiness.test.ts` (6): kits moved and re-exported; enough stock; shared membrane counted once; expiring batch not counted and FEFO; kit line with no product reported; Northgate one healing abutment short and "Order now" makes an urgent draft.
  - `returns.test.ts` (5): return, authorise, collect, credit note lowers the amount owed and the payment; duplicate credit note refused; damaged and expired lines become return lines without double-moving stock; stuck outbox row shown after 10 minutes and never skipped; Discard refused for movement rows, manager-only for catalogue rows.
  - `supplier-identity.test.ts` (7): a supplier is not a practice user and every clinic action refuses it; supplier permissions; `requireSupplier`; account number moved to the practice supplier account; real suppliers linked with portal off; audit chain with supplier entries; Dexie upgrade from version 2 keeps data.
  - `order-loop.test.ts` (8): the full loop; implant swap refused and component swap needs clinician and manager; rejected swap keeps the original; other org cannot see or act; dispatch refused while changes pending; ASN without lot, past expiry or http link refused; out-of-stock changes the basket and old stock is not confirmed; price lists need acceptance.
  - `v3-screens.test.tsx` (5): screen tests for the timeline, changes card, goods-in from ASN, supplier app, and the import boundary.
  - `asn-receive.test.ts` (5), `finance-extras.test.ts` (5), `owner-reports.test.ts` (4), `pilot.test.ts` (3).
  - `db/isolation.test.ts` (13, PGlite, runs migrations 0001 to 0004): nurse cannot approve; raiser of a manual order cannot approve; only the service role marks a payment succeeded; `po_transition_ok()` equals `PO_FLOW`; org B gets nothing of org A's; curated list hides staff data; no direct reads or updates of clinic tables; inactive link shuts the door; version checks, https and lot checks; lines change only via `practice_respond_to_changes` with sign-offs; implant swap refused; internal helpers and audit writes denied; invoice, return, credit note, stock and price list functions per org.

**Edits outside new code that tests forced:**
- `src/test/setup.ts`: added React Testing Library `cleanup()` after each test. On the base commit `glove.test.tsx` failed intermittently with "window is not defined" because a render outlived its test. No test was edited; the fix is in the shared setup file.
- `supplier-identity.test.ts` expects Dexie version 5 (it was 4 when written in milestone 3) because milestone 7 added the stocktake sessions table. This is a v3 test, not an original.

**Click-through.** `scripts/v3-click-through.cjs` drives the app at 390x844 against a local `vite` server: the manager sends an order, Holly (Northfield) accepts and proposes a swap to blue bibs, the manager accepts, Northfield and Apex dispatch (Apex with lots from GS1 scans), a nurse books Apex in by scanning each implant, cap and bone graft and books Northfield in with "Everything matches the box", Northfield invoices, and the invoice matches. It finished with no page errors. Screenshots are in the project files under `chairside-stock/screens/v3/`.

## What is still simulated

- **Sign-in.** Practice and supplier users are picked from a demo person switcher. There is no real supplier login or invite flow yet.
- **The server side of the portal.** In the browser, supplier actions run against the local Dexie database through `lib/supplierPortal.ts`. The matching Postgres functions exist in 0004 and are tested in PGlite, but the app does not call them yet and the migrations are not applied to any Supabase project.
- **Email and payments.** Order emails, PDFs and payments remain mock, as in v2. No email or payment provider is connected.
- **Audit hash chain for server-written rows.** `supplier_audit()` writes audit rows in Postgres without computing the device-side hash chain; the chain is verified on device only.
- **Owner-level sign-off for large swaps** is enforced on the device; the SQL function enforces clinician and manager sign-offs only.
- **Dispatch form** records one lot per order line. Multiple lots per line work through scanning but the form does not offer it yet.
- **Cost by procedure** is an estimate from kits and appointments, labelled as such on screen.
- **Pilot numbers** come from demo stocktakes; real numbers need the pilot.

## Database findings that need fixing before Supabase

- **0003_workflow.sql cannot run in one transaction.** It adds the enum value `finance` and uses it in the same file. Postgres refuses this ("unsafe use of new value") when a migration runner wraps the file in a transaction, which the Supabase CLI does. The test harness works around it by committing the `alter type` first. 0003 was not edited on this branch; before applying, split the `alter type role add value 'finance'` into its own migration.
- In 0004, local variables are named `v_*` to avoid "column reference is ambiguous" inside functions.

## Needs Rohit's go-ahead

- Creating or using a Supabase project and applying migrations 0001 to 0004 (with the 0003 split above).
- Wiring the app to call the 0004 functions instead of the local simulation.
- Inviting any real supplier rep, or turning on a portal for any real supplier.
- Connecting an email provider for order emails and an invoice/payment provider.
- A Vercel preview of this branch is allowed and was not needed for this build; production is untouched.

## Uncertain facts

- No UK dental supplier has a verified public ordering API or pre-filled basket link (Phase 0 finding, unchanged). The supplier portal here is our own design; whether real suppliers would use it is untested.
- GS1 barcodes on implant boxes vary by maker. The scanner reads GS1 AIs 01, 10, 17 and 21; real boxes may carry HIBCC codes that the app does not read yet.
- The "no substitutes for implants" default is a safety choice, not a regulatory rule we have checked.

## Second-opinion review

**Not done.** Rohit's rule asks for a second-opinion red-team of the supplier isolation design (Rohit uses Gemini). No Gemini language-model connector was available in this session (the connector named "Gemini" here is a crypto exchange and was not used), so no review was run and no points are logged. The isolation design is written up in decision 1 above and is ready to share as design only, with no data.
