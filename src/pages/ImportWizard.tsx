// v6: import a price file, one step per screen: supplier > where the file came from > file > columns > first 20 rows >
// match report > apply. Rows sit in staging until their source is approved (C2). Nothing here reads a website (C1).

import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { detectDelimiter, FIELD_LABEL, guessMapping, RICH_FIELDS, splitDelimited, stripBom, type ColumnMapping, type ParseResult, type RichField } from '../lib/catalogueImport'
import { parseOffThread } from '../lib/parseOffThread'
import { applyImport, mappingFits, mappingTemplateFor, matchImport, reviewImport, saveMappingTemplate, stageRows, startImport, WAITING_FOR_SOURCE } from '../lib/catalogueRepo'
import { useCan, useToast } from '../components/ui'
import { Title } from '../simple/kit'
import { ActionBar, Card } from '../ui/kit'
import { DemoTag } from '../ui/catalogue'
import { cue } from '../lib/feedback'
import type { CatalogueImport, DataSource } from '../lib/types'

type Step = 'supplier' | 'source' | 'file' | 'mapping' | 'preview' | 'report' | 'done'
const STEPS: Step[] = ['supplier', 'source', 'file', 'mapping', 'preview', 'report']
const SHOWN_FIELDS: RichField[] = ['sku', 'description', 'manufacturer', 'brand', 'ref', 'gtin', 'gtinLevel', 'packDescription', 'unitsPerPack', 'price', 'listPrice', 'vatRate']

export const SOURCE_STATUS_WORD: Record<DataSource['status'], string> = {
  approved: 'Approved', waiting_approval: 'Waiting for approval', waiting_for_rohit: 'Waiting for Rohit', withdrawn: 'Withdrawn', expired: 'Expired',
}

