// Mock practice for the demo and the pilot preview. All names, prices and barcodes are invented.

import { db, nowIso } from './db'
import { gtinCheckDigit } from './gs1'
import { PRACTICE_ID } from './repo'
import { deliveryFor, vatOf } from './pricing'
import { V5_PRODUCTS, seedChairside } from './seedChairside'
import { buildCatalogueSeed, ATTRIBUTE_SCHEMAS } from './seedCatalogue'
import type {
  UsageMode, AppNotification, PracticeSupplierAccount, SupplierOrg, SupplierUser, InstallerUser, PracticeSetup,
  Appointment, Batch, Category, ChairsideRequest, EmailDispatch, Invoice, Location, Movement, OrderLine, Product, PurchaseOrder,
  StockLevelRule, Supplier, SupplierItem, User,
} from './types'

// Delivery charges, minimums and lead times are illustrative demo values, not the suppliers' real terms.
// Order emails use example.com so nothing could ever reach a real supplier from the demo.
const DEMO_TERMS: Record<string, Partial<Supplier>> = {
  'sup-hs': { deliveryPence: 595, freeDeliveryOverPence: 7500, leadTimeDays: 1, onContract: true },
  'sup-ke': { deliveryPence: 495, freeDeliveryOverPence: 5000, leadTimeDays: 1, onContract: true },
  'sup-wr': { deliveryPence: 650, freeDeliveryOverPence: 10000, leadTimeDays: 2, onContract: true },
  'sup-dd': { deliveryPence: 0, leadTimeDays: 2, minOrderPence: 2500, onContract: true },
  'sup-ds': { deliveryPence: 495, freeDeliveryOverPence: 4900, leadTimeDays: 2, onContract: true },
  'sup-dk': { deliveryPence: 750, freeDeliveryOverPence: 15000, leadTimeDays: 3, onContract: false },
  'sup-st': { deliveryPence: 0, leadTimeDays: 2, onContract: true },
  'sup-nb': { deliveryPence: 0, leadTimeDays: 3, onContract: true },
  'sup-dsi': { deliveryPence: 0, leadTimeDays: 3, onContract: false },
  'sup-os': { deliveryPence: 0, leadTimeDays: 2, onContract: true },
  'sup-op': { deliveryPence: 450, freeDeliveryOverPence: 6000, leadTimeDays: 2, onContract: true },
  'sup-tc': { deliveryPence: 595, freeDeliveryOverPence: 7500, leadTimeDays: 3, onContract: false },
  'sup-vs': { deliveryPence: 399, freeDeliveryOverPence: 4000, leadTimeDays: 4, onContract: false },
}

// v3: two clearly fictional portal suppliers. Real suppliers above stay directory entries with no portal users.
DEMO_TERMS['sup-nf'] = { deliveryPence: 395, freeDeliveryOverPence: 5000, leadTimeDays: 2, onContract: true }
DEMO_TERMS['sup-ax'] = { deliveryPence: 0, leadTimeDays: 2, onContract: true }

const BASE_SUPPLIERS: Supplier[] = [
  { id: 'sup-hs', name: 'Henry Schein UK', tier: 'B', website: 'https://www.henryschein.co.uk', notes: 'Tier A candidate: ask about UK punchout.' },
  { id: 'sup-ke', name: 'Kent Express', tier: 'B', website: 'https://www.kentexpress.co.uk' },
  { id: 'sup-wr', name: 'Wrights', tier: 'B', website: 'https://www.wrightdental.co.uk' },
  { id: 'sup-dd', name: 'DD (Dental Directory)', tier: 'B', website: 'https://www.ddgroup.com' },
  { id: 'sup-ds', name: 'Dental Sky', tier: 'B', website: 'https://www.dentalsky.com' },
  { id: 'sup-dk', name: 'Denka', tier: 'C', website: 'https://denkauk.com' },
  { id: 'sup-st', name: 'Straumann (incl. Neodent)', tier: 'C', website: 'https://shop.straumann.com/en_gb' },
  { id: 'sup-nb', name: 'Nobel Biocare', tier: 'C', website: 'https://www.nobelbiocare.com/en-uk/shop-now' },
  { id: 'sup-dsi', name: 'Dentsply Sirona (incl. MIS)', tier: 'C', website: 'https://www.dentsplysirona.com/en-gb/shop' },
  { id: 'sup-os', name: 'Osstem UK', tier: 'B', website: 'https://www.osstemuk.com', notes: 'Takes orders by phone or email.' },
  { id: 'sup-op', name: 'Optident', tier: 'B', website: 'https://optident.co.uk', notes: 'Online shop, phone or email (sales@optident.co.uk is published on its site). Appears linked to Henry Schein ("Henry Schein essentials"): unconfirmed.' },
  { id: 'sup-tc', name: 'Trycare', tier: 'C', website: 'https://www.trycare.co.uk', notes: 'Orders online (account needed), by phone or via the area sales manager. No email ordering published.' },
  { id: 'sup-vs', name: 'VSDent', tier: 'C', website: 'https://vsdent.com', notes: 'Online store run by Value And Service Dental Supplies Ltd, High Wycombe. Ordering route beyond the webshop not published.' },
  { id: 'sup-nf', name: 'Northfield Dental Supply (demo)', tier: 'B', website: 'https://northfield.example.com', notes: 'Fictional demo supplier with portal access.' },
  { id: 'sup-ax', name: 'Apex Implant Co. (demo)', tier: 'B', website: 'https://apex-implants.example.com', notes: 'Fictional demo implant supplier with portal access.' },
]

export const SUPPLIERS: Supplier[] = BASE_SUPPLIERS.map((s) => ({
  ...s, ...DEMO_TERMS[s.id], supplierOrgId: `org-${s.id.slice(4)}`,
  // Tier B take email orders. Demo addresses only: replace with the practice's real ordering address per supplier.
  orderEmail: s.tier === 'B' ? `orders-${s.id.slice(4)}@example.com` : undefined,
}))

const gtin = (n: number) => {
  // 12 digits + check = an EAN-13 (what real UK consumables carry), stored as GTIN-14.
  // Invented prefix: these demo codes belong to no real product.
  const body = `509900${String(n).padStart(6, '0')}`
  return `${body}${gtinCheckDigit(body)}`.padStart(14, '0')
}

