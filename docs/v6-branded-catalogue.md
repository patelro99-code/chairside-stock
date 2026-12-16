# Chairside Stock v6: the branded catalogue

Branch `v6-branded-catalogue`, based on v5 (now merged to main). Demo data only. Nothing here is deployed to production,
no Supabase project was created or migrated, no supplier or public source was contacted, and no email was sent.

**In one line:** products are now specific. A dentist asks for *Venus Diamond A2* or *Vicryl 4-0 on a 3/8 19mm needle*,
sees each brand's price per compule or suture, and says whether another brand will do. Nurses, kits, baskets and the end
check follow that choice. Supplier price files come in through one import wizard that never trusts a row it cannot prove.

Tests: **471 passing in 42 files** (v5 had 315 in 33). The build is clean. Every test that existed before passes unchanged,
apart from version numbers (see "Tests that had to change").

Screenshots (390x844, demo data): `/mnt/project-files/chairside-stock/screens/v6/`. Script: `scripts/v6-click-through.cjs`.

## What was built

| Milestone | What | Main files |
|---|---|---|
| M1 | Four-layer model: generic item > product > pack > supplier offer. Dexie 8, seed 9 | `types.ts`, `db.ts`, `catalogue.ts`, `seedCatalogue.ts` |
| M2 | Importers: CSV/tab/pipe parser with GTIN checks, column guessing, saved mappings, invoice lines, portal price lists, AccessGUDID format; import state machine; data sources (C2) | `catalogueImport.ts`, `importWorker.ts`, `catalogueRepo.ts`, `machine.ts` |
| M3 | Matching (GTIN > REF > supplier code > fuzzy), in-file duplicates, conflicts, "Changes to check" queue, merge and undo | `catalogueMatch.ts`, `catalogueRepo.ts` |
| M4 | Price per clinical unit, price provenance and freshness, "Demo" on screens, checklist, CSV, email and PDF; cheaper-equivalent suggestions | `pricing.ts`, `adapters.ts`, `podoc.ts` |
| M5 | Kits, backflush, requests and readiness follow the dentist's usual product and substitution rule | `kits.ts`, `backflush.ts`, `requests.ts`, `readiness.ts` |
| M6 | Screens: variant picker, product page, catalogue, import wizard, data sources, changes to check, my usual products | `src/pages/*`, `src/ui/VariantPicker.tsx`, `src/lib/picker.ts` |
| M7 | Pictures: licensed > practice photo > generated illustration > monogram; licences; daily expiry check | `images.ts` |
| M8 | Supabase migration `0007_branded_catalogue.sql` + PGlite tests | `supabase/migrations/0007…`, `src/test/db/branded-catalogue.test.ts` |
| M9 | Sources write-up, email draft (not sent), 5,000-line dry run, every real source recorded and waiting for Rohit | `docs/catalogue-sources.md`, `syntheticFile.ts`, `v6-dry-run.test.ts`, `catalogueSources.ts` |

## Why it is built this way

- **Dentists think in brands; stock thinks in needs.** "Universal composite, A2, compule" is the need. Venus Diamond A2 and
  Gradia Direct A2 are two ways to meet it. Keeping the need (the generic item) separate from the brand (the product) lets
  readiness say "2 compules of universal composite, A2 (any brand)" while the dentist still gets Venus Diamond when there is
  some. Without the generic, every brand is a different item and equivalence would be guesswork.
- **Packs are not products.** A box of 20 compules and a case of 6 boxes have different barcodes (GTINs) but are the same
  product. Storing GTINs per pack level means a box scan adds 20, a case scan adds 120, and a price per compule can be
  compared across a box price and a case price. Mixing them up is the most common catalogue error, so the matcher refuses to
  attach a GTIN whose level it cannot prove.
- **A price is only as good as where it came from.** Every offer records its source (file, portal, invoice, typed in, demo) and
  date, and goes stale after 90 days (30 for portal prices). A stale price says so. A demo price says Demo everywhere it can
  travel: screens, the order checklist, the CSV, the email and the PDF.
