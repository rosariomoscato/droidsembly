import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { integrity } from './npmPublication.mjs';
import { releaseInfo } from '../bin/distribution.js';

const fixtures: string[] = [];
afterEach(() => {
  for (const dir of fixtures.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const parent = path.join(os.tmpdir(), 'opencode');
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, 'publication-cli-'));
  fixtures.push(dir);
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const { channel } = releaseInfo(pkg.version, `droidsembly-v${pkg.version}`);
  const oldChannels = { latest: '0.4.0-beta.1', next: '0.0.0-old' };
  const publicChannels = { ...oldChannels, [channel]: pkg.version };
  const gitHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const bytes = Buffer.from('synthetic CLI publication artifact');
  const filename = `droidsembly-${pkg.version}.tgz`;
  fs.writeFileSync(path.join(dir, filename), bytes);
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify([{ name: pkg.name, version: pkg.version, filename, size: bytes.length, integrity: integrity(bytes) }]));
  const preload = path.join(dir, 'mock-registry.mjs');
  fs.writeFileSync(preload, `
    import assert from 'node:assert/strict';
    const version = ${JSON.stringify(pkg.version)};
    const artifact = Buffer.from(${JSON.stringify(bytes.toString('base64'))}, 'base64');
    const metadata = { name: 'droidsembly', version, gitHead: ${JSON.stringify(gitHead)}, dist: { integrity: ${JSON.stringify(integrity(bytes))}, tarball: 'https://registry.npmjs.org/droidsembly/-/droidsembly-' + version + '.tgz' } };
    const state = process.env.TEST_PUBLICATION_STATE;
    if (state === 'pending') {
      let clock = 0;
      Object.defineProperty(performance, 'now', { value: () => clock });
      const realSetTimeout = globalThis.setTimeout;
      globalThis.setTimeout = (callback, ms, ...args) => {
        if (ms === 30000) { clock += ms; ms = 0; }
        return realSetTimeout(callback, ms, ...args);
      };
    }
    globalThis.fetch = async (url, options) => {
      assert.deepEqual(options.headers, { 'Cache-Control': 'no-cache' });
      assert.equal(options.redirect, 'error');
      assert.equal(options.method, undefined);
      if (state === 'no-network') throw new Error('Unexpected registry request');
      if (String(url).endsWith('/dist-tags')) return Response.json(process.argv[2] === 'capture'
        ? ${JSON.stringify(oldChannels)} : state === 'channel-mismatch'
          ? { ...${JSON.stringify(publicChannels)}, [${JSON.stringify(channel)}]: 'unexpected' } : process.env.TEST_NEXT_ALIGNED === '1'
          ? { ...${JSON.stringify(publicChannels)}, next: version } : ${JSON.stringify(publicChannels)});
      if (String(url).endsWith('/' + version)) return process.argv[2] === 'capture' || state === 'pending'
        ? new Response('', { status: 404 }) : Response.json(state === 'commit-mismatch' ? { ...metadata, gitHead: 'wrong' } : metadata);
      if (String(url) === metadata.dist.tarball) return new Response(state === 'bytes-mismatch' ? Buffer.alloc(artifact.length) : artifact);
      throw new Error('Unexpected network access: ' + url);
    };
  `);
  const env = { ...process.env, RELEASE_EVIDENCE: dir, RELEASE_TAG: `droidsembly-v${pkg.version}`, GITHUB_OUTPUT: path.join(dir, 'outputs'), TEST_PUBLICATION_STATE: 'available' };
  const run = (mode: string, ...args: string[]) => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, 'scripts/verify-npm-publication.mjs', mode, ...args], { env, encoding: 'utf8' });
  return { dir, pkg, channel, oldChannels, publicChannels, gitHead, bytes, filename, preload, env, run };
}

