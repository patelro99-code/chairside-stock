# Chairside Stock v5: the chairside flow

Branch `v5-chairside-flow`. Demo data only. Nothing here is deployed to production, and no Supabase project was created or migrated.

**In one line:** nurses no longer log stock per patient. They tap **Done** when the patient leaves, and the treatment's kit comes off stock by itself. Then one question ("Anything extra or not used?") usually takes one more tap. Counts on the shelves stay the truth, and the app learns where the kits are wrong. A person still makes every decision.

Tests: **315 passing in 33 files** (main had 216 in 24). The build is clean. Every test that existed before passes unchanged, apart from two `verno` numbers (see "Tests that had to change").

## What changed and why

| Before (v4) | Now (v5) |
|---|---|
| Every item used was scanned or logged, patient by patient | Three kinds of stock, each tracked the cheapest honest way (below) |
| The home screen was a to-do list | Each role gets a feed: Today for nurses, My list for dentists, order tracking for managers, matched invoices for finance, the week for owners |
| Teal, mixed fonts | Ink and paper, one violet accent, mint for "done", amber for "waiting", red only when something is wrong. One self-hosted variable font (Manrope, OFL, 24.5 KB) |
| Up to 5 nav items, plus a hero Scan | At most 3 tabs plus **More** (a bottom sheet). Nurses get a floating **Scan** button |

### Three kinds of stock

1. **Top-up shelves** (gloves, bibs, cups, cotton rolls, wipes). These are never logged per patient. Each surgery has a top-up shelf with a fill-to level. Nurses top it up from the store (a `restock` transfer), and a **weekly shelf check** (about 30 seconds, "Looks right" or change a number) is the only count. The gap between what went onto the shelf and what is left is the usage. Top-up stock is left out of supplier positions and readiness, so a full shelf never hides a short store.
2. **Kit items** (compules, cartridges, capsules, paper points, files). These come off stock when the appointment is marked **Done**. The deduction follows the treatment's kit: the surgery first, then the store, first-expiry-first, never expired, recalled or quarantined stock. The end check asks "Anything extra or not used?". **No changes** is one tap, and plus or minus records only the difference.
3. **Traceable items** (implants, components, biomaterials, medicines). These are never deducted without a scan or a confirmed lot. The end check will not finish until each one is scanned or marked "Not used today".

Instruments are listed on the pick sheet as "check it is on the tray", and are never deducted.

## Backflushing, with counts as the ground truth

"Backflushing" means deducting what a finished job should have used, instead of logging each use. Factories have done this for decades. The known weakness is that the standard ("the kit") drifts away from reality and nobody notices. v5 treats it this way:

- **The kit is an estimate. The count is the truth.** A count on the ledger resets the level (`deriveLevels`). Backflushed movements only move the level between counts.
- **Never below zero.** If a kit takes more than the records say is there, the level lands at 0 with a recount to-do (an `adjust`), never at −1. This also fixes the v4 as-you-go −1 glitch.
- **Residuals are watched.** `countResiduals` compares each count with what the ledger expected. A gap in the same direction three counts running means a kit is wrong, and the manager is shown which kit.
- **Undo is real.** A manager can undo **Done** within 24 hours. The kit movements are reversed, audited and synced.
- **Idempotent.** Marking Done twice deducts once. The second call returns `already` on the device, and the database refuses it (`mark_appointment_done`).

**Kit learning (A11).** `kitLearning.ts` uses shrinkage. After n end checks it estimates usage per case as `(n × mean + 10 × kit) / (n + 10)`. It suggests a change only when n ≥ 8 and the difference is at least 0.5. Example from the demo history: 12 molar root canals used 3 paper point cells, against a kit of 2, so (12×3 + 10×2)/22 = 2.55. The suggestion reads: "Molar root canals use about 3 paper point cells, not 2 (12 cases). Update the kit?" The manager can **Accept**, **Change** or choose **Not now** (asked again after 30 days). A kit a person edited learns only from end checks after the edit.

## The tray photo: booking as prior, photo as evidence