export function ImportWizard() {
  const nav = useNavigate()
  const toast = useToast()
  const canEdit = useCan('edit_catalogue')
  const [step, setStep] = useState<Step>('supplier')
  const [supplierId, setSupplierId] = useState<string>()
  const [sourceId, setSourceId] = useState<string>()
  const [file, setFile] = useState<{ name: string; text: string }>()
  const [mapping, setMapping] = useState<ColumnMapping>({})
  const [fromTemplate, setFromTemplate] = useState(false)
  const [parsed, setParsed] = useState<ParseResult>()
  const [progress, setProgress] = useState<string>()
  const [imp, setImp] = useState<CatalogueImport>()
  const [busy, setBusy] = useState(false)
  const data = useLiveQuery(async () => {
    const [suppliers, sources] = await Promise.all([db.suppliers.toArray(), db.dataSources.toArray()])
    return { suppliers, sources }
  }, [])
  const source = data?.sources.find((s) => s.id === sourceId)
  const head = useMemo(() => (file ? splitDelimited(stripBom(file.text).split(/\r?\n/).slice(0, 1).join('\n'), detectDelimiter(file.text))[0] ?? [] : []), [file])

  // a saved mapping for this supplier and source maps the next file by itself
  useEffect(() => {
    if (!file || !sourceId) return
    mappingTemplateFor(supplierId, sourceId).then((t) => {
      if (t && mappingFits(t, head)) { setMapping(t.mapping as ColumnMapping); setFromTemplate(true) } else { setMapping(guessMapping(head)); setFromTemplate(false) }
    })
  }, [file, sourceId, supplierId, head])

  if (!canEdit) return <div className="screen"><Title back="/catalogue">Import a price file</Title><p className="s-note">Only managers and owners import price files.</p></div>
  if (!data) return null
  const at = STEPS.indexOf(step)
  const sources = data.sources.filter((s) => (supplierId ? s.supplierId === supplierId : !s.supplierId) && s.kind !== 'licensed_feed' && s.id !== 'ds-real-eudamed')
  const sName = data.suppliers.find((s) => s.id === supplierId)?.name ?? 'No supplier'

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true)
    try { return await fn() } catch (e) { cue('error'); toast((e as Error).message); return undefined } finally { setBusy(false) }
  }

  async function readMapping() {
    if (!file) return
    await run(async () => {
      const t0 = performance.now()
      const r = await parseOffThread(file.text, { mapping }, (done, total) => setProgress(`${done.toLocaleString('en-GB')} of ${total.toLocaleString('en-GB')} rows`))
      setProgress(`Read ${r.rows.length.toLocaleString('en-GB')} rows in ${((performance.now() - t0) / 1000).toFixed(1)} s`)
      setParsed(r)
      await saveMappingTemplate({ supplierId, dataSourceId: sourceId!, headers: r.headers, mapping: r.mapping, delimiter: r.delimiter, pricesInPence: r.pricesInPence })
      setStep('preview')
    })
  }

  async function match() {
    if (!parsed || !file) return
    await run(async () => {
      const i = await startImport({ dataSourceId: sourceId!, supplierId, fileName: file.name, format: source?.kind === 'public_udi' ? 'gudid' : source?.kind === 'invoice' ? 'invoice' : 'supplier_file' })
      await stageRows(i.id, parsed.rows, parsed.errors)
      setImp(await matchImport(i.id))
      setStep('report')
    })
  }

  async function apply() {
    if (!imp) return
    const r = await run(async () => { await reviewImport(imp.id, []); return applyImport(imp.id) })
    if (r) { cue('ok'); toast(`${r.offers} prices updated`); setStep('done') }
  }

  const title = { supplier: 'Which supplier?', source: 'Where is the file from?', file: 'Choose the file', mapping: 'Check the columns', preview: 'First 20 rows', report: 'Match report', done: 'Done' }[step]
  const backTo = () => (at > 0 ? setStep(STEPS[at - 1]) : nav('/catalogue'))

  return (
    <div className="screen has-action" data-testid={`import-${step}`}>
      <Title sub={step !== 'done' ? `Step ${at + 1} of ${STEPS.length}` : undefined}>{title}</Title>
      {step !== 'done' ? <button type="button" className="link-btn left" onClick={backTo}>Back</button> : null}

      {step === 'supplier' ? (
        <div className="s-list">
          {data.suppliers.map((s) => <Card key={s.id} title={s.name} sub={`${data.sources.filter((x) => x.supplierId === s.id).length} source(s)`} onClick={() => { setSupplierId(s.id); setStep('source') }} />)}
          <Card title="No supplier" sub="A public device registry file, e.g. AccessGUDID" onClick={() => { setSupplierId(undefined); setStep('source') }} />
        </div>
      ) : null}

      {step === 'source' ? (
        <div className="s-list">
          <p className="s-note left">Every file needs a recorded source: who gave it, how they gave permission, and what it may be used for.</p>
          {sources.map((s) => (
            <Card key={s.id} title={s.name} tone={s.status === 'approved' ? 'go' : 'wait'} sub={`${SOURCE_STATUS_WORD[s.status]} · ${s.permission}`} onClick={() => { setSourceId(s.id); setStep('file') }} />
          ))}
          {!sources.length ? <p className="s-note">No source recorded for {sName}. Add one on <Link to="/data-sources">Data sources</Link> first.</p> : null}
        </div>
      ) : null}

      {step === 'file' ? (
        <div className="stack">
          {source && source.status !== 'approved' ? <p className="s-card tone-wait" role="status">{WAITING_FOR_SOURCE}. You can read and match the file; its rows stay in staging.</p> : null}
          <label className="xl block btn file-btn">
            {file ? `${file.name} chosen` : 'Choose a CSV or tab-separated file'}
            <input type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" hidden data-testid="import-file-input"
              onChange={async (e) => { const f = e.target.files?.[0]; if (f) setFile({ name: f.name, text: await f.text() }); e.target.value = '' }} />
          </label>
          <p className="s-note">Excel files: save as CSV first. (.xlsx is not read yet: it needs a new library, which needs Rohit's OK.)</p>
        </div>
      ) : null}

      {step === 'mapping' ? (
        <div className="stack">
          {fromTemplate ? <p className="s-note left">Columns mapped from last time's file from this source.</p> : null}
          <dl className="kv map-list">
            {SHOWN_FIELDS.map((f) => (
              <div key={f}>
                <dt>{FIELD_LABEL[f]}{f === 'sku' ? ' (needed)' : ''}</dt>
                <dd>
                  <select aria-label={FIELD_LABEL[f]} value={mapping[f] ?? ''} onChange={(e) => setMapping((m) => ({ ...m, [f]: e.target.value === '' ? undefined : Number(e.target.value) }))}>
                    <option value="">Not in this file</option>
                    {head.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                  </select>
                </dd>
              </div>
            ))}
          </dl>
          {RICH_FIELDS.filter((f) => !SHOWN_FIELDS.includes(f) && mapping[f] !== undefined).length ? <p className="s-note left">Also found: {RICH_FIELDS.filter((f) => !SHOWN_FIELDS.includes(f) && mapping[f] !== undefined).map((f) => FIELD_LABEL[f]).join(', ')}. Image links are kept as text only.</p> : null}
          {progress ? <p className="s-note" role="status">{progress}</p> : null}
        </div>
      ) : null}

      {step === 'preview' && parsed ? (
        <div className="stack">
          <p className="s-note left">{parsed.rows.length.toLocaleString('en-GB')} rows read{parsed.errors.length ? `, ${parsed.errors.length} with problems (listed below)` : ''}. {progress}</p>
          <div className="table-scroll">
            <table className="preview-table" data-testid="preview">
              <thead><tr><th>Code</th><th>Description</th><th>REF</th><th>GTIN</th><th>Pack</th><th>Price</th></tr></thead>
              <tbody>
                {parsed.rows.slice(0, 20).map((r) => (
                  <tr key={r.rowNo}><td>{r.sku}</td><td>{r.description}</td><td>{r.ref ?? ''}</td><td>{r.gtin ?? ''}</td><td>{r.unitsPerPack ?? ''}</td>
                    <td className="num">{r.pricePence !== undefined ? `£${(r.pricePence / 100).toFixed(2)}` : ''}{source?.demo && r.pricePence !== undefined ? <> <DemoTag /></> : null}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          {parsed.errors.length ? <details><summary>{parsed.errors.length} rows with problems</summary><ul>{parsed.errors.slice(0, 50).map((e) => <li key={e.rowNo}>Row {e.rowNo}: {e.message}</li>)}</ul></details> : null}
        </div>
      ) : null}

      {step === 'report' && imp?.report ? (
        <div className="stack" data-testid="match-report">
          <dl className="kv report">
            <div><dt>Matched for sure</dt><dd>{imp.report.exact.toLocaleString('en-GB')}</dd></div>
            <div><dt>· by GTIN</dt><dd>{imp.report.byGtin.toLocaleString('en-GB')}</dd></div>
            <div><dt>· by maker and REF</dt><dd>{imp.report.byRef.toLocaleString('en-GB')}</dd></div>
            <div><dt>· a box or case of a known product</dt><dd>{imp.report.packOf.toLocaleString('en-GB')}</dd></div>
            <div><dt>· by this supplier's code</dt><dd>{imp.report.skuHistory.toLocaleString('en-GB')}</dd></div>
            <div><dt>Possible matches to check</dt><dd>{imp.report.suggested.toLocaleString('en-GB')}</dd></div>
            <div><dt>Conflicts to check</dt><dd>{imp.report.conflicts.toLocaleString('en-GB')}</dd></div>
            <div><dt>New to the catalogue</dt><dd>{imp.report.new.toLocaleString('en-GB')}</dd></div>
            <div><dt>Rows with problems</dt><dd>{imp.report.errors.toLocaleString('en-GB')}</dd></div>
          </dl>
          <p className="s-note left">Possible matches and conflicts are never applied by themselves: they wait in <Link to="/catalogue/changes">Changes to check</Link>. New products are added only when someone chooses them.</p>
          {source?.status !== 'approved' ? <p className="s-card tone-wait" role="status">{WAITING_FOR_SOURCE}. The rows stay in staging.</p> : null}
        </div>
      ) : null}

      {step === 'done' ? (
        <div className="stack"><p className="s-lead">Prices updated, each with its source and date.</p><Link to="/catalogue" className="btn xl block">Back to the catalogue</Link></div>
      ) : null}

      {step === 'file' ? <ActionBar label="Next: check the columns" disabled={!file} onClick={() => setStep('mapping')} /> : null}
      {step === 'mapping' ? <ActionBar label="Read the file" summary={file?.name} busy={busy} disabled={mapping.sku === undefined} onClick={readMapping} /> : null}
      {step === 'preview' ? <ActionBar label="Match with the catalogue" busy={busy} disabled={!parsed?.rows.length} onClick={match} /> : null}
      {step === 'report' ? (
        source?.status === 'approved'
          ? <ActionBar label={`Apply ${imp?.report?.exact.toLocaleString('en-GB') ?? 0} matched prices`} busy={busy} onClick={apply} />
          : <ActionBar label="Keep in staging" summary="Waiting for approval" onClick={() => nav('/catalogue')} />
      ) : null}
    </div>
  )
}