- **Nothing merges by itself.** Wrong merges are expensive and quiet: stock, orders and recalls follow the wrong item. So
  matching only ever links on hard evidence (GTIN at the right level, or same maker and REF with no conflicting GTIN). Everything
  softer becomes a question for a person, one at a time. A merge is audited, moves stock by appending transfers, and can be undone.
- **The dentist decides how strict to be.** Composites default to "any equivalent", sutures to "listed", and implants,
  components, biomaterials and medicines are always "exact". A cheaper brand is shown as a suggestion with the saving, never
  swapped in silently.
- **Real data waits for permission.** Every real source is recorded but not usable until Rohit agrees, source by source. The
  database enforces the same rule as the app.

## The four layers, with two worked examples

**Composite.**

1. Generic item: `Universal composite, A2, compule` (shade A2, compule, universal viscosity). Default: any equivalent.
2. Products under it: Venus Diamond A2 (Kulzer), Gradia Direct A2 (GC), Venus Pearl A2 (Kulzer), and the old unbranded
   "Composite compule A2" (its id, GTIN and offers are unchanged; it is now the unbranded variant).
3. Packs: each compule (GTIN at the each level), box of 20 (pack level), and for some a case (case level).
4. Offers: Northfield Dental Supply (demo) box of 20 at a demo price, shown as **£2.60 per compule** for Venus Diamond and
   **£2.13 per compule** for Gradia Direct, each tagged **Demo** with its date.

Dr Shah's usual is Venus Diamond A2, any equivalent allowed. Venus Diamond is out at Northgate on purpose, so a composite kit
there takes Gradia Direct A2 and the end check says "Kit used … instead of Venus Diamond A2" (screenshot 05). The basket keeps
Venus Diamond and adds, as a separate suggestion, "Gradia Direct A2 is 18% cheaper per compule at Northfield (demo). Dr Shah
allows any equivalent."

**Sutures.**

1. Generic item: `Absorbable braided suture 4-0, 3/8 reverse cutting · 19mm`. Default: listed. Size (USP), absorbability and
   the needle are clinical: a 4-0 on a 1/2 circle 13mm needle is a different generic.
2. Products: Vicryl 4-0 3/8 RC 19mm (Ethicon), Northfield polyglactin 910 4-0 3/8 RC 19mm (demo own brand, with a licensed
   demo image). Prolene (non-absorbable, monofilament) is never an equivalent.
3. Packs: each suture, box of 12 (or 36 where a case exists).
4. Offers: **£3.67 per suture** for Vicryl, **£2.75 per suture** for Northfield (both Demo).

Dr Shah lists the Northfield suture as acceptable; Dr Okafor wants Vicryl exactly. The picker (screenshot 02) shows size and
needle as two chip rows (needle shape and length move together, so they are one row). Legacy sutures with no needle recorded
are never offered as equivalents: an unknown needle is not assumed.

## C1 to C8: where each is enforced and tested