The tray check is optional and **off by default** (Settings → Chairside → Check the tray with a photo). It never changes stock (A8). It only does three things:

- it confirms the booked treatment,
- it asks "which is right?" when it is sure the tray belongs to a different treatment,
- it reminds the nurse about traceable items it saw.

It is Bayes' rule with plain numbers. The diary says what was booked, and the booking is right about 9 times in 10, so the **prior** is 0.9 on the booked treatment. The rest is shared across the other treatments, with a small floor (0.0005) for treatments the photo did not list. The photo model gives a **likelihood** for each treatment it can see. Then:

`posterior(t) ∝ prior(t) × photo(t)`

- If the booked treatment ends at **≥ 0.6**, the screen shows "This looks like a crown fit tray, *sure*" with **Yes, mark it done**.
- A different treatment must reach **≥ 0.8** before the app asks "Booked: X, or the photo says: Y?". The person picks. If they pick the photo's answer, the appointment is corrected (audited `appointment_treatment_corrected`), and Done deducts that kit.
- Anything in between shows nothing. A weak signal is not worth an interruption.

Why the prior matters: a photo model that is 80% right on its own would wrongly overrule many correct bookings. With the 0.9 prior, it only speaks up when the evidence is strong. The cost is the other side of the same choice. When a wrong booking looks like the right treatment (anterior and posterior composites, simple and surgical extractions), the prior wins and the error is **not caught**. This is a deliberate trade-off, and the number to watch is below.

## Vision limits, measured honestly

No photo provider is connected. `/api/vision` returns 501 for every operation, and refuses `tray` outright until a provider is chosen and passes the gate. In the demo, a deterministic **mock** makes the suggestions, and the screen says so ("AI photo checks are off in this demo. These suggestions are made up for practice."). **No paid call was made.**

The evaluation harness `scripts/vision-eval/tray.mjs` runs the same decision code on synthetic trays (17 treatments, 102 trays). The last run gave:

