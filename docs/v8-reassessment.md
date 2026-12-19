# Chairside Stock v8: reassessment matrix

19 December 2026. Covers every screen, module, migration, test group and doc in the repository, judged against how a UK dental group actually runs. Demo data only throughout: no supplier site was read, no email or order sent, nothing paid for.

## Read this first

1. **The brief's baseline is out of date, so the audit used the real one.** The brief names commit `4181c51` and "63 tests". That commit is from 14 December. Since then five pull requests have added the supplier network (v3), onboarding and photo checks (v4), the chairside flow (v5), the branded catalogue (v6) and live supplier links (v7, PR 5, still open). The audit and the build start from `main` plus PR 5: **480 tests before this work, 521 after.** Nothing from the 63-test baseline was lost; it is inside the 480.
2. **I did not rebuild from an empty repository.** The existing code already has an offline-first PWA, seven migrations with database tests, and a working two-sided order loop. Rewriting it would throw away 480 passing tests to arrive at the same design. "Reconstruct" is done here as: keep what is sound, change what the brief asks for, and list what should be cut or deferred.
3. **Most of the supplier portal already existed (v3).** Accept, back-order, propose a swap (the practice must approve before the frozen order lines change), dispatch with lot pre-advice, invoices into three-way match, price lists and stock and lead-time updates were built and tested on 16 December. v8 adds what was missing: scoped staff roles, live tracking after dispatch, invitations, payment status, proposals as rows, and tighter database privileges.

## "fable 5.2"

- **What it is:** Claude Fable 5.2 is a current Anthropic model, model id `claude-fable-5-2`. It is the model this project's Claude sessions were switched to on 19 December (commits from that point are attributed to it). It is not a specification, a framework or a review standard, and nothing in the archive defines it as one. Source: Anthropic's model list as bundled with Claude Code (cached 3 November 2026); I did not call the live Models API, which needs a key.
- **What it changes in the app: nothing.** The only place the app can call a model is `api/vision.ts`, which is off. Its default model is `claude-opus-5-5`; `VISION_MODEL=claude-fable-5-2` would be accepted by the request the code builds (no thinking or sampling parameters are sent).
- **Before anyone points the photo checks at it, three facts matter:** it costs twice Opus 5.5 per token ($8/$40 against $4/$20 per million); it is not available under zero data retention (30-day retention is required), which belongs in the DPIA; and the photo-check gate in `docs/v4-eval/` has only ever been run against a stand-in, so any real model needs that evaluation on consented photos first.
- **Not verified:** that it accepts image input (very likely, not checked against the live capability list), and any claim about its accuracy on dental products.

## Other references I could not verify

| Reference in the brief | Status |
|---|---|
| "Gemini review logs" | Logs exist for Phase 1 and v2 (in the PRD and write-up). v3 to v8 have none: no Gemini connector was available in those sessions. A second-opinion review of v3 to v8 has not happened. |
| "Remotion investor video scripts" | The video and its source are in project files (`video/`). They are marketing material and were not changed. Any claim in the video should be checked against "What is still simulated" below before it is shown to an investor. |
| `[cite: n]` markers in the brief | These point at a document I was not given. I could not match them to sources, so nothing here relies on them. |
| "Tier A+" | Not a term used in the code or archive before today. Treated as: a supplier who works orders in our portal, as opposed to Tier A (verified basket link: none exist), Tier B (email, PDF, CSV) and Tier C (assisted checklist). |
| Sub-2-minute cupboard counts | A design target. The pilot panel measures seconds per cupboard, but only on demo stock-takes. No real timing exists yet. |
| Real-device barcode and DataMatrix testing | Not done by anyone yet. It needs physical iPhones, Android phones and real boxes. |

## Commercial and go-to-market

