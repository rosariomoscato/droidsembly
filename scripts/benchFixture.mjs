// Preloaded by the offline CLI regression tests. No browser or office is started.
import fs from 'node:fs';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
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
let office;
let officeHome;
let announced = false;
let portReleased = false;
const fixturePhase = process.env.BENCH_FIXTURE_PHASE;
fs.existsSync = (file) => (owned && String(file).endsWith(path.join('dist', 'index.html'))) || exists(file);
childProcess.spawn = (command, args, options) => {
  if (!owned || command !== process.execPath || !args.includes('server/index.ts') || !args.includes('--demo')) {
    throw new Error('unexpected fixture child process');
  }
  const keys = setup.flatMap((name) => [`DROIDSEMBLY_${name}`, `SWARM_${name}`]);
  console.log(`office fixture: ${JSON.stringify({ args, env: Object.fromEntries(keys.map((key) => [key, options.env[key]])) })}`);
  const child = office = Object.assign(new EventEmitter(), { pid: 987123, exitCode: null, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough() });
  officeHome = options.env.SWARM_HOME;
  queueMicrotask(() => {
    if (process.env.BENCH_FIXTURE_DEMO_EXITS === '1') {
      finishOffice();
    } else {
      child.stdout.write('\n  🏢 Droidsembly 0.5.0-beta.2 on http://localhost:19439  (DEMO');
      // Exercise a startup poll between the chunks, with no valid readiness yet.
      setTimeout(() => {
        announced = true;
        child.stdout.end(' MODE: fake GitHub + fake agents)\n');
        if (fixturePhase === 'banner') setTimeout(() => { if (!stateRequested) finishOffice(); }, 1200).unref();
      }, 20);
    }
  });
  return child;
};
const realSpawnSync = childProcess.spawnSync;
function finishOffice(code = 0, signal = null) {
  office.exitCode = code;
  office.signalCode = signal;
  office.stdout.end();
  office.stderr.end();
  office.emit('exit', code, signal);
  office.emit('close', code, signal);
}
function stopOffice() {
  console.log('fixture office stopped');
  setImmediate(finishOffice);
  return true;
}
childProcess.spawnSync = (command, args, options) => {
  if (command === 'git') return realSpawnSync(command, args, options);
  if (owned && command === 'taskkill' && args.includes('987123')) {
    if (fixturePhase === 'taskkill-failed') {
      setImmediate(finishOffice);
      return { status: 1 };
    }
    stopOffice();
    return { status: 0 };
  }
  throw new Error('unexpected fixture command');
};
net.createServer = () => Object.assign(new EventEmitter(), {
  listen(port, host, listening) {
    if (port !== 19439 || host !== '127.0.0.1' || (office.exitCode === null && office.signalCode === null)) throw new Error('fixture release checked before office exit');
    portReleased = true;
    console.log('fixture port released');
    listening();
  },
  close: (callback) => callback(),
});
const rm = fs.rmSync;
fs.rmSync = (file, options) => {
  if (file === officeHome) {
    console.log(`fixture home removed: exit=${office.exitCode}, released=${portReleased}`);
    if (fixturePhase === 'taskkill-failed') throw new Error('fixture home removed after failed taskkill');
  }
  return rm(file, options);
};
process.kill = (pid, signal) => {
  if (owned && pid === -987123 && signal === 'SIGTERM') return stopOffice();
  throw new Error('unexpected fixture process termination');
};
const rename = fs.renameSync;
const write = fs.writeFileSync;
fs.renameSync = (from, to) => {
  if (to === out && visits && process.env.BENCH_FIXTURE_RENAME_FAIL === '1') throw new Error('fixture rename failed');
  if (owned && to === out && JSON.parse(fs.readFileSync(from, 'utf8')).status === 'complete') {
    console.log(`fixture complete published: exit=${office.exitCode}, released=${portReleased}`);
  }
  return rename(from, to);
};
fs.writeFileSync = (file, ...args) => {
  if (String(file).endsWith('.cpuprofile') && fixturePhase === 'profile-write') interrupt();
  if (String(file).endsWith('.cpuprofile') && process.env.BENCH_FIXTURE_PROFILE_FAIL === '1') throw new Error('fixture profile export failed');
  return write(file, ...args);
};
syncBuiltinESMExports();

let stateRequested = false;
globalThis.fetch = async (url) => {
  if (url !== `${base}/api/state`) throw new Error(`Unexpected fixture URL: ${url}`);
  if (owned) {
    if (!announced) console.log('fixture premature state request');
    stateRequested = true;
    console.log('fixture office state requested');
  }
  return { json: async () => ({ repos: [{ id: 'demo', floor: 1 }], agents: [] }) };
};

function interrupt() {
  const report = JSON.parse(fs.readFileSync(out, 'utf8'));
  console.log(`fixture checkpoint before signal: ${report.completedVisits}`);
  process.emit('SIGINT');
  return new Promise(() => {});
}

let visits = 0;
const stampsByVisit = JSON.parse(process.env.BENCH_FIXTURE_STAMPS ?? 'null');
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
          if (source.includes('return { stamps:')) return {
            stamps: stampsByVisit?.[visits - 1] ?? [0, 20, 40],
            readouts: [{ calls: stampsByVisit ? visits * 100 : 100, triangles: 200 }],
          };
          return null;
        },
      }),
      newCDPSession: async () => ({
        send: async (method) => {
          if (method === 'Runtime.getHeapUsage') return { usedSize: 50 * 2 ** 20 };
          if (method === 'Profiler.stop') {
            if (fixturePhase === 'profile-stop') return new Promise((resolve) => setImmediate(() => resolve(interrupt())));
            return { profile: { visit: visits } };
          }
          return {};
        },
        on: () => {},
      }),
      close: async () => {
        if (fixturePhase === 'context-close') return interrupt();
        if (fixturePhase === 'demo-exits-after-sample') finishOffice();
        if (fixturePhase === 'demo-signaled-after-sample') finishOffice(null, 'SIGTERM');
        console.log('fixture context closed');
        if (process.env.BENCH_FIXTURE_CONTEXT_FAIL === '1') throw new Error('fixture context close failed');
      },
    }),
    close: async () => {
      if (fixturePhase === 'browser-pending') {
        console.log('fixture browser close pending');
        await new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
        console.log(`fixture browser close settled: released=${portReleased}`);
      }
      console.log('fixture browser closed');
      if (process.env.BENCH_FIXTURE_BROWSER_FAIL === '1') throw new Error('fixture browser close failed');
    },
  }),
};
