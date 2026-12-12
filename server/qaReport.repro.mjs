// Dependency-free regression for the malformed provider reports from issue #124.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseReport } from './qaReport.ts';

for (const fields of [
  { checks: [null] },
  { commands: [null] },
  { checks: [{ name: 'Acceptance criterion', result: 'unknown', details: 'Not verified' }] },
]) {
  test(`rejects invalid report: ${JSON.stringify(fields)}`, () => {
    const structured = { verdict: 'pass', summary: 'Reviewed.', checks: [], commands: [], screenshots: [], ...fields };
    assert.equal(parseReport({ structured, text: '' }), null);
  });
}