interface P { name: string; brand?: string; cat: Category; unit: string; batch?: boolean; coshh?: boolean; offers: [string, number, number][]; mode?: UsageMode; v5?: boolean; image?: string }
// offers: [supplierId, price in pence per pack, pack qty in product units]
const PRODUCTS: P[] = [
  { name: 'Nitrile exam gloves M', mode: 'top_up', cat: 'consumable', unit: 'box of 100', offers: [['sup-hs', 420, 1], ['sup-ke', 395, 1], ['sup-dd', 410, 1], ['sup-ds', 349, 1], ['sup-wr', 435, 1], ['sup-vs', 329, 1], ['sup-tc', 379, 1], ['sup-nf', 399, 1]] },
  { name: 'Nitrile exam gloves S', mode: 'top_up', cat: 'consumable', unit: 'box of 100', offers: [['sup-hs', 420, 1], ['sup-ke', 395, 1], ['sup-ds', 349, 1], ['sup-nf', 365, 1]] },
  { name: 'Type IIR face masks', mode: 'top_up', cat: 'consumable', unit: 'box of 50', offers: [['sup-hs', 310, 1], ['sup-dd', 269, 1], ['sup-ds', 255, 1], ['sup-dk', 240, 1], ['sup-vs', 235, 1]] },
  { name: 'Patient bibs', mode: 'top_up', cat: 'consumable', unit: 'pack of 500', offers: [['sup-hs', 1450, 1], ['sup-dk', 1190, 1], ['sup-ds', 1250, 1], ['sup-nf', 1150, 1]] },
  { name: 'Saliva ejectors', mode: 'top_up', cat: 'consumable', unit: 'bag of 100', offers: [['sup-ke', 360, 1], ['sup-ds', 330, 1], ['sup-wr', 375, 1], ['sup-op', 340, 1]] },
  { name: 'Cotton rolls No.2', mode: 'top_up', cat: 'consumable', unit: 'bag of 500', offers: [['sup-hs', 510, 1], ['sup-dd', 470, 1]] },
  { name: 'Universal composite A2', brand: 'Generic', cat: 'consumable', unit: 'syringe 4g', batch: true, offers: [['sup-hs', 2890, 1], ['sup-wr', 2750, 1], ['sup-ke', 2810, 1], ['sup-op', 2690, 1]] },
  { name: 'Universal bond', cat: 'consumable', unit: 'bottle 5ml', batch: true, coshh: true, offers: [['sup-hs', 6400, 1], ['sup-dd', 6150, 1]] },
  { name: 'Articaine 4% 1:100k cartridges', cat: 'medicine', unit: 'box of 50', batch: true, offers: [['sup-hs', 3950, 1], ['sup-ds', 3790, 1], ['sup-dd', 3850, 1]] },
  { name: 'Lidocaine 2% 1:80k cartridges', cat: 'medicine', unit: 'box of 50', batch: true, offers: [['sup-hs', 3100, 1], ['sup-ds', 2980, 1]] },
  { name: 'Alginate impression material', mode: 'top_up', cat: 'consumable', unit: 'bag 500g', batch: true, coshh: true, offers: [['sup-ke', 690, 1], ['sup-wr', 720, 1]] },
  { name: 'Sterilisation pouches 90x230', cat: 'consumable', unit: 'box of 200', offers: [['sup-hs', 890, 1], ['sup-ds', 799, 1], ['sup-dk', 760, 1], ['sup-tc', 745, 1], ['sup-nf', 815, 1]] },
  { name: 'Surface disinfectant wipes', cat: 'consumable', unit: 'tub of 200', coshh: true, offers: [['sup-hs', 650, 1], ['sup-ke', 610, 1], ['sup-ds', 590, 1]] },
  { name: 'Sutures 4-0 PTFE', cat: 'consumable', unit: 'box of 12', batch: true, offers: [['sup-hs', 9800, 1], ['sup-dsi', 10400, 1], ['sup-tc', 9450, 1]] },
  { name: 'Sutures 5-0 resorbable', cat: 'consumable', unit: 'box of 12', batch: true, offers: [['sup-hs', 6200, 1], ['sup-wr', 5990, 1]] },
  { name: 'Collagen membrane 25x30', cat: 'biomaterial', unit: 'each', batch: true, offers: [['sup-st', 13500, 1], ['sup-nb', 14200, 1], ['sup-dsi', 12900, 1]] },
  { name: 'Xenograft granules 0.5g', cat: 'biomaterial', unit: 'vial', batch: true, offers: [['sup-st', 9900, 1], ['sup-dsi', 9400, 1]] },
  { name: 'BLX implant 4.0 x 10mm', brand: 'Straumann', cat: 'implant', unit: 'each', batch: true, offers: [['sup-st', 24500, 1]] },
  { name: 'BLX implant 4.5 x 12mm', brand: 'Straumann', cat: 'implant', unit: 'each', batch: true, offers: [['sup-st', 24500, 1]] },
  { name: 'NobelActive 4.3 x 11.5mm', brand: 'Nobel Biocare', cat: 'implant', unit: 'each', batch: true, offers: [['sup-nb', 26000, 1]] },
  { name: 'TSIII 4.0 x 10mm', brand: 'Osstem', cat: 'implant', unit: 'each', batch: true, offers: [['sup-os', 14900, 1]] },
  { name: 'Healing abutment 4.5 x 3mm', brand: 'Straumann', cat: 'component', unit: 'each', batch: true, offers: [['sup-st', 5600, 1]] },
  { name: 'Cover screw', brand: 'Osstem', cat: 'component', unit: 'each', batch: true, offers: [['sup-os', 2200, 1]] },
  { name: 'Implant drill kit irrigation set', cat: 'consumable', unit: 'pack of 10', offers: [['sup-hs', 4500, 1], ['sup-dsi', 4700, 1]] },
  { name: 'Sterile surgical drapes', cat: 'consumable', unit: 'pack of 25', offers: [['sup-hs', 3400, 1], ['sup-ds', 3100, 1], ['sup-dk', 2950, 1], ['sup-tc', 2990, 1], ['sup-vs', 3050, 1]] },
  { name: 'Adrenaline 1:1000 1ml ampoule', cat: 'emergency_drug', unit: 'pack of 10', batch: true, offers: [['sup-hs', 1890, 1], ['sup-dd', 1820, 1]] },
  { name: 'Glyceryl trinitrate spray', cat: 'emergency_drug', unit: 'each', batch: true, offers: [['sup-hs', 650, 1], ['sup-dd', 640, 1]] },
  { name: 'Salbutamol inhaler 100mcg', cat: 'emergency_drug', unit: 'each', batch: true, offers: [['sup-hs', 450, 1], ['sup-ds', 430, 1]] },
  { name: 'Midazolam oromucosal 10mg', cat: 'emergency_drug', unit: 'each', batch: true, offers: [['sup-hs', 8200, 1]] },
  { name: 'Glucagon injection kit', cat: 'emergency_drug', unit: 'each', batch: true, offers: [['sup-hs', 2100, 1], ['sup-dd', 2050, 1]] },
  { name: 'Oxygen cylinder (CD)', cat: 'emergency_kit', unit: 'each', offers: [['sup-hs', 9500, 1]] },
  { name: 'Aspirin 300mg dispersible', cat: 'emergency_drug', unit: 'pack of 32', batch: true, offers: [['sup-hs', 190, 1], ['sup-ds', 175, 1]] },
  // burs, endodontics, more PPE (pack-size differences on purpose, to show unit normalisation)
  { name: 'Diamond bur FG round 012', cat: 'consumable', unit: 'pack of 5', offers: [['sup-hs', 1290, 1], ['sup-ke', 2350, 2], ['sup-ds', 1150, 1], ['sup-op', 1199, 1]] },
  { name: 'Tungsten carbide bur FG 330', cat: 'consumable', unit: 'pack of 5', offers: [['sup-hs', 1450, 1], ['sup-wr', 1390, 1], ['sup-ds', 6200, 5]] },
  { name: 'Surgical bur HP Lindemann', cat: 'consumable', unit: 'each', batch: true, offers: [['sup-hs', 1890, 1], ['sup-dsi', 1750, 1]] },
  { name: 'NiTi rotary files 25/.06 21mm', cat: 'consumable', unit: 'pack of 6', batch: true, offers: [['sup-hs', 3950, 1], ['sup-dsi', 3800, 1], ['sup-ds', 3490, 1]] },
  { name: 'Paper points 25/.06', cat: 'consumable', unit: 'box of 100', offers: [['sup-hs', 890, 1], ['sup-ke', 845, 1], ['sup-ds', 799, 1]] },
  { name: 'Gutta percha points 25/.06', cat: 'consumable', unit: 'box of 60', offers: [['sup-hs', 1050, 1], ['sup-ds', 960, 1], ['sup-dd', 995, 1]] },
  { name: 'Sodium hypochlorite 3% 500ml', mode: 'top_up', cat: 'consumable', unit: 'bottle', batch: true, coshh: true, offers: [['sup-hs', 720, 1], ['sup-ke', 690, 1], ['sup-op', 650, 1]] },
  { name: 'Rubber dam sheets medium', mode: 'top_up', cat: 'consumable', unit: 'box of 36', offers: [['sup-hs', 1190, 1], ['sup-ds', 1090, 1], ['sup-wr', 1150, 1]] },
  { name: 'FFP3 respirator masks', cat: 'consumable', unit: 'box of 20', offers: [['sup-hs', 3200, 1], ['sup-ds', 2850, 1], ['sup-dk', 2700, 1]] },
  { name: 'Disposable gowns', cat: 'consumable', unit: 'pack of 10', offers: [['sup-hs', 1650, 1], ['sup-ke', 1590, 1], ['sup-vs', 1450, 1], ['sup-nf', 1520, 1]] },
  // v3: fictional Apex products (implant, component, biomaterial), named so they match no surgical kit line.
  { name: 'Apex Tapered implant 4.0 x 10mm (demo)', brand: 'Apex (demo)', cat: 'implant', unit: 'each', batch: true, offers: [['sup-ax', 15900, 1]] },
  { name: 'Apex Tapered implant 4.0 x 11.5mm (demo)', brand: 'Apex (demo)', cat: 'implant', unit: 'each', batch: true, offers: [['sup-ax', 15900, 1]] },
  { name: 'Apex healing cap 4.0 x 4mm (demo)', brand: 'Apex (demo)', cat: 'component', unit: 'each', batch: true, offers: [['sup-ax', 3900, 1]] },
  { name: 'Apex healing cap 4.0 x 5mm (demo)', brand: 'Apex (demo)', cat: 'component', unit: 'each', batch: true, offers: [['sup-ax', 4100, 1]] },
  { name: 'Apex bovine bone granules 0.5g (demo)', brand: 'Apex (demo)', cat: 'biomaterial', unit: 'vial', batch: true, offers: [['sup-ax', 8900, 1]] },
  // v3: Northfield's own alternative to the bibs, so a swap in the demo is a like-for-like one (40p more a pack).
  { name: 'Blue patient bibs 3-ply (demo)', brand: 'Northfield (demo)', cat: 'consumable', unit: 'pack of 500', offers: [['sup-nf', 1190, 1]] },
  ...V5_PRODUCTS,
]

