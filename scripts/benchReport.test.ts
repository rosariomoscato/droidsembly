import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { writeReport } from './benchSteps.mjs';

const scripts = path.dirname(fileURLToPath(import.meta.url));

function benchmark(failAt?: number, interruptAt?: number, visits = '0,1', runs = 1, env: NodeJS.ProcessEnv = {}, profile = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-report-test-'));
  const out = path.join(dir, 'report.json');
  try {
    const child = spawnSync(process.execPath, [
      '--import', pathToFileURL(path.join(scripts, 'benchFixture.mjs')).href, path.join(scripts, 'bench.mjs'),
      ...(env.BENCH_FIXTURE_OWNED ? ['--standard', '--port', '19439', '--settle', '0'] : ['--url', 'http://benchmark.invalid']),
      ...(profile ? ['--profile'] : []), '--visit', visits, '--runs', String(runs), '--warmup', '0',
      '--seconds', '0.001', '--out', out,
    ], {
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, BENCH_FIXTURE_FAIL_AT: String(failAt ?? Infinity), BENCH_FIXTURE_INTERRUPT_AT: String(interruptAt ?? Infinity), ...env },
    });
    expect(child.error).toBeUndefined();
    expect(fs.existsSync(out), `CLI exit ${child.status}:\n${child.stdout}\n${child.stderr}`).toBe(true);
    const report = JSON.parse(fs.readFileSync(out, 'utf8'));
    const checkpoint = child.stdout.split(/\r?\n/).find((line) => line.startsWith('checkpoint: '))?.slice('checkpoint: '.length);
    const files = fs.readdirSync(dir);
    expect(files.filter((file) => !file.endsWith('.cpuprofile'))).toEqual(['report.json']);
    const profiles = files.filter((file) => file.endsWith('.cpuprofile')).map((file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')));
    return { child, report, checkpoint: checkpoint && checkpoint !== 'missing' ? JSON.parse(checkpoint) : null, profiles };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const plan = [{ floor: 0, run: 1 }, { floor: 1, run: 1 }];

it('keeps the successful report metrics and marks the full plan complete', () => {
  const { child, report, checkpoint } = benchmark();
  expect(child.status).toBe(0);
  expect(report).toMatchObject({
    status: 'complete', plannedVisits: plan, completedVisits: 2, failedVisits: 0, error: null,
    office: { floors: 1, people: 0, scale: 'attached' },
    browser: { angle: 'swiftshader', gpu: 'fixture GPU', viewport: '1280x720', scale: 1, throttle: 1, gfx: null, visitors: 0 },
    window: { seconds: 0.001, warmup: 0, runs: 1, route: false, profile: false },
  });
  for (const location of report.locations) {
    expect(location.failures).toEqual([]);
    expect(location.runs).toHaveLength(1);
    expect(location.runs[0]).toMatchObject({ frames: 2, fps: 50, renderer: { calls: 100, triangles: 200 }, heapMB: 50, busy: 0 });
    expect(location.median).toMatchObject({ fps: 50, frameMsP95: 20, drawCalls: 100, triangles: 200, heapMB: 50 });
  }
  expect(checkpoint).toMatchObject({ status: 'incomplete', completedVisits: 1, failedVisits: 0, plannedVisits: plan });
}, 70_000);

it('checkpoints a completed visit before the next visit fails and records the failure', () => {
  const { child, report, checkpoint } = benchmark(2);
  expect(child.stdout).toContain('fixture visit failed');
  expect(child.status).toBe(1);
  expect(checkpoint).toMatchObject({ status: 'incomplete', completedVisits: 1, failedVisits: 0, plannedVisits: plan });
  expect(checkpoint.locations[0].runs[0].fps).toBe(50);
  expect(report).toMatchObject({ status: 'incomplete', plannedVisits: plan, completedVisits: 1, failedVisits: 1 });
  expect(report.locations[0].runs).toEqual(checkpoint.locations[0].runs);
  expect(report.locations[1].failures).toEqual([{ run: 1, reason: 'fixture visit failed' }]);
  expect(report.locations[1].runs).toEqual([]);
  expect(report.locations[1].median.fps).toBeNull();
}, 70_000);

it('reports zero completed visits without implying successful coverage', () => {
  const { child, report } = benchmark(1);
  expect(child.status).toBe(1);
  expect(report).toMatchObject({ status: 'incomplete', plannedVisits: plan, completedVisits: 0, failedVisits: 2 });
  for (const location of report.locations) {
    expect(location.runs).toEqual([]);
    expect(location.median.fps).toBeNull();
    expect(location.failures).toEqual([{ run: 1, reason: 'fixture visit failed' }]);
  }
}, 70_000);

it('checkpoints individual runs even when a floor still has another run planned', () => {
  const { child, report, checkpoint } = benchmark(2, undefined, '1', 2);
  expect(child.status).toBe(1);
  expect(checkpoint).toMatchObject({
    status: 'incomplete', completedVisits: 1, failedVisits: 0,
    plannedVisits: [{ floor: 1, run: 1 }, { floor: 1, run: 2 }],
  });
  expect(report.locations[0].runs).toEqual(checkpoint.locations[0].runs);
  expect(report.locations[0].median.fps).toBe(50);
  expect(report.locations[0].failures).toEqual([{ run: 2, reason: 'fixture visit failed' }]);
}, 70_000);

it('retains the previous checkpoint and records a controlled interruption', () => {
  const { child, report, checkpoint } = benchmark(undefined, 2);
  expect(child.status).toBe(130);
  expect(report).toMatchObject({ status: 'incomplete', plannedVisits: plan, completedVisits: 1, failedVisits: 1, error: 'interrupted by SIGINT' });
  expect(report.locations[0].runs).toEqual(checkpoint.locations[0].runs);
  expect(report.locations[1].failures).toEqual([{ run: 1, reason: 'interrupted by SIGINT' }]);
}, 70_000);

const noFrameIntervals = 'no valid frame intervals were recorded';

it.each([[[]], [[0]]])('does not count a visit without frame intervals (%j)', (stamps: number[]) => {
  const { child, report } = benchmark(undefined, undefined, '0', 1, {
    BENCH_FIXTURE_STAMPS: JSON.stringify([stamps]),
  });
  expect(child.status).toBe(1);
  expect(report).toMatchObject({ status: 'incomplete', completedVisits: 0, failedVisits: 1 });
  const [location] = report.locations;
  expect(location.runs).toEqual([]);
  expect(location.median).toMatchObject({ fps: null, drawCalls: null, heapMB: null });
  expect(location.failures).toMatchObject([{
    run: 1, reason: noFrameIntervals,
    sample: {
      floor: 0, frames: 0, fps: 0, frameMs: { p95: null }, renderer: { calls: 100, triangles: 200 },
      heapMB: 50, audioNodes: 0, ws: { bytesPerSecond: 0 }, errors: [],
    },
  }]);
}, 70_000);

it('retains invalid and valid repeats but uses only valid data for the median', () => {
  const { child, report, checkpoint } = benchmark(undefined, undefined, '0', 3, {
    BENCH_FIXTURE_STAMPS: JSON.stringify([[], [0, 20], [5, 5]]),
  });
  expect(child.status).toBe(1);
  expect(report).toMatchObject({ status: 'incomplete', completedVisits: 1, failedVisits: 2 });
  expect(checkpoint).toMatchObject({ status: 'incomplete', completedVisits: 0, failedVisits: 1 });
  const [location] = report.locations;
  expect(location.runs).toMatchObject([{ run: 2, frames: 1, fps: 50 }]);
  expect(location.median).toMatchObject({ fps: 50, frameMsP95: 20, drawCalls: 200 });
  expect(location.failures).toMatchObject([
    { run: 1, reason: noFrameIntervals, sample: { frames: 0, renderer: { calls: 100 } } },
    { run: 3, reason: noFrameIntervals, sample: { frames: 1, frameMs: { p95: 0 }, renderer: { calls: 300 } } },
  ]);
}, 70_000);

it('accepts a positive frame interval even if the rounded FPS is zero', () => {
  const { child, report } = benchmark(undefined, undefined, '0', 1, {
    BENCH_FIXTURE_STAMPS: JSON.stringify([[0, 30_000]]),
  });
  expect(child.status).toBe(0);
  expect(report).toMatchObject({ status: 'complete', completedVisits: 1, failedVisits: 0 });
  expect(report.locations[0].runs).toMatchObject([{ frames: 1, fps: 0 }]);
}, 70_000);

it('overrides both inherited alias families when starting its own standard demo', () => {
  const { child } = benchmark(undefined, undefined, '0', 1, {
    BENCH_FIXTURE_OWNED: '1',
    DROIDSEMBLY_HOME: 'inert-canonical', SWARM_HOME: 'inert-legacy',
    DROIDSEMBLY_PORT: '19440', SWARM_PORT: '19441',
    DROIDSEMBLY_HOST: '192.0.2.1', SWARM_HOST: '192.0.2.2',
    DROIDSEMBLY_DEMO: '0', SWARM_DEMO: '0',
    DROIDSEMBLY_DEMO_FLOORS: '8', SWARM_DEMO_FLOORS: '9',
    DROIDSEMBLY_DEMO_AGENTS: '12', SWARM_DEMO_AGENTS: '13',
    DROIDSEMBLY_PREVIEW_PORT: '19442', SWARM_PREVIEW_PORT: '19443',
  });
  const fixture = child.stdout.split(/\r?\n/).find((line) => line.startsWith('office fixture: '));
  const { args, env } = JSON.parse(fixture!.slice('office fixture: '.length));
  expect(args).toEqual(['--import', 'tsx', 'server/index.ts', '--demo']);
  for (const prefix of ['DROIDSEMBLY', 'SWARM']) {
    expect(path.dirname(env[`${prefix}_HOME`])).toBe(os.tmpdir());
    expect(env[`${prefix}_HOME`]).toBe(env.SWARM_HOME);
    expect(env[`${prefix}_PORT`]).toBe('19439');
    expect(env[`${prefix}_HOST`]).toBe('127.0.0.1');
    expect(env[`${prefix}_DEMO`]).toBe('1');
    for (const key of ['DEMO_FLOORS', 'DEMO_AGENTS', 'PREVIEW_PORT']) expect(env[`${prefix}_${key}`]).toBeUndefined();
  }
}, 70_000);

it('retains measurements when profile export and context close both fail', () => {
  const { child, report } = benchmark(undefined, undefined, '0', 1, {
    BENCH_FIXTURE_PROFILE_FAIL: '1', BENCH_FIXTURE_CONTEXT_FAIL: '1',
  }, true);
  expect(child.status).toBe(1);
  expect(child.stdout).toContain('fixture context closed');
  expect(report).toMatchObject({ status: 'incomplete', completedVisits: 1, failedVisits: 1 });
  expect(report.locations[0].runs[0]).toMatchObject({ fps: 50, heapMB: 50 });
  expect(report.locations[0].failures[0].reason).toMatch(/fixture profile export failed[\s\S]*fixture context close failed/);
}, 70_000);

it('does not query an occupied port if the owned demo exits before announcing readiness', () => {
  const { child, report } = benchmark(undefined, undefined, '0', 1, {
    BENCH_FIXTURE_OWNED: '1', BENCH_FIXTURE_DEMO_EXITS: '1',
  });
  expect(child.status).toBe(1);
  expect(child.stdout).not.toContain('fixture office state requested');
  expect(child.stdout).not.toContain('fixture office stopped');
  expect(report).toMatchObject({ status: 'incomplete', completedVisits: 0, error: 'the office exited (0)' });
}, 70_000);

it('waits for the owned demo’s actual localhost banner split across chunks', () => {
  const { child, report } = benchmark(undefined, undefined, '0', 1, {
    BENCH_FIXTURE_OWNED: '1', BENCH_FIXTURE_PHASE: 'banner',
  });
  expect(child.status).toBe(0);
  expect(child.stdout).toMatch(/office:.*on http:\/\/localhost:19439 {2}\(DEMO MODE: fake GitHub \+ fake agents\)[\s\S]*fixture office state requested/);
  expect(child.stdout).not.toContain('fixture premature state request');
  expect(report.status).toBe('complete');
}, 70_000);

it.each(['profile-stop', 'profile-write', 'context-close'])('checkpoints the samples before interruption during %s', (phase) => {
  const { child, report } = benchmark(undefined, undefined, '0', 1, { BENCH_FIXTURE_PHASE: phase }, true);
  expect(child.status).toBe(130);
  expect(child.stdout).toContain('fixture checkpoint before signal: 1');
  expect(report).toMatchObject({ status: 'incomplete', completedVisits: 1, failedVisits: 1, error: 'interrupted by SIGINT' });
  expect(report.locations[0].runs[0]).toMatchObject({ fps: 50, frames: 2, heapMB: phase === 'profile-stop' ? null : 50 });
}, 70_000);

it('confirms owned office exit and port release while browser close is pending', () => {
  const { child, report } = benchmark(undefined, undefined, '0', 1, {
    BENCH_FIXTURE_OWNED: '1', BENCH_FIXTURE_PHASE: 'browser-pending',
  });
  expect(child.status).toBe(0);
  expect(child.stdout).toContain('fixture browser close settled: released=true');
  expect(child.stdout).toContain('fixture home removed: exit=0, released=true');
  expect(child.stdout).toContain('fixture complete published: exit=0, released=true');
  expect(report.status).toBe('complete');
}, 70_000);

it.each([
  ['demo-exits-after-sample', 'code 0'],
  ['demo-signaled-after-sample', 'signal SIGTERM'],
])('keeps the measurement but reports an unexpected office exit: %s', (phase, exit) => {
  const { child, report } = benchmark(undefined, undefined, '0', 1, {
    BENCH_FIXTURE_OWNED: '1', BENCH_FIXTURE_PHASE: phase,
  });
  expect(child.status).toBe(1);
  expect(child.stdout).not.toContain('fixture office stopped');
  expect(child.stdout).toContain('fixture port released');
  expect(report).toMatchObject({ status: 'incomplete', completedVisits: 1, error: `demo office exited before stop was requested (${exit})` });
  expect(report.locations[0].runs[0].fps).toBe(50);
}, 70_000);

it.runIf(process.platform === 'win32')('does not remove home or publish complete after failed taskkill', () => {
  const { child, report } = benchmark(undefined, undefined, '0', 1, {
    BENCH_FIXTURE_OWNED: '1', BENCH_FIXTURE_PHASE: 'taskkill-failed',
  });
  expect(child.status).toBe(1);
  expect(child.stdout).not.toContain('fixture home removed');
  expect(report).toMatchObject({ status: 'incomplete', error: 'could not stop demo office (taskkill exit 1)' });
}, 70_000);

it('closes a context when a visit fails before measurement', () => {
  const { child } = benchmark(1, undefined, '0');
  expect(child.stdout).toContain('fixture context closed');
}, 70_000);

it('keeps a distinct CPU profile for each repeat', () => {
  const { child, profiles } = benchmark(undefined, undefined, '0', 2, {}, true);
  expect(child.status).toBe(0);
  expect(profiles).toEqual(expect.arrayContaining([{ visit: 1 }, { visit: 2 }]));
}, 70_000);

it('cleans up the browser and owned office if report rename fails', () => {
  const { child, report } = benchmark(undefined, undefined, '0', 1, {
    BENCH_FIXTURE_OWNED: '1', BENCH_FIXTURE_RENAME_FAIL: '1', BENCH_FIXTURE_BROWSER_FAIL: '1',
  });
  expect(child.status).toBe(1);
  expect(child.stderr).toContain('fixture rename failed');
  expect(child.stdout).toContain('fixture browser closed');
  expect(child.stdout.match(/fixture office stopped/g)).toHaveLength(1);
  expect(report).toMatchObject({ status: 'incomplete', completedVisits: 0 });
}, 70_000);

it('does not publish complete when browser teardown fails after measurement', () => {
  const { child, report } = benchmark(undefined, undefined, '0', 1, {
    BENCH_FIXTURE_OWNED: '1', BENCH_FIXTURE_BROWSER_FAIL: '1',
  });
  expect(child.status).toBe(1);
  expect(child.stdout.match(/fixture office stopped/g)).toHaveLength(1);
  expect(report).toMatchObject({ status: 'incomplete', completedVisits: 1, error: 'fixture browser close failed' });
}, 70_000);

it('keeps the last published snapshot if serialization fails', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-report-test-'));
  const out = path.join(dir, 'report.json');
  try {
    writeReport(out, { status: 'incomplete', completedVisits: 1 });
    const invalid = { circular: {} };
    invalid.circular = invalid;
    expect(() => writeReport(out, invalid)).toThrow();
    expect(JSON.parse(fs.readFileSync(out, 'utf8'))).toEqual({ status: 'incomplete', completedVisits: 1 });
    expect(fs.readdirSync(dir)).toEqual(['report.json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
