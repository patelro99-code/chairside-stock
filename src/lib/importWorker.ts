// v6: parse a large price file off the main thread, in chunks, posting progress. The page never freezes.
/// <reference lib="webworker" />
import { parseInChunks, type ParseOptions } from './catalogueImport'

self.onmessage = async (ev: MessageEvent<{ text: string; opts: ParseOptions }>) => {
  const result = await parseInChunks(ev.data.text, { ...ev.data.opts, onProgress: (done, total) => (self as unknown as Worker).postMessage({ type: 'progress', done, total }) })
  ;(self as unknown as Worker).postMessage({ type: 'done', result })
}
