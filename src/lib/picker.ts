// v6 milestone 6: the "Which one?" variant picker, as a pure model the sheet renders.
// Chips move between sibling generic items (shade, size, needle); cards list the branded products for the chosen
// generic, the dentist's usual one first, each with its best per-unit price (with source and "Demo") and stock per site.

import { alwaysExact, schemaById, ATTRIBUTE_SCHEMAS } from './catalogue'
import { compareEquivalents, type EquivalentOffer } from './pricing'
import { deriveLevels, siteOf } from './stock'
import type { AttributeSchema, AttrValue, ClinicianPreference, DataSource, GenericItem, Location, Movement, Product, Substitution, Supplier, SupplierItem } from './types'

export interface Axis { keys: string[]; label: string; values: { text: string; genericId: string; on: boolean }[] }

export interface PickerCard {
  product: Product
  best?: EquivalentOffer
  sites: { name: string; qty: number }[]
  usual: boolean
}

export interface PickerModel {
  generic?: GenericItem
  axes: Axis[]
  cards: PickerCard[]
  /** C8: the "Any equivalent is fine" toggle shows only where it is allowed. */
  canAnyEquivalent: boolean
  /** What the toggle starts at: the dentist's own setting, else the generic's default. */
  startSubstitution: Substitution
  clinicalUnit?: string
}

const fmt = (v: AttrValue | undefined, unit?: string) => (v === undefined ? '' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : `${v}${unit ?? ''}`)

/** Attribute keys that differ between sibling generics, with keys that always change together merged into one axis. */
export function familyAxes(family: GenericItem[], current: GenericItem, schema?: AttributeSchema): Axis[] {
  if (family.length < 2) return []
  const keys = [...new Set(family.flatMap((g) => Object.keys(g.attributes)))]
    .filter((k) => family.every((g) => g.attributes[k] !== undefined) && new Set(family.map((g) => String(g.attributes[k]))).size > 1)
  const groups: string[][] = []
  for (const k of keys) {
    const g = groups.find((grp) => {
      const pairs = new Map<string, string>(), back = new Map<string, string>()
      return family.every((x) => {
        const a = String(x.attributes[grp[0]]), b = String(x.attributes[k])
        if ((pairs.has(a) && pairs.get(a) !== b) || (back.has(b) && back.get(b) !== a)) return false
        pairs.set(a, b); back.set(b, a); return true
      })
    })
    if (g) g.push(k); else groups.push([k])
  }
  const field = (k: string) => schema?.fields.find((f) => f.key === k)
  return groups.map((grp) => {
    const label = field(grp[0])?.label.replace(/ (shape|size)$/i, '') ?? grp[0]
    const text = (g: GenericItem) => grp.map((k) => fmt(g.attributes[k], field(k)?.unit)).join(' · ')
    const seen = new Map<string, string>()
    for (const g of family) {
      const t = text(g)
      if (seen.has(t)) continue
      // the sibling that keeps every other axis as it is now, if there is one
      const keep = family.find((x) => text(x) === t && keys.filter((k) => !grp.includes(k)).every((k) => x.attributes[k] === current.attributes[k]))
      seen.set(t, (keep ?? g).id)
    }
    const values = [...seen].map(([t, genericId]) => ({ text: t, genericId, on: t === text(current) }))
    values.sort((a, b) => a.text.localeCompare(b.text, 'en', { numeric: true }))
    return { keys: grp, label, values }
  })
}

export interface PickerInput {
  genericId: string
  userId?: string
  products: Product[]
  generics: GenericItem[]
  items: SupplierItem[]
  suppliers: Supplier[]
  preferences: ClinicianPreference[]
  movements: Movement[]
  locations: Location[]
  sources?: Pick<DataSource, 'id' | 'priceFreshDays'>[]
  schemas?: AttributeSchema[]
  now: string
}

export function pickerModel(input: PickerInput): PickerModel {
  const generic = input.generics.find((g) => g.id === input.genericId)
  if (!generic) return { axes: [], cards: [], canAnyEquivalent: false, startSubstitution: 'exact' }
  const schema = schemaById(generic.attributeSchemaId, input.schemas ?? ATTRIBUTE_SCHEMAS)
  const family = generic.family ? input.generics.filter((g) => g.family === generic.family) : [generic]
  const pref = input.preferences.find((p) => p.userId === input.userId && p.genericId === generic.id)
  const live = input.products.filter((p) => p.genericId === generic.id && !p.archived && !p.mergedInto)
  const sites = input.locations.filter((l) => l.kind === 'site')
  const levels = deriveLevels(input.movements)
  const perSite = new Map<string, number>()
  for (const [k, v] of levels) {
    if (v <= 0) continue
    const [loc, pid] = k.split('|')
    const s = siteOf(input.locations, loc)
    if (s) perSite.set(`${pid}|${s}`, (perSite.get(`${pid}|${s}`) ?? 0) + v)
  }
  const cards = live.map((product): PickerCard => {
    const offers = compareEquivalents({ productId: product.id, substitution: 'exact', products: input.products, generics: input.generics, items: input.items, suppliers: input.suppliers, sources: input.sources, now: input.now })
    return { product, best: offers[0], sites: sites.map((s) => ({ name: s.name, qty: perSite.get(`${product.id}|${s.id}`) ?? 0 })), usual: pref?.productId === product.id }
  })
  cards.sort((a, b) => Number(b.usual) - Number(a.usual) || (a.best?.perUnitPence ?? Infinity) - (b.best?.perUnitPence ?? Infinity) || a.product.name.localeCompare(b.product.name))
  const canAnyEquivalent = !alwaysExact(generic.category) && live.length > 1
  const startSubstitution: Substitution = !canAnyEquivalent ? 'exact' : pref ? pref.substitution : generic.defaultSubstitution === 'any_equivalent' ? 'any_equivalent' : 'exact'
  return { generic, axes: familyAxes(family, generic, schema), cards, canAnyEquivalent, startSubstitution, clinicalUnit: generic.clinicalUnit }
}
