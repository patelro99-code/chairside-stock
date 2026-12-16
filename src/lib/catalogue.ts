// v6: the four-layer catalogue, as pure functions.
//   generic item (the clinical need) > product (a branded variant) > pack (GTIN per level) > supplier offer (price, source, date)
// Nothing here touches the database: tests call these directly, and repo/catalogueRepo do the writes.

import { isValidGtin, toGtin14 } from './gs1'
import { TRACEABLE_CATEGORIES } from './kits'
import type {
  AttrValue, AttributeSchema, Category, GenericItem, GtinLevel, Product, ProductGtin, Substitution, SupplierItem,
} from './types'

// ---------- attribute schemas: only 'clinical' fields decide equivalence (C8) ----------

const f = (key: string, label: string, type: 'text' | 'number' | 'enum' | 'bool', clinical: boolean, extra: { unit?: string; options?: string[] } = {}) => ({ key, label, type, clinical, ...extra })

/**
 * The seeded schemas. Which fields are "clinical" is a judgement a dentist should confirm: here, a field is clinical
 * when changing it changes what the clinician is doing (shade, absorbability, size), and not clinical when it is a
 * packaging or convenience detail (net weight, thread length within a range, dyed or undyed).
 */
export const ATTRIBUTE_SCHEMAS: AttributeSchema[] = [
  { id: 'schema-composite', name: 'Composite', fields: [
    f('shade', 'Shade', 'text', true), f('shadeSystem', 'Shade system', 'text', false), f('opacity', 'Opacity', 'enum', true, { options: ['enamel', 'body', 'dentine', 'opaque', 'universal'] }),
    f('viscosity', 'Viscosity', 'enum', true, { options: ['packable', 'universal', 'flowable'] }), f('delivery', 'Delivery', 'enum', true, { options: ['compule', 'syringe'] }),
    f('netWeightG', 'Net weight', 'number', false, { unit: 'g' }),
  ] },
  { id: 'schema-suture', name: 'Suture', fields: [
    f('material', 'Material', 'text', true), f('absorbable', 'Absorbable', 'bool', true), f('filament', 'Filament', 'enum', true, { options: ['mono', 'braided'] }),
    f('usp', 'USP size', 'text', true), f('needleShape', 'Needle shape', 'text', true), f('needlePoint', 'Needle point', 'text', true),
    f('needleLengthMm', 'Needle length', 'number', true, { unit: 'mm' }), f('threadLengthCm', 'Thread length', 'number', false, { unit: 'cm' }), f('dyed', 'Dyed', 'bool', false),
  ] },
  { id: 'schema-endo-file', name: 'Endo file', fields: [
    f('system', 'System', 'text', false), f('size', 'ISO size', 'number', true), f('taper', 'Taper', 'text', true), f('lengthMm', 'Length', 'number', true, { unit: 'mm' }),
  ] },
  { id: 'schema-needle', name: 'Needle', fields: [f('gauge', 'Gauge', 'number', true, { unit: 'G' }), f('lengthMm', 'Length', 'number', true, { unit: 'mm' })] },
  { id: 'schema-bur', name: 'Bur', fields: [f('isoShape', 'ISO shape', 'text', true), f('isoSize', 'ISO size', 'text', true), f('shank', 'Shank', 'enum', true, { options: ['FG', 'RA', 'HP'] })] },
  { id: 'schema-anaesthetic', name: 'Local anaesthetic', fields: [
    f('drug', 'Drug', 'text', true), f('strength', 'Strength', 'text', true), f('vasoconstrictor', 'Vasoconstrictor', 'text', true), f('cartridgeMl', 'Cartridge', 'number', true, { unit: 'ml' }),
  ] },
  { id: 'schema-impression', name: 'Impression material', fields: [f('material', 'Material', 'text', true), f('viscosity', 'Viscosity', 'text', true), f('setting', 'Setting', 'enum', true, { options: ['regular', 'fast'] })] },
  { id: 'schema-cement', name: 'Cement', fields: [f('type', 'Type', 'text', true), f('delivery', 'Delivery', 'text', true)] },
  { id: 'schema-implant', name: 'Implant', fields: [
    f('system', 'System', 'text', true), f('platform', 'Platform', 'text', true), f('diameterMm', 'Diameter', 'number', true, { unit: 'mm' }), f('lengthMm', 'Length', 'number', true, { unit: 'mm' }),
  ] },
]

export const schemaById = (id: string, schemas: AttributeSchema[] = ATTRIBUTE_SCHEMAS) => schemas.find((s) => s.id === id)

