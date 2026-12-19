// v6: one product, everything about it on one screen: picture (and its right to be shown), clinical attributes,
// REF and GTINs by pack level, every supplier's offer per pack and per unit with source and date, the allowed
// equivalents, and where it is used. One primary action: for a dentist "Make this my usual"; for a manager "Add a photo".

import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { allowedProducts, describeGtins, LEVEL_LABEL, schemaById, SUBSTITUTION_LABEL } from '../lib/catalogue'
import { compareEquivalents } from '../lib/pricing'
import { lineProducts } from '../lib/kits'
import { PICTURE_ORIGIN_LABEL, addPracticePhoto } from '../lib/images'
import { setPreference } from '../lib/catalogueRepo'
import { useCan, useToast, useUser } from '../components/ui'
import { Title } from '../simple/kit'
import { ActionBar, Card } from '../ui/kit'
import { DemoTag, displayName, Pic, UnitPrice, usePictures } from '../ui/catalogue'
import { cue } from '../lib/feedback'
import { liveSearchLinks } from '../lib/supplierSearch'

export function ProductPage() {
  const { id = '' } = useParams()
  const user = useUser()
  const toast = useToast()
  const canPrefer = useCan('set_preferences')
  const canEdit = useCan('edit_catalogue')
  const [busy, setBusy] = useState(false)
  const data = useLiveQuery(async () => {
    const [product, products, generics, items, suppliers, sources, templates, prefs, makers] = await Promise.all([
      db.products.get(id), db.products.toArray(), db.genericItems.toArray(), db.supplierItems.toArray(), db.suppliers.toArray(),
      db.dataSources.toArray(), db.kitTemplates.toArray(), db.clinicianPreferences.toArray(), db.manufacturers.toArray(),
    ])
    return { product, products, generics, items, suppliers, sources, templates, prefs, makers }
  }, [id])
  const picture = usePictures()
  const now = useMemo(() => new Date().toISOString(), [])
  if (!data) return null
  const p = data.product
  if (!p) return <div className="screen"><Title back="/catalogue">Not found</Title></div>
  const generic = data.generics.find((g) => g.id === p.genericId)
  const schema = generic ? schemaById(generic.attributeSchemaId) : undefined
  const maker = data.makers.find((m) => m.id === p.manufacturerId)
  const pic = picture(p)
  const offers = compareEquivalents({ productId: p.id, substitution: 'exact', products: data.products, generics: data.generics, items: data.items, suppliers: data.suppliers, sources: data.sources, now })
  const equivalents = generic ? allowedProducts({ productId: p.id, genericId: generic.id, substitution: 'any_equivalent' }, data.products, data.generics).filter((x) => x.id !== p.id) : []
  const usedIn = data.templates.filter((t) => t.lines.some((l) => l.mode !== 'check' && lineProducts(l, data.products).some((x) => x.id === p.id)))
  const myPref = data.prefs.find((x) => x.userId === user?.id && x.genericId === p.genericId)
  const isMine = myPref?.productId === p.id
  const unit = generic?.clinicalUnit ?? p.unit

  async function makeUsual() {
    if (!generic) return
    setBusy(true)
    try {
      await setPreference({ genericId: generic.id, productId: p!.id, substitution: myPref?.substitution ?? (generic.defaultSubstitution === 'any_equivalent' ? 'any_equivalent' : 'exact') })
      cue('ok'); toast(`${displayName(p!)} is now your usual`)
    } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }

  async function addPhoto(file: File) {
    setBusy(true)
    try {
      await addPracticePhoto(p!.id, file, { confirmedOnlyStock: true })
      cue('ok'); toast('Photo added. Only this phone has it until sync.')
    } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="screen has-action" data-testid="product-page">
      <Title back="/catalogue" sub={[p.brand, maker && maker.name !== p.brand ? maker.name : undefined].filter(Boolean).join(' · ')}>{displayName(p)}</Title>
      <div className="product-hero">
        <Pic product={p} picture={pic} size={160} discipline={generic?.discipline} />
        <p className="pic-source">{PICTURE_ORIGIN_LABEL[pic.origin]}{pic.credit ? ` · ${pic.credit}` : ''}</p>
      </div>

      {generic ? <p className="s-note left">For: {generic.name} · {SUBSTITUTION_LABEL[generic.defaultSubstitution]} by default</p> : null}

      {schema && p.attributes ? (
        <dl className="kv" aria-label="Attributes">
          {schema.fields.filter((f) => p.attributes?.[f.key] !== undefined).map((f) => (
            <div key={f.key}><dt>{f.label}</dt><dd>{String(p.attributes![f.key])}{f.unit ?? ''}</dd></div>
          ))}
        </dl>
      ) : null}

      <dl className="kv" aria-label="Codes">
        {p.ref ? <div><dt>REF</dt><dd>{p.ref}</dd></div> : null}
        {(p.gtins ?? []).map((g) => <div key={g.gtin14}><dt>GTIN · {LEVEL_LABEL[g.level]}{g.level !== 'each' ? ` of ${g.unitsPerLevel}` : ''}</dt><dd>{g.gtin14}</dd></div>)}
        {!p.gtins?.length && p.gtin ? <div><dt>GTIN</dt><dd>{p.gtin}</dd></div> : null}
      </dl>
      {p.gtins?.length ? <p className="s-note left">{describeGtins(p.gtins)}{p.demo ? ' · demo codes, not real ones' : ''}</p> : null}

      <h2 className="s-h2">Prices</h2>
      {offers.length ? (
        <div className="s-list" data-testid="offers">
          {offers.map((o) => (
            <div key={o.item.id} className="v-card offer-row">
              <span className="v-card-text">
                <b>{o.supplier.name}</b>
                <small>{o.item.packDescription ?? `Pack of ${o.unitsPerPack}`} · £{(o.item.pricePence / 100).toFixed(2)} a pack{o.provenance.demo ? <> <DemoTag /></> : null}{o.item.inStock === false ? ' · out of stock' : ''}</small>
              </span>
              <UnitPrice pence={o.perUnitPence} unit={unit} provenance={o.provenance} />
            </div>
          ))}
        </div>
      ) : <p className="s-note">No supplier price yet. Prices come from your suppliers' price files or your invoices.</p>}

      <h2 className="s-h2">Check live prices</h2>
      <p className="s-note left">Opens each supplier's own website in a new tab. Sign in there to see your account price. The app does not read their sites for you.</p>
      <div className="s-list" data-testid="live-links">
        {liveSearchLinks(p, data.suppliers).map((l) => (
          <a key={l.supplierId} className="v-card live-link" href={l.href} target="_blank" rel="noopener noreferrer">
            <span className="v-card-text"><b>{l.name}</b><small>{l.note}</small></span>
            <span aria-hidden="true" className="live-arrow">↗</span>
          </a>
        ))}
      </div>

      {equivalents.length ? (
        <>
          <h2 className="s-h2">Equivalents</h2>
          <p className="s-note left">Same {generic?.name.toLowerCase()}. Used only where a dentist says "any equivalent is fine".</p>
          <div className="s-list">
            {equivalents.map((e) => {
              const full = data.products.find((x) => x.id === e.id)!
              return <Card key={e.id} to={`/product/${e.id}`} title={displayName(full)} sub={full.brand} pic={<Pic product={full} picture={picture(full)} size={48} />} />
            })}
          </div>
        </>
      ) : null}

      <h2 className="s-h2">Where it is used</h2>
      <p className="s-note left">{usedIn.length ? usedIn.map((t) => t.treatment).join(', ') : 'Not in any kit yet.'}{data.prefs.some((x) => x.productId === p.id) ? ` · usual product for ${data.prefs.filter((x) => x.productId === p.id).length} dentist${data.prefs.filter((x) => x.productId === p.id).length > 1 ? 's' : ''}` : ''}</p>
      {p.provenance && Object.keys(p.provenance).length ? <p className="s-note left">Details from: {[...new Set(Object.values(p.provenance))].map((id) => data.sources.find((s) => s.id === id)?.name ?? id).join(', ')}</p> : null}
      <Link to="/catalogue" className="link-btn">Back to the catalogue</Link>

      {canPrefer && generic && !isMine ? (
        <ActionBar label="Make this my usual" summary={generic.name} busy={busy} onClick={makeUsual} />
      ) : canEdit ? (
        <label className="action-bar">
          <span className="btn xl primary block action-main" role="button" aria-disabled={busy}>Add a photo<span className="action-sum">Only the product in view</span></span>
          <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void addPhoto(f); e.target.value = '' }} />
        </label>
      ) : null}
    </div>
  )
}
