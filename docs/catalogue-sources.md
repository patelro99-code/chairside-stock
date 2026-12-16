# Catalogue sources: where real product data could come from

v6 milestone 9. **Nothing on this page has been requested, downloaded, loaded or approved.** Every source below is a
`DataSource` row in the app (`src/lib/catalogueSources.ts`) with status **Waiting for Rohit**. The app will not approve it, the
database refuses to approve it (`data_sources` check and `guard_data_source()` in migration 0007), and an import from it stays in
staging (C2). Real supplier names appear as plain text only, with no logos.

Rule C1 stands for every row: **no scraping, and no automated reading of prices or images from any supplier or manufacturer
website.** A grep test (`src/test/v6-import.test.ts`) fails the build if fetch-and-parse code for those sites appears.

Where a fact below is not confirmed, it says **unconfirmed**. Nothing here is a guess dressed as a fact.

## The legitimate routes, in order of preference

1. **The practice's own invoices.** These are the practice's own records, so they are the cheapest and safest source. They give
   "last price paid" per supplier code. The app reads invoice lines from a CSV (`applyInvoiceLines`). PDF invoices are not read.
2. **The account manager's customer price file.** This is a CSV of the practice's own prices, sent by the supplier, with
   **written permission** to load it into practice stock software. Pictures need a **separate** written permission, with the
   attribution wording the supplier wants. Use the email draft below.
3. **Public device registers** (AccessGUDID, EUDAMED). These give identifiers, brand, model and REF only, never prices. They help
   matching, and they are US or EU records, not UK ones.
4. **Licensed feeds** (GS1 UK). These may cost money and need an agreement, so they are a question for Rohit.

## Suppliers

The same row applies to each: ask the account manager for a customer price file (CSV), written permission to load it, and
separate image permission. **Whether each one offers a file, and in what format, is unconfirmed** until they answer.

| Source row | Supplier | What to ask for | Notes |
|---|---|---|---|
| `ds-real-hs` | Henry Schein UK | Customer price file CSV, permission, image permission | Only Tier A candidate from Phase 0 (possible UK punchout: unconfirmed). |
| `ds-real-ke` | Kent Express | Same | |
| `ds-real-wr` | Wrights | Same | |
| `ds-real-dd` | DD (Dental Directory) | Same | |
| `ds-real-ds` | Dental Sky | Same | |
| `ds-real-op` | Optident | Same, via sales | A link with Henry Schein is **unconfirmed**. |
| `ds-real-tc` | Trycare | Same, via the area sales manager | No email ordering is published. |
| `ds-real-vs` | VSDent | Ask whether a customer price file exists at all | Only a webshop is published. |
| `ds-real-dk` | Denka | Same | |
| `ds-real-st` | Straumann (incl. Neodent) | The practice's price list with article numbers; image permission separately | Implants and components are always matched exactly (C8). |
| `ds-real-nb` | Nobel Biocare | Same as Straumann | |
| `ds-real-dsi` | Dentsply Sirona (incl. MIS) | Price list; ask whether MIS lines are in the same file (**unconfirmed**) | |
| `ds-real-os` | Osstem UK | A price list file | Takes orders by phone or email. |

## Public and licensed data

| Source row | Source | What it gives | What is uncertain |
|---|---|---|---|
| `ds-real-gudid` | **AccessGUDID** (US FDA data, served by the US National Library of Medicine). Download page: [accessgudid.nlm.nih.gov/download](https://accessgudid.nlm.nih.gov/download). Terms: [accessgudid.nlm.nih.gov/terms](https://accessgudid.nlm.nih.gov/terms) | Device identifiers (DI), brand, version/model, catalogue number (REF), pack levels | These are **US records**, so every field must be confirmed for UK packs (the app marks each row "US record, confirm for UK packs"). The importer **drops D-U-N-S labeler fields** and **GMDN terms**, because we understand both have their own commercial-use terms. This is our reading, to confirm. The **exact attribution wording** must be checked against the terms page before any use; the text in the app is a placeholder. The **column names** in the parser (`parseGudid`) follow the public delimited download as we understand it, and must be checked against a real file. |
| `ds-real-eudamed` | **EUDAMED** (European Commission). There is a published Public API user guide ([EUDAMED help](https://webgate.ec.europa.eu/eudamed-play-help/en/files/Public%20API%20-%20user%20guide.pdf)) | EU UDI-DI and device data | Whether a **bulk** public download exists, and on what terms, is **unconfirmed**. EU records may not match UK (MHRA) packs. The adapter (`eudamedRegistry`) refuses with "Not set up" until there is an agreement. |
| `ds-real-gs1uk` | **GS1 UK** (Verified by GS1, GTIN check API). Pages: [Verified by GS1](https://www.gs1uk.org/standards-services/data-services/verified-by-gs1), [GTIN check API](https://www.gs1uk.org/standards-services/data-services/gtin-check-api) | Checks that a GTIN is real and who it belongs to | Who can use it, and what it **costs**, is **unconfirmed**. It is likely to need membership or a partner agreement. The adapter (`gs1UkGtinCheck`) refuses until Rohit agrees. |

## What the app does with a source, step by step

1. A manager records the source: who owns it, how permission was given ("email from the account manager, 3 Jan"), what it
   allows, any attribution, and an end date.
2. Only an **owner** approves it. A real source cannot be approved until Rohit gives the go-ahead per source.
3. A file from that source goes through the import wizard: **parse > stage > match > review > apply**. Rows stay in staging
   (on the device only) until the last step, and the last step is refused unless the source is approved.
4. Confidential customer prices are marked confidential. Only managers, owners and finance can read them (restrictive RLS in
   0007), and they are never committed, seeded, screenshotted, put in fixtures or logs, or sent for a second opinion (C4).
5. Pictures are shown only with a licence that is active and covers the product (C5). When a licence ends, the pictures are
   hidden, never deleted.

## Draft email to an account manager (NOT SENT)

This is a draft for Rohit to adapt and send himself, if he wants to. Nothing has been sent. Fill in the square brackets.

> **Subject:** Customer price file for [practice name], account [account number]
>
> Hello [name],
>
> We are setting up stock software at [practice name] so that our nurses can see what we hold and reorder from you more
> easily. Could you help with three things?
>
> 1. **A customer price file** for our account, as a CSV (or a tab-separated text file), with one row per product and these
>    columns if you have them:
>    - your product code
>    - description
>    - manufacturer
>    - brand
>    - manufacturer's REF (catalogue number)
>    - GTIN / EAN barcode, and which pack level it belongs to (single, box or case)
>    - pack description and units per pack
>    - our price excluding VAT
>    - list price
>    - VAT rate
>    - category
>    - the date the prices apply from, and until
> 2. **Written permission** to load that file into our own practice stock software, used only by our practice to see prices,
>    compare pack sizes and draft orders to you. We will not share the prices with anyone else.
> 3. **Separately**, whether we may show your product images in that software, and if so, the attribution wording you would like
>    us to show next to them, and any end date. If you would rather not, that is fine: we will use our own photos.
>
> If a file like this is easier to send monthly, that would be ideal. We will always place orders with a person approving them.
>
> Many thanks,
> [name]
> [practice name]

## Questions for Rohit

- Which source to start with. We suggest the practice's own invoices, then one supplier's price file.
- Whether to send the email above, and to which account managers.
- Whether to pay for anything (GS1 UK), and whether EUDAMED is worth an agreement.
- **.xlsx support:** many suppliers send Excel files. The app reads CSV, tab and pipe text only. Adding an .xlsx parser means a
  new runtime dependency, so it needs his go-ahead. Until then, "Save as CSV" in Excel works.