// Demo supplier stock: a few lines out of stock or slow, to show the comparison doing its job.
const OUT_OF_STOCK = new Set(['si-3-2', 'si-13-2', 'si-36-2'])
const SLOW = new Map([['si-1-5', 6], ['si-3-4', 7]])

export const USERS: User[] = [
  { id: 'u-nurse', name: 'Amy (nurse)', role: 'nurse', siteIds: ['site-n'], initials: 'AM' },
  { id: 'u-nurse2', name: 'Ben (nurse)', role: 'nurse', siteIds: ['site-n', 'site-s'], initials: 'BE' },
  { id: 'u-dentist', name: 'Dr Shah (dentist)', role: 'dentist', siteIds: ['site-n', 'site-s'], initials: 'DS', homeRoomId: 'site-n-surg1' },
  { id: 'u-assoc', name: 'Dr Okafor (visiting associate)', role: 'associate', siteIds: ['site-n', 'site-s'], initials: 'DO', homeRoomId: 'site-n-imp' },
  { id: 'u-pm', name: 'Priya (practice manager)', role: 'manager', siteIds: ['site-n', 'site-s'], initials: 'PR' },
  { id: 'u-fin', name: 'Sam (finance lead)', role: 'finance', siteIds: ['site-n', 'site-s'], initials: 'SA' },
  { id: 'u-owner', name: 'Owner', role: 'owner', siteIds: ['site-n', 'site-s'], initials: 'OW' },
]