| Rule | Enforced in | Tested in |
|---|---|---|
| C1 No scraping or automated reading of supplier/manufacturer sites | No fetch code exists; adapters for GS1 UK and EUDAMED throw "Not set up" | `v6-import`: "no fetch, XHR or import of a supplier or manufacturer domain anywhere in the source"; "GS1 UK and EUDAMED adapters refuse" |
| C2 A data source is recorded and approved before rows leave staging; real sources wait for Rohit | `catalogueRepo.applyImport` and `approveDataSource` (owner only, real sources refused); staged rows live in `catalogueEntries` (device only, never synced); DB: `data_sources` check + `guard_data_source()`, `guard_catalogue_import()` | `v6-import`: "an unapproved source can be parsed and previewed but never applied…"; `v6-model`: "real sources are recorded and waiting for Rohit"; `v6-screens`: data sources, "a source waiting for approval keeps its rows in staging"; `db/branded-catalogue`: three C2 tests |
| C3 Price provenance, "Demo" everywhere, stale flag | `pricing.priceProvenance`, `UnitPrice`/`DemoTag`, `adapters.ts`, `podoc.ts` | `v6-pricing`: provenance and freshness, "Demo in exports and order drafts"; `v6-screens`: Demo on every price |
| C4 Confidential prices never committed, seeded, screenshotted, in fixtures, logs or a second opinion | Every seeded price is demo; fixtures are hand-written and invented; the dry-run file is synthetic; DB: restrictive RLS so only managers, owners and finance read `confidential` offers | `v6-model`/`v6-pricing`: every seeded price is demo; `db/branded-catalogue`: nurse and dentist cannot read a confidential price |
| C5 Pictures need a right to be shown | `images.pictureFor`, `licenceUsable`, `addLicensedImage`, `expireImageLicences`; DB: `guard_image_asset()`, `expire_image_licences()` | `v6-images` (licence states, hiding without deleting); `db/branded-catalogue`: licensed picture needs an active licence |
| C6 Illustrations never imitate packaging | `images.illustrationSvg`: neutral box, discipline colour band, the word "Illustration", no logos, no external references | `v6-images`: "generated illustrations (C6)" |
| C7 No automatic merge on weak evidence | `catalogueMatch.matchEntry` (only GTIN or maker+REF link), suggestions queue, `mergeProducts` audited with undo; DB: `merge_products()` manager/owner only, ledger appended | `v6-match`: matching order, fuzzy never links, merge and undo; `v6-dry-run`: product count unchanged; `db/branded-catalogue`: merge test |
| C8 Substitution follows the dentist; implants, components, biomaterials, medicines always exact; cheaper is a suggestion | `catalogue.effectiveSubstitution`, `allowedProducts`, `kits.lineProducts`, `requests.allowedFor`, `pricing.suggestCheaperEquivalents`; DB: `generic_items` check | `v6-model`, `v6-kits`, `v6-pricing` ("planBasket never swaps"), `v6-screens` ("never offers Any equivalent for a medicine"), `db/branded-catalogue` |

A1 to A11 are unchanged.

## Matching order and thresholds

For each staged row, in this order (`catalogueMatch.matchEntry`):

1. **GTIN.** A GTIN on one product: if the file's level agrees (or the GTIN is the each), it is an exact match; if it is the box
   or case of a known product, it is `pack_of` with the unit count. A GTIN on two products, a stated level that disagrees, or
   a pack whose units disagree, is a **conflict**.
2. **Maker + REF.** The REF is compared without spaces, dots, dashes, slashes or underscores. It only counts with the same
   maker, and only if no different GTIN is already known at the same level. A GTIN with more than one unit and no stated level
   is a **suggestion**, never a link (it could be the box or the case). A REF with no maker is not enough.
3. **This supplier's code** seen before (`sku_history`).
4. **Fuzzy.** Same maker +0.3, mentions the product line +0.35, each agreeing parsed attribute +0.1 (up to 0.35), each
   disagreeing one −0.25. At **0.5 or more** it is a suggestion with a score and reasons; below that, new.

After a link, the price per unit is compared with the product's other offers. More than **3 times** away either way is a
conflict ("Is the pack size right?"). The file itself is checked for repeated rows, one GTIN on two codes, and one REF with two
GTINs at the same level.

**Example.** A row `WaveOne Gold Primary 25mm box`, GTIN 05099007000217 (a demo GTIN), level "box", **1 per pack**. The GTIN is
known as the pack of 6 of WaveOne Gold Primary 25mm, so step 1 finds it, but the units disagree: conflict, "GTIN … is a pack of 6
of WaveOne Gold Primary 25mm, but the file says 1". It waits in Changes to check (screenshot 07) with "The catalogue is right: skip
this row" as the action.

## The 5,000-line dry run

