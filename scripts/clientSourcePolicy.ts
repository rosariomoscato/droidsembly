import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { setImmediate as yieldLoop } from 'node:timers/promises';

// Keep the original notifier test's extension set and forbidden-expression semantics.
const sourceFile = /\.(tsx?|js|html|json|webmanifest)$/;
const forbidden = /secrets\.json|push\.json|from '(\.\.\/)+server\//;

/** Scan actual files, including untracked/hidden ones, not a git index or cached result.
 * Dirents avoid per-entry stat calls during recursive enumeration. This test-only
 * driver reads eight small files per turn, yielding between batches. Fresh
 * synchronous reads avoid the promise/threadpool round trips that dominated
 * the Windows scan; yielding keeps deadline timers observable during the scan.
 * Cancellation is only for a caller that has already failed its deadline.
 * No cache, extension exclusions, sampled files or altered policy expressions.
 */
export interface SourceScanObservation {
  phase: 'enumeration' | 'selection' | 'file' | 'yield';
  ms: number;
  entries?: number;
  file?: string;
  characters?: number;
  readMs?: number;
  checkMs?: number;
}

export async function scanClientSources(root: string, observe?: (event: SourceScanObservation) => void, signal?: AbortSignal): Promise<{ files: string[]; violations: string[] }> {
  signal?.throwIfAborted();
  const started = observe ? performance.now() : 0;
  const entries = fs.readdirSync(root, { recursive: true, withFileTypes: true });
  observe?.({ phase: 'enumeration', ms: performance.now() - started, entries: entries.length });
  const selection = observe ? performance.now() : 0;
  // Do not silently lose coverage if a future source tree introduces symlinks.
  // Fail closed instead of traversing arbitrary external trees or skipping them.
  if (entries.some(entry => entry.isSymbolicLink())) throw new Error('Client source-policy scan requires a tree without symbolic links.');
  const files = entries.map(entry => path.relative(root, path.join(entry.parentPath, entry.name))).filter(file => sourceFile.test(file)).sort();
  observe?.({ phase: 'selection', ms: performance.now() - selection, entries: files.length });
  const violations: string[] = [];
  for (let index = 0; index < files.length; index++) {
    signal?.throwIfAborted();
    const file = files[index], readAt = observe ? performance.now() : 0;
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const checkAt = observe ? performance.now() : 0;
    if (forbidden.test(text)) violations.push(file);
    if (observe) {
      const end = performance.now();
      // Publish completed work before yielding, so a test timeout can report it.
      observe({ phase: 'file', file, characters: text.length, readMs: checkAt - readAt, checkMs: end - checkAt, ms: end - readAt });
    }
    if ((index + 1) % 8 === 0 && index + 1 < files.length) {
      const yieldAt = observe ? performance.now() : 0;
      await yieldLoop(undefined, { signal });
      observe?.({ phase: 'yield', ms: performance.now() - yieldAt });
    }
  }
  return { files, violations: violations.sort() };
}

/** Summarize completed work, including partial progress when the test times out. */
export function summarizeSourceScan(observations: readonly SourceScanObservation[]) {
  const files = observations.filter(event => event.phase === 'file');
  const selection = observations.find(event => event.phase === 'selection');
  return {
    enumeration: observations.find(event => event.phase === 'enumeration'),
    selection,
    completedFiles: files.length,
    complete: selection !== undefined && files.length === selection.entries,
    completedFilesSha256: createHash('sha256').update(JSON.stringify(files.map(event => event.file).sort())).digest('hex'),
    totalReadMs: files.reduce((sum, event) => sum + (event.readMs ?? 0), 0),
    totalCheckMs: files.reduce((sum, event) => sum + (event.checkMs ?? 0), 0),
    totalYieldMs: observations.filter(event => event.phase === 'yield').reduce((sum, event) => sum + event.ms, 0),
    slowestFiles: [...files].sort((a, b) => b.ms - a.ms).slice(0, 15),
  };
}