it('runs actual capture/verify CLIs offline, writes exact artifact/output/report, and refuses report overwrite', () => {
  const { dir, publicChannels, bytes, filename, env, run } = fixture();
  const capture = run('capture');
  expect(capture.status, capture.stderr).toBe(0);
  expect(fs.readFileSync(env.GITHUB_OUTPUT, 'utf8')).toBe(`tarball=${path.join(dir, filename)}\n`);
  const verify = run('verify');
  expect(verify.status, verify.stderr).toBe(0);
  expect(fs.readFileSync(path.join(dir, 'public.tgz'))).toEqual(bytes);
  const beforeReport = fs.readFileSync(path.join(dir, 'availability.json'), 'utf8');
  expect(JSON.parse(beforeReport)).toMatchObject({ outcome: 'canonical-public-artifact-and-channels-verified', channels: publicChannels });
  expect(run('verify').status).not.toBe(0);
  expect(fs.readFileSync(path.join(dir, 'availability.json'), 'utf8')).toBe(beforeReport);
});

function timedOutFixture() {
  const f = fixture();
  const { dir, env, run } = f;
  const capture = run('capture');
  expect(capture.status, capture.stderr).toBe(0);
  env.TEST_PUBLICATION_STATE = 'pending';
  expect(run('verify').status).toBe(1);
  const failed = fs.readFileSync(path.join(dir, 'availability.json'), 'utf8');
  expect(JSON.parse(failed)).toMatchObject({
    outcome: 'public-availability-not-confirmed-do-not-republish',
    observations: Array.from({ length: 10 }, (_, i) => ({ attempt: i + 1, available: false, reason: 'version-not-visible' })),
    error: expect.stringContaining('not confirmed within five minutes'),
  });
  env.TEST_PUBLICATION_STATE = 'available';
  return { ...f, failed };
}

it('verifies late public availability separately from a retained timed-out gate', () => {
  const { dir, bytes, filename, publicChannels, env, run, failed } = timedOutFixture();
  const before = fs.readFileSync(path.join(dir, 'before.json'));
  const pack = fs.readFileSync(path.join(dir, 'pack.json'));
  const output = path.join(dir, 'follow-up');
  const verify = run('verify');
  expect(verify.status).not.toBe(0);
  expect(verify.stderr).toContain('Preserve previous availability results');
  env.RELEASE_EVIDENCE = path.join(dir, 'unused');
  env.RELEASE_TAG = 'unused';
  env.GITHUB_OUTPUT = path.join(dir, 'unused-output');
  const followUp = run('follow-up', dir, output);
  expect(followUp.status, followUp.stderr).toBe(0);
  expect(fs.readFileSync(path.join(output, 'public.tgz'))).toEqual(bytes);
  const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
  expect(JSON.parse(fs.readFileSync(path.join(output, 'availability.json'), 'utf8')))
    .toMatchObject({
      outcome: 'canonical-public-artifact-and-channels-verified',
      channels: publicChannels,
      sha256: sha256(bytes),
      priorEvidence: { snapshotSha256: sha256(before), reportSha256: sha256(failed), artifactSha256: sha256(bytes) },
    });
  expect(fs.readFileSync(path.join(dir, 'availability.json'), 'utf8')).toBe(failed);
  expect(fs.readFileSync(path.join(dir, 'before.json'))).toEqual(before);
  expect(fs.readFileSync(path.join(dir, 'pack.json'))).toEqual(pack);
  expect(fs.readFileSync(path.join(dir, filename))).toEqual(bytes);
  expect(fs.existsSync(env.GITHUB_OUTPUT)).toBe(false);
  const followUpReport = fs.readFileSync(path.join(output, 'availability.json'));
  expect(run('follow-up', dir, output).status).not.toBe(0);
  expect(fs.readFileSync(path.join(output, 'availability.json'))).toEqual(followUpReport);
  expect(fs.readFileSync(path.join(output, 'public.tgz'))).toEqual(bytes);
}, 30_000);

it.each([
  ['pending', 'public-availability-incomplete-do-not-republish', 10, 'not confirmed within five minutes'],
  ['commit-mismatch', 'public-verification-failed-do-not-republish', 0, 'Published source commit differs'],
  ['channel-mismatch', 'public-verification-failed-do-not-republish', 0, 'Target channel changed unexpectedly'],
  ['bytes-mismatch', 'public-verification-failed-do-not-republish', 0, 'Public tarball bytes differ'],
] as const)('records %s without claiming verification', (state, outcome, observations, error) => {
  const { dir, env, run, failed } = timedOutFixture();
  env.TEST_PUBLICATION_STATE = state;
  const output = path.join(dir, 'follow-up');
  const result = run('follow-up', dir, output);
  expect(result.status, result.stderr).toBe(1);
  const report = JSON.parse(fs.readFileSync(path.join(output, 'availability.json'), 'utf8'));
  expect(report.outcome).toBe(outcome);
  expect(report.error).toContain(error);
  expect(report.observations).toHaveLength(observations);
  expect(fs.existsSync(path.join(output, 'public.tgz'))).toBe(false);
  expect(fs.readFileSync(path.join(dir, 'availability.json'), 'utf8')).toBe(failed);
}, 30_000);

