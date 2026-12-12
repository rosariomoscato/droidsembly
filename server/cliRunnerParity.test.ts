import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentCli } from '../shared/types.ts';
import type { SessionCallbacks, SessionHandle, SessionOptions } from './agentRunner.ts';
import { handleHook, startCliSession } from './cliRunner.ts';
import type { Pty } from './ptyClient.ts';
import { AgentTerminal } from './terminal.ts';

const { spawn, codexThread } = vi.hoisted(() => ({
  spawn: vi.fn<typeof import('./ptyClient.ts').spawnPty>(),
  codexThread: vi.fn<typeof import('./clis.ts').codexThread>(),
}));
vi.mock('./ptyClient.ts', () => ({
  terminalsAvailable: true, spawnPty: spawn, keeperHookUrl: () => null,
}));
vi.mock('./clis.ts', async (original) => ({
  ...await original<typeof import('./clis.ts')>(),
  commandFor: (cli: AgentCli) => ({ file: `fake-${cli}`, args: [] }),
  checkOpenCodeVersion: async () => null,
  codexThread,
}));

// Deliver the same events as the keeper, without starting a process or opening a socket.
function fakePty() {
  const dataListeners: ((data: string) => void)[] = [];
  const exitListeners: ((code: number) => void)[] = [];
  const exit = (code: number) => {
    for (const cb of exitListeners.splice(0)) cb(code);
  };
  return {
    pid: 1,
    write: vi.fn(),
    resize: vi.fn(),
    setMeta: vi.fn(),
    onData: (cb: (data: string) => void) => dataListeners.push(cb),
    onExit: (cb: (code: number) => void) => exitListeners.push(cb),
    kill: vi.fn(() => exit(0)),
    data: (data: string) => dataListeners.forEach((cb) => cb(data)),
    exit,
  } satisfies Pty & { data(data: string): void; exit(code: number): void };
}

function callbacks() {
  return {
    log: vi.fn(), tool: vi.fn(), sessionId: vi.fn(), browserUrl: vi.fn(), screenshot: vi.fn(),
    finished: vi.fn<SessionCallbacks['finished']>(),
    usage: vi.fn(), usageBatch: vi.fn(), quota: vi.fn(),
  } satisfies SessionCallbacks;
}

const prompt = 'Complete the synthetic task';
const reply = 'The task is complete.';
const providers = ['claude', 'codex', 'opencode'] as const;
let terminal: AgentTerminal;
let pty: ReturnType<typeof fakePty>;
let handles: SessionHandle[];

beforeEach(() => {
  vi.useFakeTimers();
  terminal = new AgentTerminal();
  pty = fakePty();
  handles = [];
  spawn.mockReset().mockReturnValue(pty);
  codexThread.mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  for (const handle of handles) handle.stop();
  await terminal.releaseIdle?.();
  await vi.advanceTimersByTimeAsync(5000);
  terminal.dispose();
  vi.clearAllTimers();
  vi.useRealTimers();
});

async function start(cli: AgentCli, patch: Partial<SessionOptions> = {}) {
  const opts: SessionOptions = {
    cwd: process.env.SWARM_HOME!, prompt, systemAppend: '', model: '', effort: 'medium',
    browserTesting: false, additionalDirectories: [], role: 'agent', cli, terminal, ...patch,
  };
  const cb = callbacks();
  const handle = startCliSession(opts, cb);
  handles.push(handle);
  await vi.advanceTimersByTimeAsync(0);
  const [, args, , rawMeta] = spawn.mock.calls[0];
  const meta = rawMeta as { token: string; dir: string };
  const hook = (body: Record<string, unknown>) => handleHook(meta.token, body);
  const id = cli === 'codex' ? 'synthetic-thread' : args[args.indexOf(cli === 'claude' ? '--session-id' : '--session') + 1];
  const complete = (text = reply, input = opts.prompt) => hook({
    hook_event_name: cli === 'claude' ? 'Stop' : 'TurnComplete',
    session_id: id, last_assistant_message: text, input,
  });
  return { opts, cb, hook, meta, id, complete };
}

