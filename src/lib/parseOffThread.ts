// v6: run the richer parser in a Web Worker when there is one; otherwise the same chunked parse on this thread.
import { parseInChunks, type ParseOptions, type ParseResult } from './catalogueImport'

export function parseOffThread(text: string, opts: ParseOptions, onProgress?: (done: number, total: number) => void): Promise<ParseResult> {
  if (typeof Worker === 'undefined') return parseInChunks(text, { ...opts, onProgress })
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./importWorker.ts', import.meta.url), { type: 'module' })
    w.onmessage = (ev: MessageEvent<{ type: 'progress'; done: number; total: number } | { type: 'done'; result: ParseResult }>) => {
      if (ev.data.type === 'progress') onProgress?.(ev.data.done, ev.data.total)
      else { w.terminate(); resolve(ev.data.result) }
    }
    w.onerror = (e) => { w.terminate(); parseInChunks(text, { ...opts, onProgress }).then(resolve, () => reject(e)) }
    w.postMessage({ text, opts })
  })
}
