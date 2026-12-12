// Preloaded by the offline CLI regression tests. No browser or office is started.
import fs from 'node:fs';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { PassThrough } from 'node:stream';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@playwright/test') return { url: import.meta.url, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const owned = process.env.BENCH_FIXTURE_OWNED === '1';
const base = owned ? 'http://127.0.0.1:19439' : 'http://benchmark.invalid';
const out = process.argv[process.argv.indexOf('--out') + 1];
const setup = ['HOME', 'PORT', 'HOST', 'DEMO', 'DEMO_FLOORS', 'DEMO_AGENTS', 'PREVIEW_PORT'];
const exists = fs.existsSync;
fs.existsSync = (file) => (owned && String(file).endsWith(path.join('dist', 'index.html'))) || exists(file);
childProcess.spawn = (command, args, options) => {
  if (!owned || command !== process.execPath || !args.includes('server/index.ts') || !args.includes('--demo')) {
    throw new Error('unexpected fixture child process');
  }
  const keys = setup.flatMap((name) => [`DROIDSEMBLY_${name}`, `SWARM_${name}`]);
  console.log(`office fixture: ${JSON.stringify({ args, env: Object.fromEntries(keys.map((key) => [key, options.env[key]])) })}`);
  const child = Object.assign(new EventEmitter(), { pid: 987123, exitCode: null, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough() });
  queueMicrotask(() => {
    if (process.env.BENCH_FIXTURE_DEMO_EXITS === '1') {
      child.exitCode = 0;
      child.stdout.end();
      child.emit('exit', 0);
    } else {
      child.stdout.write(`Droidsembly on ${base}  (DEMO`);
      child.stdout.end(' MODE: fixture)\n');
    }
  });
  child.stderr.end();
  return child;
};
const realSpawnSync = childProcess.spawnSync;
function stopOffice() {
  console.log('fixture office stopped');
  return true;
}
childProcess.spawnSync = (command, args, options) => {
  if (command === 'git') return realSpawnSync(command, args, options);
  if (owned && command === 'taskkill' && args.includes('987123')) {
    stopOffice();
    return { status: 0 };
  }
  throw new Error('unexpected fixture command');
};
process.kill = (pid, signal) => {
  if (owned && pid === -987123 && signal === 'SIGTERM') return stopOffice();
  throw new Error('unexpected fixture process termination');
};
const rename = fs.renameSync;
const write = fs.writeFileSync;
fs.renameSync = (from, to) => {
  if (to === out && visits && process.env.BENCH_FIXTURE_RENAME_FAIL === '1') throw new Error('fixture rename failed');
  return rename(from, to);
};
fs.writeFileSync = (file, ...args) => {
  if (String(file).endsWith('.cpuprofile') && process.env.BENCH_FIXTURE_PROFILE_FAIL === '1') throw new Error('fixture profile export failed');
  return write(file, ...args);
};
syncBuiltinESMExports();

globalThis.fetch = async (url) => {
  if (url !== `${base}/api/state`) throw new Error(`Unexpected fixture URL: ${url}`);
  if (owned) console.log('fixture office state requested');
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
          if (url !== `${base}/?stats`) throw new Error(`Unexpected fixture URL: ${url}`);
          visits++;
          if (visits === 2) {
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
        send: async (method) => {
          if (method === 'Runtime.getHeapUsage') return { usedSize: 50 * 2 ** 20 };
          if (method === 'Profiler.stop') return { profile: { visit: visits } };
          return {};
        },
        on: () => {},
      }),
      close: async () => {
        console.log('fixture context closed');
        if (process.env.BENCH_FIXTURE_CONTEXT_FAIL === '1') throw new Error('fixture context close failed');
      },
    }),
    close: async () => {
      console.log('fixture browser closed');
      if (process.env.BENCH_FIXTURE_BROWSER_FAIL === '1') throw new Error('fixture browser close failed');
    },
  }),
};
