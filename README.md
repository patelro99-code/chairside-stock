# Chairside Stock

Stock-taking and ordering for UK dental practices, built for phones at the chairside. A local-first PWA: data lives on the device (Dexie / IndexedDB) and syncs through an outbox. Demo mode only: all data is seeded on the device and no real supplier or patient system is touched.

Stack: Vite, React 19, TypeScript, Dexie, plain CSS tokens, Supabase SQL migrations (not applied anywhere yet), Vitest. One self-hosted OFL font (Manrope, `public/fonts`).

**v8, the supplier order portal:** supplier staff work an order like a delivery-app tablet. The order desk accepts or proposes changes, the warehouse dispatches and posts live tracking (and never sees prices), billing invoices and sees payment status. Plus: move stock that will expire to a site that will use it, recall reach for a lot, and "Sign out and clear this device". See `docs/v8-supplier-order-portal.md`, and `docs/v8-reassessment.md` for what to keep, change, cut and defer.

**v5, the chairside flow:** nurses tap **Done** when a patient leaves and the treatment's kit comes off stock; one question ("Anything extra or not used?") catches the differences. Top-up shelves (gloves, bibs) get a weekly 30-second check instead of per-patient logging, and traceable items (implants, bone, medicines) are always scanned. See `docs/v5-chairside-flow.md`.

## Setup

Needs Node 20 or later.

```bash
npm install
npm run dev        # http://localhost:5173
```

### What is and is not live

| Part | State |
|---|---|
| The app | Demo mode. Data is seeded on the device. Runs fully offline. |
| Supabase | Nine SQL migrations in `supabase/migrations/`, tested in-process. **Applied to no project.** The app only talks to Supabase if `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` are set at build time; leave them unset for the demo. |
| Sign-in | A demo person switcher. No real accounts. |
| Email, PDF, payments | Mocks on the device. Nothing is sent or charged. |
| Photo checks and shelf counting | Off. `api/count.ts` returns 501. `api/vision.ts` needs `VISION_PROVIDER` and `VISION_API_KEY` on the server. |
| Supplier sites | Never read. Product pages only link out in a new tab. |

### Deploying the demo

The demo is a static PWA plus two serverless routes under `api/`. On Vercel: framework preset Vite, build command `npm run build`, output `dist`, no environment variables. The existing project is `chairside-stock` (behind Vercel sign-in). The build fails on purpose if a provider key name appears in the browser bundle.

Going from the demo to a real practice is a separate piece of work with decisions and costs: follow `docs/cutover-checklist.md` in order, and read `docs/dpia-supplier-accounts.md` before any real supplier account exists.

The app opens on the welcome screens for the chosen person. Pick who you are with the person switcher ("Signed in as"). To reset the demo data, clear the site's storage in the browser.

