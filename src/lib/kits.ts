// Surgical kits per treatment type, and resolving each kit line's "match" text to catalogue products.
// A line matched by several products (e.g. "sutures": 4-0 PTFE or 5-0 resorbable) is satisfied by any of them.

import type { Category, Discipline, KitLineMode, KitTemplate, KitTemplateLine, Product, Substitution, UsageMode } from './types'

export interface KitLine { match: string; perCase: number }

/** Kit needed per treatment type, for the evening-before surgical kit check. */
export const KIT_BY_TREATMENT: Record<string, KitLine[]> = {
  'Implant placement': [
    { match: 'implant drill kit', perCase: 1 }, { match: 'healing abutment', perCase: 1 },
    { match: 'collagen membrane', perCase: 1 }, { match: 'sutures', perCase: 1 }, { match: 'sterile surgical drapes', perCase: 1 },
  ],
  'Surgical extraction': [{ match: 'sutures', perCase: 1 }, { match: 'articaine', perCase: 1 }],
  'Bone graft': [{ match: 'xenograft', perCase: 1 }, { match: 'collagen membrane', perCase: 1 }, { match: 'sutures', perCase: 1 }],
}

export const isSurgical = (treatment: string, kits: Record<string, KitLine[]> = KIT_BY_TREATMENT) => !!kits[treatment]?.length

export interface ResolvedKit {
  /** match text → product ids that satisfy it (any of them will do). */
  products: Map<string, string[]>
  /** Kit lines whose match text finds no product in the catalogue: someone must fix the kit or the catalogue. */
  unmatched: { treatment: string; match: string }[]
}

/** Resolve every kit line's match text to product ids, once. Archived products never count. */
export function resolveKits(products: Pick<Product, 'id' | 'name' | 'archived'>[], kits: Record<string, KitLine[]> = KIT_BY_TREATMENT): ResolvedKit {
  const live = products.filter((p) => !p.archived)
  const map = new Map<string, string[]>()
  const unmatched: ResolvedKit['unmatched'] = []
  for (const [treatment, lines] of Object.entries(kits)) {
    for (const l of lines) {
      const key = l.match.toLowerCase()
      if (!map.has(key)) map.set(key, live.filter((p) => p.name.toLowerCase().includes(key)).map((p) => p.id))
      if (!map.get(key)!.length && !unmatched.some((u) => u.treatment === treatment && u.match === l.match)) unmatched.push({ treatment, match: l.match })
    }
  }
  return { products: map, unmatched }
}

// =====================================================================================================
// v5: kits become practice data (KitTemplate), one per treatment, across five disciplines.
// KIT_BY_TREATMENT above stays as it was: the v3 surgical check and its tests still use it.
// =====================================================================================================


/** Categories whose items are traced to the patient by lot: always scanned, never deducted from a kit (A3, A9). */
export const TRACEABLE_CATEGORIES: Category[] = ['implant', 'component', 'biomaterial', 'medicine', 'emergency_drug']

/**
 * How a product's use is tracked. A product may say so itself (usageMode); otherwise it follows its category:
 * implants, components, biomaterials, medicines and emergency drugs are traceable; instruments are instruments;
 * everything else is a kit item. Top-up items are only ever top-up because someone marked them so.
 */
export function usageModeOf(p: Pick<Product, 'category'> & { usageMode?: UsageMode }): UsageMode {
  if (p.usageMode) return p.usageMode
  if (TRACEABLE_CATEGORIES.includes(p.category)) return 'traceable'
  if (p.category === 'instrument') return 'instrument'
  return 'kit'
}

/** A kit line's mode follows its product's usage mode: kit items deduct, traceable items scan, instruments check. */
export function lineModeFor(mode: UsageMode): KitLineMode | undefined {
  return mode === 'kit' ? 'deduct' : mode === 'traceable' ? 'scan' : mode === 'instrument' ? 'check' : undefined
}

export interface StandardLine { match: string; perCase: number; label?: string; category?: Category; genericId?: string; substitution?: Substitution }
type Std = { treatment: string; discipline: Discipline; lines: StandardLine[] }

/**
 * v6: the seeded kits that name a composite or a suture are linked to their generic. 'any_equivalent' widens the line
 * to clinically equivalent branded variants; the v5 name match still counts too, so every v5 kit behaves as before.
 */
const COMPOSITE_A2 = { genericId: 'gen-comp-a2-cpl', substitution: 'any_equivalent' as Substitution }
const SUTURE_40 = { genericId: 'gen-sut-abs-braid-40-n1', substitution: 'any_equivalent' as Substitution }