// v3: supplier portal users, kept apart from practice staff. Fictional first names only.
export const SUPPLIER_USERS: SupplierUser[] = [
  { id: 'su-nf-rep', name: 'Holly (Northfield rep)', role: 'supplier_rep', supplierOrgId: 'org-nf' },
  { id: 'su-nf-admin', name: 'Marcus (Northfield admin)', role: 'supplier_admin', supplierOrgId: 'org-nf' },
  { id: 'su-ax-rep', name: 'Tom (Apex rep)', role: 'supplier_rep', supplierOrgId: 'org-ax' },
  { id: 'su-ax-admin', name: 'Nina (Apex admin)', role: 'supplier_admin', supplierOrgId: 'org-ax' },
  // v8: scoped supplier staff. Each sees and does only what their job needs.
  { id: 'su-nf-desk', name: 'Priya (Northfield order desk)', role: 'order_desk', supplierOrgId: 'org-nf' },
  { id: 'su-nf-wh', name: 'Dan (Northfield warehouse)', role: 'dispatch', supplierOrgId: 'org-nf' },
  { id: 'su-nf-bill', name: 'Asha (Northfield billing)', role: 'billing', supplierOrgId: 'org-nf' },
]

// v4: two clearly fictional Chairside Stock installers. Not practice staff: they reach a practice only through a grant.
export const INSTALLERS: InstallerUser[] = [
  { id: 'inst-robin', name: 'Robin (installer, demo)' },
  { id: 'inst-casey', name: 'Casey (installer, demo)' },
]

const PORTAL = new Set(['sup-nf', 'sup-ax'])

export const SUPPLIER_ORGS: SupplierOrg[] = SUPPLIERS.map((s) => ({
  id: s.supplierOrgId!, name: s.name, verified: false,
  ...(PORTAL.has(s.id) ? { demo: true, contactEmail: `support-${s.id.slice(4)}@example.com`, defaultLeadTimeDays: s.leadTimeDays } : {}),
}))

export const SUPPLIER_ACCOUNTS: PracticeSupplierAccount[] = SUPPLIERS.map((s) => ({
  id: `acct-${s.id.slice(4)}`, practiceId: PRACTICE_ID, supplierId: s.id, supplierOrgId: s.supplierOrgId!,
  portal: PORTAL.has(s.id) ? 'active' : 'off', noSubstituteCategories: ['implant', 'component', 'biomaterial'],
  ...(s.id === 'sup-nf' ? { accountNumber: 'NF-20418', creditTermsDays: 30 } : s.id === 'sup-ax' ? { accountNumber: 'AX-7731', creditTermsDays: 30 } : {}),
}))

function buildLocations(): Location[] {
  const L: Location[] = [{ id: 'prac', practiceId: PRACTICE_ID, parentId: null, kind: 'practice', name: 'Riverside Dental Group (demo)', code: 'RDG' }]
  const sites = [{ id: 'site-n', name: 'Northgate', code: 'N' }, { id: 'site-s', name: 'Southbank', code: 'S' }]
  const rooms = [
    { k: 'surg1', name: 'Surgery 1' }, { k: 'surg2', name: 'Surgery 2' }, { k: 'imp', name: 'Implant suite' },
    { k: 'stock', name: 'Stock room' }, { k: 'decon', name: 'Decon room' },
  ]
  for (const s of sites) {
    L.push({ id: s.id, practiceId: PRACTICE_ID, parentId: 'prac', kind: 'site', name: s.name, code: s.code })
    for (const r of rooms) {
      const rid = `${s.id}-${r.k}`
      L.push({ id: rid, practiceId: PRACTICE_ID, parentId: s.id, kind: 'room', name: r.name, code: `${s.code}-${r.k.toUpperCase()}`, store: r.k === 'stock' || undefined })
      const cupboards = r.k === 'stock' ? 2 : 1
      for (let c = 1; c <= cupboards; c++) {
        const cid = `${rid}-c${c}`
        L.push({ id: cid, practiceId: PRACTICE_ID, parentId: rid, kind: 'cupboard', name: `Cupboard ${c}`, code: `${s.code}-${r.k.toUpperCase()}-C${c}` })
        for (let sh = 1; sh <= 3; sh++) {
          L.push({ id: `${cid}-sh${sh}`, practiceId: PRACTICE_ID, parentId: cid, kind: 'shelf', name: `Shelf ${sh}`, code: `${s.code}-${r.k.toUpperCase()}-C${c}-SH${sh}` })
        }
      }
    }
  }
  return L
}

/** Where each product's main stock lives at a site: implants in the implant suite, everything else in the store room. */
function homeShelf(siteId: string, p: P, i: number): string {
  const room = p.cat === 'implant' || p.cat === 'component' || p.cat === 'biomaterial' ? 'imp' : 'stock'
  const cup = room === 'stock' && p.cat.startsWith('emergency') ? 2 : 1
  return `${siteId}-${room}-c${cup}-sh${(i % 3) + 1}`
}

const isClinicalConsumable = (p: P) => p.cat === 'consumable' || p.cat === 'medicine'

const isoIn = (days: number) => {
  const d = new Date(); d.setDate(d.getDate() + days)
  return d.toISOString().slice(0, 10)
}

// Bump when the demo data changes so existing demo devices reseed.
export const SEED_VERSION = 10