/** Problems with a set of attribute values against a schema: unknown keys, wrong types, values outside an enum. */
export function attributeProblems(attrs: Record<string, AttrValue> | undefined, schema: AttributeSchema): string[] {
  const out: string[] = []
  for (const [k, v] of Object.entries(attrs ?? {})) {
    const field = schema.fields.find((x) => x.key === k)
    if (!field) { out.push(`${k} is not a ${schema.name.toLowerCase()} attribute`); continue }
    if (field.type === 'number' && typeof v !== 'number') out.push(`${field.label} should be a number`)
    if (field.type === 'bool' && typeof v !== 'boolean') out.push(`${field.label} should be yes or no`)
    if ((field.type === 'text' || field.type === 'enum') && typeof v !== 'string') out.push(`${field.label} should be text`)
    if (field.type === 'enum' && field.options && typeof v === 'string' && !field.options.includes(v)) out.push(`${field.label} "${v}" is not one of ${field.options.join(', ')}`)
  }
  return out
}

// ---------- identifiers ----------

/** Manufacturer REF as printed → normalised: upper case, spaces, dots, hyphens and slashes removed. */
export const normRef = (ref: string) => ref.toUpperCase().replace(/[\s.\-/_]/g, '')

/** Every GTIN-14 a product carries: its main gtin and each pack level. */
export function gtinListOf(p: Pick<Product, 'gtin' | 'gtins'>): string[] {
  const all = [p.gtin, ...(p.gtins ?? []).map((g) => g.gtin14)].filter((g): g is string => !!g).map(toGtin14)
  return [...new Set(all)]
}

/** Keep the derived fields in step: gtinList for the index, refNorm from ref, and gtin equal to the 'each' level when known. */
export function normaliseProduct<T extends Product>(p: T): T {
  const each = p.gtins?.find((g) => g.level === 'each')
  const out: T = { ...p }
  if (each && !out.gtin) out.gtin = each.gtin14
  if (out.ref) out.refNorm = normRef(out.ref)
  const list = gtinListOf(out)
  if (list.length) out.gtinList = list
  return out
}

/** The level and unit count a scanned GTIN stands for on a product. The main gtin with no level row is one unit. */
export function gtinLevelOf(p: Pick<Product, 'gtin' | 'gtins'>, gtin: string): { level: GtinLevel; units: number } | undefined {
  const g14 = toGtin14(gtin)
  const row = p.gtins?.find((g) => toGtin14(g.gtin14) === g14)
  if (row) return { level: row.level, units: row.unitsPerLevel }
  if (p.gtin && toGtin14(p.gtin) === g14) return { level: 'each', units: 1 }
  return undefined
}

/** GTIN-14 validation for imports: an invalid check digit is an error, never silently fixed. */
export function checkGtin(raw: string | undefined): { gtin14?: string; error?: string } {
  if (!raw) return {}
  const digits = raw.replace(/\s/g, '')
  if (!/^\d{8}$|^\d{12,14}$/.test(digits)) return { error: `"${raw}" is not a GTIN (8, 12, 13 or 14 digits)` }
  if (!isValidGtin(digits)) return { error: `GTIN ${digits} has a wrong check digit` }
  return { gtin14: toGtin14(digits) }
}

/** Demo GTINs use the invented prefix 509900 (the seed's own), after the GTIN-14 indicator digit. Any other prefix in seed data is a mistake. */
export const DEMO_GTIN_PREFIX = '509900'
export const isDemoGtin = (g: string) => toGtin14(g).slice(1, 7) === DEMO_GTIN_PREFIX

// ---------- substitution (C8) ----------

/** Implants, components, biomaterials and medicines are always exact, whatever a person sets (as v3's noSubstituteCategories, plus medicines). */
export const ALWAYS_EXACT: Category[] = ['implant', 'component', 'biomaterial', 'medicine', 'emergency_drug']
export const alwaysExact = (category: Category) => ALWAYS_EXACT.includes(category) || TRACEABLE_CATEGORIES.includes(category)

/** The substitution actually in force: the asked-for one, unless the category forces exact. */
export function effectiveSubstitution(asked: Substitution | undefined, category: Category | undefined): Substitution {
  if (category && alwaysExact(category)) return 'exact'
  return asked ?? 'exact'
}

/** Two products are clinically equivalent when they meet the same generic with the same values for every clinical field. */
export function clinicallyEquivalent(a: Pick<Product, 'genericId' | 'attributes'>, b: Pick<Product, 'genericId' | 'attributes'>, schema?: AttributeSchema): boolean {
  if (!a.genericId || a.genericId !== b.genericId) return false
  if (!schema) return true
  for (const field of schema.fields.filter((x) => x.clinical)) {
    const va = a.attributes?.[field.key], vb = b.attributes?.[field.key]
    if (va === undefined && vb === undefined) continue
    if (va !== vb) return false
  }
  return true
}

type Lite = Pick<Product, 'id' | 'name' | 'category' | 'archived' | 'genericId' | 'attributes'> & { mergedInto?: string }

/**
 * The products that may satisfy a need (a request, a kit line, a reorder), in order of preference.
 * exact: only the named product. listed: the named product, then the listed ones. any_equivalent: the named product,
 * then every live product of the same generic with the same clinical attributes. Never across generics.
 */