| Measure | Synthetic result |
|---|---|
| Top-1 treatment from the photo alone | 77.5% |
| Confident but wrong (the photo's top answer at ≥ 0.8 and wrong) | 0% |
| App ended on the right treatment after combining photo and booking | 55.9% of all trays |
| Wrong bookings caught | 11.8% |
| Item presence: precision / recall | kit 100 / 81.5, traceable 100 / 84.4, instrument 100 / 83.3 |

**These numbers measure the harness, not any real model.** The mock was written by us. The gate is top-1 ≥ 95% and confident-but-wrong < 1%, measured on **consented real tray photos**. It fails on synthetic data, and there are no real photos yet (`eval/real-trays/` is gitignored for when there are). Two limits are worth stating plainly:

- **Look-alike treatments.** The confusion table shows most errors between look-alikes. Even a strong model will struggle to tell a posterior from an anterior composite tray, so the tray check will catch few wrong bookings. Its real value is the traceable-item reminder.
- **Counting is out of scope.** The schema refuses count keys. The photo says *what is present*, never *how many*. Counts come from people.

Whether any current model can pass this gate is **unknown**. We have not measured one, and we are not guessing.

## Automation bias and rubber-stamping

Automation bias is the habit of accepting what a system suggests because it suggested it. v5 designs against it:

- **The default is the safe answer.** "No changes" is the fast path because the kit was already deducted. A nurse who rubber-stamps does not create bad stock straight away. The error shows up at the next count.
- **Rubber-stamp detection.** If more than 95% of a site's end checks are "No changes" while counts drift by more than 20% of what the kits took (with at least 20 logs), the manager sees "Kits may be out of date at Northgate. Review the 2 items that drift most." It names the site and the items, never a nurse.
- **The tray check never pre-fills a decision.** "Which is right?" shows both answers as equal buttons. The booked one comes first and is not highlighted.
- **Nothing changes by itself.** Kit suggestions, level suggestions and tray suggestions all need a tap (A1, A8, A11).

## Confidence in words

People read "sure", "probably" and "check this" faster and more accurately than percentages. As in v4:

- **sure**: ≥ 0.85
- **probably**: ≥ 0.6
- **check this**: anything lower

The tray check shows "sure" or "probably" only on its agreement prompt, and never shows a number.

## The AI rules: where each is enforced and tested

A1 to A7 are unchanged from v4. The v4 enforcement table in `docs/v4-onboarding-ai.md` still holds, and all of its tests still pass unchanged.

| Rule | Enforced in | Tested in |
|---|---|---|
| **A1** AI suggests, a person confirms (v4) | `learning.ts`, `capture.ts`, `0005` triggers, as in v4. v5 adds `kitLearning.ts` (`acceptKitSuggestion` needs `edit_kits`) | v4 tests unchanged; `v5-kitlearning` "Not now is remembered; nothing changes the kit without a tap" |
| **A2** Order approval unchanged | v2/v3 approval route. The v5 approve basket calls the same `submitPO`/`approvePO`, only for orders ≤ £250 the person may sign (owner-only orders are left out) | v3 approval tests unchanged; `v5-redesign` "approve every order under £250 in one tap", "the approve basket takes only orders up to £250 that this person may sign" |
| **A3** to **A7** | as in v4 | as in v4, all unchanged |
| **A8** A photo never changes stock by itself | `trayCheck.ts` (`recordTrayCheck` writes only an `appointment_logs` row; a correction changes the appointment, never stock); `Shelves.tsx` photo only pre-fills numbers a person saves; server refuses `tray` | `v5-tray` "A8 and A10: the check writes no stock…", "a traceable item seen on the tray is stored as a reminder…, never a deduction" |
| **A9** Kits deduct kit items only; top-up never per appointment; instruments never; traceable never without a scan or confirmed lot | `backflush.ts` (`planDeduction` takes `mode: 'deduct'` lines only, filters `usageModeOf` to `kit`); `repo.finishEndCheck` refuses top-up extras and unfinished traceable lines; `scanForAppointment` uses `pickChecks`; `0006` `mark_appointment_done` deducts `usage_mode = 'kit'` only | `v5-backflush` "A9: top-up items, instruments and traceable items are never deducted", "top-up items cannot be logged per patient", "an implant placement cannot finish without its scans"; `db/chairside-flow` "a nurse can mark done…" |
| **A10** Tray photos are not kept; flagged if they may show a person, face, screen or paperwork; deleted when the check ends; only the outcome stored; never a product reference | `tray.ts` (`trayDecision` → retake with "Retake without the patient or screen in view"); `trayCheck.ts` holds the image in memory only; no tray table in Dexie or in `0006` | `v5-tray` "personal data suspected: retake, nothing kept", "A8 and A10…"; `v5-data` "there is no tray photo table anywhere (A10)"; `db/chairside-flow` "…there is no tray photo table" |
| **A11** Kits learn; a person decides (Accept / Change / Not now); an edited kit stays as left | `kitLearning.ts` (`perCaseFindings` ignores logs before `editedAt`); `KitLearningCard`; `0006` `guard_kit_template` records who and when | `v5-kitlearning` all 9 tests, especially "a kit a person edited stays as they left it" |

## Every screen: restyle, merge or cut

Every route from before v5 still works (tested: `v5-redesign` "routes from before v5 are all still there", "every tab and every More entry points at a route that exists").

| Screen | Route | Decision |
|---|---|---|
| Home (all roles) | `/` | **Restyled** into role feeds: nurse Today (next 3 appointments, top-up shelves rail, requests, to-dos); dentist My list (live trackers); manager rails (On its way) and one suggestion at a time; owner weekly summary; finance to-dos |
| Today | `/today` | **New**. On the nurse's home tab; the full list is behind "See all" |
| Top-up shelves, weekly check | `/shelves`, `/shelves/:id/check` | **New** (nurse tab) |
| Tomorrow and pick sheet | `/tomorrow` | **Restyled**; tonight's card after 4 pm on Home |
| Request item | `/request` | **Restyled**: discipline chips, picture tiles, basket with "Request 2 items" |
| My requests | `/my-requests` | **Restyled**: live tracker per request (Sent, Nurse on it, Brought) |
| Orders (tracking) | `/track` | **New**: one card per order with a tracker (Approved, Sent, Confirmed, On its way, Delivered) |
| Approve | `/approve` | **Restyled**, plus the approve basket |
| Invoices to pay | `/invoices` | **Restyled**, plus "Pay N matched invoices" |
| Running low, Spend | `/low`, `/spend` | **Merged** into More for managers (they were tabs); Spend stays a finance tab |
| Requests to fill, request flow | `/requests`, `/requests/:id` | Kept (nurse tab), new colours |
| Scan | `/scan` | Kept; reached by the floating button (nurse) or More |
| Move stock | `/move` | **Merged** into More for nurses (it was a tab) |
| Kits | `/settings/kits` | **New** (More) |
| Owner reports | `/owner` | **Restyled**, weekly summary at the top |
| Desk (laptop) | `/desk` | **Restyled** tabs; new "Orders on the way" tab |
| Command view | `/command` | **Restyled** panels (screenshot below) |
| Welcome (3 per role) | first open | **Restyled** with a bold hero, and v5 wording |
| Supplier portal | `/supplier/*` | Same shell and tokens, so it picks up the new look; its 4 tabs stay |
| Installer app, install hub, capture, review, report | `/install/*` | Kept; new colours only |
| Orders and prices, PO detail, goods in, finance ledger, stocktake, expiry, implants, emergency kit, locations, catalogue, levels, set levels, history, settings, test barcodes | as before | Kept, reached from More; new colours only |
| More | `/more` | Kept as a page; the nav's More now opens the same list as a bottom sheet |
| Nothing was **cut**. Two nav tabs moved into More (above). |||

Product pictures are rendered pack illustrations (`public/demo/packs/*.svg`, each labelled "illustration") or an original monogram tile coloured by discipline. No supplier logo is used anywhere.

## Screenshots (390 × 844, demo data, clock at 17:30)

Saved in the project files under `chairside-stock/screens/v5/` (`before/` is main, `after/` is this branch). Re-take them with `scripts/v5-click-through.cjs`.

| | Before (main) | After (this branch) |
|---|---|---|
| Nurse Today | `before/01-nurse-today.png` | `after/01-nurse-today.png` |
| End-check sheet, one extra item | did not exist | `after/02-end-check-one-extra.png` |
| Weekly shelf check | did not exist | `after/03-weekly-shelf-check.png` |
| Tonight's card | did not exist | `after/04-tonight-card.png` |
| Tray suggestion | did not exist | `after/05-tray-suggestion.png` |
| Dentist basket | `before/06-dentist-basket.png` (request page) | `after/06-dentist-basket.png` |
| Manager order tracking | `before/07-manager-order-tracking.png` (orders table) | `after/07-manager-order-tracking.png` |
| Manager approve basket | `before/08-manager-approve-basket.png` | `after/08-manager-approve-basket.png` |
| Desktop Command (1440 × 900) | `before/09-desktop-command.png` | `after/09-desktop-command.png` |

## Taps and seconds

Measured by `scripts/v5-click-through.cjs` on demo data. A scan counts as one action (a handheld scanner types the GS1 code and presses Enter).

| Task | Taps (measured) | App time (scripted) |
|---|---|---|
| No-change appointment: Done, No changes | **2** | 0.8 s |
| One extra item: Done, One more, Save changes | **3** | 1.6 s |
| Implant placement with 2 scans: Done, Scan + scan implant, Scan + scan abutment, membrane "Not used today", Save | **7** | 2.2 s |
| Weekly shelf check, one shelf: Weekly check, Looks right | **2** | 2.0 s |

**The seconds are the app's own time under a script.** They leave out reading, reaching for the phone and picking up a box. Real seconds for real nurses need the pilot. The app records seconds and taps for every end check in `appointment_logs`, and the Pilot panel shows the median by discipline. The render tests also pin the two fast paths (`v5-backflush` "median taps for a no-change appointment is 2", "one extra item: Done, one more, Save changes").

For comparison, v4 had no per-appointment flow. Logging a molar root canal meant scanning each item used, about six items at 2 to 3 taps each. That is our estimate, not a measurement.

## Database: migration 0006 (written, tested, not applied)

`supabase/migrations/0006_chairside_flow.sql`:

- **New columns:** `products.usage_mode` and `image`, `locations.top_up`, and `movements.source` and `appointment_id`.
- **New tables:** `appointments`, `kit_templates`, `appointment_logs`, `shelf_checks` and `kit_suggestions`.
- **The appointment state machine** mirrors `APPOINTMENT_FLOW`:
  - Status changes run through `guard_appointment`.
  - **Done** is reachable only through the security-definer function `mark_appointment_done(id, version)`. That function refuses a second call and a stale version, and deducts kit items only, first-expiry-first, room first, then store.
  - Undo is for managers only.
- **Access and safety:** row-level security on every new table; every function sets `search_path = public`.
- **Deliberately absent:** no new enum values (this avoids the 0003 same-transaction problem), and no tray table.

`src/test/db/chairside-flow.test.ts` covers it with 9 PGlite tests.

## Tests that had to change

There were two edits, both forced by the Dexie schema moving from version 6 to 7 for the new tables. `src/test/supplier-identity.test.ts` and `src/test/v4-start.test.tsx` assert the database version number, so `verno` 6 became 7 in each. Nothing else in an existing test changed.

## Where this differs from the command (mismatches)

1. **No `analyseShelf` function exists.** The shelf photo uses `runVision('shelf')`, which v4 already has.
2. **v4 tables were never in `SYNCED_TABLES`.** v5 adds its own new tables to the list. The v4 gap is left as found and flagged here.
3. **Migration 0003 still adds the enum value `finance` and uses it in the same file.** That fails inside one transaction. It is not edited, as instructed, and 0006 avoids the pattern.
4. **Kit products had to be new unit-dose items** (compules, capsules, cartridges). The existing seed products are packs. The rule was not to change existing seed ids, prices or pack sizes, so the kit items are new products in seed 8.
5. **Undoing Done needs a `done → booked` edge in `APPOINTMENT_FLOW`.** A strict "done is final" machine cannot express an undo. Only managers can use the edge, within 24 hours, and it is audited.
6. **The 12 past molar root canal logs carry no movements.** They exist to give kit learning a history. Backfilling movements would have changed past stock.
7. **Top-up shelf stock is left out of supplier positions.** Otherwise a full shelf would hide a short store and stop reorders.
8. **Restocked shelf stock holds no lot.** The shelf is par stock, and lots stay traceable in the store.
9. **The tray check is not wired to any server provider.** `/api/vision` refuses `tray` until a provider is chosen and passes the gate on real photos.
10. **The seed pointed at pack images that did not exist** (`/demo/packs/*.svg`). M8 adds them as rendered illustrations, and a test checks every seeded image exists.
11. **The PGlite harness's migration list was not changed.** The 0006 test applies 0006 itself, after the earlier migrations.
12. **Readiness sentence.** With more than two treatment types, "Tomorrow's 4 implant placements, 2 molar root canals, … are short …" buried the point. It now reads "Tomorrow's kits are short 1 healing abutment and 2 root canal sealer capsules (7 appointments)". The existing two-treatment wording and its tests are unchanged.
13. **A latent M1 bug.** The status tracker's step classes (`todo`, `done`) clashed with the v2 `.todo` row style, which made tracker steps look like buttons. They are renamed `step-*`.

## Second opinion (Gemini): not done

There is no Gemini language-model connector in this environment. The connector named "Gemini" is a crypto exchange and was not used. No second-opinion review of v5 was carried out, and there is no Gemini review log for v5.

## Still needs Rohit

- **A photo provider**, plus a paid evaluation on consented real tray and shelf photos, before tray checks can go beyond the demo. Nothing has been spent.
- **Whether to turn tray checks on at all.** They are off by default. On the numbers above, their main value is the traceable-item reminder.
- **Applying migrations 0003 (after splitting it), 0005 and 0006 to a Supabase project.** No project was created or migrated.
- **A pilot to measure real seconds per appointment.** The app records them.