export async function seedDemo(force = false) {
  if (!force && (await db.meta.get('seeded'))?.value === SEED_VERSION) return false
  await db.transaction('rw', db.tables, async () => {
    for (const t of db.tables) await t.clear()
    const locations = buildLocations()
    await db.locations.bulkAdd(locations)
    await db.suppliers.bulkAdd(SUPPLIERS)
    await db.users.bulkAdd(USERS)
    await db.supplierOrgs.bulkAdd(SUPPLIER_ORGS)
    await db.supplierAccounts.bulkAdd(SUPPLIER_ACCOUNTS)
    await db.supplierUsers.bulkAdd(SUPPLIER_USERS)
    await db.installerUsers.bulkAdd(INSTALLERS)
    // v4: Riverside was set up by hand before onboarding existed: it is live, and its levels are the practice's own.
    await db.practiceSetup.add({ id: 'setup', practiceId: PRACTICE_ID, mode: 'install_self', levelsAtStart: 'practice', status: 'live', liveAt: new Date(Date.now() - 3 * 86400000).toISOString() } satisfies PracticeSetup)

    const products: Product[] = []
    const items: SupplierItem[] = []
    const rules: StockLevelRule[] = []
    const batches: Batch[] = []
    const movements: Movement[] = []
    const at = new Date(Date.now() - 3 * 86400000).toISOString()
    const storeKeys = new Map<string, { shelf: string; batchId?: string; qty: number; min: number; max: number }>()

    PRODUCTS.forEach((p, i) => {
      const id = `prod-${i + 1}`
      products.push({
        id, practiceId: PRACTICE_ID, name: p.name, brand: p.brand, category: p.cat, gtin: gtin(i + 1), unit: p.unit,
        trackBatch: !!p.batch, coshh: p.coshh ? { hazardous: true, notes: 'See supplier safety data sheet' } : undefined,
        ...(p.mode ? { usageMode: p.mode } : {}), ...(p.image ? { image: p.image } : {}),
      })
      p.offers.forEach(([sid, price, pack], j) => items.push({
        id: `si-${i + 1}-${j}`, productId: id, supplierId: sid, sku: `${sid.slice(4).toUpperCase()}-${1000 + i * 7 + j}`,
        pricePence: price, packQty: pack, priceUpdatedAt: nowIso(), vatRate: 0.2,
        inStock: !OUT_OF_STOCK.has(`si-${i + 1}-${j}`), leadTimeDays: SLOW.get(`si-${i + 1}-${j}`),
        ...(PORTAL.has(sid) ? { stockUpdatedAt: nowIso() } : {}),
        // v6 (C3): every seeded price is invented. Same price, pack and id as before; only its provenance is added.
        priceSource: 'demo', priceSourceId: 'ds-demo', demo: true,
      }))
      // two lots for batch-tracked products: one expiring soon to show alerts
      const lots: Batch[] = []
      if (p.batch) {
        const soon = [5, 25, 60, 200][i % 4]
        lots.push({ id: `b-${i + 1}-a`, productId: id, lot: `L${2600 + i}A`, expiry: isoIn(soon), quarantined: false })
        lots.push({ id: `b-${i + 1}-b`, productId: id, lot: `L${2600 + i}B`, expiry: isoIn(soon + 300), quarantined: false })
        batches.push(...lots)
      }
      // v5 products get their shelves, levels and stock in seedChairside(), so nothing here changes for the older ones.
      if (p.v5) return
      for (const site of ['site-n', 'site-s']) {
        const shelf = homeShelf(site, p, i)
        const implantish = p.cat === 'implant' || p.cat === 'component' || p.cat === 'biomaterial'
        const max = p.cat === 'implant' ? 4 : p.cat.startsWith('emergency') ? 2 : implantish ? 4 : 10
        const min = p.cat === 'implant' ? 2 : p.cat.startsWith('emergency') ? 1 : implantish ? 2 : 5
        rules.push({ id: `r-${i + 1}-${site}`, locationId: shelf, productId: id, min, max, source: 'practice' })
        // store quantities: some under the reorder point so the reorder flow has work to do
        const pattern = implantish ? [1, 3, 2, 4] : p.cat.startsWith('emergency') ? [2, 1, 2, 2] : [3, 8, 6, 12, 9, 2, 7]
        const qty = pattern[(i + (site === 'site-s' ? 2 : 0)) % pattern.length]
        const put = (loc: string, q: number, suffix: string) => {
          if (lots.length) {
            const a = Math.min(q, 1)
            movements.push({ id: `m-${i}-${site}-${suffix}-a`, practiceId: PRACTICE_ID, locationId: loc, productId: id, batchId: lots[0].id, type: 'count', qty: a, userId: 'u-nurse', at })
            movements.push({ id: `m-${i}-${site}-${suffix}-b`, practiceId: PRACTICE_ID, locationId: loc, productId: id, batchId: lots[1].id, type: 'count', qty: Math.max(0, q - a), userId: 'u-nurse', at })
          } else {
            movements.push({ id: `m-${i}-${site}-${suffix}`, practiceId: PRACTICE_ID, locationId: loc, productId: id, type: 'count', qty: q, userId: 'u-nurse', at })
          }
        }
        put(shelf, qty, 'store')
        storeKeys.set(`${i}|${site}`, { shelf, batchId: lots[0]?.id, qty: lots.length ? Math.min(qty, 1) : qty, min, max })
        // surgeries keep a few of the everyday items by the chair
        if (isClinicalConsumable(p)) {
          const s1 = i % 3 === 0 ? 0 : 2
          const s2 = i % 4 === 0 ? 1 : 0
          if (s1) put(`${site}-surg1-c1-sh${(i % 3) + 1}`, s1, 's1')
          if (s2) put(`${site}-surg2-c1-sh${(i % 3) + 1}`, s2, 's2')
        }
      }
    })
    // An expired lot still on a shelf, and a recalled lot, to show the pick and goods-in checks.
    const pidOf = (name: string) => `prod-${PRODUCTS.findIndex((x) => x.name.startsWith(name)) + 1}`
    const lido = pidOf('Lidocaine'), bond = pidOf('Universal bond')
    batches.push({ id: 'b-exp-lido', productId: lido, lot: 'L2591X', expiry: isoIn(-12), quarantined: false })
    batches.push({ id: 'b-rec-bond', productId: bond, lot: 'L2607R', expiry: isoIn(400), quarantined: true, quarantineReason: 'Recall FSN-2026-114 (demo)', recalled: true, recallRef: 'FSN-2026-114 (demo)' })
    movements.push({ id: 'm-exp-lido', practiceId: PRACTICE_ID, locationId: homeShelf('site-n', PRODUCTS[Number(lido.slice(5)) - 1], Number(lido.slice(5)) - 1), productId: lido, batchId: 'b-exp-lido', type: 'count', qty: 1, userId: 'u-nurse', at })
    movements.push({ id: 'm-rec-bond', practiceId: PRACTICE_ID, locationId: homeShelf('site-n', PRODUCTS[Number(bond.slice(5)) - 1], Number(bond.slice(5)) - 1), productId: bond, batchId: 'b-rec-bond', type: 'count', qty: 1, userId: 'u-nurse', at })
    await seedWorkflow(pidOf, items)
    // v6 (seed 9): the branded catalogue. Existing products gain a genericId in place; everything else has new ids.
    const cat = buildCatalogueSeed(PRACTICE_ID, products, at)
    await db.attributeSchemas.bulkAdd(ATTRIBUTE_SCHEMAS)
    await db.manufacturers.bulkAdd(cat.manufacturers)
    await db.genericItems.bulkAdd(cat.generics)
    await db.dataSources.bulkAdd(cat.sources)
    await db.imageLicences.bulkAdd(cat.licences)
    await db.imageAssets.bulkAdd(cat.images)
    await db.clinicianPreferences.bulkAdd(cat.preferences)
    await db.products.bulkAdd(products)
    await db.supplierItems.bulkAdd(items)
    await db.rules.bulkAdd(rules)
    await db.batches.bulkAdd(batches)
    await db.movements.bulkAdd(movements)
    await db.movements.bulkAdd(demoHistory(storeKeys))

    const appts: Appointment[] = [
      { id: 'a1', siteId: 'site-n', date: isoIn(1), treatment: 'Implant placement' },
      { id: 'a2', siteId: 'site-n', date: isoIn(1), treatment: 'Implant placement' },
      { id: 'a3', siteId: 'site-n', date: isoIn(1), treatment: 'Surgical extraction' },
      { id: 'a4', siteId: 'site-s', date: isoIn(2), treatment: 'Implant placement' },
      { id: 'a5', siteId: 'site-s', date: isoIn(2), treatment: 'Bone graft' },
      // v6: two more implant placements tomorrow, so Northgate is one healing abutment short (Tomorrow's list demo)
      { id: 'a6', siteId: 'site-n', date: isoIn(1), treatment: 'Implant placement', clinicianId: 'u-assoc' },
      { id: 'a7', siteId: 'site-n', date: isoIn(1), treatment: 'Implant placement', clinicianId: 'u-assoc' },
    ]
    await db.appointments.bulkAdd(appts)
    // v5 (seed 8): top-up shelves, the five disciplines' kit stock, kit templates and today's and tomorrow's list.
    await seedChairside({ products, batches })
    await db.products.bulkAdd(cat.products)
    await db.supplierItems.bulkAdd(cat.items)
    await db.batches.bulkAdd(cat.batches)
    await db.movements.bulkAdd(cat.movements)
    await db.requests.bulkAdd(cat.requests)
    await db.meta.put({ key: 'seeded', value: SEED_VERSION })
    await db.meta.put({ key: 'currentUserId', value: 'u-nurse' })
    await db.meta.put({ key: 'tickedSuppliers', value: SUPPLIERS.map((x) => x.id) })
    await db.meta.put({ key: 'poSeq', value: 8 })
  })
  return true
}

