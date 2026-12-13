// Opt-in package smoke: compare durable identities and own the installed demo's IPC lifecycle.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

export function smokeArguments(args) {
  const restart = args.includes('--restart');
  const paths = args.filter((arg) => arg !== '--restart');
  assert.ok(paths.length <= 1 && !paths[0]?.startsWith('--'), 'Usage: smoke-package.mjs [--restart] [tarball]');
  return { restart, tarball: paths[0] };
}

function identities(items, fields) {
  assert.ok(Array.isArray(items) && items.length, 'Missing demo identities');
  const rows = items.map((item) => {
    assert.ok(typeof item.id === 'string' && item.id, 'Missing demo identity');
    return fields.map((field) => item[field]);
  });
  assert.equal(new Set(items.map((item) => item.id)).size, items.length, 'Duplicate demo identities');
  return rows.sort((a, b) => a[0].localeCompare(b[0]));
}

export function restartState(state, projectId, live) {
  assert.ok(state, 'Missing demo state');
  if (live) assert.equal(state.demo, true, 'Expected a demo office');
  const repos = identities(state.repos, ['id', 'fullName', 'floor']);
  const agents = identities(state.agents, ['id', 'name', 'repoId', 'role', 'desk']);
  const repo = state.repos.find((r) => r.id === projectId);
  assert.ok(repo?.appStarter, 'Missing guided app draft');
  if (live) {
    for (const r of state.repos) assert.ok(!r.syncError, `Repository ${r.id} sync failed: ${r.syncError}`);
    assert.equal(repo.issues.length, 0, 'Plan issues before approval');
  }
  assert.equal(state.agents.filter((a) => a.repoId === projectId).length, 0, 'Workers before approval');
  const { id, revision, status, messages, approved, ledger, problem } = repo.appStarter;
  assert.ok(typeof id === 'string' && id && Number.isInteger(revision), 'Invalid draft identity/revision');
  assert.equal(status, 'interview', 'Draft was not restored as an interview');
  assert.equal(approved, undefined, 'Draft was approved');
  assert.deepEqual(ledger, [], 'Publication ledger before approval');
  assert.equal(problem, undefined, 'Draft recovery problem');
  assert.ok(Array.isArray(messages) && messages.some((m) => m.from === 'ceo'), 'Missing CEO question');
  for (const m of messages) {
    assert.ok(m.id && ['manager', 'ceo'].includes(m.from) && typeof m.text === 'string' && m.text.trim(), 'Invalid draft message');
  }
  return { repos, agents, draft: { id, revision, status, messages: messages.map(({ id, from, text }) => ({ id, from, text })) } };
}

export async function waitForPersistedDraft(read, expected, projectId, checkRunning, attempts = 100, pause = () => delay(100)) {
  let mismatch;
  for (let i = 0; i < attempts; i++) {
    checkRunning();
    const saved = read();
    if (saved) {
      try {
        assert.deepEqual(restartState(saved, projectId, false), expected, 'Persisted identities/draft differ from the live interview');
        return saved;
      } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        mismatch = error;
      }
    }
    if (i + 1 < attempts) await pause();
  }
  throw new Error(`Timed out waiting for the persisted interview: ${mismatch?.message ?? 'state file missing'}`, { cause: mismatch });
}

export function assertRecoveryLogs(stdout, stderr) {
  const warnings = `${stdout}\n${stderr}`.split(/\r?\n/).filter((line) =>
    /could not (?:save|write|load|restore|recover|reconnect|resume|pick up)|(?:persistence|recovery|restore|shutdown) (?:warning|failed|error)|(?:^|\s)(?:Error|TypeError):/i.test(line));
  assert.deepEqual(warnings, [], 'Demo persistence/recovery warnings (see retained boot logs)');
}

export function demoBanner(stdout, stateFile) {
  return stdout.includes('DEMO MODE: fake GitHub + fake agents') &&
    stdout.split(/\r?\n/).some((line) => line.trim() === `state: ${stateFile}`);
}

export async function assertPortReleased(port) {
  const socket = net.createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(port, '127.0.0.1', () => socket.close((error) => error ? reject(error) : resolve()));
  }).catch((error) => { throw new Error(`Demo port ${port} was not released`, { cause: error }); });
}

// This is the CLI itself (it imports the installed server in-process), not a shell or launcher.
export function startRestartOffice(args, env, stateFile, logPrefix) {
  for (const channel of ['stdout', 'stderr']) fs.writeFileSync(`${logPrefix}.${channel}.log`, '');
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let stdout = '', stderr = '', startupError;
  const capture = (stream, channel, append) => {
    stream.setEncoding('utf8');
    stream.on('data', (text) => {
      append(text);
      fs.appendFileSync(`${logPrefix}.${channel}.log`, text);
      process[channel].write(text);
    });
  };
  capture(child.stdout, 'stdout', (text) => { stdout += text; });
  capture(child.stderr, 'stderr', (text) => { stderr += text; });
  child.on('error', (error) => { startupError = error; });
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
  const running = () => child.pid && child.exitCode === null && child.signalCode === null;
  const checkChild = () => {
    if (startupError) throw startupError;
    assert.ok(running(), `Installed demo exited early (${child.exitCode ?? child.signalCode})`);
  };
  const checkRunning = () => {
    checkChild();
    assertRecoveryLogs(stdout, stderr);
  };
  const stop = async () => {
    checkChild();
    assert.ok(child.connected, 'Installed demo has no shutdown IPC channel');
    // The runtime has a 15s emergency exit; demand completion before that fallback.
    const timeout = 14_000;
    let timer;
    try {
      const result = await Promise.race([
        closed,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Graceful demo shutdown timed out')), timeout); }),
        new Promise((_, reject) => child.send({ type: 'office:shutdown', restart: false }, (error) => { if (error) reject(error); })),
      ]);
      assert.deepEqual(result, { code: 0, signal: null }, 'Installed demo did not exit cleanly');
      assert.ok(stdout.includes('stop: stopping floor previews'), 'Installed demo did not acknowledge graceful shutdown');
      assertRecoveryLogs(stdout, stderr);
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    child, checkRunning, ready: () => demoBanner(stdout, stateFile), stop,
    async cleanup() {
      if (!running()) return;
      try { await stop(); }
      catch (error) {
        console.error('Graceful demo cleanup failed:', error);
        if (running()) {
          console.error('Terminating only the owned demo child after failed graceful cleanup');
          child.kill();
        }
        await closed;
      }
    },
  };
}
