# Chairside Stock v4: onboarding and learning stock

Branch `v4-onboarding-ai`, from `main` after v3 (PR 1). Demo mode only: no Supabase project was created or migrated, nothing was deployed to production, no paid model was called, and no real supplier or patient system was touched.

**Tests: 216 passing** (`npm test`, 24 files), up from 124 at the end of v3. `npm run build` passes (type check, production build, and a check that no provider key name reaches the client bundle). The 124 v3 tests still pass; one needed a one-line edit, explained under "Where this differs from the command".

## What changed and why

| Milestone | What a person sees | Why |
|---|---|---|
| M1 Start modes | A first-run choice for the manager: **Start as you go**, **We'll set it up ourselves**, **Our installers set it up**, plus how levels start (sensible defaults, set them now, let the app learn). Both can be changed in Settings. | Practices start from very different places. The app works from day one in every mode. |
| M2 As-you-go and levels at start | The first time an item is scanned at a site with no level, one question: "How many should you keep here?" with a stepper, **Save** or **Skip, let the app learn**. Asked once per item and site. Cupboard review cards for "set them now". | Levels without a stock-take. Every rule now records who set it (`installer`, `practice`, `suggested`, `default`). |
| M3 Forecasting | "New level suggested" cards on Home with a plain reason, **Accept**, **Change**, **Not now**. Forecast orders say why ("Runs out in about 5 days; delivery takes 2"). An unusual drop makes a neutral recount to-do. | The app learns real use from scans and count gaps. It suggests; a person decides (A1). |
| M4 Installers and install day | Grant screen for the owner or manager (installers, sites, scopes, start and end). An installer app with only the install jobs: rooms and labels, capture, review, levels if allowed. Soft locks so two people never capture the same place. | Assisted installs by Chairside Stock staff, without giving them the practice's money, orders or patients. |
| M5 Vision layer | Nothing new on screen: the contract every photo check goes through. Schema validation with one retry, candidates limited to what the place holds, confidence words, metering and a monthly cap, photo shrink and location-data strip. `/api/vision` is off (501) until a provider is chosen. | One safe door for any provider, tested with a deterministic stand-in. |
| M6 Capture, review, opening stock, report | Guided camera, one place per screen, lines with "sure / probably / check this", **Looks right**, **I've counted**, **Not this**, **Something else**, lot capture, **Confirm shelf**. Install report on screen and as PDF (values only for owner and manager). | Opening stock from photos in a day, with a person confirming every line. |
| M7 Identify by photo | In Scan, after 3 seconds without a barcode: "No barcode? Take a photo instead". Shows the top three with a reference picture and a confidence word, then search by name. Confirmed picks become the practice's reference library. Stock-take "AI count" now goes through the same layer. | Items with damaged or missing barcodes. |
| M8 Migration 0005 | Nothing on screen. The server schema, row-level security for installers, the install state machine as a trigger, a private photo bucket, and an undeployed 90-day retention job. | So the same rules hold when the cloud goes live. |

All new screens follow the banking-app rules: one job per screen, one primary button, 18px body, 64px primary buttons (76px in glove mode), plain words.

## The AI rules: where each is enforced and tested