export function allowedProducts(
  need: { productId?: string; genericId?: string; substitution?: Substitution; listedProductIds?: string[] },
  products: Lite[], generics: Pick<GenericItem, 'id' | 'attributeSchemaId' | 'attributes' | 'category'>[] = [], schemas: AttributeSchema[] = ATTRIBUTE_SCHEMAS,
): Lite[] {
  const live = products.filter((p) => !p.archived && !p.mergedInto)
  const named = need.productId ? live.find((p) => p.id === need.productId) : undefined
  const generic = generics.find((g) => g.id === (need.genericId ?? named?.genericId))
  const category = named?.category ?? generic?.category
  const sub = effectiveSubstitution(need.substitution, category)
  if (sub === 'exact') return named ? [named] : []
  if (sub === 'listed') {
    const ids = [need.productId, ...(need.listedProductIds ?? [])].filter((x): x is string => !!x)
    return [...new Set(ids)].map((id) => live.find((p) => p.id === id)).filter((p): p is Lite => !!p && (p.id === need.productId || !alwaysExact(p.category)))
  }
  // any equivalent: same generic, same clinical values (as the named product, or as the generic's fixed values)
  if (!generic) return named ? [named] : []
  const schema = schemaById(generic.attributeSchemaId, schemas)
  const ref = named ?? { genericId: generic.id, attributes: generic.attributes }
  const same = live.filter((p) => p.genericId === generic.id && !alwaysExact(p.category) && clinicallyEquivalent(ref, p, schema) && fitsGeneric(p, generic, schema))
  return named ? [named, ...same.filter((p) => p.id !== named.id)] : same
}

/** A product meets its generic when it agrees with every clinically fixed value the generic states. */
export function fitsGeneric(p: Pick<Product, 'attributes'>, g: Pick<GenericItem, 'attributes'>, schema?: AttributeSchema): boolean {
  for (const [k, v] of Object.entries(g.attributes)) {
    const clinical = schema?.fields.find((x) => x.key === k)?.clinical ?? true
    if (!clinical) continue
    if (p.attributes?.[k] !== undefined && p.attributes[k] !== v) return false
  }
  return true
}

export const SUBSTITUTION_LABEL: Record<Substitution, string> = {
  exact: 'Only this one', listed: 'One of a list', any_equivalent: 'Any equivalent is fine',
}

// ---------- price per clinical unit ----------

/** Units of the product in one supplier pack. v6 unitsPerPack wins; older rows use packQty. */
export const unitsPerPack = (i: Pick<SupplierItem, 'packQty' | 'unitsPerPack'>) => Math.max(1, i.unitsPerPack ?? i.packQty ?? 1)

/** Price per clinical unit, pence ex VAT. */
export const pricePerUnit = (i: Pick<SupplierItem, 'pricePence' | 'packQty' | 'unitsPerPack'>) => i.pricePence / unitsPerPack(i)

// ---------- search across brand, REF, GTIN, SKU and plain words ----------

/** "4-0 vicryl" finds Vicryl 4-0 whatever the order of the words; a GTIN, REF or SKU finds its product. */
export function searchProducts<T extends Pick<Product, 'id' | 'name' | 'brand' | 'productLine' | 'variantLabel' | 'ref' | 'refNorm' | 'gtin' | 'gtinList' | 'archived'>>(
  q: string, products: T[], items: Pick<SupplierItem, 'productId' | 'sku'>[] = [],
): T[] {
  const s = q.trim().toLowerCase()
  if (!s) return []
  const digits = s.replace(/\s/g, '')
  if (/^\d{8,14}$/.test(digits)) {
    const g = toGtin14(digits)
    const hit = products.filter((p) => gtinListOf(p).includes(g))
    if (hit.length) return hit
  }
  const skuHit = new Set(items.filter((i) => i.sku.toLowerCase() === s).map((i) => i.productId))
  const rn = normRef(s)
  const words = s.split(/\s+/).filter(Boolean)
  const score = (p: T) => {
    if (skuHit.has(p.id)) return 100
    if (p.refNorm && rn.length >= 4 && p.refNorm === rn) return 90
    const hay = [p.name, p.brand, p.productLine, p.variantLabel, p.ref].filter(Boolean).join(' ').toLowerCase()
    return words.every((w) => hay.includes(w)) ? 10 + (hay.startsWith(words[0]) ? 1 : 0) : 0
  }
  return products.filter((p) => !p.archived).map((p) => [p, score(p)] as const).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].name.localeCompare(b[0].name)).map(([p]) => p)
}

export const LEVEL_LABEL: Record<GtinLevel, string> = { each: 'Each', inner: 'Inner pack', pack: 'Box', case: 'Case' }

/** "Each · Box of 20 · Case of 200" */
export const describeGtins = (gtins: ProductGtin[] = []) => gtins.map((g) => (g.level === 'each' ? 'Each' : `${LEVEL_LABEL[g.level]} of ${g.unitsPerLevel}`)).join(' · ')
