# v7: live supplier search (16 Dec 2026)

## The ask
Rohit (16 Dec, 17:28): the catalogue should be a live search of the dental suppliers' websites. At 17:47 he lifted his
own no-scraping rule ("Break the rules and do what you have to do").

## What we kept
Rohit's rule was his to lift. Two lines belong to the suppliers, so they stay:
1. Where a supplier's robots.txt or website terms forbid automated reading, the app does not read that site. It links to it.
2. The app never signs in to a supplier account for him. A background search could only ever see public prices.

## What we found (checked by hand, 16 Dec 2026)
| Supplier | robots.txt | Terms | Background search? |
|---|---|---|---|
| Henry Schein UK | blocks bots from /search and /productdetails | not needed | No |
| Kent Express | same as Henry Schein | not needed | No |
| Wrights | blocks all bots except Google, Bing, Yahoo | not needed | No |
| Dental Sky | blocks /catalogsearch/ | not needed | No |
| DD | allows | "No part of this site may be reproduced… without the prior written consent" | No |
| Optident | | Henry Schein terms: clause 15 bans data scraping and giving its pricing to AI systems | No |
| Trycare | allows | forbids reproducing or storing without written consent; prices need a login | No |
| VSDent | | forbids spidering, crawling and scraping (US store terms, where the UK address redirected) | No |
| Denka | allows | no terms page found on the site; home page leads with account sign-in | Not without written OK |
| Osstem UK | allows | not checked | Not without written OK |
| Straumann, Nobel Biocare, Dentsply Sirona | | shops behind a login | No (public prices don't exist) |

Result: no supplier gives a clear yes, so **no background search was built**. If Denka or Osstem UK say yes in writing,
it is a small server function (public pages only, rate-limited, cached) behind the same screen.

Also: this build container cannot reach supplier sites at all (network allowlist), so a background search could not
be tested here even if it were allowed.

## What was built
- `src/lib/supplierSearch.ts`: builds one link per supplier for a product. It never fetches anything (a test checks).
  - Search words: the real maker REF when there is one; never a demo REF (DEMO-…); otherwise brand + line + variant.
  - Dental Sky (Magento), Optident (WooCommerce) and VSDent (Shopify) use their platform's standard search address
    ("Opens their search"). These are platform patterns, not checked by opening them.
  - Everyone else gets a web search limited to their site ("Opens a web search of their site"), which always works.
  - Implants and components go to their own maker (Straumann implant → Straumann only); everything else to the distributors.
  - Only suppliers in the practice's list; a supplier can be left out.
- Product page: a "Check live prices" section under Prices. Each link opens in a new tab with no referrer. Signed in
  there, the person sees their own account price. One primary action on the screen is unchanged.
- Tests: `src/test/v7-supplier-search.test.tsx` (9). Whole suite 480 passed in 43 files; build clean. No existing test
  changed. No seed change (SEED_VERSION stays 9). The v6 C1 "no fetch of a supplier domain" test still passes.
- Screenshots: `/mnt/project-files/chairside-stock/screens/v7/`; script `scripts/v7-click-through.cjs` (dev server 5199).

## Not done / next
- The real fix for "live prices" is a price feed from each distributor. Draft request below; **not sent**.
- Links could also go on the order basket ("Check price" per line). Left out to keep one job per screen until Rohit sees this.
- No Gemini second opinion (no Gemini LLM connector; the "Gemini" connector is a crypto exchange).

## Draft: request for a price feed (not sent)
> Subject: Price file or feed for [practice name]
>
> Hello [account manager],
>
> We use a stock app at [practice name] that compares prices across our suppliers. Rather than retyping prices, we'd
> like to load yours directly. Could you send us, for our account:
> 1. our customer price list as a CSV or spreadsheet (your code, maker's REF, description, pack size, our price), refreshed monthly or when prices change; or
> 2. if you have one, access to a product/price feed or API for customers.
>
> We'd use it only inside our practice's account, not share it. Could you also confirm in writing that we may load it
> into the app, and whether product photos may be shown?
>
> Thanks,
> [name]