`src/lib/syntheticFile.ts` builds a file shaped like a distributor's customer price file (13 columns, CRLF, quoted cells), all
invented: fictional makers marked "(demo)", demo GTINs, DEMO- REFs, made-up prices. It plants known rows and faults.
`src/test/v6-dry-run.test.ts` runs it through the same path as the wizard (record, parse, stage, match) on the seeded demo data.
File and report: `/mnt/project-files/chairside-stock/screens/v6/synthetic-distributor-5000.csv` and `dry-run-report.json`.

| Planted | Count | Result |
|---|---|---|
| Known each-level GTINs | 22 | 22 exact by GTIN |
| Known box GTINs, level stated | 22 | 22 exact by GTIN |
| Case GTINs, no level stated | 12 | 12 `pack_of` (case of 36) |
| Maker + REF only | 22 | 22 exact by REF |
| This supplier's existing codes | 11 | 11 by supplier code |
| Fuzzy rows (a product line in words, no GTIN) | 60 | 51 suggestions, 9 new (too little evidence) |
| Wrong check digit | 48 | 48 rows with problems, none fixed |
| Wrong units per pack | 22 | 22 pack-size conflicts |
| Price as if a single | 8 | 8 price conflicts |
| Same GTIN under two codes / a repeated row | 53 / 48 | 101 duplicate conflicts |
| New items from fictional makers | 4,672 | 4,681 new (includes the 9 fuzzy) |

Report: **66 matched for sure** (56 by GTIN incl. pack-of, 22 by REF), 12 pack-of, 11 by supplier code, 51 possible matches,
131 conflicts, 4,681 new, 48 rows with problems. **No product was created or merged.**

Time: 0.6 s in the test runner (parse 0.08 s, stage 0.16 s, match 0.38 s). In the browser (Chromium, the wizard):
read 0.24 s, match 1.45 s. A phone will be slower; this was a desktop container.

**The dry run found two bugs, both fixed:** staged rows were checked for in-file duplicates in key order (row 100 before row
11) rather than file order, which blamed the wrong row; and a repeated row (same code and GTIN) was not flagged at all.

## Substitution defaults

| Kind | Default | Can a dentist loosen it? |
|---|---|---|
| Universal composites | Any equivalent (same shade, delivery, viscosity) | Yes, or tighten to exact |
| Sutures | Listed (the dentist names the acceptable ones) | Yes, within the same size, absorbability and needle |
| Endo files | Listed (same size, taper and length) | Yes |
| Implants, components, biomaterials, medicines, emergency drugs | **Always exact** | No: the app stores exact whatever was asked, and the database refuses another default |

## Price per unit and provenance

`pricePerUnit = price ÷ units per pack`, so a box of 20 at £52.00 is £2.60 per compule, and a case price compares fairly
with a box price. Text: "£2.60 per compule" plus a **Demo** tag; under it "Demo price · 13 Dec", or "Price from 4 Sept, may have
changed" when stale (files, invoices, typed-in prices: 90 days; portal: 30 days; a source can set its own). Rows from before v6
count as typed in, not as a supplier quote.

## Pictures