| Claim to sell on | What the product can show today | Verdict |
|---|---|---|
| Multi-site control | Two demo sites, per-site stock, orders, readiness and (new) expiry moves between sites. Staff are limited to their sites on the device. | Keep. Enforcing site limits in the database is deferred (see Engineering). |
| Sub-2-minute cupboard counts | Timed stock-takes and a median on the pilot panel. | Keep the feature, **do not claim the number** until the pilot produces it. |
| CQC and recall traceability | Lot and expiry on every traceable item, recalled lots refused at cupboard, goods-in and implant record, hash-chained audit log. **New:** recall reach (shelves to pull, cases the lot went into, units used with no case). | Keep and lead with it. |
| GS1 implant-to-case linking | Scan the DataMatrix, the lot lands on a pseudonymised case reference, export for the implant log. HIBCC codes are not read. | Keep. Add HIBCC after real-box testing shows how common it is. |
| Pilot first, API asks later | No supplier has a public ordering API. The portal is our own, and suppliers join by invitation. The CEO emails are drafted and unsent. | Keep. The portal is the pilot leverage: orders arrive in it whether or not a supplier integrates. |
| DSPT, Cyber Essentials, DPIA, ICO | DPIA drafts exist (v1, v4, and the supplier-account delta added today). **Nothing is registered or certified.** | Defer, with a checklist in `docs/cutover-checklist.md`. These are Rohit's organisation's actions, some with fees. |

## Product

| Area | Files | Verdict | Why |
|---|---|---|---|
| Evening-before kit readiness | `lib/readiness.ts`, `simple/Tomorrow.tsx` | **Keep** | Already checks tomorrow's list against stock, skips expired, quarantined and recalled lots and lots that expire before the appointment, and names the shortfall. It was not lost, so nothing to restore. |
| Done and end check (kits come off stock) | `lib/backflush.ts`, `kits.ts`, `kitLearning.ts`, `simple/Today.tsx`, `Kits.tsx` | Keep | Removes per-patient logging, which nurses will not do. |
| Top-up shelves, weekly check | `lib/topup.ts`, `simple/Shelves.tsx` | Keep | |
| Stock-take, move, goods-in | `pages/Stocktake.tsx`, `Move.tsx`, `GoodsIn.tsx`, `AsnGoodsIn.tsx`, `lib/asnReceive.ts` | Keep | |
| Expiry, batches, recalls | `pages/Expiry.tsx`, `lib/stock.ts` | **Refactor (done)** | Added "Use it before it expires" (`lib/reallocate.ts`) and recall reach (`lib/recallReach.ts`). |
| Expiry reallocation across rooms | | **Defer** | Built between sites. Inside one site, staff already use earliest-expiry-first from any room, so a room-to-room suggestion adds little until real usage data says otherwise. |
| Glove mode, thumb rail | `test/glove.test.tsx`, `ui/kit.tsx`, bottom nav | Keep; **defer refinement** | Targets and one-primary-button rules are tested. Refining them further without gloved hands on a real device would be guesswork. |
| AI shelf counting | `api/count.ts` | Keep as is | Returns 501. It stays off and human-confirmed. No provider, no key, no cost. |
| Photo checks (identify, shelf, tray) | `api/vision.ts`, `api/_providers/anthropic.ts`, `lib/vision*.ts`, `identify.ts`, `tray*.ts` | Keep, off | Suggestions only. The tray check fails its own gate on synthetic photos and is off by default. UK or EU processing and retention are unconfirmed. |
| Forecasting and level suggestions | `lib/forecast.ts`, `learning.ts`, `levels.ts`, `priors.ts` | Keep | |
| Requests (dentist to nurse) | `pages/Request.tsx`, `Requests.tsx`, `lib/requests.ts`, `picker.ts` | Keep | |
| Branded catalogue and import | `lib/catalogue*.ts`, `pages/Catalogue.tsx`, `ImportWizard.tsx`, `DataSources.tsx`, `Product.tsx` | Keep | Real data still waits for permission from each source. |
| Live supplier links (v7) | `lib/lookup.ts`, product page | Keep | Links that open in a new tab. Nothing is fetched or scraped, which matches this brief. |
| Emergency drugs, implants log, locations, test labels | `pages/Emergency.tsx`, `Implants.tsx`, `Locations.tsx`, `TestLabels.tsx` | Keep | |
| Owner, finance and pilot reports | `simple/Owner.tsx`, `pages/Finance.tsx`, `Command.tsx`, `lib/ownerReports.ts`, `financeReports.ts`, `pilot.ts` | Keep | "Cost by procedure" is an estimate and says so. |
| Install day | `src/install/*`, `lib/install*.ts` | Keep | |
| Old desktop pages duplicated by the simple screens | `pages/Orders.tsx`, `Settings.tsx` vs `simple/Track.tsx`, `SetupSettings.tsx` | **Cut later** | Two generations of UI live side by side. Pick the simple screens and retire the duplicates after the pilot shows nothing is missed. Not cut today: tests and deep links depend on them. |