describe('terminal provider completion contract', () => {
  it.each(providers)('%s finishes once without optional usage data and reuses the learned identity', async (cli) => {
    const session = await start(cli, { keepAlive: true });
    const { cb, hook, id, complete, meta, opts } = session;

    if (cli === 'claude') {
      const transcript = path.join(meta.dir, 'synthetic.jsonl');
      const submitted = { hook_event_name: 'UserPromptSubmit', session_id: id, transcript_path: transcript, prompt };
      hook(submitted);
      expect(cb.sessionId).not.toHaveBeenCalled();
      fs.writeFileSync(transcript, '{}\n');
      hook(submitted);
      expect(cb.sessionId).toHaveBeenCalledExactlyOnceWith(id);
    } else if (cli === 'codex') {
      // A side thread can finish before the main one; its prompt does not match the task.
      hook({ hook_event_name: 'TurnComplete', session_id: 'side-thread', input: 'Title the task', last_assistant_message: 'Side reply' });
      await vi.advanceTimersByTimeAsync(3000);
      expect(cb.finished).not.toHaveBeenCalled();
      expect(cb.sessionId).not.toHaveBeenCalled();
    }

    complete();
    if (cli === 'codex') {
      // Even a matching prompt cannot replace the established main thread.
      hook({ hook_event_name: 'TurnComplete', session_id: 'side-thread', input: prompt, last_assistant_message: 'Wrong reply' });
    }
    await vi.advanceTimersByTimeAsync(2999);
    expect(cb.finished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(cb.finished).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ok: true, text: reply, errors: [] }));
    expect(cb.sessionId).toHaveBeenCalledExactlyOnceWith(id);
    expect(cb.usage).not.toHaveBeenCalled();
    expect(cb.usageBatch).not.toHaveBeenCalled();
    expect(cb.quota).not.toHaveBeenCalled();
    expect(terminal.live).toBe(true);

    // A repeat notification at the idle prompt must not complete the task again.
    complete();
    complete('Late reply');
    await vi.advanceTimersByTimeAsync(3000);
    expect(cb.finished).toHaveBeenCalledTimes(1);

    const followup = callbacks();
    const nextPrompt = 'Continue the synthetic task';
    handles.push(startCliSession({ ...opts, prompt: nextPrompt, resumeSessionId: id }, followup));
    await vi.advanceTimersByTimeAsync(150);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(followup.sessionId).toHaveBeenCalledExactlyOnceWith(id);
    expect(pty.write).toHaveBeenCalledWith(`\x1b[200~${nextPrompt}\x1b[201~`);
    complete('Follow-up reply', nextPrompt);
    await vi.advanceTimersByTimeAsync(3000);
    pty.exit(0);
    await vi.advanceTimersByTimeAsync(3000);
    expect(followup.finished).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ok: true, text: 'Follow-up reply', errors: [],
    }));
    expect(cb.finished).toHaveBeenCalledTimes(1);
    expect(terminal.live).toBe(false);
  });

  it('Claude StopFailure cancels pending completion and reports the failure only once', async () => {
    const { cb, hook, complete } = await start('claude');
    complete();
    hook({ hook_event_name: 'StopFailure', error: 'overloaded', error_details: 'Synthetic failure' });
    complete('Late success');
    await vi.advanceTimersByTimeAsync(3000);
    expect(cb.finished).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ok: false, text: reply, errors: ['Claude Code stopped: overloaded (Synthetic failure)'],
    }));
    expect(cb.finished.mock.calls[0][0].interrupted).toBeUndefined();
    expect(terminal.live).toBe(false);
  });

  it.each([0, 7])('Codex exit %i before any completion is a failure, even with a late notify', async (code) => {
    const { cb, complete } = await start('codex');
    pty.exit(code);
    complete();
    await vi.advanceTimersByTimeAsync(3000);
    expect(cb.finished).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ok: false, text: '', errors: [`Codex exited${code ? ` with code ${code}` : ''} before finishing.`],
    }));
    expect(cb.finished.mock.calls[0][0].interrupted).toBeUndefined();
  });

  it('OpenCode preserves TurnError when the process exits cleanly during the grace period', async () => {
    const { cb, hook, complete, id } = await start('opencode');
    hook({ hook_event_name: 'TurnError', session_id: id, error: 'Synthetic provider failure' });
    expect(cb.finished).not.toHaveBeenCalled();
    pty.exit(0);
    complete('Late success');
    await vi.advanceTimersByTimeAsync(3000);
    expect(cb.finished).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ok: false, text: '', errors: ['OpenCode: Synthetic provider failure'],
    }));
    expect(cb.finished.mock.calls[0][0].interrupted).toBeUndefined();
  });
});

describe('terminal provider interruption contract', () => {
  it('Claude Esc requires a new interruption line before settling the turn', async () => {
    const { cb, hook, complete } = await start('claude', { keepAlive: true });
    hook({ hook_event_name: 'UserPromptSubmit', prompt });
    pty.data('Interrupted · What should Claude do instead?\r\n');
    await vi.advanceTimersByTimeAsync(10);
    expect(terminal.screen()).toContain('Interrupted');
    terminal.onInput!('\x1b');
    await vi.advanceTimersByTimeAsync(800);
    expect(cb.finished).not.toHaveBeenCalled();
    pty.data('Interrupted · What should Claude do instead?\r\n');
    await vi.advanceTimersByTimeAsync(1000);
    expect(cb.finished).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ok: false, text: '', errors: ['Interrupted in the terminal'], interrupted: true,
    }));
    expect(terminal.live).toBe(true);
    complete('Late success');
    pty.exit(0);
    await vi.advanceTimersByTimeAsync(3000);
    expect(cb.finished).toHaveBeenCalledTimes(1);
  });

  it.each(['codex', 'opencode'] as const)('%s Interrupt wins over a pending completion and later exit', async (cli) => {
    const { cb, hook, complete, id } = await start(cli, { keepAlive: true });
    complete();
    hook({ hook_event_name: 'Interrupt', session_id: id });
    expect(cb.finished).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ok: false, text: reply, errors: ['Interrupted in the terminal'], interrupted: true,
    }));
    expect(terminal.live).toBe(true);
    hook({ hook_event_name: 'Interrupt', session_id: id });
    complete('Late success');
    pty.exit(0);
    await vi.advanceTimersByTimeAsync(3000);
    expect(cb.finished).toHaveBeenCalledTimes(1);
  });
});
