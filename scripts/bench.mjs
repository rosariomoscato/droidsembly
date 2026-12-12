#!/usr/bin/env node
// The scale benchmark (#228): boots a demo office headless (the big company by default, 10 floors of 15 people),
// visits the lobby and three floors, and writes what each costs to a JSON report: frame rate, frame-time p95, draw
// calls, triangles, JS heap, live audio nodes and websocket traffic. Run `npm run build` first. `--help` for options.
// `--route <seconds>` walks around each floor instead of standing still (the board, the coffee corner, the windows,
// desks, back and forth, with world events going off) and reports the hitches the office recorded (#294).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { officeOverrides } from '../bin/environment.js';
import { assertPortReleased } from './smokeRestart.mjs';
import { cpuStats, eventType, floorsToVisit, frameStats, median, medianRun, parseReadout, portProblem, routeTour, writeReport, wsStats, yawTo } from './benchSteps.mjs';

const HELP = `
  node scripts/bench.mjs [options]       (after npm run build)

    --floors <n> --agents <n>   the demo company to boot (default 10 and 15)
    --standard                  the usual two-floor demo instead
    --url <http://host:port>    measure an office that's already running instead of booting one
    --port <n>                  port for the office it boots (default BENCH_PORT or 4398)
    --visit 0,1,5,10            floors to measure (0 is the lobby; default the lobby, 1, the middle and the top)
    --seconds <n>               measuring time per visit (default 10), after --warmup <n> (default 6)
    --settle <n>                seconds the office works before the first visit (default 20)
    --runs <n>                  visits per floor; the report keeps every run and their medians (default 1)
    --route <seconds>           walk a route around the floor for this long instead of standing still (e.g. 180):
                                the measuring time is the route's, and the report lists the hitches recorded
    --gpu                       the real GPU (ANGLE d3d11 / metal / gl) instead of SwiftShader; --angle <name> picks one
    --size 1280x720             the browser's viewport
    --scale <n>                 the screen's pixel ratio (default 1; 1.5 or 2 to let the adaptive resolution work)
    --throttle <n>              slow the page's CPU down n times (Chrome's CPU throttling), like a slower machine
    --gfx low|medium|high|auto  the graphics preset to measure with, where the office has one
    --visitors <n>              the demo's fake visitors walking about the floor you're on (shared presence)
    --browser <path>            a Chromium to use instead of Playwright's (or BENCH_CHROMIUM)
    --profile                   record a CPU profile of each measured window (.cpuprofile beside the report)
    --label <text>              a name for this run, kept in the report ("before", "after")
    --out <file>                where the JSON report goes (default a file in the temp folder)
                                checkpointed after each visit; status is incomplete until all visits succeed.
                                Visits without a valid frame interval retain diagnostics but are excluded from medians.
                                Visits with measured metrics and a profile/cleanup error count in both totals.
                                plannedVisits is null until the office answers. Failed/interrupted runs exit nonzero.
                                Forced kills cannot save an in-flight visit; power loss may also lose buffered writes.
`;

const { values } = parseArgs({
  options: {
    floors: { type: 'string', default: '10' },
    agents: { type: 'string', default: '15' },
    standard: { type: 'boolean' },
    url: { type: 'string' },
    port: { type: 'string', default: process.env.BENCH_PORT || '4398' },
    visit: { type: 'string' },
    seconds: { type: 'string', default: '10' },
    warmup: { type: 'string', default: '6' },
    settle: { type: 'string', default: '20' },
    runs: { type: 'string', default: '1' },
    route: { type: 'string', default: '0' },
    gpu: { type: 'boolean' },
    angle: { type: 'string' },
    size: { type: 'string', default: '1280x720' },
    scale: { type: 'string', default: '1' },
    throttle: { type: 'string', default: '1' },
    gfx: { type: 'string' },
    visitors: { type: 'string', default: '0' },
    browser: { type: 'string', default: process.env.BENCH_CHROMIUM },
    label: { type: 'string', default: '' },
    profile: { type: 'boolean' },
    out: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
});
if (values.help) {
  console.log(HELP);
  process.exit(0);
}

const root = path.resolve(import.meta.dirname, '..');
const num = (v) => Number(v);
const [width, height] = values.size.split('x').map(num);
const angle = values.angle ?? (values.gpu ? (process.platform === 'win32' ? 'd3d11' : process.platform === 'darwin' ? 'metal' : 'gl') : 'swiftshader');
const route = num(values.route);
const seconds = route > 0 ? route : num(values.seconds);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).stdout?.trim() ?? '';

