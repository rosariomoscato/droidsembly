import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { writeReport } from './benchSteps.mjs';

const scripts = path.dirname(fileURLToPath(import.meta.url));

function benchmark(failAt?: number, interruptAt?: number, visits = '0,1', runs = 1) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-report-test-'));
  const out = path.join(dir, 'report.json');
  try {
    const child = spawnSync(process.execPath, [
      '--import', pathToFileURL(path.join(scripts, 'benchFixture.mjs')).href, path.join(scripts, 'bench.mjs'),
      '--url', 'http://benchmark.invalid', '--visit', visits, '--runs', String(runs), '--warmup', '0',
      '--seconds', '0.001', '--out', out,
    ], {
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, BENCH_FIXTURE_FAIL_AT: String(failAt ?? Infinity), BENCH_FIXTURE_INTERRUPT_AT: String(interruptAt ?? Infinity) },
    });
    expect(child.error).toBeUndefined();
    expect(fs.existsSync(out), `CLI exit ${child.status}:\n${child.stdout}\n${child.stderr}`).toBe(true);
    const report = JSON.parse(fs.readFileSync(out, 'utf8'));
    const checkpoint = child.stdout.split(/\r?\n/).find((line) => line.startsWith('checkpoint: '))?.slice('checkpoint: '.length);
    expect(fs.readdirSync(dir)).toEqual(['report.json']);
    return { child, report, checkpoint: checkpoint && checkpoint !== 'missing' ? JSON.parse(checkpoint) : null };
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
