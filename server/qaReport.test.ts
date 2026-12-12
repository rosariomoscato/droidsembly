import { describe, expect, it } from 'vitest';
import { parseReport } from './qaReport.ts';

const report = {
  verdict: 'fail',
  summary: 'One check failed.',
  checks: [
    { name: 'Build', result: 'pass', details: 'Built successfully.' },
    { name: 'Layout', result: 'fail', details: 'Text overlaps.' },
    { name: 'Mobile', result: 'skip', details: 'Not available.' },
  ],
  commands: [{ command: 'npm test', result: '12 passed' }],
  screenshots: ['Layout on desktop'],
  fixInstructions: 'Fix the layout.',
};
const partial = { verdict: 'pass', summary: '', checks: [], commands: [], screenshots: [], fixInstructions: undefined };
const fenced = (value: unknown) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;

describe('parseReport', () => {
  it('preserves a complete structured report, with structured output taking precedence', () => {
    expect(parseReport({ structured: report, text: fenced(partial) })).toStrictEqual(report);
  });

  it('preserves a complete pass report, including order and empty fix instructions', () => {
    const pass = { ...report, verdict: 'pass', fixInstructions: '' };
    expect(parseReport({ structured: pass, text: '' })).toStrictEqual({ ...pass, fixInstructions: undefined });
  });

  it.each([
    `QA complete.\n${fenced(report)}`,
    `QA complete.\n\`\`\`\n${JSON.stringify(report)}\n\`\`\``,
    `QA complete.\n${JSON.stringify(report)}\nDone.`,
    `${fenced(partial)}\nFinal report:\n${fenced(report)}`,
    `${fenced(report)}\n\`\`\`json\n{broken}\n\`\`\``,
  ])('reads terminal report using existing fallback order (%s)', text => {
    expect(parseReport({ text })).toStrictEqual(report);
  });

  it.each([undefined, null, false, 0, ''])('falls back to text for a falsy structured value (%j)', structured => {
    expect(parseReport({ structured, text: fenced(report) })).toStrictEqual(report);
  });

  it('does not fall back from a truthy invalid structured value or a parsed invalid final block', () => {
    expect(parseReport({ structured: {}, text: fenced(report) })).toBeNull();
    expect(parseReport({ text: `${fenced(report)}\n${fenced({ verdict: 'unknown' })}` })).toBeNull();
  });

  it('keeps intentional defaults for omitted and nullish partial fields, and ignores extra keys', () => {
    expect(parseReport({ structured: { verdict: 'pass' }, text: '' })).toStrictEqual(partial);
    expect(parseReport({
      structured: {
        verdict: 'pass', summary: null, checks: [{ result: 'skip', name: null, extra: true }],
        commands: [{}], screenshots: null, fixInstructions: null, extra: true,
      },
      text: '',
    })).toStrictEqual({
      ...partial, checks: [{ name: '', result: 'skip', details: '' }], commands: [{ command: '', result: '' }],
    });
    expect(parseReport({ structured: { verdict: 'pass', checks: null, commands: null }, text: '' })).toStrictEqual(partial);
  });

  it.each([undefined, null, [], 'pass', {}, { verdict: 'PASS' }, { verdict: false }])('rejects missing or invalid verdicts (%j)', structured => {
    expect(parseReport({ structured, text: '' })).toBeNull();
  });

  it.each([
    { checks: [null] },
    { checks: [false] },
    { checks: [[]] },
    { checks: [{ name: 'No result' }] },
    { checks: [{ result: 'unknown' }] },
    { checks: [{ result: null }] },
    { checks: [{ result: 'pass', name: {} }] },
    { checks: [{ result: 'fail', details: 9 }] },
    { checks: {} },
    { commands: [null] },
    { commands: ['npm test'] },
    { commands: [{ command: [], result: 'pass' }] },
    { commands: [{ command: 'npm test', result: false }] },
    { commands: 'npm test' },
    { screenshots: [null] },
    { screenshots: [{}] },
    { screenshots: 'caption' },
    { summary: {} },
    { fixInstructions: 42 },
  ])('rejects malformed supplied fields in both report sources (%j)', fields => {
    const structured = { verdict: 'pass', ...fields };
    expect(parseReport({ structured, text: '' })).toBeNull();
    expect(parseReport({ text: fenced(structured) })).toBeNull();
  });

  it.each(['', 'no report', '```json\n{"verdict":\n```', '{"verdict":"pass"'])('rejects incomplete terminal reports (%s)', text => {
    expect(parseReport({ text })).toBeNull();
  });
});