/**
 * The standard kits the demo practice starts with. Match text is chosen so each line finds the unit-dose product it
 * means (a compule, a capsule, a single suture pack), never a box that holds many cases' worth.
 * Modes are filled in from the products when the kits are seeded (standardKitTemplates).
 */
export const STANDARD_KITS: Std[] = [
  // restorative
  { treatment: 'Composite filling (posterior)', discipline: 'restorative', lines: [
    { match: 'mepivacaine', perCase: 1 }, { match: 'composite compule', perCase: 2, ...COMPOSITE_A2 }, { match: 'bond unit-dose', perCase: 1 }, { match: 'etchant mini-syringe', perCase: 1 },
    { match: 'sectional matrix band', perCase: 1 }, { match: 'interdental wedge', perCase: 1 }, { match: 'articulating paper strip', perCase: 1 }, { match: 'polishing disc', perCase: 1 },
  ] },
  { treatment: 'Composite filling (anterior)', discipline: 'restorative', lines: [
    { match: 'mepivacaine', perCase: 1 }, { match: 'composite compule', perCase: 1, ...COMPOSITE_A2 }, { match: 'bond unit-dose', perCase: 1 }, { match: 'etchant mini-syringe', perCase: 1 },
    { match: 'clear matrix strip', perCase: 1 }, { match: 'polishing disc', perCase: 2 },
  ] },
  // endodontic
  { treatment: 'Molar root canal', discipline: 'endodontic', lines: [
    { match: 'mepivacaine', perCase: 2 }, { match: 'niti rotary files 25', perCase: 1, label: 'Rotary files, size 25' }, { match: 'paper point cell', perCase: 2 },
    { match: 'gutta percha cell', perCase: 1 }, { match: 'root canal sealer capsule', perCase: 1 }, { match: 'endo irrigation needle', perCase: 2 },
    { match: 'edta unit-dose', perCase: 1 }, { match: 'temporary filling capsule', perCase: 1 }, { match: 'endo motor and apex locator', perCase: 1 },
  ] },
  { treatment: 'Anterior root canal', discipline: 'endodontic', lines: [
    { match: 'mepivacaine', perCase: 1 }, { match: 'niti rotary files 25', perCase: 1, label: 'Rotary files, size 25' }, { match: 'paper point cell', perCase: 1 },
    { match: 'gutta percha cell', perCase: 1 }, { match: 'root canal sealer capsule', perCase: 1 }, { match: 'endo irrigation needle', perCase: 1 },
    { match: 'edta unit-dose', perCase: 1 }, { match: 'temporary filling capsule', perCase: 1 }, { match: 'endo motor and apex locator', perCase: 1 },
  ] },
  { treatment: 'Root canal re-treatment', discipline: 'endodontic', lines: [
    { match: 'mepivacaine', perCase: 2 }, { match: 'niti retreatment files', perCase: 1 }, { match: 'gutta percha solvent', perCase: 1 }, { match: 'paper point cell', perCase: 2 },
    { match: 'gutta percha cell', perCase: 1 }, { match: 'root canal sealer capsule', perCase: 1 }, { match: 'endo irrigation needle', perCase: 2 },
    { match: 'edta unit-dose', perCase: 1 }, { match: 'temporary filling capsule', perCase: 1 }, { match: 'endo motor and apex locator', perCase: 1 },
  ] },
  // prosthodontic
  { treatment: 'Crown preparation and impression', discipline: 'prosthodontic', lines: [
    { match: 'mepivacaine', perCase: 2 }, { match: 'retraction cord length', perCase: 2 }, { match: 'pvs light body cartridge', perCase: 1 }, { match: 'pvs putty scoop pair', perCase: 1 },
    { match: 'disposable impression tray', perCase: 2 }, { match: 'temporary crown material dose', perCase: 1 }, { match: 'temporary cement capsule', perCase: 1 },
  ] },
  { treatment: 'Crown fit', discipline: 'prosthodontic', lines: [
    { match: 'resin cement capsule', perCase: 1 }, { match: 'articulating paper strip', perCase: 2 }, { match: 'polishing disc', perCase: 1 },
  ] },
  { treatment: 'Bridge fit', discipline: 'prosthodontic', lines: [
    { match: 'resin cement capsule', perCase: 2 }, { match: 'articulating paper strip', perCase: 2 }, { match: 'superfloss strand', perCase: 2 },
  ] },
  { treatment: 'Denture impressions', discipline: 'prosthodontic', lines: [
    { match: 'impression compound stick', perCase: 2 }, { match: 'disposable impression tray', perCase: 2 },
  ] },
  { treatment: 'Denture fit', discipline: 'prosthodontic', lines: [
    { match: 'acrylic trimming bur', perCase: 1 }, { match: 'articulating paper strip', perCase: 2 },
  ] },
  // periodontal
  { treatment: 'Root surface debridement', discipline: 'periodontal', lines: [
    { match: 'mepivacaine', perCase: 2 }, { match: 'subgingival irrigation tip', perCase: 1 }, { match: 'chlorhexidine gel unit-dose', perCase: 1 },
    { match: 'ultrasonic scaler insert', perCase: 1 }, { match: 'periodontal hand instrument set', perCase: 1 },
  ] },
  { treatment: 'Periodontal maintenance', discipline: 'periodontal', lines: [
    { match: 'prophy paste unit-dose', perCase: 1 }, { match: 'topical anaesthetic gel unit-dose', perCase: 1 }, { match: 'ultrasonic scaler insert', perCase: 1 },
  ] },
  // oral surgery
  { treatment: 'Simple extraction', discipline: 'oral_surgery', lines: [
    { match: 'mepivacaine', perCase: 2 }, { match: 'gelatin haemostatic sponge', perCase: 1 }, { match: 'extraction instrument set', perCase: 1 },
  ] },
  { treatment: 'Surgical extraction', discipline: 'oral_surgery', lines: [
    { match: 'mepivacaine', perCase: 2 }, { match: 'surgical blade no.15', perCase: 1 }, { match: 'suture pack', perCase: 1, ...SUTURE_40 }, { match: 'gelatin haemostatic sponge', perCase: 1 },
    { match: 'surgical bur hp lindemann', perCase: 1 }, { match: 'extraction instrument set', perCase: 1 },
  ] },
  { treatment: 'Implant placement', discipline: 'oral_surgery', lines: [
    { match: 'mepivacaine', perCase: 2 }, { match: 'surgical blade no.15', perCase: 1 }, { match: 'suture pack', perCase: 1, ...SUTURE_40 }, { match: 'sterile drape set', perCase: 1 },
    { match: 'implant', perCase: 1, category: 'implant', label: 'Scan the implant' },
    { match: 'healing abutment', perCase: 1, label: 'Scan the healing abutment' },
    { match: 'collagen membrane', perCase: 1, label: 'Scan the membrane' },
    { match: 'surgical drill kit', perCase: 1, label: 'Implant drill kit, sterilised' },
  ] },
  { treatment: 'Bone graft', discipline: 'oral_surgery', lines: [
    { match: 'mepivacaine', perCase: 2 }, { match: 'surgical blade no.15', perCase: 1 }, { match: 'suture pack', perCase: 1, ...SUTURE_40 },
    { match: 'xenograft', perCase: 1, label: 'Scan the bone graft' }, { match: 'collagen membrane', perCase: 1, label: 'Scan the membrane' },
  ] },
  { treatment: 'Implant second stage', discipline: 'oral_surgery', lines: [
    { match: 'mepivacaine', perCase: 1 }, { match: 'surgical blade no.15', perCase: 1 }, { match: 'suture pack', perCase: 1, ...SUTURE_40 },
    { match: 'healing abutment', perCase: 1, label: 'Scan the healing abutment' },
  ] },
]