Useful pages: `#/tomorrow` (tomorrow's readiness), `#/test-labels` (printable demo barcodes to scan), `#/owner` (owner reports), `#/supplier` (supplier portal, when a supplier user is picked), `#/install` (install day, for a manager, a nurse or an installer).

AI photo checks are off. In the demo, photo suggestions come from a made-up stand-in and say so on screen. Nothing calls a paid model until a provider is chosen and `VISION_PROVIDER` and `VISION_API_KEY` are set on the server (see `docs/v4-onboarding-ai.md`).

## Demo users

All names are made up.

**Practice** (two sites, Northgate and Southbank):

| Id | Person | Role | Main jobs |
|---|---|---|---|
| u-nurse | Amy | nurse | Today (Done + end check), top-up shelves, requests to fill, Scan, deliveries |
| u-nurse2 | Ben | nurse (both sites) | Same as Amy |
| u-dentist | Dr Shah | dentist | Request item (basket), my requests with live status, sign off clinical swaps |
| u-assoc | Dr Okafor | visiting associate | Request item |
| u-pm | Priya | practice manager | Approve orders (basket under £250), order tracking, kit suggestions, running low, spend |
| u-fin | Sam | finance lead | Invoices to pay (pay matched ones together), statement check, bills CSV |
| u-owner | Owner | owner | Large approvals, weekly summary, owner reports |

**Suppliers** (in the "Supplier demo" group of the switcher; both suppliers are fictional):

| Id | Person | Supplier | Role |
|---|---|---|---|
| su-nf-rep | Holly | Northfield Dental Supply (demo) | rep |
| su-nf-admin | Marcus | Northfield Dental Supply (demo) | admin (can manage reps) |
| su-ax-rep | Tom | Apex Implant Co. (demo) | rep |
| su-ax-admin | Nina | Apex Implant Co. (demo) | admin |

Real UK suppliers appear in the directory only, with their portal switched off and no portal users.

**Installers** (in the "Install team (demo)" group of the switcher; fictional Chairside Stock install staff). They reach a practice only through a time-limited grant the owner or manager gives in Install:

| Id | Person |
|---|---|
| inst-robin | Robin Vale |
| inst-casey | Casey Moor |

## v6 demo flows: the branded catalogue

Every brand, REF, GTIN and price in the demo is invented or marked Demo. Real supplier sources are listed but wait for Rohit.

1. **Dentist picks a brand.** Sign in as Dr Shah, Request, search "venus diamond" (or "vicryl 4-0"), tap it. "Which one?" shows each brand with its price per compule (or suture), marked Demo, the usual one first, and "Any equivalent is fine".
2. **Nurse fills an any-equivalent request.** Sign in as Amy, Requests, open the Venus Diamond A2 request, "I'm on it", then the cupboard step: Venus Diamond is not on this site, so the A2 composites Dr Shah allows are listed with where they are.
3. **End check shows the swap.** As Amy, Today, Done on a composite filling: "Kit used ... instead of Venus Diamond A2".
4. **Product page.** More, Catalogue, tap a product: attributes, REF and GTINs by pack level, offers per unit with Demo, equivalents, kits that use it.
5. **Import a price file.** As Priya, Catalogue, "Import a price file", Northfield Dental Supply (demo), its price file, then a CSV (try the dry-run file). Columns are guessed, then a preview, then the match report. Possible matches and conflicts go to "Changes to check", one decision at a time.
6. **Data sources.** As Owner, More, Data sources: the 13 real suppliers plus AccessGUDID, EUDAMED and GS1 UK are "Waiting for Rohit" with no Approve button.
7. **Usual products.** As Dr Shah, More, My usual products.

See `docs/v6-branded-catalogue.md` and `docs/catalogue-sources.md`.

## Tests

```bash
npm test                                   # all 521 tests (Vitest)
npx vitest run src/test/order-loop.test.ts # one file
npx vitest run src/test/db                 # database isolation tests (PGlite, runs migrations 0001-0009 in-process)
npm run build                              # type check (tsc -b) and production build
npm run lint                               # oxlint
```

Phone-size click-through with screenshots (uses the pre-installed Playwright):

```bash
npx vite --port 5199 &
node scripts/v3-click-through.cjs /tmp/shots     # v3 screens
node scripts/v4-click-through.cjs /tmp/v4-shots  # v4: start choice, install, levels, identify by photo
node scripts/v5-click-through.cjs after /tmp/v5/after  # v5: chairside screens, plus taps and seconds (timings.json)
DRY_RUN_OUT=/tmp/dryrun npx vitest run src/test/v6-dry-run.test.ts   # v6: 5,000-line synthetic file + report
node scripts/v6-click-through.cjs /tmp/v6 /tmp/dryrun/synthetic-distributor-5000.csv  # v6: catalogue screens
node scripts/v8-click-through.cjs /tmp/v8        # v8: supplier portal by role, tracking, expiry moves
```

Photo-check evaluation (synthetic photos; see `docs/v4-eval/`):

```bash
node scripts/vision-eval/run.mjs --adapter mock         # or fingerprint
node scripts/vision-eval/tray.mjs                       # v5 tray check: booking prior + photo, gate report in scripts/vision-eval/out/
```

## Where things are

- `src/lib/`: domain logic. Writes go through `repo.ts` (permission check, write, audit, outbox, one transaction). Status changes go through `machine.ts`, mirrored by triggers in the migrations.
- `src/simple/`: the role-based phone screens. `src/pages/`: shared and desktop screens.
- `src/install/`: the install-day screens (capture, review, report). They read through `src/lib/installPortal.ts` only (a test enforces no `lib/db` import).
- `src/lib/vision*.ts`, `imagePrep.ts`, `references.ts`, `identify.ts`, `capture.ts`: the photo-check layer. `api/vision.ts` is the only place a provider key is used.
- `src/lib/forecast.ts`, `learning.ts`, `levels.ts`, `priors.ts`: forecasting and level suggestions (pure functions where possible).
- `src/supplier/`: the supplier portal. It may only use `src/lib/supplierPortal.ts` (a test enforces this). Roles are in `src/lib/permissions.ts`, tracking rules in `src/lib/shipments.ts`; both are mirrored in `supabase/migrations/0009_supplier_portal.sql` and compared by tests.
- `src/lib/reallocate.ts`, `recallReach.ts`, `device.ts`: v8 expiry moves between sites, recall reach, and clearing a shared device.
- `docs/cutover-checklist.md`, `docs/dpia-supplier-accounts.md`: what must happen, in order, before real data or a real supplier.
- `supabase/migrations/`: SQL schema, RLS and supplier functions. Not applied to any project. See `docs/v3-supplier-network.md` for a known issue in 0003.
- `docs/v3-supplier-network.md`: what v3 changed, the design decisions, and what still needs a go-ahead.
- `src/lib/backflush.ts`, `topup.ts`, `kits.ts`, `tray.ts`, `trayCheck.ts`, `kitLearning.ts`, `feeds.ts`: the v5 chairside flow (pure functions where possible). `src/ui/kit.tsx`: the v5 design components.
- `docs/v5-chairside-flow.md`: v5: the three kinds of stock, backflushing, the tray check's Bayes rule and its measured limits, AI rules A1-A11 and where each is enforced and tested, every screen, screenshots, taps, mismatches.
- `docs/v4-onboarding-ai.md`: v4 (start modes, installers, forecasting, photo checks): the AI rules and where they are enforced, eval results, costs needing a go-ahead, draft DPIA notes.
