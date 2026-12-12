// Read-only registry checks; never publish, change dist-tags, retry Release, or use auth.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { releaseInfo } from '../bin/distribution.js';
import { capturePublication, integrity, PublicationTimeoutError, waitForPublication } from './npmPublication.mjs';

const root = path.resolve(import.meta.dirname, '..');
const mode = process.argv[2];
const followUp = mode === 'follow-up';
if (followUp) {
  assert.equal(process.argv.length, 5, 'Expected follow-up <prior-evidence-dir> <new-output-dir>');
} else {
  assert.ok(process.env.RELEASE_EVIDENCE, 'RELEASE_EVIDENCE must name an isolated evidence directory');
}
const dir = path.resolve(followUp ? process.argv[4] : process.env.RELEASE_EVIDENCE);
const snapshot = path.join(dir, 'before.json');
const report = path.join(dir, 'availability.json');

function readPriorEvidence(priorDir) {
  const snapshotBytes = fs.readFileSync(path.join(priorDir, 'before.json'));
  const reportBytes = fs.readFileSync(path.join(priorDir, 'availability.json'));
  const before = JSON.parse(snapshotBytes);
  const prior = JSON.parse(reportBytes);
  assert.equal(prior.outcome, 'public-availability-not-confirmed-do-not-republish', 'Expected a failed original availability report');
  assert.equal(prior.error, new PublicationTimeoutError().message, 'Only a prior incomplete-availability timeout is eligible for follow-up');
  assert.ok(prior.endedAt && prior.observations?.length && prior.observations.every(observation =>
    observation.available === false && ['version-not-visible', 'channel-not-visible', 'tarball-not-visible'].includes(observation.reason)),
  'Expected completed, incomplete availability observations');
  assert.deepEqual(prior.expected, before, 'Prior report and pre-publication snapshot differ');
  assert.equal(before.name, 'droidsembly');
  assert.equal(before.channel, releaseInfo(before.version, `droidsembly-v${before.version}`).channel);
  assert.match(before.gitHead, /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
  assert.equal(typeof before.previousChannels?.latest, 'string');
  assert.ok(Object.values(before.previousChannels).every(value => typeof value === 'string'), 'Invalid previous channels');
  const [pack] = JSON.parse(fs.readFileSync(path.join(priorDir, 'pack.json')));
  assert.equal(pack.name, before.name);
  assert.equal(pack.version, before.version);
  assert.equal(pack.filename, `droidsembly-${before.version}.tgz`);
  const bytes = fs.readFileSync(path.join(priorDir, pack.filename));
  assert.equal(bytes.length, pack.size);
  assert.equal(bytes.length, before.size);
  assert.equal(integrity(bytes), pack.integrity);
  assert.equal(pack.integrity, before.integrity, 'Retained artifact differs from pre-publication snapshot');
  const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
  return { before, priorEvidence: { directory: priorDir, snapshotSha256: sha256(snapshotBytes), reportSha256: sha256(reportBytes), artifactSha256: sha256(bytes) } };
}

if (mode === 'capture') {
  assert.ok(!fs.existsSync(snapshot), 'Do not overwrite a previous publication snapshot');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
  const { channel } = releaseInfo(pkg.version, process.env.RELEASE_TAG);
  const [pack] = JSON.parse(fs.readFileSync(path.join(dir, 'pack.json')));
  assert.equal(pack.name, pkg.name);
  assert.equal(pack.version, pkg.version);
  assert.equal(pack.filename, `droidsembly-${pkg.version}.tgz`);
  const tarball = path.join(dir, pack.filename);
  const bytes = fs.readFileSync(tarball);
  assert.equal(bytes.length, pack.size);
  assert.equal(integrity(bytes), pack.integrity);
  const gitHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const before = await capturePublication({ name: pkg.name, version: pkg.version, channel, gitHead, integrity: pack.integrity, size: bytes.length });
  fs.writeFileSync(snapshot, JSON.stringify(before, null, 2), { flag: 'wx' });
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `tarball=${tarball}\n`);
  console.log('Captured unpublished identity, exact artifact integrity and current channels');
} else if (mode === 'verify' || followUp) {
  assert.ok(!fs.existsSync(report), 'Preserve previous availability results');
  const { before, priorEvidence } = followUp
    ? readPriorEvidence(fs.realpathSync(process.argv[3]))
    : { before: JSON.parse(fs.readFileSync(snapshot)) };
  // A new directory reserves every output name and cannot alias retained evidence.
  if (followUp) fs.mkdirSync(dir);
  const record = { startedAt: new Date().toISOString(), expected: before, observations: [], outcome: 'in-progress' };
  if (followUp) record.priorEvidence = priorEvidence;
  const save = () => fs.writeFileSync(report, JSON.stringify(record, null, 2));
  fs.writeFileSync(report, JSON.stringify(record, null, 2), { flag: 'wx' });
  try {
    const result = await waitForPublication(before, { observe: observation => { record.observations.push(observation); save(); } });
    fs.writeFileSync(path.join(dir, 'public.tgz'), result.bytes, { flag: 'wx' });
    record.outcome = 'canonical-public-artifact-and-channels-verified';
    record.channels = result.channels;
    record.sha256 = result.sha256;
  } catch (error) {
    record.outcome = followUp
      ? error instanceof PublicationTimeoutError
        ? 'public-availability-incomplete-do-not-republish'
        : 'public-verification-failed-do-not-republish'
      : 'public-availability-not-confirmed-do-not-republish';
    record.error = error.message;
    process.exitCode = 1;
  } finally {
    record.endedAt = new Date().toISOString();
    save();
    console.log(record.outcome);
  }
} else {
  throw new Error('Expected capture, verify or follow-up <prior-evidence-dir> <new-output-dir>');
}
