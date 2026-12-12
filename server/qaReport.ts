// Provider QA output: schema, terminal fallback and normalization.
import type { QaCheck } from '../shared/types.ts';
import type { SessionResult } from './agentRunner.ts';

export interface QaReport {
  verdict: 'pass' | 'fail';
  summary: string;
  checks: QaCheck[];
  commands: { command: string; result: string }[];
  screenshots: string[];
  fixInstructions?: string;
}

export const QA_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'summary', 'checks', 'commands', 'screenshots'],
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fail'], description: 'pass only if the change works and meets the issue requirements' },
    summary: { type: 'string', description: 'Two to four sentences for the pull request comment.' },
    checks: {
      type: 'array',
      description: 'Each acceptance criterion, test run or scenario you verified.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'result', 'details'],
        properties: {
          name: { type: 'string' },
          result: { type: 'string', enum: ['pass', 'fail', 'skip'] },
          details: { type: 'string', description: 'What you did and what you observed.' },
        },
      },
    },
    commands: {
      type: 'array',
      description: 'Test suites, linters, builds and other commands you ran.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['command', 'result'],
        properties: { command: { type: 'string' }, result: { type: 'string', description: 'e.g. "42 passed, 0 failed"' } },
      },
    },
    screenshots: {
      type: 'array',
      description: 'One short caption per screenshot you took with browser_take_screenshot, in the order you took them.',
      items: { type: 'string' },
    },
    fixInstructions: { type: 'string', description: 'When the verdict is fail: precise, actionable instructions for the developer.' },
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function optionalString(value: unknown): value is string | null | undefined {
  return value == null || typeof value === 'string';
}

function normalizeReport(raw: unknown): QaReport | null {
  if (!isRecord(raw) || (raw.verdict !== 'pass' && raw.verdict !== 'fail')) return null;
  // Older/partial reports may omit collections and descriptive fields or send null.
  // Keep their empty defaults, but reject wrong supplied types and unknown check
  // results instead of silently dropping evidence or inventing a passing check.
  if (!optionalString(raw.summary) || !optionalString(raw.fixInstructions)) return null;
  const rawChecks = raw.checks ?? [];
  const rawCommands = raw.commands ?? [];
  const rawScreenshots = raw.screenshots ?? [];
  if (!Array.isArray(rawChecks) || !Array.isArray(rawCommands) || !Array.isArray(rawScreenshots)) return null;

  const checks: QaCheck[] = [];
  for (const check of rawChecks) {
    if (!isRecord(check) || !optionalString(check.name) || !optionalString(check.details)) return null;
    if (check.result !== 'pass' && check.result !== 'fail' && check.result !== 'skip') return null;
    checks.push({ name: check.name ?? '', result: check.result, details: check.details ?? '' });
  }
  const commands: QaReport['commands'] = [];
  for (const command of rawCommands) {
    if (!isRecord(command) || !optionalString(command.command) || !optionalString(command.result)) return null;
    commands.push({ command: command.command ?? '', result: command.result ?? '' });
  }
  const screenshots: string[] = [];
  for (const caption of rawScreenshots) {
    if (typeof caption !== 'string') return null;
    screenshots.push(caption);
  }
  return {
    verdict: raw.verdict,
    summary: raw.summary ?? '',
    checks,
    commands,
    screenshots,
    fixInstructions: raw.fixInstructions || undefined,
  };
}

export function parseReport(result: Pick<SessionResult, 'structured' | 'text'>): QaReport | null {
  let raw: unknown = result.structured;
  if (!raw && typeof result.text === 'string' && result.text) {
    // Terminal agents end their last message with the report, usually in a ```json block.
    const fenced = [...result.text.matchAll(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/g)].map((m) => m[1]).reverse();
    for (const json of [...fenced, result.text.match(/\{[\s\S]*\}/)?.[0]].filter((j): j is string => !!j)) {
      try {
        raw = JSON.parse(json);
        break;
      } catch {
        raw = null;
      }
    }
  }
  return normalizeReport(raw);
}
