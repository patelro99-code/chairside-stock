// v6: "Which one?" A bottom sheet for picking the exact branded product: chips for shade, size or needle,
// a card per brand (usual one first) with picture, price per unit (with "Demo") and stock per site, and the
// "Any equivalent is fine" toggle where the dentist may allow it (never for implants, components, biomaterials, medicines).

import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { pickerModel } from '../lib/picker'
import { ActionBar, BottomSheet, Chip, ChipRow } from './kit'
import { displayName, Pic, StockDots, UnitPrice, usePictures } from './catalogue'
import type { Discipline, Substitution } from '../lib/types'

export interface PickedVariant { productId: string; genericId: string; substitution: Substitution }

export function VariantPicker({ open, genericId: startGeneric, startProductId, userId, onClose, onPick }: {
  open: boolean; genericId?: string; startProductId?: string; userId?: string; onClose: () => void; onPick: (v: PickedVariant) => void
}) {
  const [genericId, setGenericId] = useState(startGeneric)
  const [chosen, setChosen] = useState<string | undefined>(startProductId)
  const [anyOk, setAnyOk] = useState<boolean>()
  useEffect(() => { if (open) { setGenericId(startGeneric); setChosen(startProductId); setAnyOk(undefined) } }, [open, startGeneric, startProductId])
  const raw = useLiveQuery(async () => {
    if (!open) return undefined
    const [products, generics, items, suppliers, preferences, movements, locations, sources] = await Promise.all([
      db.products.toArray(), db.genericItems.toArray(), db.supplierItems.toArray(), db.suppliers.toArray(), db.clinicianPreferences.toArray(),
      db.movements.toArray(), db.locations.toArray(), db.dataSources.toArray(),
    ])
    return { products, generics, items, suppliers, preferences, movements, locations, sources }
  }, [open])
  const model = useMemo(() => (raw && genericId ? pickerModel({ ...raw, genericId, userId, now: new Date().toISOString() }) : undefined), [raw, genericId, userId])
  const picture = usePictures(() => (model?.generic?.discipline ?? 'other') as Discipline | 'other')
  // the first card is the usual (or cheapest) one: chosen by default when the chips move to another generic
  useEffect(() => { if (model && !model.cards.some((c) => c.product.id === chosen)) setChosen(model.cards[0]?.product.id) }, [model, chosen])
  if (!open) return null
  const anyEquivalent = model?.canAnyEquivalent ? (anyOk ?? model.startSubstitution === 'any_equivalent') : false
  const pickedCard = model?.cards.find((c) => c.product.id === chosen)
  return (
    <BottomSheet open={open} onClose={onClose} title="Which one?" testId="variant-picker"
      footer={model && pickedCard ? (
        <ActionBar inline label={`Add ${displayName(pickedCard.product)}`} summary={anyEquivalent ? 'or any equivalent' : 'only this one'}
          onClick={() => onPick({ productId: pickedCard.product.id, genericId: model.generic!.id, substitution: anyEquivalent ? 'any_equivalent' : 'exact' })} />
      ) : undefined}>
      {!model ? null : (
        <>
          {model.generic ? <p className="s-note left">{model.generic.name}</p> : null}
          {model.axes.map((a) => (
            <ChipRow key={a.keys.join('+')} label={a.label}>
              {a.values.map((v) => <Chip key={v.text} on={v.on} onClick={() => setGenericId(v.genericId)}>{v.text}</Chip>)}
            </ChipRow>
          ))}
          <div className="variant-list" role="radiogroup" aria-label="Brand">
            {model.cards.map((c) => (
              <button key={c.product.id} type="button" role="radio" aria-checked={c.product.id === chosen}
                className={`variant-card${c.product.id === chosen ? ' on' : ''}`} onClick={() => setChosen(c.product.id)} data-testid="variant-card">
                <Pic product={c.product} picture={picture(c.product)} size={72} discipline={model.generic?.discipline} />
                <span className="variant-text">
                  <b>{displayName(c.product)}</b>
                  <small>{c.product.brand ?? 'Unbranded'}{c.usual ? ' · your usual' : ''}</small>
                  {c.best ? <UnitPrice pence={c.best.perUnitPence} unit={model.clinicalUnit} provenance={c.best.provenance} testId="variant-price" /> : <small>No supplier price yet</small>}
                  <StockDots sites={c.sites} />
                </span>
              </button>
            ))}
            {!model.cards.length ? <p className="s-note">No brands in the catalogue for this yet.</p> : null}
          </div>
          {model.canAnyEquivalent ? (
            <button type="button" className={`switch-row${anyEquivalent ? ' on' : ''}`} aria-pressed={anyEquivalent} onClick={() => setAnyOk(!anyEquivalent)} data-testid="any-equivalent">
              <span><b>Any equivalent is fine</b><small>The nurse may bring another brand with the same {model.axes.map((a) => a.label.toLowerCase()).join(' and ') || 'specification'}</small></span>
              <span className="switch" aria-hidden="true"><span /></span>
            </button>
          ) : model.generic ? <p className="s-note">Only this exact one will be brought.</p> : null}
        </>
      )}
    </BottomSheet>
  )
}