/** Sample POs, an emailed order, invoices, a payment and live chairside requests. */
async function seedWorkflow(pidOf: (name: string) => string, items: SupplierItem[]) {
  const daysAgo = (d: number, h = 9) => { const t = new Date(); t.setDate(t.getDate() - d); t.setHours(h, 0, 0, 0); return t.toISOString() }
  const sById = new Map(SUPPLIERS.map((x) => [x.id, x]))
  const offer = (product: string, supplierId: string) => items.find((i) => i.productId === pidOf(product) && i.supplierId === supplierId)!
  const mk = (n: number, siteId: string, supplierId: string, lines: [string, number, number?][], status: PurchaseOrder['status'], ageDays: number, extra: Partial<PurchaseOrder> = {}): PurchaseOrder => {
    const ol: OrderLine[] = lines.map(([name, packs, received]) => {
      const it = offer(name, supplierId)
      return { productId: it.productId, supplierItemId: it.id, supplierId, packs, unitPricePence: it.pricePence, vatRate: 0.2, receivedUnits: received }
    })
    const subtotalPence = ol.reduce((a, l) => a + l.packs * l.unitPricePence, 0)
    const deliveryPence = deliveryFor(sById.get(supplierId)!, subtotalPence)
    const vatPence = ol.reduce((a, l) => a + vatOf(l.packs * l.unitPricePence), 0) + vatOf(deliveryPence)
    const createdAt = daysAgo(ageDays)
    return {
      id: `po-${n}`, ref: `RDG-${siteId === 'site-n' ? 'N' : 'S'}-${String(n).padStart(4, '0')}`, practiceId: PRACTICE_ID, siteId, supplierId, status, lines: ol,
      subtotalPence, deliveryPence, vatPence, totalPence: subtotalPence + deliveryPence + vatPence,
      approvalRoute: subtotalPence + vatPence > 25000 ? 'manager' : 'auto', approvalReasons: [], createdBy: 'u-nurse', createdAt, source: 'auto_reorder',
      approvedBy: status === 'pending_approval' ? undefined : 'u-pm', approvedAt: status === 'pending_approval' ? undefined : daysAgo(ageDays, 11),
      sentAt: ['pending_approval'].includes(status) ? undefined : daysAgo(ageDays, 12),
      history: [{ at: createdAt, userId: 'u-nurse', from: null, to: 'draft' }, { at: createdAt, userId: 'u-nurse', from: 'draft', to: status }], version: 1, ...extra,
    }
  }
  const pos: PurchaseOrder[] = [
    mk(1, 'site-n', 'sup-ke', [['Saliva ejectors', 4], ['Alginate', 4]], 'sent', 1),
    mk(2, 'site-n', 'sup-ds', [['Nitrile exam gloves M', 6, 4], ['Paper points', 3, 3]], 'part_received', 4, { acknowledgedAt: daysAgo(3), dispatchedAt: daysAgo(2) }),
    mk(3, 'site-n', 'sup-hs', [['Articaine', 2, 2], ['Surface disinfectant', 3, 3]], 'received', 6, { receivedAt: daysAgo(3) }),
    mk(4, 'site-s', 'sup-st', [['BLX implant 4.0', 3], ['Healing abutment', 2]], 'pending_approval', 0, { approvalReasons: ['Over the £250 auto-approve limit'] }),
    mk(5, 'site-n', 'sup-wr', [['Universal composite', 2, 2]], 'received', 8, { receivedAt: daysAgo(5) }),
    mk(6, 'site-n', 'sup-dd', [['Cotton rolls', 6, 6]], 'closed', 20, { receivedAt: daysAgo(17), closedAt: daysAgo(10) }),
    // v3: one order waiting in each fictional supplier's portal
    mk(7, 'site-n', 'sup-nf', [['Patient bibs', 2], ['Disposable gowns', 3]], 'sent', 0, { supplierOrgId: 'org-nf', amendments: [] }),
    mk(8, 'site-s', 'sup-ax', [['Apex Tapered implant 4.0 x 10mm', 2], ['Apex healing cap 4.0 x 4mm', 2], ['Apex bovine bone', 1]], 'sent', 0, { supplierOrgId: 'org-ax', amendments: [] }),
  ]
  await db.pos.bulkAdd(pos)
  const portal = pos.filter((p) => PORTAL.has(p.supplierId))
  await db.emails.bulkAdd(portal.map((p) => ({
    id: `em-${p.id}`, poId: p.id, to: `${sById.get(p.supplierId)!.name} portal`, subject: `Order ${p.ref}`, body: '(sent to the supplier portal)',
    attachmentName: `PO-${p.ref}.pdf`, status: 'sent' as const, attempts: 1, channel: 'portal' as const, providerRef: `portal-${p.id}`, at: p.sentAt!, by: 'u-pm',
  })))
  await db.notifications.bulkAdd(portal.map((p): AppNotification => ({
    id: `nt-${p.id}`, audience: `org:${p.supplierOrgId}`, kind: 'new_order', text: `New order ${p.ref} from Riverside Dental Group (demo)`, poId: p.id, at: p.sentAt!, action: true,
  })))
  const emailed: EmailDispatch[] = pos.filter((p) => p.sentAt && sById.get(p.supplierId)!.orderEmail && !PORTAL.has(p.supplierId)).map((p) => ({
    id: `em-${p.id}`, poId: p.id, to: sById.get(p.supplierId)!.orderEmail!, subject: `Purchase order ${p.ref} from Riverside Dental Group (demo)`,
    body: '(sample)', attachmentName: `PO-${p.ref}.pdf`, status: 'sent', attempts: 1, providerRef: `mock-seed-${p.id}`, at: p.sentAt!, by: 'u-pm',
  }))
  await db.emails.bulkAdd(emailed)
  const inv = (id: string, po: PurchaseOrder, number: string, netPence: number, status: Invoice['status'], notes: string[] = [], extra: Partial<Invoice> = {}): Invoice => ({
    id, poId: po.id, supplierId: po.supplierId, number, netPence, vatPence: Math.round(netPence * 0.2), totalPence: netPence + Math.round(netPence * 0.2),
    issuedAt: po.receivedAt?.slice(0, 10) ?? isoIn(0), dueAt: isoIn(status === 'paid' ? -2 : 21), status, matchNotes: notes, createdBy: 'u-fin', createdAt: po.receivedAt ?? nowIso(), version: 1, ...extra,
  })
  await db.invoices.bulkAdd([
    inv('inv-2', pos[1], 'DS-30418', Math.round(pos[1].subtotalPence * 0.6), 'approved', [], { approvedBy: 'u-pm', approvedAt: daysAgo(1) }),
    inv('inv-3', pos[2], 'HS-448812', pos[2].subtotalPence + pos[2].deliveryPence, 'matched'),
    inv('inv-5', pos[4], 'WR-90217', pos[4].subtotalPence + pos[4].deliveryPence + 1500, 'mismatch', [`Invoice net is over what was received by £15.00`]),
    inv('inv-6', pos[5], 'DD-77140', pos[5].subtotalPence, 'paid', [], { approvedBy: 'u-pm', approvedAt: daysAgo(12) }),
  ])
  await db.payments.add({ id: 'pay-6', invoiceId: 'inv-6', amountPence: Math.round(pos[5].subtotalPence * 1.2), method: 'bank_transfer', status: 'succeeded', providerRef: 'mockpay-seed', idempotencyKey: 'inv-6:1', by: 'u-fin', at: daysAgo(10) })
  const req = (id: string, roomId: string, name: string, status: ChairsideRequest['status'], minsAgo: number, extra: Partial<ChairsideRequest> = {}): ChairsideRequest => ({
    id, siteId: roomId.startsWith('site-n') ? 'site-n' : 'site-s', roomId, productId: pidOf(name), qty: 1, urgent: false, status,
    requestedBy: 'u-dentist', requestedAt: new Date(Date.now() - minsAgo * 60000).toISOString(), version: 1, ...extra,
  })
  await db.requests.bulkAdd([
    req('rq-1', 'site-n-surg1', 'Articaine', 'requested', 2, { urgent: true }),
    req('rq-2', 'site-n-surg2', 'Universal composite', 'requested', 6),
    req('rq-3', 'site-n-surg1', 'Sutures 4-0', 'to_cupboard', 9, { assignedTo: 'u-nurse2' }),
    // history, for the "recent" list
    ...['Nitrile exam gloves M', 'Cotton rolls', 'Saliva ejectors', 'Articaine', 'Diamond bur', 'Paper points'].map((n, k) =>
      req(`rq-h${k}`, 'site-n-surg1', n, 'fulfilled_from_room', 60 * 24 * (k + 1), { fulfilledBy: 'u-nurse', fulfilledAt: new Date(Date.now() - 60000 * 60 * 24 * (k + 1)).toISOString() })),
  ])
}

