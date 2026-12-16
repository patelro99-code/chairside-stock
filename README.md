# Chairside Stock

Stock-taking and ordering for UK dental practices, built for phones at the chairside. A local-first PWA: data lives on the device (Dexie / IndexedDB) and syncs through an outbox. Demo mode only: all data is seeded on the device and no real supplier or patient system is touched.

Stack: Vite, React 19, TypeScript, Dexie, plain CSS tokens, Supabase SQL migrations (not applied anywhere yet), Vitest.

## Setup

Needs Node 20 or later.

```bash
npm install
npm run dev        # http://localhost:5173
```

The app opens on the welcome screens for the chosen person. Pick who you are with the person switcher ("Signed in as"). To reset the demo data, clear the site's storage in the browser.

Useful pages: `#/tomorrow` (tomorrow's readiness), `#/test-labels` (printable demo barcodes to scan), `#/owner` (owner reports), `#/supplier` (supplier portal, when a supplier user is picked).

## Demo users

All names are made up.

**Practice** (two sites, Northgate and Southbank):

| Id | Person | Role | Main jobs |
|---|---|---|---|
| u-nurse | Amy | nurse | Scan, requests to fill, move stock, book deliveries in |
| u-nurse2 | Ben | nurse (both sites) | Same as Amy |
| u-dentist | Dr Shah | dentist | Request item, my requests, sign off clinical swaps |
| u-assoc | Dr Okafor | visiting associate | Request item |
| u-pm | Priya | practice manager | Approve orders, running low, spend, changes to check |
| u-fin | Sam | finance lead | Invoices to pay, statement check, bills CSV |
| u-owner | Owner | owner | Large approvals, owner reports |

**Suppliers** (in the "Supplier demo" group of the switcher; both suppliers are fictional):

| Id | Person | Supplier | Role |
|---|---|---|---|
| su-nf-rep | Holly | Northfield Dental Supply (demo) | rep |
| su-nf-admin | Marcus | Northfield Dental Supply (demo) | admin (can manage reps) |
| su-ax-rep | Tom | Apex Implant Co. (demo) | rep |
| su-ax-admin | Nina | Apex Implant Co. (demo) | admin |

Real UK suppliers appear in the directory only, with their portal switched off and no portal users.

## Tests

```bash
npm test                                   # all 124 tests (Vitest)
npx vitest run src/test/order-loop.test.ts # one file
npx vitest run src/test/db                 # database isolation tests (PGlite, runs migrations 0001-0004 in-process)
npm run build                              # type check (tsc -b) and production build
npm run lint                               # oxlint
```

Phone-size click-through with screenshots (uses the pre-installed Playwright):

```bash
npx vite --port 5199 &
node scripts/v3-click-through.cjs /tmp/shots
```

## Where things are

- `src/lib/`: domain logic. Writes go through `repo.ts` (permission check, write, audit, outbox, one transaction). Status changes go through `machine.ts`, mirrored by triggers in the migrations.
- `src/simple/`: the role-based phone screens. `src/pages/`: shared and desktop screens.
- `src/supplier/`: the supplier portal. It may only use `src/lib/supplierPortal.ts` (a test enforces this).
- `supabase/migrations/`: SQL schema, RLS and supplier functions. Not applied to any project. See `docs/v3-supplier-network.md` for a known issue in 0003.
- `docs/v3-supplier-network.md`: what v3 changed, the design decisions, and what still needs a go-ahead.