// ---------- the office ----------

let server = null;
let serverClosed;
let officeLogClosed;
let officeCleanup;
let home = null;
let stopping = false;
let demoReady = false;
let spawnError = null;
let base = values.url?.replace(/\/$/, '');
function startOffice() {
  if (base) return;
  const port = num(values.port);
  const problem = portProblem(port);
  if (problem) throw new Error(`--port: ${problem}. Pick another (your reserved port, or BENCH_PORT).`);
  if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) throw new Error('dist/ is missing: run npm run build first.');
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cubefarm-bench-'));
  const scale = values.standard ? [] : ['--floors', values.floors, '--agents', values.agents];
  base = `http://127.0.0.1:${port}`;
  const env = officeOverrides(process.env, {
    SWARM_HOME: home,
    SWARM_PORT: String(port),
    SWARM_HOST: '127.0.0.1',
    SWARM_DEMO: '1',
  });
  for (const key of Object.keys(env)) {
    if (/^(SWARM|DROIDSEMBLY)_(DEMO_FLOORS|DEMO_AGENTS|PREVIEW_PORT)$/i.test(key)) delete env[key];
  }
  server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts', '--demo', ...scale], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32', // its own process group, so stopping it takes its children too
  });
  serverClosed = new Promise((resolve) => server.once('close', (code, signal) => resolve({ code, signal })));
  server.on('error', (err) => { spawnError = err; });
  let pending = '';
  server.stdout.setEncoding('utf8');
  server.stdout.on('data', (data) => {
    const lines = (pending + data).split('\n');
    pending = lines.pop();
    for (const line of lines) {
      if (!line.includes(`on http://localhost:${port}  (DEMO MODE: fake GitHub + fake agents`)) continue;
      demoReady = true;
      process.stdout.write(`office:${line}\n`);
    }
  });
  // The office's own output goes to a log beside its state, so the report stays readable; it's printed if it fails.
  const log = fs.createWriteStream(path.join(home, 'office.log'));
  server.stdout.pipe(log, { end: false });
  server.stderr.pipe(log, { end: false });
  server.once('close', () => log.end());
  officeLogClosed = finished(log).then(() => null, (err) => err);
  server.on('exit', (code) => code && !stopping && console.error(`the office exited with code ${code}:\n${fs.readFileSync(path.join(home, 'office.log'), 'utf8').slice(-4000)}`));
}

function requestServerStop() {
  if (!server?.pid || stopping || server.exitCode !== null || server.signalCode !== null) return false;
  stopping = true;
  if (process.platform === 'win32') {
    const result = spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true });
    if (result.error || result.status !== 0) throw result.error ?? new Error(`could not stop demo office (taskkill exit ${result.status})`);
  } else {
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch (err) {
      if (err.code === 'ESRCH') return false;
      throw err;
    }
  }
  return true;
}

async function closeOffice() {
  const stopRequested = requestServerStop();
  const exit = await serverClosed;
  if (demoReady) await assertPortReleased(num(values.port));
  const logError = await officeLogClosed;
  if (logError) throw logError;
  if (home) fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  if (demoReady && !stopRequested) {
    const reason = exit.signal ? `signal ${exit.signal}` : `code ${exit.code}`;
    throw new Error(`demo office exited before stop was requested (${reason})`);
  }
}