| Rule | Enforced in | Tested in |
|---|---|---|
| **A1** AI suggests, a person confirms. Only exception: the practice's opt-in "change small amounts automatically", levels only, never emergency, implants, components, biomaterials or medicines. | `learning.ts` (`recomputeSuggestions`: auto only when `levelPolicy = auto_small`, not `PROTECTED`, within the % bound); `capture.ts` (`confirmShelf`: "check this" lines need a tap; nothing is stock until Confirm shelf); `0005`: `guard_level_suggestion` trigger refuses `auto_applied` for protected categories; `detections` check that a confirmed row has who, when, product and quantity. | `v4-forecast` "suggestions never lower emergency drugs or kit", "Accept writes the rule…"; `v4-capture` end-to-end; `db/install-access` "never changed automatically (A1)". |
| **A2** Order approval unchanged; AI orders are drafts with a plain reason. | `forecast.ts` (`forecastOrderLine` reason; `suggestLevels` reason now also names booked surgery and emergency floors); the v2/v3 approval route is untouched. | `v4-forecast` "orders when stock projected…", "forecast orders carry a reason", "names the booked surgery…"; all v3 approval tests unchanged. |
| **A3** A picture may identify, but lot and expiry come from a barcode or person-confirmed label text; expired, recalled and quarantine checks as before. | `capture.ts` (`confirmShelf`: tracked items need a lot with source scan, typed or label confirmed; "A picture alone is not enough."); `stock.ts` (`pickChecks` blocks `no_batch_photo`); `repo.ts` (`recordImplant` needs a real batch for that product). | `v4-capture` lot rule and expired quarantine; `v4-identify` "an implant identified by picture is blocked…", "an implant cannot be recorded without a real lot". |
| **A4** Floors: emergency keeps at least its current rule; implants and components cover booked cases in 14 days; a person-set level stays until a person accepts. | `forecast.ts` (`suggestLevels` floors); `learning.ts` (suggestions never write a rule on their own unless A1's opt-in applies; person-set rules stay the trigger). | `v4-forecast` "emergency drugs never drop…", "the implant floor follows booked cases…", "levels a person set stay the trigger…". |
| **A5** Photos count visible packs; units come from the catalogue pack size; hidden or opaque packs are estimates with lower confidence. | `visionSchema.ts` (`adjustForHidden` caps at 0.84, below "sure"; units = packs × `unitsPerPack` from the catalogue). | `v4-vision` "hidden or opaque packs are estimates…". |
| **A6** Shrink to about 1600px JPEG; strip location data; a photo flagged as showing a person or patient paperwork is never kept and asks for a retake; shelf photos deleted after 90 days; product crops only; provider keys server-side only. | `imagePrep.ts` (`fitWithin`, `stripJpegMetadata`); `capture.ts` (`analysePending` deletes flagged photos, `deleteAfter` +90 days); `references.ts` (refuses flagged photos); `api/vision.ts` (key from server env only); `scripts/check-client-secrets.mjs` in the build; `0005`: `capture_photos` checks (no storage path when personal data is suspected, delete within 90 days). | `v4-vision` shrink, EXIF, reference guard; `v4-capture` "a photo showing a person…"; `v4-client-secrets`; `db/install-access` "a photo that may show a person…". |
| **A7** No paid call until Rohit chooses a provider and sets a key; meter per practice; monthly cap in Settings; usage shown to the manager. | `api/vision.ts` returns 501 unless `VISION_PROVIDER` and `VISION_API_KEY` are set; `vision.ts` (`runVision` checks the cap before calling, records every call); Settings shows usage; `0005`: `vision_usage` readable by managers only, append-only. | `v4-vision` "stops calls at the cap…", "is off (501)…"; `db/install-access` "photo-check usage…". |

### Installer access (M4 and M8)

Installers are a third kind of user, like supplier users in v3: never practice members, so every older policy gives them nothing. They reach a practice only through an install grant that names them, the sites and the scopes (`locations`, `capture`, `opening_counts`, `levels`), with a start and an end (at most 14 days), and which the owner or manager can revoke at any time. On the device this is `grantActive` / `requireInstaller` in `repo.ts`; in the database it is `installer_can(practice, site, scope)`, used by every installer policy in `0005`.

What an installer can do: read the granted sites' places and the product catalogue (names and pack sizes, no prices); add rooms, cupboards, shelves and drawers inside a granted site; take and upload photos; record opening **counts** (no use, receipts, transfers or waste); add draft products and lots; set levels only with the `levels` scope; append their own audit entries. What they cannot see: prices, orders, invoices, payments, chairside requests, implant records, the audit log, staff details.

PGlite tests (`src/test/db/install-access.test.ts`, 14 tests) cover the four checks in the command (an expired grant blocks writes; an installer cannot select purchase orders or invoices; cannot insert a `use` movement; rule writes need the `levels` scope) plus revoked grants, other sites and practices, draft-only products, audit, the photo bucket, and the install state machine matching `INSTALL_FLOW`.

## How forecasting works, in plain English

1. **What counts as use.** Every scan out is use. A count that is lower than expected (after deliveries are taken into account) is use nobody scanned, spread over the days since the last count. Waste, returns, transfers and adjustments are not use; they are reported separately. A first count on a shelf is opening stock, not use.
2. **Steady or now-and-then.** If the item is used most days, the app takes a weighted average that leans on recent weeks (exponential smoothing). If it is used now and then (on average more than 1.32 days between uses), it uses Croston's method, which estimates "how much each time" and "how often" separately, with the standard correction for its known over-estimate.
3. **Cautious when new.** Each category has a cautious starting rate. The practice's own data is blended with it, weighted by days of data: 30 days of data counts half, 90 days counts three quarters. So early suggestions stay close to sensible defaults.
4. **Keep at least** = expected use while waiting for a delivery and until the next order check, plus safety stock for bad weeks, plus kit for surgery already booked in that window. Safety stock uses a 95% chance of not running out for consumables and 99% for clinical items.
5. **Top up to** = keep at least + expected use over the review period, capped so stock is used before it expires.
6. **Floors the app never goes below.** Emergency drugs and kit keep at least their current level. Implants and components cover cases booked in the next 14 days.
7. **When to suggest.** Only when the change is at least 1 unit and at least 15%, at most once a day, one open suggestion per item and site. Accept, Change and Not now are recorded; Undo puts the old level back.

**Worked example (nitrile gloves, size S, Northgate).** 90 days of data, about 2 boxes a week scanned (0.286 a day, day-to-day spread 0.45). Category start rate for consumables: 0.3 a day (spread 0.6).
- Weight of the practice's data: 90 ÷ (90 + 30) = 0.75.
- Blended rate: 0.75 × 0.286 + 0.25 × 0.3 = **0.289 a day**. Blended spread: √(0.75 × 0.45² + 0.25 × 0.6²) = **0.49**.
- Delivery takes 2 days and orders are checked every 7, so the window is 9 days.
- Safety stock at 95% (z = 1.645): 1.645 × 0.49 × √9 = **2.4 boxes**.
- Keep at least: 0.289 × 9 + 2.4 = 5.0, rounded up to **6**. Top up to: 6 + (0.289 × 7, rounded up to 3) = **9**.
- The card reads: "Nitrile exam gloves S: keep at least 6 (now 5). You use about 2 a week and delivery takes 2 days." (screenshot 05).

## Photo checks: evaluation results

The harness is `scripts/vision-eval/run.mjs`. It renders 120 synthetic photos (seed 7) of labelled boxes from a 48-item demo catalogue in three bands (easy, medium, hard), runs an adapter, and reports top-1 and top-3 identification, count error, how often a line is "check this", and **confident but wrong** (confidence 0.8 or more on a wrong answer, the number that matters most for safety). Full tables are in `docs/v4-eval/`.

| Adapter | Top-1 | Top-3 | Confident but wrong | What it is |
|---|---|---|---|---|
| Demo stand-in (`mock`) | 76.7% | 76.7% | 0.4% | Made-up answers; shows the harness and the app flow work. Says nothing about any real model. |
| Tiny fingerprint (`fingerprint`) | 35% | 70% | 46.7% | The 8×8 colour fingerprint used for the practice's own reference library. Fine for "the same box again"; not a recogniser. |
| On-device MobileNet (`mobilenet`) | 35% | 55% | 0% (it never claims to be sure) | The M7 spike: MobileNet v1 0.25 in TensorFlow.js, 2.0 MB, 153 ms to load, about 131 ms per photo here. |

**On-device spike gate: failed.** The gate needed top-1 of 90% or more and confident-but-wrong under 2%. MobileNet reached 35% top-1 (easy 72.7%, medium 17.6%, hard 9.5%). Size (2 MB, under 50 MB) and speed passed. So no inference library was added as a dependency; the spike ran from a scratch folder. The on-device recogniser stays behind a setting ("Recognise products on this phone", off), and today that setting only switches on the reference-library match.

No real model was evaluated: the cloud provider is off until Rohit chooses one (A7). The `anthropic` adapter in the harness refuses to run without a key and `--approved`. The provider fixtures in `src/test/fixtures/vision/` are hand-written in the documented response shape, not recorded from a real call. Real photos would go in `eval/real/` (git-ignored).

**Uncertain:** how well any model counts packs on real, cluttered dental shelves. The synthetic photos are much easier than real ones. This needs a real evaluation with consented photos before anyone relies on counts.

## Costs that need Rohit's go-ahead

Nothing below has been switched on.

1. **Choosing a photo-check provider and setting a key** (A7). The server module supports Anthropic's Messages API today (`VISION_PROVIDER=anthropic`, `VISION_API_KEY`, optional `VISION_MODEL`). Rough cost per shelf photo, estimated from list prices on 16 Dec 2026 and about 4,000 input tokens (photo at about 1600px plus the candidate list) and 800 output tokens. Estimates only; to be confirmed with a small paid trial:
   - Claude Opus 5.5 ($4 / $20 per million tokens): about **$0.03 a photo**, so about $10 for a 300-photo install.
   - Claude Haiku 5.5 ($0.10 / $0.50): about **$0.001 a photo**. Cheaper by roughly 40×; worth evaluating first, but its accuracy on shelf photos is unknown.
2. **A small paid evaluation** on 100 to 200 consented real shelf photos to measure top-1, count error and confident-but-wrong before enabling.
3. **Data location.** Whether photos would be processed in the UK or EU, and the provider's retention terms, are **not confirmed**. They need checking against the DPIA before any patient-area photo is sent.
4. **Supabase.** Applying 0005 needs a project; the free plan is at its 2-project limit (see earlier notes). Storage for photos is small (about 300 KB per photo, deleted after 90 days).
5. **pg_cron** for the 90-day retention job, when the cloud goes live.

## What is simulated

- All photo-check answers in the demo come from a deterministic stand-in, labelled on screen: "AI photo checks are off in this demo. These suggestions are made up for practice." Some of its counts are deliberately off (for example 3 masks where the photo shows 2) so the review flow can be tried.
- Demo photos in `public/demo/` are rendered boxes, not real shelves.
- Installers (Robin Vale, Casey Moor) and the demo practice are fictional.
- `/api/vision` and `/api/count` return 501 (off). Provider fixtures are hand-written.
- Photo upload is queued on the device; no bucket exists yet.
- Migration 0005 is tested in PGlite only, not applied anywhere.

## Draft DPIA notes (for review, not final)

> **Draft for Rohit and the practice's data protection lead to review.** These notes extend the v1 DPIA; they are not legal advice.

- **New data:** shelf, cupboard and drawer photos; product reference crops; who took each photo and when; installer identities and grants; photo-check usage counts.
- **Risk: photos catch people or patient paperwork.** Mitigations: guidance on the capture screen; the photo check flags people and paperwork, and a flagged photo is deleted from the device and never uploaded or kept as a reference (enforced in the database too); product references are product-only crops.
- **Risk: location in photo metadata.** EXIF and similar metadata are stripped before storage; tested.
- **Retention:** shelf photos deleted after 90 days (job written, not deployed). References are kept while the product is in use; managers can delete them.
- **Third-party installers:** access only through a time-limited, revocable, site- and task-scoped grant; no access to prices, orders, invoices, payments, requests, implant records or the audit log; every action audited as installer. Needs a data processing agreement with the installing party (the install checklist asks for it).
- **Photo-check provider (when chosen):** processor terms, data location, retention, and whether data is used for training must be confirmed before go-live. Keys stay in server functions.
- **Lawful basis:** legitimate interests (stock management) for staff images incidentally captured, to be confirmed.

## Where this differs from the command

- **One existing test edited:** `src/test/supplier-identity.test.ts` checked the Dexie schema version (5). v4 adds stores, so it is now 6. No assertion was weakened.
- **Grant scopes are a list.** The command names one scope per grant; a grant carries a list so one grant covers an install day. The database checks the list.
- **A separate `installerUsers` store** on the device (and `installer_users` table), so installers are never mixed with practice staff or supplier users.
- **`install.ts` landed in the M1 commit** rather than M4 (the start choice needed it).
- **`saveStocktake` gained optional arguments** (`opts.groupId`, installer path) so install counts go through the same write as stock-takes.
- **`recordImplant` now requires a real batch** for that product, and **`pickChecks` takes a `source`** (barcode or photo). Both tighten A3; no v3 test needed changing.
- **"Start as you go" creates a "Store room"** for a site with no rooms, so first scans have somewhere to land.
- **Provider call by `fetch`, not the Anthropic SDK**, because the dependency rule allowed no new runtime packages. Request shape follows the documented Messages API (structured output, refusal handling, server-side fallback).
- **Server-side cap.** The monthly cap is enforced on the device today. `api/vision.ts` notes that it must also check `vision_usage` before a paid call once the cloud is live; not built yet because there is no database to read.
- **Empty practice keeps its sites** when a new practice starts from scratch (sites are set up by us at sign-up).
- **Second-opinion review not done.** Rule 7 asks for a Gemini red-team of the AI rules and the installer access design. No Gemini language-model connector is available in this workspace (the connector named "Gemini" is a crypto exchange and was not used), so this review has not happened. Suggest running it before the pilot.
- **Known small issue, not fixed:** in "Start as you go", the very first use scanned from an empty store room can show a level of -1 until the first count. Logged for v5.

## Screenshots (390 × 844)

In `/mnt/project-files/chairside-stock/screens/v4/` (project files), made by `scripts/v4-click-through.cjs`:

1. `01-start-choice` – the manager's first-run choice
2. `02-install-capture` – guided capture with the demo note
3. `03-install-review` – review one shelf, with sure / probably / check this
4. `04-install-report` – install report
5. `05-level-suggestion` and `06-level-suggestion-accepted` – a learned level, then accepted
6. `07-identify-by-photo` and `08-identify-picked` – identify by photo, top three
7. `09-as-you-go-prompt` – the first-scan question

To re-run: `npx vite --port 5199 &` then `node scripts/v4-click-through.cjs /tmp/v4-shots`.
