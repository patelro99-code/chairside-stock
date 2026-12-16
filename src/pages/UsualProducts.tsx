// v6: Settings > My usual products. For each need (composite A2, 4-0 suture...), the dentist's usual brand and how
// strict they are: only this one, one of a list, or any equivalent. Implants, components, biomaterials and medicines
// are always "only this one" (C8). Kits take the usual product first, and never one the dentist has not allowed.

import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { alwaysExact, SUBSTITUTION_LABEL } from '../lib/catalogue'
import { setPreference } from '../lib/catalogueRepo'
import { useCan, useToast, useUser } from '../components/ui'
import { Title } from '../simple/kit'
import { Card, Chip, ChipRow } from '../ui/kit'
import { displayName, Pic, usePictures } from '../ui/catalogue'
import { VariantPicker, type PickedVariant } from '../ui/VariantPicker'
import { cue } from '../lib/feedback'
import type { Substitution } from '../lib/types'

export function UsualProducts() {
  const user = useUser()
  const toast = useToast()
  const can = useCan('set_preferences')
  const [picking, setPicking] = useState<{ genericId: string; productId?: string }>()
  const data = useLiveQuery(async () => {
    const [generics, products, prefs] = await Promise.all([db.genericItems.toArray(), db.products.toArray(), db.clinicianPreferences.toArray()])
    return { generics, products, prefs }
  }, [])
  const picture = usePictures()
  const mine = useMemo(() => (data?.prefs ?? []).filter((p) => p.userId === user?.id), [data, user?.id])
  if (!can) return <div className="screen"><Title back="/settings">My usual products</Title><p className="s-note">For dentists: which brand you normally use.</p></div>
  if (!data) return null
  // the needs that have more than one brand to choose from
  const choosable = data.generics.filter((g) => data.products.filter((p) => p.genericId === g.id && !p.archived && !p.mergedInto).length > 1)

  async function save(genericId: string, productId: string, substitution: Substitution) {
    try { await setPreference({ genericId, productId, substitution }); cue('ok'); toast('Saved') } catch (e) { cue('error'); toast((e as Error).message) }
  }

  return (
    <div className="screen" data-testid="usual-products">
      <Title back="/settings" sub="Kits use these first. Nurses only bring what you allow.">My usual products</Title>
      <div className="s-list">
        {choosable.map((g) => {
          const pref = mine.find((p) => p.genericId === g.id)
          const prod = data.products.find((p) => p.id === pref?.productId)
          const exactOnly = alwaysExact(g.category)
          return (
            <Card key={g.id} title={g.name} sub={prod ? displayName(prod) : 'No usual brand yet'} pic={prod ? <Pic product={prod} picture={picture(prod)} size={48} /> : undefined}
              right={<button type="button" className="small" onClick={() => setPicking({ genericId: g.id, productId: prod?.id })}>{prod ? 'Change' : 'Choose'}</button>}>
              {prod ? (
                exactOnly ? <p className="s-note left">{SUBSTITUTION_LABEL.exact}: always for this kind of item.</p> : (
                  <ChipRow label={`How strict for ${g.name}`}>
                    {(['exact', 'any_equivalent'] as Substitution[]).map((sub) => (
                      <Chip key={sub} on={pref!.substitution === sub} onClick={() => save(g.id, prod.id, sub)}>{SUBSTITUTION_LABEL[sub]}</Chip>
                    ))}
                  </ChipRow>
                )
              ) : null}
            </Card>
          )
        })}
      </div>
      <VariantPicker open={!!picking} genericId={picking?.genericId} startProductId={picking?.productId} userId={user?.id} onClose={() => setPicking(undefined)}
        onPick={(v: PickedVariant) => { void save(v.genericId, v.productId, v.substitution); setPicking(undefined) }} />
    </div>
  )
}