function stopOffice() {
  return officeCleanup ??= closeOffice();
}

process.on('exit', () => {
  try {
    requestServerStop();
  } catch (err) {
    console.error(err);
    if (!process.exitCode) process.exitCode = 1;
  }
});

async function officeState() {
  return fetch(`${base}/api/state`)
    .then((r) => r.json())
    .catch(() => null);
}

// ---------- one visit ----------

async function enterOffice(page) {
  const enter = page.getByRole('button', { name: 'Enter the office' });
  const skipSetup = page.getByRole('button', { name: /skip setup/i });
  await enter.or(skipSetup).first().waitFor({ timeout: 180_000 });
  if (await skipSetup.isVisible()) await skipSetup.click();
  else {
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Enter the office' && !b.disabled), null, { timeout: 180_000 });
    await enter.click();
  }
  await sleep(1500);
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /skip tour/i.test(b.textContent ?? ''))?.click());
}

/**
 * Walks the player around the floor for `ms`: along the floor's own paths from spot to spot (the board, the coffee
 * corner, the windows, desks...), there and back, running every other leg, and sets world events off on the way.
 */
async function walkRoute(page, ms) {
  const end = Date.now() + ms;
  const spots = await page.evaluate(() => window.__swarmPlayer?.spots() ?? []);
  const tour = routeTour(spots);
  if (!tour.length) return { legs: 0, skipped: 0 };
  const at = () => page.evaluate(() => window.__swarmPlayer?.at ?? null);
  const events = ['plane', 'balloon', 'birds', 'fireworks', 'blimp', 'helicopter'];
  let legs = 0;
  let skipped = 0;
  await page.keyboard.down('KeyW');
  try {
    for (let i = 0; Date.now() < end; i++) {
      const target = tour[i % tour.length];
      if (i % 4 === 2) await page.evaluate((id) => window.__swarmEvents?.trigger?.(id), events[(i >> 2) % events.length]).catch(() => undefined);
      const run = i % 2 === 1;
      if (run) await page.keyboard.down('ShiftLeft');
      const path = (await page.evaluate(([x, z]) => window.__swarmPlayer?.path(x, z) ?? null, [target.x, target.z])) ?? [];
      for (const wp of path) {
        let best = Infinity;
        let since = Date.now();
        while (Date.now() < end) {
          const p = await at();
          if (!p) break;
          const d = Math.hypot(wp.x - p.x, wp.z - p.z);
          if (d < 0.35) break;
          if (d < best - 0.05) {
            best = d;
            since = Date.now();
          } else if (Date.now() - since > 2500) {
            skipped++; // caught on something: on to the next point
            break;
          }
          await page.evaluate((yaw) => window.__swarmPlayer?.face(yaw), yawTo(p, wp));
          await sleep(60);
        }
      }
      if (run) await page.keyboard.up('ShiftLeft');
      legs++;
    }
  } finally {
    await page.keyboard.up('KeyW');
  }
  return { legs, skipped };
}

const reasonFor = (err) => String(err?.message ?? err);

async function visit(browser, floor, run, save) {
  const failures = [];
  let context;
  try {
    context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: num(values.scale) });
    const profile = await measureVisit(context, floor, failures, save);
    if (profile) {
      const suffix = run === 1 ? '' : `-run${run}`;
      try {
        fs.writeFileSync(`${out.replace(/\.json$/, '')}-floor${floor}${suffix}.cpuprofile`, JSON.stringify(profile));
      } catch (err) {
        failures.push(`profile export: ${reasonFor(err)}`);
      }
    }
  } catch (err) {
    failures.push(reasonFor(err));
  } finally {
    try {
      await context?.close();
    } catch (err) {
      failures.push(`context close: ${reasonFor(err)}`);
    }
  }
  return failures.length ? failures.join('\n') : null;
}

