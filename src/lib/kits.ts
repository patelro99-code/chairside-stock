// Surgical kits per treatment type, and resolving each kit line's "match" text to catalogue products.
// A line matched by several products (e.g. "sutures": 4-0 PTFE or 5-0 resorbable) is satisfied by any of them.

import type { Product } from './types'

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
