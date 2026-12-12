import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { assertPortReleased, assertRecoveryLogs, demoBanner, restartState, smokeArguments, startRestartOffice, waitForPersistedDraft } from './smokeRestart.mjs';

const projectId = 'demo-co/new-app';
const fixture = () => ({
  demo: true,
  repos: [
    { id: 'demo-co/existing', fullName: 'demo-co/existing', floor: 1, issues: [1], syncError: undefined as string | undefined },
    { id: projectId, fullName: projectId, floor: 2, issues: [] as number[], syncError: undefined as string | undefined,
      appStarter: { id: 'draft', revision: 2, status: 'interview', approved: undefined as object | undefined,
        ledger: [] as object[], problem: undefined as string | undefined,
        messages: [{ id: 'manager-1', from: 'manager', text: 'Make an app' }, { id: 'ceo-1', from: 'ceo', text: 'Who uses it?' }] } },
  ],
  agents: [
    { id: 'ceo', name: 'CEO', repoId: '', role: 'ceo', desk: 0, status: 'idle' },
    { id: 'agent-1', name: 'Ada', repoId: 'demo-co/existing', role: 'agent', desk: 0, status: 'working' },
  ],
});
const draftOf = (state: ReturnType<typeof fixture>) => state.repos[1].appStarter!;

describe('installed restart smoke', () => {
  it('keeps the existing invocation and accepts an optional retained tarball with restart', () => {
    expect(smokeArguments([])).toEqual({ restart: false, tarball: undefined });
    expect(smokeArguments(['retained.tgz'])).toEqual({ restart: false, tarball: 'retained.tgz' });
    expect(smokeArguments(['--restart'])).toEqual({ restart: true, tarball: undefined });
    expect(smokeArguments(['retained.tgz', '--restart'])).toEqual({ restart: true, tarball: 'retained.tgz' });
    expect(smokeArguments(['--restart', 'retained.tgz'])).toEqual({ restart: true, tarball: 'retained.tgz' });
    expect(() => smokeArguments(['--typo'])).toThrow('Usage');
  });

  it('compares identity and draft content, ignoring ordering of entities and transient activity', () => {
    const original = fixture(), restored = fixture();
    restored.agents[1].status = 'idle';
    restored.agents.reverse();
    restored.repos.reverse();
    expect(restartState(restored, projectId, true)).toEqual(restartState(original, projectId, true));
    restored.agents[0].id = 'replacement';
    expect(restartState(restored, projectId, true)).not.toEqual(restartState(original, projectId, true));
  });

  it.each(['revision', 'message text', 'message ID', 'message author', 'repository identity', 'agent assignment'])('detects changed %s', change => {
    const restored = fixture();
    if (change === 'revision') draftOf(restored).revision++;
    if (change === 'message text') draftOf(restored).messages[1].text = 'A different question';
    if (change === 'message ID') draftOf(restored).messages[1].id = 'new-question';
    if (change === 'message author') draftOf(restored).messages[0].from = 'ceo';
    if (change === 'repository identity') restored.repos[0].id = 'another';
    if (change === 'agent assignment') restored.agents[1].repoId = '';
    expect(restartState(restored, projectId, true)).not.toEqual(restartState(fixture(), projectId, true));
  });

  it('rejects missing drafts, approvals, issues, workers, sync errors and non-demo views', () => {
    const mutations: ((state: ReturnType<typeof fixture>) => void)[] = [
      s => { delete s.repos[1].appStarter; },
      s => { draftOf(s).approved = {}; },
      s => { draftOf(s).ledger.push({}); },
      s => { s.repos[1].issues.push(1); },
      s => { s.agents[1].repoId = projectId; },
      s => { s.repos[1].syncError = 'could not sync'; },
      s => { draftOf(s).problem = 'recovery failed'; },
      s => { s.demo = false; },
    ];
    for (const mutate of mutations) {
      const state = fixture();
      mutate(state);
      expect(() => restartState(state, projectId, true)).toThrow();
    }
  });

  it('waits for a matching persisted interview rather than just an existing state file', async () => {
    const expected = restartState(fixture(), projectId, true);
    const stale = fixture();
    draftOf(stale).messages.pop();
    const saved = fixture();
    const read = vi.fn<() => ReturnType<typeof fixture> | undefined>()
      .mockReturnValueOnce(undefined).mockReturnValueOnce(stale).mockReturnValue(saved);
    const pause = vi.fn(async () => {});
    const check = vi.fn();
    expect(await waitForPersistedDraft(read, expected, projectId, check, 3, pause)).toBe(saved);
    expect(pause).toHaveBeenCalledTimes(2);
    expect(check).toHaveBeenCalledTimes(3);
    await expect(waitForPersistedDraft(() => stale, expected, projectId, check, 2, pause)).rejects.toThrow('Timed out waiting for the persisted interview');
  });

  it('requires the owned demo banner and exact state path and detects persistence/recovery warnings', () => {
    const stateFile = path.join('fixture', 'demo-state.json');
    const banner = `DEMO MODE: fake GitHub + fake agents\n   state: ${stateFile}\n`;
    expect(demoBanner(banner, stateFile)).toBe(true);
    expect(demoBanner(banner, path.join('other', 'demo-state.json'))).toBe(false);
    expect(demoBanner(`state: ${stateFile}`, stateFile)).toBe(false);
    expect(() => assertRecoveryLogs(banner, '')).not.toThrow();
    for (const warning of ['could not save the state', 'could not save the demo PR numbers', 'could not reconnect to the terminal keeper', 'Error: shutdown failed']) {
      expect(() => assertRecoveryLogs(banner, warning)).toThrow('persistence/recovery warnings');
    }
  });

  it('checks port release by binding only the selected loopback port', async () => {
    const server = net.createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;
    try {
      await expect(assertPortReleased(port)).rejects.toThrow('was not released');
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
    await expect(assertPortReleased(port)).resolves.toBeUndefined();
  });

  it.each([0, 1])('requires an acknowledged clean IPC shutdown (exit %s)', async code => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'package-restart-test-'));
    const stateFile = path.join(tmp, 'demo-state.json');
    const log = path.join(tmp, 'boot');
    const script = `
      process.on('message', m => {
        if (m.type !== 'office:shutdown' || m.restart !== false) process.exit(2);
        console.log('stop: stopping floor previews');
        process.exit(${code});
      });
      console.log(${JSON.stringify(`DEMO MODE: fake GitHub + fake agents\nstate: ${stateFile}`)});
    `;
    const office = startRestartOffice(['-e', script], {}, stateFile, log);
    try {
      await vi.waitFor(() => expect(office.ready()).toBe(true), { timeout: 10_000 });
      if (code === 0) await expect(office.stop()).resolves.toBeUndefined();
      else await expect(office.stop()).rejects.toThrow('did not exit cleanly');
      expect(fs.readFileSync(`${log}.stdout.log`, 'utf8')).toContain('stop: stopping floor previews');
    } finally {
      await office.cleanup();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 20_000);
});