async function measureVisit(context, floor, failures, save) {
  const page = await context.newPage();
  // Where the elevator lets you out, looking into the floor over the desks.
  const view = JSON.stringify({ floor, x: 0, z: 10.4, yaw: 0, pitch: -0.12 });
  await page.addInitScript(([v, gfx]) => {
    localStorage.setItem('cubefarm:view', v);
    if (gfx) localStorage.setItem('cubefarm:graphics', gfx);
  }, [view, values.gfx ?? '']);
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 300)));
  page.on('pageerror', (e) => errors.push(`page error: ${e.message.slice(0, 300)}`));

  const cdp = await context.newCDPSession(page);
  if (num(values.throttle) > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: num(values.throttle) });
  let audioNodes = 0;
  const audio = await cdp.send('WebAudio.enable').then(
    () => true,
    () => false,
  );
  cdp.on('WebAudio.audioNodeCreated', () => audioNodes++);
  cdp.on('WebAudio.audioNodeWillBeDestroyed', () => audioNodes--);

  const frames = [];
  let recording = false;
  let snapshotBytes = null;
  page.on('websocket', (ws) => {
    if (new URL(ws.url()).pathname !== '/ws') return;
    ws.on('framereceived', ({ payload }) => {
      const text = typeof payload === 'string' ? payload : payload.toString('utf8');
      const bytes = Buffer.byteLength(text);
      const type = eventType(text);
      if (type === 'snapshot' && snapshotBytes === null) snapshotBytes = bytes;
      if (recording) frames.push({ bytes, type });
    });
  });

  // A busy machine can take a while to serve and compile the page.
  await page.goto(`${base}/?stats`, { timeout: 180_000, waitUntil: 'domcontentloaded' });
  await enterOffice(page);
  const visitors = num(values.visitors);
  if (visitors) await page.evaluate((n) => window.__swarmPresence?.fakes(n), visitors);
  await sleep(num(values.warmup) * 1000);

  // CPU time the page's main thread (and its renderer process) used: on a busy machine frames wait for a core, but
  // the work done per frame stays comparable.
  await cdp.send('Performance.enable').catch(() => undefined);
  const metrics = async () => Object.fromEntries(((await cdp.send('Performance.getMetrics').catch(() => null))?.metrics ?? []).map((m) => [m.name, m.value]));
  const before = await metrics();
  const gpuBefore = await page.evaluate(() => {
    window.__swarmHitches?.clear();
    return { ...window.__swarmHitches?.gl, decisions: window.__swarmGfx?.decisions.length ?? 0 };
  });
  recording = true;
  if (values.profile) await cdp.send('Profiler.enable').then(() => cdp.send('Profiler.start')).catch((err) => failures.push(`profile start: ${reasonFor(err)}`));
  await page.evaluate(() => {
    const b = { stamps: [], readouts: [], stop: false, timer: 0 };
    window.__bench = b;
    const tick = (t) => {
      b.stamps.push(t);
      if (!b.stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    // The renderer's counters: the office's probe where it has one, else the ?stats corner readout.
    const numbers = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v === 'number'));
    b.timer = setInterval(() => b.readouts.push(window.__swarmStats ? numbers(window.__swarmStats) : (document.querySelector('.stats span')?.textContent ?? null)), 500);
  });
  const walked = route > 0 ? await walkRoute(page, seconds * 1000) : null;
  if (!walked) await sleep(seconds * 1000);
  const hitches = await page.evaluate((from) => {
    const h = window.__swarmHitches;
    if (!h) return null;
    return {
      ...h.summary,
      worst: h.worst ? { ms: h.worst.ms, cause: h.worst.cause } : null,
      list: h.list.map((x) => ({ kind: x.kind, ms: x.ms, cause: x.cause, detail: x.detail, gfx: x.gfx, dpr: x.dpr, programs: x.programs, uploads: x.uploads, scripts: x.scripts })),
      programsLinked: h.gl.compiles - (from.compiles ?? 0),
      textureUploads: h.gl.uploads - (from.uploads ?? 0),
      dprSteps: h.notes.filter((n) => n.kind === 'dpr').length,
      gfxChanges: (window.__swarmGfx?.decisions.length ?? 0) - from.decisions,
    };
  }, gpuBefore);
  const data = await page.evaluate(() => {
    const b = window.__bench;
    b.stop = true;
    clearInterval(b.timer);
    return { stamps: b.stamps, readouts: b.readouts };
  });
  recording = false;
  const after = await metrics();
  const pendingProfile = values.profile ? cdp.send('Profiler.stop').then((r) => r.profile).catch((err) => {
    failures.push(`profile stop: ${reasonFor(err)}`);
    return null;
  }) : null;

  const readouts = data.readouts.map((r) => (typeof r === 'string' ? parseReadout(r) : r)).filter(Boolean);
  const renderer = readouts.length
    ? Object.fromEntries(Object.keys(readouts[readouts.length - 1]).filter((k) => typeof readouts[readouts.length - 1][k] === 'number').map((k) => [k, median(readouts.map((r) => r[k]))]))
    : null;
  const frameNumbers = frameStats(data.stamps);
  const hasFrameInterval = data.stamps.some((stamp, i) => {
    const previous = data.stamps[i - 1];
    return Number.isFinite(previous) && Number.isFinite(stamp) && stamp > previous;
  });
  const sampleError = hasFrameInterval ? null : 'no valid frame intervals were recorded';
  const result = {
    floor,
    ...frameNumbers,
    cpu: cpuStats(before, after, frameNumbers.frames),
    renderer,
    heapMB: null,
    audioNodes: audio ? audioNodes : null,
    ws: { snapshotBytes, ...wsStats(frames, seconds) },
    route: walked,
    hitches,
    errors,
  };
  // Stop was requested at the usual boundary; its export can take much longer than the sample.
  if (pendingProfile) save(result, sampleError);
  const profile = await pendingProfile;
  await cdp.send('HeapProfiler.collectGarbage').catch(() => undefined);
  await sleep(300);
  const heap = await cdp.send('Runtime.getHeapUsage').catch(() => null);
  result.heapMB = heap ? Math.round((heap.usedSize / 2 ** 20) * 10) / 10 : null;
  result.audioNodes = audio ? audioNodes : null;
  save(result, sampleError);
  return profile;
}

