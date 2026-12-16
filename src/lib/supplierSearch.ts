// v7: live supplier search, as links. One tap opens the supplier's own website search for this product in the
// person's own browser, where they are signed in and see their own account prices.
//
// Why links and not a background search: on 16 Dec 2026 we checked each supplier's robots.txt and website terms.
// Most forbid automated reading (see docs/v7-live-supplier-search.md). Rohit lifted his own no-scraping rule, but
// the suppliers' terms are theirs, so the app does not fetch or read these pages itself. A link that a person
// opens is ordinary browsing.
//
// Where the site's own search address is a known platform pattern it is used directly; otherwise the link is a web
// search limited to that site, which always works. `direct` says which, so the screen can be honest about it.

import type { Category, Product, Supplier } from './types'

export interface SearchTarget { supplierId: string; name: string; url: (q: string) => string; direct: boolean; kind: 'distributor' | 'maker' }

const siteSearch = (domain: string) => (q: string) => `https://www.google.com/search?q=${encodeURIComponent(`site:${domain} ${q}`)}`
const e = encodeURIComponent

/** What we found when we checked each site (16 Dec 2026). Shown on the screen and in the write-up. */
export const SUPPLIER_TERMS: Record<string, string> = {
  'sup-hs': 'robots.txt blocks bots from search and product pages',
  'sup-ke': 'robots.txt blocks bots from search and product pages',
  'sup-wr': 'robots.txt blocks all bots except search engines',
  'sup-dd': 'terms forbid reproducing any part of the site without written consent',
  'sup-ds': 'robots.txt blocks its search pages',
  'sup-op': 'terms (Henry Schein) forbid data scraping and giving its pricing to AI systems',
  'sup-tc': 'terms forbid storing or reproducing its data without written consent; prices need a login',
  'sup-vs': 'terms forbid spidering, crawling and scraping (checked on the US store, where the UK address redirected)',
  'sup-dk': 'robots.txt allows it; no terms page found on the site, so no written permission',
  'sup-os': 'robots.txt allows it; terms not checked, so no written permission',
  'sup-st': 'shop behind a login',
  'sup-nb': 'shop behind a login',
  'sup-dsi': 'shop behind a login',
}

export const SEARCH_TARGETS: SearchTarget[] = [
  { supplierId: 'sup-hs', name: 'Henry Schein UK', url: siteSearch('henryschein.co.uk'), direct: false, kind: 'distributor' },
  { supplierId: 'sup-ke', name: 'Kent Express', url: siteSearch('kentexpress.co.uk'), direct: false, kind: 'distributor' },
  { supplierId: 'sup-wr', name: 'Wrights', url: siteSearch('wrightdental.co.uk'), direct: false, kind: 'distributor' },
  { supplierId: 'sup-dd', name: 'DD', url: siteSearch('ddgroup.com'), direct: false, kind: 'distributor' },
  // Magento's standard search address.
  { supplierId: 'sup-ds', name: 'Dental Sky', url: (q) => `https://www.dentalsky.com/catalogsearch/result/?q=${e(q)}`, direct: true, kind: 'distributor' },
  // WooCommerce's standard product search.
  { supplierId: 'sup-op', name: 'Optident', url: (q) => `https://optident.co.uk/?s=${e(q)}&post_type=product`, direct: true, kind: 'distributor' },
  { supplierId: 'sup-tc', name: 'Trycare', url: siteSearch('trycare.co.uk'), direct: false, kind: 'distributor' },
  // Shopify's standard search address.
  { supplierId: 'sup-vs', name: 'VSDent', url: (q) => `https://vsdent.com/search?q=${e(q)}`, direct: true, kind: 'distributor' },
  { supplierId: 'sup-dk', name: 'Denka', url: siteSearch('denkauk.com'), direct: false, kind: 'distributor' },
  { supplierId: 'sup-st', name: 'Straumann', url: siteSearch('straumann.com'), direct: false, kind: 'maker' },
  { supplierId: 'sup-nb', name: 'Nobel Biocare', url: siteSearch('nobelbiocare.com'), direct: false, kind: 'maker' },
  { supplierId: 'sup-dsi', name: 'Dentsply Sirona', url: siteSearch('dentsplysirona.com'), direct: false, kind: 'maker' },
  { supplierId: 'sup-os', name: 'Osstem UK', url: siteSearch('osstemuk.com'), direct: false, kind: 'maker' },
]

const MAKER_CATEGORIES: Category[] = ['implant', 'component']

/**
 * The words to search with. A real manufacturer REF finds the exact item on any site; demo REFs (DEMO-…) are made
 * up, so they are never sent anywhere. Otherwise brand + product line + variant, or the name.
 */
export function searchQuery(p: Pick<Product, 'name' | 'brand' | 'productLine' | 'variantLabel' | 'ref' | 'demo'>): string {
  if (p.ref && !p.demo && !/^DEMO/i.test(p.ref)) return p.ref
  const brandInName = !p.brand || p.name.toLowerCase().includes(p.brand.replace(/\(.*?\)/g, '').trim().toLowerCase())
  const parts = p.productLine ? [p.brand, p.productLine, p.variantLabel] : brandInName ? [p.name] : [p.brand, p.name]
  return parts.filter(Boolean).join(' ').replace(/\(demo\)|\(unbranded\)|·/gi, ' ').replace(/\s+/g, ' ').trim()
}

export interface LiveLink { supplierId: string; name: string; href: string; direct: boolean; note: string }

/**
 * Links for one product. Implants and components go to their own maker (or all makers if the brand is not one we
 * know), since the distributors rarely list them;
 * everything else to the distributors. Suppliers the practice has turned off are left out.
 */
export function liveSearchLinks(p: Pick<Product, 'name' | 'brand' | 'productLine' | 'variantLabel' | 'ref' | 'demo' | 'category'>, suppliers: Pick<Supplier, 'id'>[] = [], opts: { off?: string[] } = {}): LiveLink[] {
  const q = searchQuery(p)
  const known = new Set(suppliers.map((s) => s.id))
  const makerFirst = MAKER_CATEGORIES.includes(p.category)
  const makers = SEARCH_TARGETS.filter((t) => t.kind === 'maker')
  // An implant is sold by its own maker: a Straumann implant is not searched for on Nobel Biocare's site.
  const own = makers.filter((t) => p.brand && t.name.toLowerCase().startsWith(p.brand.toLowerCase().split(/\s+/)[0]))
  const targets = (makerFirst ? (own.length ? own : makers) : SEARCH_TARGETS.filter((t) => t.kind === 'distributor'))
    .filter((t) => !opts.off?.includes(t.supplierId))
    .filter((t) => !known.size || known.has(t.supplierId))
  return targets.map((t) => ({ supplierId: t.supplierId, name: t.name, href: t.url(q), direct: t.direct, note: t.direct ? 'Opens their search' : 'Opens a web search of their site' }))
}