Order: **licensed image** (active licence that covers the product, with its credit line) > **photo taken at the practice**
(square crop, 512 and 128 px, metadata stripped, refused if a person is in view) > **generated illustration** (neutral box, the
product line and variant in the app's own type, the word "Illustration") > **monogram**.

Licence states: offered (a supplier offered it through the portal), active, withdrawn, expired, waiting for Rohit. An offered
licence becomes active only when an owner approves the matching data source. The daily check expires ended licences and
**hides** their pictures; nothing is deleted. The only licensed image in the demo is a drawing for the fictional Northfield own
brand. No real supplier or maker image is used anywhere.

## What is demo

- Every price, every GTIN (demo prefix `509900`), every REF (`DEMO-…`), every pack size, both fictional suppliers and their
  licence, and the dry-run file.
- Real brand and maker names (Kulzer, GC, Ethicon, Dentsply Sirona, Septodont, Straumann, Nobel Biocare, Osstem) appear as plain
  text, so the demo reads like a real practice. No logos, no real codes, no real prices.

## Mismatches with the command

1. **Only owners approve data sources**, which is stricter than C2 needs.
2. **Staged rows (`catalogueEntries`) have no database table.** They stay on the device until applied; the decisions about them
   (imports, suggestions, aliases, mappings) do sync. Two extra stores were added: `productAliases` (for merges) and
   `mappingTemplates` (saved column mappings).
3. **Confidential prices are hidden by role in the database only.** On the device, prices are not filtered by role (the demo has
   no confidential prices). This is needed before real customer price files are loaded.
4. **"Demo" is on every new screen, the PO detail, the Orders grid, exports and the email,** but not on every total in the older
   finance screens.
5. **The old direct CSV import on the Catalogue page was removed**, because it bypassed C2. Imports now go only through the wizard.
6. **The wizard uses the general parser even for an AccessGUDID source** (the GUDID parser is tested on its own). That source is
   waiting for Rohit anyway.
7. **Kit lines that name a generic** accept every product filed under it, plus older unfiled products whose name matches.
8. **No picker opens for always-exact categories** (medicines, implants): there is nothing to choose.
9. **An applied import's offers point at the import as their price source**, not at the file name.
10. **One unexplained test flake** appeared once in four full runs (1 failure, then 3 clean runs; the failing test was not
    captured). Worth watching.
11. **Second-opinion log not done** (see below).

## Uncertain facts (not guessed; to confirm)

- Brand unit-dose names and pack sizes in the seed are invented for the demo.
- What "OL" means on Venus Diamond (we used "opaque").
- WaveOne Gold Primary as 25/.07 is from memory; to confirm.
- Scandonest cartridge volume (not stored).
- AccessGUDID: column names in the parser, the exact NLM attribution wording, and whether D-U-N-S and GMDN fields must be dropped
  (our reading of their terms).
- EUDAMED: whether a bulk public download exists, and its terms.
- GS1 UK: who can use the GTIN check and what it costs.
- Whether Optident is linked to Henry Schein.
- Whether each supplier will provide a customer price file, and in what format.
- The discipline colours for illustrations were chosen, not taken from design tokens.

## What needs Rohit's go-ahead

1. **Each real source**, one by one (13 suppliers, AccessGUDID, EUDAMED, GS1 UK). Suggested start: the practice's own invoices,
   then one supplier's price file.
2. **Whether to send the account manager email** in `docs/catalogue-sources.md`, and to whom. It has not been sent.
3. **Image licences**: any real supplier or maker image needs a written licence first.
4. **Paid data**: GS1 UK, and any EUDAMED agreement.
5. **.xlsx support**: needs a new runtime dependency (an Excel parser). Until then, "Save as CSV" works.
6. **Supabase**: migrations 0003 (split), 0005, 0006 and now 0007 are written and tested in PGlite, not applied anywhere.
7. **Device-side role filtering of confidential prices** before real price files are loaded (mismatch 3).

## Database (migration 0007)

Adds attribute schemas, manufacturers, generic items, product columns (generic, maker, REF and normalised REF, attributes,
merged into), GTINs per pack level, offer provenance and confidentiality, request substitution fields, data sources, imports,
match suggestions, image licences and assets (private `product-images` bucket), dentists' usual products, aliases, mapping
templates, and `merge_products()`. Every function sets `search_path`. No enum value is added (0003's problem): new value sets are
text with checks. The import state machine is mirrored from `IMPORT_FLOW` and a test compares them. 12 PGlite tests.

## Tests that had to change

- `supplier-identity.test.ts` and `v4-start.test.tsx`: Dexie `verno` 7 → 8.
- `v5-data.test.ts`: `SEED_VERSION` 8 → 9 and `verno` 7 → 8.

## Second opinion

The second-opinion review with Gemini was **not done**. There is no Gemini language-model connector in this session (the
connector named "Gemini" is a crypto exchange and was not used). No log exists for v6.
