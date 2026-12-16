// v6: the catalogue. Search by brand, REF, GTIN, supplier code or plain words; three rails for what needs a person
// ("Changes to check", "Imports", "Prices going stale"); one primary action, "Import a price file", which goes
// through the wizard (C2: nothing leaves staging until its source is approved). v5's direct CSV import is gone:
// it wrote prices with no source or date.

import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { useNavigate } from 'react-router-dom'
import { db } from '../lib/db'
import { searchProducts } from '../lib/catalogue'
import { compareEquivalents, priceProvenance } from '../lib/pricing'
import { useCan } from '../components/ui'
import { PriceChanges } from '../components/PriceChanges'
import { Icon, Title } from '../simple/kit'
import { ActionBar, Card, Rail, RailItem } from '../ui/kit'
import { DemoTag, displayName, Pic, UnitPrice, usePictures } from '../ui/catalogue'

const STATUS_WORD: Record<string, string> = { uploaded: 'Uploaded', parsed: 'Read', matched: 'Matched, to check', reviewed: 'Checked, ready to apply', applied: 'Applied', discarded: 'Discarded' }

export function Catalogue() {
  const canEdit = useCan('edit_catalogue')
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const data = useLiveQuery(async () => {
    const [products, items, suppliers, generics, sources, imports, open] = await Promise.all([
      db.products.toArray(), db.supplierItems.toArray(), db.suppliers.toArray(), db.genericItems.toArray(), db.dataSources.toArray(),
      db.catalogueImports.toArray(), db.matchSuggestions.where('status').equals('open').count(),
    ])
    return { products, items, suppliers, generics, sources, imports, open }
  }, [])
  const picture = usePictures()
  const now = useMemo(() => new Date().toISOString(), [])
  const live = useMemo(() => (data?.products ?? []).filter((p) => !p.archived && !p.mergedInto), [data])
  const shown = useMemo(() => {
    if (!data) return []
    if (q.trim().length >= 2) return searchProducts(q, live, data.items).slice(0, 40)
    // without a search: the branded catalogue first, then everything else, by name
    return [...live].sort((a, b) => Number(!!b.productLine) - Number(!!a.productLine) || a.name.localeCompare(b.name)).slice(0, 40)
  }, [q, live, data])
  if (!data) return null
  const stale = data.items.filter((i) => priceProvenance(i, now, data.sources).stale)
  const sName = (id?: string) => data.suppliers.find((s) => s.id === id)?.name ?? 'No supplier'
  const imports = [...data.imports].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6)

  return (
    <div className={`screen${canEdit ? ' has-action' : ''}`} data-testid="catalogue">
      <Title sub={`${live.length} products · ${data.items.length} supplier prices`}>Catalogue</Title>

      <Rail title="Changes to check" action={data.open ? <Link to="/catalogue/changes" className="link-btn">See all</Link> : undefined}>
        <RailItem>
          <Card to="/catalogue/changes" tone={data.open ? 'wait' : 'go'} title={data.open ? `${data.open} to check` : 'Nothing to check'}
            sub={data.open ? 'Possible matches and conflicts from imports. One at a time.' : 'Imports matched cleanly'} testId="rail-changes" />
        </RailItem>
        <RailItem>
          <Card to="/data-sources" title="Where prices come from" sub={`${data.sources.filter((s) => s.status === 'approved').length} approved · ${data.sources.filter((s) => s.real).length} waiting for Rohit`} />
        </RailItem>
      </Rail>

      {imports.length ? (
        <Rail title="Imports">
          {imports.map((i) => (
            <RailItem key={i.id}>
              <Card title={i.fileName} sub={`${sName(i.supplierId)} · ${STATUS_WORD[i.status]}${i.report ? ` · ${i.report.exact} matched` : ''}`} tone={i.status === 'applied' ? 'go' : i.status === 'discarded' ? undefined : 'wait'} />
            </RailItem>
          ))}
        </Rail>
      ) : null}

      <Rail title="Prices going stale">
        {stale.length ? stale.slice(0, 8).map((i) => {
          const p = data.products.find((x) => x.id === i.productId)
          const pv = priceProvenance(i, now, data.sources)
          return <RailItem key={i.id}><Card to={p ? `/product/${p.id}` : undefined} title={p ? displayName(p) : i.sku} sub={<>{sName(i.supplierId)} · {pv.text}{pv.demo ? <> <DemoTag /></> : null}</>} tone="wait" /></RailItem>
        }) : <RailItem><Card title="All prices are fresh" sub="Files: 90 days. Supplier portal: 30 days." tone="go" /></RailItem>}
      </Rail>

      <PriceChanges />

      <div className="search-box">
        <Icon name="search" size={24} />
        <input placeholder="Brand, REF, GTIN, supplier code or words" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the catalogue" />
      </div>
      <div className="s-list" data-testid="catalogue-list">
        {shown.map((p) => {
          const best = compareEquivalents({ productId: p.id, substitution: 'exact', products: data.products, generics: data.generics, items: data.items, suppliers: data.suppliers, sources: data.sources, now })[0]
          const unit = data.generics.find((g) => g.id === p.genericId)?.clinicalUnit ?? p.unit
          return (
            <Card key={p.id} to={`/product/${p.id}`} title={displayName(p)} sub={[p.brand, p.ref].filter(Boolean).join(' · ') || p.unit}
              pic={<Pic product={p} picture={picture(p)} size={56} />}
              right={best ? <UnitPrice pence={best.perUnitPence} unit={unit} provenance={best.provenance} /> : <small className="muted">No price</small>} />
          )
        })}
        {!shown.length ? <p className="s-note">Nothing matches "{q}". Try the brand, the REF or the supplier's code.</p> : null}
      </div>
      <p className="s-note">Prices come from your suppliers' own price files, the supplier portal or your invoices. The app never reads supplier websites.</p>

      {canEdit ? <ActionBar label="Import a price file" summary="CSV or tab-separated" onClick={() => nav('/catalogue/import')} /> : null}
    </div>
  )
}
