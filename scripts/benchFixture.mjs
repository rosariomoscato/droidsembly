// Preloaded by the offline CLI regression tests. No browser or office is started.
import fs from 'node:fs';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@playwright/test') return { url: import.meta.url, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

globalThis.fetch = async (url) => {
  if (url !== 'http://benchmark.invalid/api/state') throw new Error(`Unexpected fixture URL: ${url}`);
  return { json: async () => ({ repos: [{ id: 'demo', floor: 1 }], agents: [] }) };
};

let visits = 0;
const locator = {
  or: () => locator,
  first: () => locator,
  waitFor: async () => {},
  isVisible: async () => false,
  click: async () => {},
};

export const chromium = {
  launch: async () => ({
    newPage: async () => ({ evaluate: async () => 'fixture GPU', close: async () => {} }),
    newContext: async () => ({
      newPage: async () => ({
        addInitScript: async () => {},
        on: () => {},
        goto: async (url) => {
          if (url !== 'http://benchmark.invalid/?stats') throw new Error(`Unexpected fixture URL: ${url}`);
          visits++;
          if (visits === 2) {
            const out = process.argv[process.argv.indexOf('--out') + 1];
            console.log(`checkpoint: ${fs.existsSync(out) ? JSON.stringify(JSON.parse(fs.readFileSync(out, 'utf8'))) : 'missing'}`);
          }
          if (visits === Number(process.env.BENCH_FIXTURE_INTERRUPT_AT)) process.emit('SIGINT');
          if (visits >= Number(process.env.BENCH_FIXTURE_FAIL_AT ?? Infinity)) throw new Error('fixture visit failed');
        },
        getByRole: () => locator,
        waitForFunction: async () => {},
        evaluate: async (fn) => {
          const source = fn.toString();
          if (source.includes('swarmHitches?.clear')) return { decisions: 0 };
          if (source.includes('return { stamps:')) return { stamps: [0, 20, 40], readouts: [{ calls: 100, triangles: 200 }] };
          return null;
        },
      }),
      newCDPSession: async () => ({
        send: async (method) => method === 'Runtime.getHeapUsage' ? { usedSize: 50 * 2 ** 20 } : {},
        on: () => {},
      }),
      close: async () => {},
    }),
    close: async () => {},
  }),
};
