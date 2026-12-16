// v6 (C7): "Catalogue changes to check". One decision per screen: a possible match or a conflict from an import,
// with the reasons in plain words. Nothing is merged or applied without a person saying so, and a merge can be undone.

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { decideSuggestion, undoMerge } from '../lib/catalogueRepo'
import { useCan, useToast } from '../components/ui'
import { Title } from '../simple/kit'
import { ActionBar, Card, EmptyState } from '../ui/kit'
import { DemoTag, displayName, Pic, usePictures } from '../ui/catalogue'
import { cue } from '../lib/feedback'
import type { SuggestionKind } from '../lib/types'

const KIND_TITLE: Record<SuggestionKind, string> = {
  fuzzy: 'Is this the same product?', conflict_gtin: 'Barcode conflict', conflict_ref: 'REF conflict', conflict_pack: 'Pack size conflict',
  conflict_price: 'Price looks wrong', merge: 'Possible duplicate',
}

export function CatalogueChanges() {
  const toast = useToast()
  const canEdit = useCan('edit_catalogue')
  const canUndo = useCan('undo_merge')
  const [busy, setBusy] = useState(false)
  const data = useLiveQuery(async () => {
    const open = (await db.matchSuggestions.where('status').equals('open').toArray()).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    const s = open[0]
    const [entry, product, source, merges, suppliers, products] = await Promise.all([
      s?.entryId ? db.catalogueEntries.get(s.entryId) : undefined, s?.productId ? db.products.get(s.productId) : undefined,
      s?.entryId ? db.catalogueEntries.get(s.entryId).then((e) => (e ? db.dataSources.get(e.dataSourceId) : undefined)) : undefined,
      db.productAliases.toArray(), db.suppliers.toArray(), db.products.toArray(),
    ])
    return { left: open.length, s, entry, product, source, merges: merges.filter((m) => !m.undoneAt).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5), suppliers, pname: (id: string) => products.find((x) => x.id === id)?.name ?? id }
  }, [])
  const picture = usePictures()
  if (!data) return null
  const { s, entry, product } = data

  async function decide(d: 'accept' | 'reject') {
    if (!s) return
    setBusy(true)
    try { await decideSuggestion(s.id, d); cue('ok') } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }

  const isFuzzy = s?.kind === 'fuzzy'
  return (
    <div className={`screen${s && canEdit ? ' has-action' : ''}`} data-testid="changes">
      <Title back="/catalogue" sub={data.left ? `${data.left} to check · one at a time` : undefined}>Changes to check</Title>
      {!s ? (
        <EmptyState art="shelf" title="Nothing to check">Possible matches and conflicts from price files show here, one at a time.</EmptyState>
      ) : (
        <div className="stack">
          <h2 className="s-h2">{KIND_TITLE[s.kind]}</h2>
          {entry ? (
            <Card title={entry.description} sub={[data.suppliers.find((x) => x.id === entry.supplierId)?.name, entry.sku && `code ${entry.sku}`, entry.ref && `REF ${entry.ref}`, entry.gtin14 && `GTIN ${entry.gtin14}`, entry.unitsPerPack && `${entry.unitsPerPack} per pack`].filter(Boolean).join(' · ')}
              right={entry.pricePence !== undefined ? <span className="unit-price"><b>£{(entry.pricePence / 100).toFixed(2)}</b>{data.source?.demo ? <> <DemoTag /></> : null}</span> : undefined} testId="change-row">
              <p className="s-note left">From the file: {data.source?.name ?? 'unknown source'}, row {entry.rowNo}</p>
            </Card>
          ) : null}
          {product ? (
            <Card to={`/product/${product.id}`} title={displayName(product)} sub={[product.brand, product.ref && `REF ${product.ref}`].filter(Boolean).join(' · ') || 'In your catalogue'} pic={<Pic product={product} picture={picture(product)} size={56} />} />
          ) : null}
          <ul className="reasons">{s.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
          {s.score !== undefined ? <p className="s-note left">How alike: {Math.round(s.score * 100)}%. Below 100% a person always decides.</p> : null}
          {canEdit ? <button type="button" className="xl block" disabled={busy} onClick={() => decide('reject')}>{isFuzzy ? 'No, keep them separate' : 'Keep the row aside to look into'}</button> : null}
        </div>
      )}

      {data.merges.length ? (
        <>
          <h2 className="s-h2">Recent merges</h2>
          <div className="s-list">
            {data.merges.map((m) => (
              <Card key={m.id} title={`${data.pname(m.dropId)} → ${data.pname(m.keepId)}`} sub={`Merged ${m.at.slice(0, 10)}`}
                right={canUndo ? <button type="button" className="small" onClick={async () => { try { await undoMerge(m.id); cue('ok'); toast('Merge undone') } catch (e) { toast((e as Error).message) } }}>Undo</button> : undefined} />
            ))}
          </div>
        </>
      ) : null}
      <Link to="/catalogue" className="link-btn">Back to the catalogue</Link>

      {s && canEdit ? <ActionBar label={isFuzzy ? 'Yes, the same product' : 'The catalogue is right: skip this row'} busy={busy} onClick={() => decide('accept')} /> : null}
    </div>
  )
}