type ProductLite = Pick<Product, 'id' | 'name' | 'category' | 'archived'> & { usageMode?: UsageMode; genericId?: string; mergedInto?: string }

type LineLite = Pick<KitTemplateLine, 'match'> & Partial<Pick<KitTemplateLine, 'category' | 'genericId' | 'productId' | 'substitution' | 'listedProductIds'>>

/** v5: products whose name contains the match text (and the category agrees, where the line names one). */
const nameMatches = (line: LineLite, products: ProductLite[]) => {
  const m = line.match.toLowerCase()
  return products.filter((p) => !p.archived && !p.mergedInto && p.name.toLowerCase().includes(m) && (!line.category || p.category === line.category))
}

/**
 * Products a template line accepts, in order of preference. v6 resolution order (C8):
 *  1. the line names a product: that product only when exact (and always for implants, components,
 *     biomaterials and medicines), plus the listed ones when listed, plus its generic's variants when any equivalent;
 *  2. the line lists products: those;
 *  3. the line names a generic item: every product filed under it (traceable categories excepted),
 *     plus v5 name matches that are not filed under a different generic;
 *  4. otherwise the v5 name match, unchanged.
 * `opts.prefer` puts a product first (the dentist's usual one); `opts.only` narrows to a dentist's own exact or listed choice.
 */