it('requires explicit retained evidence and a fresh output directory before observing', () => {
  const { dir, env, run, failed, filename } = timedOutFixture();
  env.TEST_PUBLICATION_STATE = 'no-network';
  const output = path.join(dir, 'follow-up');
  expect(run('follow-up').stderr).toContain('Expected follow-up');
  expect(run('follow-up', dir, dir).stderr).toContain('Preserve previous availability results');
  fs.mkdirSync(output);
  expect(run('follow-up', dir, output).stderr).toContain('EEXIST');
  expect(fs.readdirSync(output)).toEqual([]);
  const other = path.join(dir, 'other');
  fs.writeFileSync(path.join(dir, 'availability.json'), JSON.stringify({ ...JSON.parse(failed), expected: {} }));
  expect(run('follow-up', dir, other).stderr).toContain('Prior report and pre-publication snapshot differ');
  fs.writeFileSync(path.join(dir, 'availability.json'), JSON.stringify({ ...JSON.parse(failed), error: 'Published source commit differs' }));
  expect(run('follow-up', dir, other).stderr).toContain('Only a prior incomplete-availability timeout is eligible');
  fs.writeFileSync(path.join(dir, 'availability.json'), failed);
  fs.writeFileSync(path.join(dir, filename), 'changed');
  expect(run('follow-up', dir, other).status).not.toBe(0);
  expect(fs.existsSync(other)).toBe(false);
}, 30_000);

// These are independent guard scenarios, not more subprocesses in the original publication test.
it.runIf(JSON.parse(fs.readFileSync('package.json', 'utf8')).version === '0.5.0-beta.1').each([
  { name: 'accepts the pre-alignment channels', mode: 'before', aligned: false, overwrite: false, success: true },
  { name: 'refuses an incomplete alignment', mode: 'after', aligned: false, overwrite: false, success: false },
  { name: 'refuses an already changed pre-alignment channel', mode: 'before', aligned: true, overwrite: false, success: false },
  { name: 'records a verified alignment', mode: 'after', aligned: true, overwrite: false, success: true },
  { name: 'preserves existing alignment evidence', mode: 'after', aligned: true, overwrite: true, success: false },
])('$name', ({ mode, aligned, overwrite, success }) => {
  const f = fixture();
  fs.writeFileSync(path.join(f.dir, 'before.json'), JSON.stringify({
    name: f.pkg.name, version: f.pkg.version, channel: f.channel, gitHead: f.gitHead,
    integrity: integrity(f.bytes), size: f.bytes.length, previousChannels: f.oldChannels,
  }));
  fs.writeFileSync(path.join(f.dir, 'availability.json'), JSON.stringify({
    outcome: 'canonical-public-artifact-and-channels-verified', channels: f.publicChannels,
  }));
  const evidence = path.join(f.dir, 'next-alignment.json');
  if (overwrite) fs.writeFileSync(evidence, 'preserve this evidence');
  const result = spawnSync(process.execPath,
    ['--import', pathToFileURL(f.preload).href, 'scripts/check-npm-next.mjs', mode],
    { env: { ...f.env, TEST_NEXT_ALIGNED: aligned ? '1' : '0' }, encoding: 'utf8' });
  if (success) expect(result.status, result.stderr).toBe(0);
  else expect(result.status, result.stderr).not.toBe(0);
  if (overwrite) expect(fs.readFileSync(evidence, 'utf8')).toBe('preserve this evidence');
  else if (success && mode === 'after') {
    expect(JSON.parse(fs.readFileSync(evidence, 'utf8')).channels)
      .toEqual({ latest: f.pkg.version, next: f.pkg.version });
  } else expect(fs.existsSync(evidence)).toBe(false);
});