// ---------- the run ----------

const out = values.out ?? path.join(os.tmpdir(), `cubefarm-bench-${Date.now()}.json`);
const requestedVisits = values.visit?.split(',').map(num);
const report = {
  label: values.label,
  at: new Date().toISOString(),
  commit: `${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain') ? '+dirty' : ''}`,
  office: { floors: null, people: null, scale: values.url ? 'attached' : values.standard ? 'standard' : `${values.floors}x${values.agents}` },
  browser: { angle, gpu: null, viewport: `${width}x${height}`, scale: num(values.scale), throttle: num(values.throttle), gfx: values.gfx ?? null, visitors: num(values.visitors) },
  machine: { platform: process.platform, cpus: os.cpus().length, cpu: os.cpus()[0]?.model ?? null, memoryGB: Math.round(os.totalmem() / 2 ** 30), loadavg: os.loadavg() },
  window: { seconds, warmup: num(values.warmup), runs: num(values.runs), route: route > 0, settle: num(values.settle), profile: Boolean(values.profile) },
  status: 'incomplete',
  requestedVisits: requestedVisits ?? null,
  plannedVisits: null, // the actual floor count is not known until the office answers
  completedVisits: 0,
  failedVisits: 0,
  error: null,
  locations: [],
};
let browser = null;
let activeVisit = null;
let interrupted = false;