## Supplier portal

| Requirement in the brief | Before v8 | v8 | Verdict |
|---|---|---|---|
| Supplier orgs, separate sign-in kind | Yes (`supplier_orgs`, `supplier_memberships`, own Dexie table, own route group) | Unchanged | Keep |
| Scoped staff: order desk, warehouse, billing | Two roles: rep (everything) and admin | **Five roles.** Order desk accepts and amends; warehouse dispatches and tracks and sees no prices; billing invoices and credits. Device and SQL matrices are compared by a test. | Refactored |
| Supplier isolation | Curated functions only; no table access; tested | Re-tested with all nine migrations; tracking and proposals covered | Keep |
| No sight of rival prices or clinic data | Tested | Tested again, plus warehouse sees no money at all | Keep |
| Incoming order queue | Yes | Each role sees its own step; a colleague's step shows as "Waiting for your warehouse" | Refactored |
| Accept, back-order, propose a swap; practice approves before lines change | Yes, with clinician, manager and owner sign-offs | **Added:** a decided proposal can never be edited or removed, by any route (trigger) | Keep, hardened |
| `po_line_proposals` | Proposals lived only in a JSON column on the order | **Table added**, kept in step by trigger, read-only to the practice, invisible to suppliers | Done. The JSON column stays the working copy; see the note below. |
| Dispatch with tracking, ETA, optional lot pre-advice | Yes | **Added:** a retried request makes one shipment | Keep, hardened |
| Shipment events | No | **Added:** in transit, out for delivery, delayed, failed attempt, delivered; forward-only; practice tracker and timeline show them | Done |
| Portal invoice into three-way match | Yes | Unchanged | Keep |
| Live payment status | Only "Paid" or "Matched" | **Added:** plain status with dates, to billing roles only | Done |
| Supplier SKU, stock and lead-time updates | Yes | Order desk and admins only | Keep |
| Supplier staff onboarding | None (demo switcher) | **Added in SQL:** one-time, hashed, email-bound invitations. No screen yet, and no email is sent. | Partly done; the rest waits for real sign-in |

Note on `po_line_proposals`: I did not move the source of truth out of the order's JSON column. The order's freeze rules, version check and sign-off logic all work on that column and are tested on both sides. The new table gives reporting, row-level reads and an immutability guard now. Moving the functions to write the table first is a contained follow-up once the app talks to Supabase.

## Engineering and security