export function lineProducts(line: LineLite, products: ProductLite[], opts: { prefer?: string; only?: string[] } = {}): ProductLite[] {
  const live = products.filter((p) => !p.archived && !p.mergedInto && (!line.category || p.category === line.category))
  const byId = (id: string) => live.find((p) => p.id === id)
  let out: ProductLite[]
  if (line.productId) {
    const named = byId(line.productId)
    const sub = named && TRACEABLE_CATEGORIES.includes(named.category) ? 'exact' : (line.substitution ?? 'exact')
    if (!named) out = []
    else if (sub === 'exact') out = [named]
    else if (sub === 'listed') out = [named, ...(line.listedProductIds ?? []).map(byId).filter((p): p is ProductLite => !!p && !TRACEABLE_CATEGORIES.includes(p.category))]
    else {
      const g = line.genericId ?? named.genericId
      out = [named, ...live.filter((p) => p.id !== named.id && !!g && p.genericId === g && !TRACEABLE_CATEGORIES.includes(p.category))]
    }
  } else if (line.substitution === 'listed' && line.listedProductIds?.length) {
    out = line.listedProductIds.map(byId).filter((p): p is ProductLite => !!p)
  } else if (line.genericId) {
    const filed = live.filter((p) => p.genericId === line.genericId && !TRACEABLE_CATEGORIES.includes(p.category))
    const named = nameMatches(line, products).filter((p) => !p.genericId || p.genericId === line.genericId)
    out = [...filed, ...named.filter((p) => !filed.includes(p))]
  } else return nameMatches(line, products)
  out = [...new Set(out)]
  if (opts.only?.length) out = out.filter((p) => opts.only!.includes(p.id))
  if (opts.prefer) out = [...out.filter((p) => p.id === opts.prefer), ...out.filter((p) => p.id !== opts.prefer)]
  return out
}

/** v6: the dentist's usual product for a line, and whether they accept others (Settings > My usual products). */
export function preferenceFor(
  line: LineLite, prefs: { userId: string; genericId: string; productId: string; substitution: Substitution; listedProductIds?: string[] }[] | undefined, clinicianId: string | undefined,
): { prefer?: string; only?: string[] } {
  if (!line.genericId || !clinicianId || !prefs?.length || line.productId) return {}
  const p = prefs.find((x) => x.userId === clinicianId && x.genericId === line.genericId)
  if (!p) return {}
  if (p.substitution === 'exact') return { prefer: p.productId, only: [p.productId] }
  if (p.substitution === 'listed') return { prefer: p.productId, only: [p.productId, ...(p.listedProductIds ?? [])] }
  return { prefer: p.productId }
}

/** Build the seeded templates from the standard kits, taking each line's mode from the products it matches. */
export function standardKitTemplates(products: ProductLite[], practiceId: string): { templates: KitTemplate[]; unmatched: { treatment: string; match: string }[] } {
  const unmatched: { treatment: string; match: string }[] = []
  const templates = STANDARD_KITS.map((k): KitTemplate => ({
    id: `kit-${k.treatment.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, '')}`, practiceId, treatment: k.treatment, discipline: k.discipline, version: 1,
    lines: k.lines.map((l) => {
      const found = lineProducts(l, products)
      if (!found.length) unmatched.push({ treatment: k.treatment, match: l.match })
      const mode = lineModeFor(usageModeOf(found[0] ?? { category: 'consumable' })) ?? 'deduct'
      return { match: l.match, perCase: l.perCase, mode, ...(l.label ? { label: l.label } : {}), ...(l.category ? { category: l.category } : {}), ...(l.genericId ? { genericId: l.genericId, substitution: l.substitution } : {}) }
    }),
  }))
  return { templates, unmatched }
}

/** Every template line resolved to the products that satisfy it; lines that find nothing are reported, as in v3. */
export function resolveTemplates(templates: KitTemplate[], products: ProductLite[]): { products: Map<string, string[]>; unmatched: { treatment: string; match: string }[] } {
  const map = new Map<string, string[]>()
  const unmatched: { treatment: string; match: string }[] = []
  for (const t of templates) for (const l of t.lines) {
    const k = lineKey(l)
    if (!map.has(k)) map.set(k, lineProducts(l, products).map((p) => p.id))
    if (!map.get(k)!.length) unmatched.push({ treatment: t.treatment, match: l.match })
  }
  return { products: map, unmatched }
}

/** A line's identity: its match text, plus its category when it has one. */
export const lineKey = (l: Pick<KitTemplateLine, 'match'> & { category?: Category }) => `${l.match.toLowerCase()}${l.category ? `#${l.category}` : ''}`

/** Plain words for a line: its label, or its match text. */
export const lineLabel = (l: Pick<KitTemplateLine, 'match' | 'label'>) => l.label ?? l.match

/** The template for a treatment, if there is one. */
export const templateFor = (templates: KitTemplate[], treatment: string) => templates.find((t) => t.treatment === treatment)