function checkpoint() {
  report.at = new Date().toISOString();
  report.machine.loadavg = os.loadavg();
  writeReport(out, report);
}

function failVisit(reason) {
  if (!activeVisit) return;
  const { location, run, failure } = activeVisit;
  if (failure) {
    failure.reason += `\n${reason}`;
    return failure;
  }
  const entry = { run, reason };
  location.failures.push(entry);
  report.failedVisits++;
  activeVisit.failure = entry;
  return entry;
}

// Checkpoint immediately and stop the office without waiting on the browser.
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
  process.on(signal, async () => {
    if (interrupted) return;
    interrupted = true;
    try {
      report.error = `interrupted by ${signal}`;
      report.status = 'incomplete';
      failVisit(report.error);
      checkpoint();
    } catch (err) {
      console.error(reasonFor(err));
    }
    try {
      await stopOffice();
    } catch (err) {
      console.error(reasonFor(err));
    }
    process.exit(code);
  });
}

async function runBenchmark() {
  startOffice();
  let state = null;
  for (let i = 0; i < 240 && !state; i++) {
    if (interrupted) return;
    if (spawnError) throw spawnError;
    if (server && (server.exitCode !== null || server.signalCode !== null)) throw new Error(`the office exited (${server.exitCode ?? server.signalCode})`);
    // A listener already on the reserved port is not our office.
    if (!server || demoReady) state = await officeState();
    if (!state) await sleep(500);
  }
  if (!state) throw new Error(`no office answered at ${base}`);
  const floors = state.repos.length;
  const visits = floorsToVisit(floors, requestedVisits);
  const runsPerFloor = num(values.runs);
  if (!Number.isInteger(runsPerFloor) || runsPerFloor < 1) throw new Error('--runs must be a positive integer');
  report.office.floors = floors;
  report.office.people = state.agents.length;
  report.plannedVisits = visits.flatMap((floor) => Array.from({ length: runsPerFloor }, (_, r) => ({ floor, run: r + 1 })));
  if (!visits.length) throw new Error('no valid floors to visit');
  report.locations = visits.map((floor) => ({
    name: floor ? `floor ${floor}` : 'lobby',
    floor,
    people: state.agents.filter((a) => state.repos.find((x) => x.id === a.repoId)?.floor === floor).length,
    median: medianRun([]),
    runs: [],
    failures: [],
  }));
  checkpoint();
  console.log(`measuring ${visits.map((f) => (f ? `floor ${f}` : 'the lobby')).join(', ')} of ${floors} floors, ${state.agents.length} people, ANGLE ${angle}`);
  if (server) await sleep(num(values.settle) * 1000);
  if (interrupted) return;

  browser = await chromium.launch({
    headless: true,
    executablePath: values.browser || undefined,
    args: [`--use-angle=${angle}`, '--ignore-gpu-blocklist', ...(angle === 'swiftshader' ? ['--enable-unsafe-swiftshader'] : ['--enable-gpu'])],
    // The benchmark handles signals itself so it can checkpoint before exiting.
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
  const probe = await browser.newPage();
  report.browser.gpu = await probe.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return gl && ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
  });
  await probe.close();
  checkpoint();

  for (const location of report.locations) {
    const { floor, runs } = location;
    for (let r = 0; r < runsPerFloor; r++) {
      if (interrupted) return;
      activeVisit = { location, run: r + 1 };
      const busy = (await officeState())?.agents.filter((a) => a.status === 'working' || a.status === 'preparing').length ?? null;
      if (interrupted) return;
      let run;
      const failure = await visit(browser, floor, r + 1, (sample, sampleError) => {
        if (interrupted) return;
        if (sampleError) {
          const entry = activeVisit.failure ?? failVisit(sampleError);
          entry.sample = { ...sample, busy };
        } else if (!run) {
          report.completedVisits++;
          runs.push({ ...sample, busy, run: r + 1 });
        } else {
          Object.assign(runs.at(-1), sample);
        }
        run = sample;
        if (!sampleError) location.median = medianRun(runs);
        checkpoint();
      });
      if (interrupted) return;
      if (failure !== null) failVisit(failure);
      const reason = activeVisit.failure?.reason;
      activeVisit = null;
      checkpoint();
      if (reason) console.log(`  ${floor ? `floor ${floor}` : 'lobby  '} run ${r + 1} failed: ${reason.split('\n')[0]}`);
      if (!run) continue;
      const h = run.hitches;
      if (h) console.log(`  ${floor ? `floor ${floor}` : 'lobby  '} run ${r + 1}: worst frame ${run.frameMs.max} ms, ${run.frameMs.over100} frames over 100 ms; recorded ${h.frames} hitches (${h.causes.map(([c, n]) => `${n} ${c}`).join(', ') || 'none'}), ${h.programsLinked} programs linked, ${h.dprSteps} DPR steps, ${h.gfxChanges} tier changes${run.route ? `, ${run.route.legs} legs walked` : ''}`);
      const ws = `${(run.ws.bytesPerSecond / 1024).toFixed(1)} KB/s`;
      console.log(`  ${floor ? `floor ${floor}` : 'lobby  '} run ${r + 1}: ${run.fps} fps, p95 ${run.frameMs.p95} ms, main thread ${run.cpu.mainMsPerFrame} ms/frame, ${run.renderer?.calls ?? '?'} calls, ${run.renderer?.triangles ?? '?'} tris, heap ${run.heapMB} MB, ${run.audioNodes ?? '?'} audio nodes, ws ${ws}${run.errors.length ? `, ${run.errors.length} console errors` : ''}`);
    }
  }
}