| Item in the brief | State | Verdict |
|---|---|---|
| Move from demo IndexedDB to Supabase (London) | Migrations 0001 to 0009 exist and pass database tests in-process. **None is applied to any project**, and the app does not call the server functions yet. | **Blocked on Rohit:** the Supabase account is at its two-project limit. Needs a project decision and go-ahead (may cost money). |
| RLS and trigger enforcement | Tested for practice roles, suppliers, installers, catalogue confidentiality. v8 adds 14 tests including privilege escalation. | Keep |
| Function privileges | **Finding:** 0004 revoked functions "from public" only. On Supabase, new functions are also granted to the signed-out and signed-in API roles by default, so internal helpers that skip the checks would have been callable. | **Fixed in 0009** and tested. Functions from 0005 to 0007 were not re-audited for this: run Supabase's security advisor after applying. |
| Server-side order merging, goods-in serialisation | Order lines are frozen by trigger and version-checked. Goods-in is written from the device through RLS; there is no server function that locks and applies a delivery. | **Defer.** Needs its own migration and tests; do it with the Supabase wiring so it can be tested against two real devices. |
| Stuck-outbox recovery screen | `components/SyncCard.tsx`, `lib/sync.ts` (ledger rows are never discarded) | Keep. Already built. |
| Local data wipe on sign-out | Missing | **Done:** `lib/device.ts`, Settings > Shared device. Refuses while work is unsent, unless a manager confirms. |
| Site-scoped roles | Staff have sites and the device filters by them. Database policies are practice-wide. | **Defer.** A real gap for groups; needs every policy revisited, so it should be its own change with its own tests. |
| Site and role scoped prices | Confidential supplier prices are hidden by role in the database (0007); the device does not filter yet. New: supplier warehouse staff never receive prices. | Partly done; device filter deferred |
| Server-side email and payment adapters, idempotent | Device-side mocks with an idempotency key on payments. No server route. | **Defer, blocked:** needs provider choices and accounts (cost). Building a server route against no provider would be untestable. |
| Browser free of provider secrets | Build step scans the bundle; test in place | Keep |
| Real-device barcode testing | Not done | **Blocked:** needs hardware. Checklist in the cutover doc. |
| Three lint errors | `rules-of-hooks` on functions named `use*` that are not hooks (pre-existing) | Refactor later: rename the three functions. Harmless today. |

## Migrations

| File | Verdict | Note |
|---|---|---|
| `0001_init.sql`, `0002_review_fixes.sql` | Keep | |
| `0003_workflow.sql` | **Refactor before applying** | Adds the enum value `finance` and uses it in the same file. Postgres refuses that in one transaction, which is how the Supabase CLI runs a file. Split the `alter type` into its own file first. Not edited here, so the fix stays a visible decision. |
| `0004_supplier_network.sql` | Keep | Its function grants are corrected by 0009. |
| `0005_onboarding_ai.sql`, `0006_chairside_flow.sql`, `0007_branded_catalogue.sql` | Keep | |
| `0008_supplier_staff_roles.sql` | **New** | Enum values only, alone in the file, for the reason above. |
| `0009_supplier_portal.sql` | **New** | Roles, invitations, shipment events, proposals table, idempotent dispatch, role-aware order list, privilege fixes. |

## Tests

| Group | Count | Verdict |
|---|---|---|
| Existing suite on `main` plus PR 5 | 480 | Keep. Four assertions that pin the local database version and seed version were updated (9 and 10), as each earlier version did. |
| `test/db/supplier-portal.test.ts` | 14 | New. Real Postgres in-process, migrations 0001 to 0009, default Supabase grants simulated. |
| `test/v8-supplier-portal.test.ts`, `v8-screens.test.tsx` | 17 | New. Roles, tracking, retries, payment status, offline conflict, screens by role. |
| `test/v8-reallocate.test.ts`, `v8-recall.test.ts`, `v8-device.test.ts` | 10 | New. |
| **Total** | **521** | All pass. `npm run build` passes. |

## Docs

| Doc | Verdict |
|---|---|
| `README.md` | **Refactored:** real setup and deployment steps, what is and is not live. |
| `docs/v3-supplier-network.md` to `docs/v6-branded-catalogue.md`, `catalogue-sources.md`, `v7-live-supplier-search.md` | Keep as history. Where they say "supplier rep can do everything", v8 supersedes them. |
| `docs/v8-supplier-order-portal.md` | New: what was built and what is still simulated. |
| `docs/dpia-supplier-accounts.md` | New: DPIA delta for supplier accounts. Draft for review, not legal advice. |
| `docs/cutover-checklist.md` | New: order of work to go from demo to a real practice. |
| PRD, pilot and pricing doc, v1 DPIA (Claude artifacts) | Keep. The PRD's supplier section predates the portal and should be brought up to date before it is shared. |
| Supplier CEO emails (`outreach/`) | Keep, unsent. The "each supplier gets an account on our platform" promise in them is now backed by working software for accept, dispatch, tracking and invoicing, on demo data. |