// Kits now live in kits.ts; re-exported here so older imports keep working.
export { KIT_BY_TREATMENT } from './kits'

// ---------- v4: 90 days of usage history for Riverside ----------

/** Small seeded random generator (mulberry32), so the demo history is the same on every device. */
export function seededRandom(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Product name prefix, units used per day on average, and how often uses are scanned (the rest show up at counts). */
export const HISTORY_PLAN: { name: string; perDay: number; scanned: number; sites: string[]; spike?: { from: number; to: number; x: number } }[] = [
  { name: 'Nitrile exam gloves M', perDay: 0.7, scanned: 0.8, sites: ['site-n', 'site-s'] },
  { name: 'Nitrile exam gloves S', perDay: 0.3, scanned: 0.8, sites: ['site-n'] },
  // the sudden spike: masks tripled for a fortnight (a respiratory season, say), then settled back
  { name: 'Type IIR face masks', perDay: 0.4, scanned: 0.7, sites: ['site-n', 'site-s'], spike: { from: -30, to: -16, x: 3 } },
  { name: 'Patient bibs', perDay: 0.15, scanned: 0.6, sites: ['site-n'] },
  { name: 'Saliva ejectors', perDay: 0.4, scanned: 0.6, sites: ['site-n', 'site-s'] },
  { name: 'Cotton rolls No.2', perDay: 0.2, scanned: 0.6, sites: ['site-n'] },
  { name: 'Universal composite A2', perDay: 0.25, scanned: 0.9, sites: ['site-n'] },
  { name: 'Articaine 4%', perDay: 0.3, scanned: 0.9, sites: ['site-n', 'site-s'] },
  { name: 'Sterilisation pouches', perDay: 0.5, scanned: 0.5, sites: ['site-n'] },
  { name: 'Surface disinfectant wipes', perDay: 0.3, scanned: 0.6, sites: ['site-n'] },
  { name: 'Implant drill kit irrigation set', perDay: 0.08, scanned: 1, sites: ['site-n'] },
  { name: 'Sterile surgical drapes', perDay: 0.1, scanned: 0.9, sites: ['site-n'] },
  { name: 'Paper points', perDay: 0.1, scanned: 0.7, sites: ['site-n'] },
  { name: 'Disposable gowns', perDay: 0.2, scanned: 0.7, sites: ['site-n', 'site-s'] },
  // slow movers: implants, components, sutures, membranes, grafts
  { name: 'Sutures 4-0 PTFE', perDay: 0.12, scanned: 1, sites: ['site-n'] },
  { name: 'Sutures 5-0 resorbable', perDay: 0.1, scanned: 1, sites: ['site-n'] },
  { name: 'Collagen membrane', perDay: 0.14, scanned: 1, sites: ['site-n', 'site-s'] },
  { name: 'Xenograft granules', perDay: 0.07, scanned: 1, sites: ['site-n'] },
  { name: 'BLX implant 4.0', perDay: 0.06, scanned: 1, sites: ['site-n'] },
  { name: 'Healing abutment', perDay: 0.08, scanned: 1, sites: ['site-n'] },
]

/**
 * Weekly counts and scanned uses for about 20 products over the 90 days before the demo's stock counts.
 * Everything is dated before those counts, on the same shelf and batch they reset, and the last history count equals
 * the demo count, so today's levels are exactly what they were in v3. Receipts top the shelf up when it runs low;
 * any excess before the final count goes back as a return to the supplier (not demand).
 */
function demoHistory(storeKeys: Map<string, { shelf: string; batchId?: string; qty: number; min: number; max: number }>): Movement[] {
  const out: Movement[] = []
  const rnd = seededRandom(20261216)
  const poisson = (lambda: number) => { const L = Math.exp(-lambda); let k = 0, p = 1; do { k++; p *= rnd() } while (p > L); return k - 1 }
  const day = (offset: number, hour: number) => { const d = new Date(); d.setDate(d.getDate() + offset); d.setHours(hour, 0, 0, 0); return d.toISOString() }
  HISTORY_PLAN.forEach((plan) => {
    const i = PRODUCTS.findIndex((p) => p.name.startsWith(plan.name))
    if (i < 0) return
    for (const site of plan.sites) {
      const k = storeKeys.get(`${i}|${site}`)
      if (!k) continue
      const base = { practiceId: PRACTICE_ID, locationId: k.shelf, productId: `prod-${i + 1}`, batchId: k.batchId, userId: 'u-nurse' }
      let n = 0
      const mv = (type: Movement['type'], qty: number, at: string, note?: string) => out.push({ ...base, id: `h-${i + 1}-${site}-${n++}`, type, qty, at, note })
      let level = Math.max(k.max, 4)
      mv('count', level, day(-94, 8), 'Demo history')
      for (let d = -93; d <= -4; d++) {
        const rate = plan.perDay * (plan.spike && d >= plan.spike.from && d <= plan.spike.to ? plan.spike.x : 1)
        const used = Math.min(level, poisson(rate))
        if (used > 0) {
          let scanned = 0
          for (let u = 0; u < used; u++) if (rnd() < plan.scanned) scanned++
          if (scanned) mv('use', -scanned, day(d, 11), 'Scanned out')
          level -= used
        }
        if (d === -4) {
          // land exactly on the demo's count
          if (level < k.qty) mv('receive', k.qty - level, day(d, 14), 'Demo history delivery')
          if (level > k.qty) mv('return_out', k.qty - level, day(d, 14), 'Demo history: excess returned')
          level = k.qty
          mv('count', level, day(d, 16), 'Weekly count')
        } else if ((d + 94) % 7 === 0) {
          mv('count', level, day(d, 16), 'Weekly count')
        }
        if (level <= k.min && d < -5) { const add = Math.max(1, k.max - level); mv('receive', add, day(d, 17), 'Demo history delivery'); level += add }
      }
    }
  })
  return out
}

/**
 * Settings > "Start an empty demo practice": the same users, catalogue and suppliers, but no rooms, shelves or stock,
 * and setup 'not_started', so the start flow can be shown. The practice and its two sites stay, because staff access
 * is by site. Orders, invoices and requests go too: they belong to the stock that is gone.
 */
export async function seedEmptyPractice() {
  await seedDemo(true)
  await db.transaction('rw', db.tables, async () => {
    const keep = new Set((await db.locations.toArray()).filter((l) => l.kind === 'practice' || l.kind === 'site').map((l) => l.id))
    await db.locations.where('id').noneOf([...keep]).delete()
    await db.locations.update('prac', { name: 'Meadowbank Dental (demo, empty)' })
    for (const t of [db.movements, db.rules, db.batches, db.pos, db.emails, db.receipts, db.invoices, db.payments, db.requests, db.notifications, db.returns, db.creditNotes, db.asns, db.stocktakes, db.implants, db.audit, db.outbox]) await t.clear()
    await db.practiceSetup.put({ id: 'setup', practiceId: PRACTICE_ID, mode: 'as_you_go', levelsAtStart: 'learn', status: 'not_started' })
    await db.meta.put({ key: 'currentUserId', value: 'u-pm' })
    await db.meta.put({ key: 'emptyPractice', value: true })
  })
}