checkpoint();
console.log(`report checkpoint: ${out}`);
try {
  try {
    await runBenchmark();
  } catch (err) {
    report.error = reasonFor(err);
    failVisit(report.error);
    console.error(report.error);
    checkpoint();
  }
} finally {
  const results = await Promise.allSettled([stopOffice(), Promise.resolve().then(() => browser?.close())]);
  for (const result of results) {
    if (result.status === 'fulfilled') continue;
    const reason = reasonFor(result.reason);
    report.error = report.error === null ? reason : `${report.error}\ncleanup: ${reason}`;
    console.error(reason);
  }
}
if (report.error === null && report.plannedVisits?.length && report.completedVisits === report.plannedVisits.length && report.failedVisits === 0) report.status = 'complete';
checkpoint();
if (report.status !== 'complete') process.exitCode = 1;
console.log(`\n${'where'.padEnd(10)}${'fps'.padStart(7)}${'p95 ms'.padStart(9)}${'worst'.padStart(8)}${'>100ms'.padStart(8)}${'hitches'.padStart(9)}${'cpu ms'.padStart(8)}${'calls'.padStart(8)}${'tris'.padStart(10)}${'heap MB'.padStart(9)}${'audio'.padStart(7)}${'ws KB/s'.padStart(9)}`);
for (const l of report.locations) {
  const m = l.median;
  const ws = m.wsBytesPerSecond === null ? 'null' : (m.wsBytesPerSecond / 1024).toFixed(1);
  console.log(`${l.name.padEnd(10)}${String(m.fps).padStart(7)}${String(m.frameMsP95).padStart(9)}${String(m.frameMsMax).padStart(8)}${String(m.framesOver100).padStart(8)}${String(m.hitches).padStart(9)}${String(m.mainMsPerFrame).padStart(8)}${String(m.drawCalls).padStart(8)}${String(m.triangles).padStart(10)}${String(m.heapMB).padStart(9)}${String(m.audioNodes).padStart(7)}${ws.padStart(9)}`);
}
console.log(`${report.status}: ${report.completedVisits}/${report.plannedVisits?.length ?? '?'} visits completed, ${report.failedVisits} failed`);
console.log(`\nreport: ${out}`);
