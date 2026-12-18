import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { createDemoBackend } from './demo.ts';
import { git } from './exec.ts';
import { DEFAULT_CLOUD } from '../shared/cloud.ts';
import { Swarm } from './swarm.ts';

const { home } = vi.hoisted(() => ({ home: `${process.env.SWARM_HOME}/cloud-profiles` }));
vi.mock('./config.ts', async original => ({
  ...await original<typeof import('./config.ts')>(),
  HOME_DIR: home, STATE_FILE: `${home}/state.json`, WORKSPACE_ROOT: `${home}/workspaces`,
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  for (const m of ['log', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function connectedOffice() {
  const backend = createDemoBackend();
  // These fixtures exercise agent lifecycles, not demo preview sockets.
  backend.previews = { ...backend.previews, hasDefault: async () => false };
  const swarm = new Swarm(backend);
  const connecting = swarm.connectRepo('demo-co/pixel-todo', { onboardCeo: false, autoAssign: false, autoMerge: false });
  await vi.advanceTimersByTimeAsync(2000);
  const repo = await connecting;
  return { backend, swarm, repo };
}

async function office(profile: 'review' | 'vercel' = 'review', cli: 'claude' | 'codex' | 'opencode' = 'opencode') {
  const { backend, swarm, repo } = await connectedOffice();
  await swarm.setCloudKey('demo-key');
  const worker = swarm.hireAgent(repo.id, { name: 'Profile worker', host: 'box', profile, cli, strict: true });
  await vi.advanceTimersByTimeAsync(10_000);
  const handlers: Record<string, (raw: unknown) => void> = {};
  const ws = { OPEN: 1, readyState: 1, bufferedAmount: 0, send: () => undefined, close: () => undefined, on: (event: string, fn: (raw: unknown) => void) => { handlers[event] = fn; } };
  swarm.attachTerminal(worker.id, ws as unknown as WebSocket);
  handlers.message?.(JSON.stringify({ t: 'input', data: 'demo-code\r' }));
  await vi.advanceTimersByTimeAsync(5000);
  const agent = () => swarm.snapshot().agents.find(a => a.id === worker.id)!;
  expect(agent().needsSignIn).toBe(false);
  return { backend, swarm, repo, worker, agent };
}

async function shutdownWithFakeClock(swarm: Swarm) {
  let done = false;
  const shutdown = swarm.shutdown();
  const settled = () => { done = true; };
  void shutdown.then(settled, settled);
  // The headless terminal parses pending writes on timers before persisting.
  await vi.waitFor(() => expect(done).toBe(true));
  await shutdown;
}

describe('manual local review', () => {
  it('keeps Generic as default and reuses the profile terminal and persisted report', async () => {
    const { backend, swarm, repo } = await connectedOffice();
    const worker = swarm.hireAgent(repo.id, { host: 'local', cli: 'codex' });
    expect(worker.profile).toBe('generic');
    expect(() => swarm.updateAgent(worker.id, { profile: 'vercel' })).toThrow('requires an Upstash Box');
    swarm.updateAgent(worker.id, { profile: 'review' });
    const sessions = vi.spyOn(backend, 'startSession');
    const verify = vi.spyOn(backend.machines, 'verifyReviewDesk');
    const install = vi.spyOn(backend, 'installDeps');
    const ordinaryDesk = vi.spyOn(backend.machines, 'prepareDesk');
    const cloudDesk = vi.spyOn(swarm['boxMachines'], 'prepareProfileDesk');
    const persistedAgent = swarm['agent'](worker.id);
    expect(swarm['available'](swarm['repo'](repo.id))).not.toContain(persistedAgent);
    await expect(swarm.assign(worker.id, 1)).rejects.toThrow('reserved');
    await expect(swarm.sendToQa(repo.id, 1, worker.id)).rejects.toThrow('reserved');
    expect(() => swarm.analyze(worker.id, 'Read this')).toThrow('selected profile');
    swarm.startProfile(worker.id, { instructions: 'Review the synthetic app' });
    expect(() => swarm.updateAgent(worker.id, { profile: 'generic' })).toThrow('Clear the desk');
    await vi.advanceTimersByTimeAsync(10_000);
    const report = swarm.profileReport(worker.id)!;
    expect(report).toMatchObject({ profile: 'review', phase: 'complete', commit: 'a'.repeat(40), approval: null });
    expect(report.report).toContain('Demo application review');
    expect(sessions).toHaveBeenCalledTimes(1);
    expect(sessions.mock.calls[0][0]).toMatchObject({ task: 'profile', keepAlive: false, cli: 'codex', additionalDirectories: [] });
    expect(sessions.mock.calls[0][0].systemAppend).toContain(`Local work profile v1 for ${repo.fullName}, commit ${report.commit}`);
    expect(verify).toHaveBeenCalledWith(persistedAgent.machine, repo.fullName, persistedAgent.branch, report.commit);
    expect(ordinaryDesk).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    expect(cloudDesk).not.toHaveBeenCalled();
    expect(() => swarm.approveProfile(worker.id, { id: report.id })).toThrow('requires an Upstash Box');
    await swarm['writeState']();
    const restored = new Swarm(backend);
    const startup = restored.init();
    await vi.advanceTimersByTimeAsync(10_000);
    await startup;
    expect(restored.snapshot().agents.find(a => a.id === worker.id)).toMatchObject({ host: 'local', profile: 'review' });
    expect(restored.profileReport(worker.id)).toEqual(report);
    expect(sessions).toHaveBeenCalledTimes(1);
    await restored.shutdown();
  });

  it('blocks replacement or host changes while cancelled prep settles and refuses a changed checkout', async () => {
    const { backend, swarm, repo } = await connectedOffice();
    const worker = swarm.hireAgent(repo.id, { host: 'local', profile: 'review' });
    const sessions = vi.spyOn(backend, 'startSession');
    let finishPrep!: (desk: { cwd: string; commit: string }) => void;
    const pending = new Promise<{ cwd: string; commit: string }>(resolve => { finishPrep = resolve; });
    const prepare = vi.spyOn(backend.machines, 'prepareReviewDesk').mockImplementationOnce(() => pending);
    const request = { instructions: 'Review the app' };
    swarm.startProfile(worker.id, request);
    await vi.advanceTimersByTimeAsync(0);
    expect(prepare).toHaveBeenCalledTimes(1);
    swarm.stopAgent(worker.id);
    swarm.resetAgent(worker.id);
    expect(() => swarm.startProfile(worker.id, request)).toThrow('cleanup');
    expect(() => swarm.updateAgent(worker.id, { host: 'box' })).toThrow('cleanup');
    finishPrep({ cwd: '/demo/desk', commit: 'b'.repeat(40) });
    await vi.advanceTimersByTimeAsync(0);
    expect(swarm.profileReport(worker.id)).toMatchObject({ phase: 'stopped', commit: '' });
    vi.spyOn(backend.machines, 'verifyReviewDesk').mockRejectedValueOnce(new Error('Checkout changed'));
    swarm.startProfile(worker.id, request);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(swarm.profileReport(worker.id)).toMatchObject({ phase: 'error', report: 'Checkout changed' });
    expect(sessions).not.toHaveBeenCalled();
  });

  it('keeps the Vercel restriction and the existing Generic move', async () => {
    const { swarm, worker, agent } = await office();
    const remove = vi.spyOn(swarm['boxMachines'], 'remove').mockResolvedValue({ removed: true, patches: [] });
    swarm.updateAgent(worker.id, { profile: 'vercel' });
    expect(() => swarm.updateAgent(worker.id, { host: 'local' })).toThrow('Switch to Generic');
    expect(() => swarm.updateAgent(worker.id, { host: 'local', profile: 'generic' })).toThrow('separately');
    swarm.updateAgent(worker.id, { profile: 'generic' });
    swarm.updateAgent(worker.id, { host: 'local' });
    expect(agent()).toMatchObject({ host: 'local', profile: 'generic', task: null });
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('moves an idle Review only after pausing its same Box and retains it across restart and cleanup', async () => {
    const { backend, swarm, repo, worker, agent } = await office();
    swarm.updateSettings({ cloud: { ...DEFAULT_CLOUD, boxLimit: 1 } });
    const machine = swarm['agent'](worker.id).machine!;
    const id = (await swarm['boxMachines'].boxId(machine))!;
    const api = swarm.cloud.boxApi()!;
    const pauseBox = api.pause.bind(api);
    let finishPause!: () => void;
    const pending = new Promise<void>(resolve => { finishPause = resolve; });
    const pause = vi.spyOn(api, 'pause').mockImplementationOnce(async box => {
      await pending;
      await pauseBox(box);
    });
    const remove = vi.spyOn(api, 'remove');
    const run = vi.spyOn(api, 'run');
    const moving = swarm.updateAgent(worker.id, { host: 'local' });
    await vi.advanceTimersByTimeAsync(0);
    expect(pause).toHaveBeenCalledWith(id);
    expect(agent()).toMatchObject({ host: 'box', profile: 'review', status: 'idle' });
    expect(() => swarm.updateAgent(worker.id, { profile: 'generic' })).toThrow('host move');
    expect(() => swarm.startProfile(worker.id, { instructions: 'Review the app' })).toThrow('cleanup');
    expect(() => swarm.fireAgent(worker.id)).toThrow('host move');
    expect(() => swarm.disconnectRepo(repo.id)).toThrow('host move');
    await expect(swarm.openCodeModels(worker.id)).rejects.toThrow('host move');
    await expect(swarm.setCloudKey('')).rejects.toThrow('Review move');
    finishPause();
    await moving;
    expect(agent()).toMatchObject({ host: 'local', profile: 'review', status: 'idle' });
    expect(await api.get(id)).toMatchObject({ id, status: 'paused' });
    expect(run).not.toHaveBeenCalled();
    const persisted = JSON.parse(await fs.readFile(`${home}/state.json`, 'utf8'));
    expect(persisted.agents.find((a: { id: string }) => a.id === worker.id).host).toBeUndefined();
    expect(persisted.retainedReviewBoxes).toContainEqual({ agentId: worker.id, machine, id });
    const restored = new Swarm(backend);
    const startup = restored.init();
    await vi.advanceTimersByTimeAsync(10_000);
    await startup;
    expect(restored.snapshot().agents.find(a => a.id === worker.id)).toMatchObject({ host: 'local', profile: 'review' });
    expect(restored.cloud.countedBoxes()).toBeNull();
    expect(() => restored.hireAgent(repo.id, { host: 'box', strict: true })).toThrow('Box limit (1)');
    restored.disconnectRepo(repo.id);
    await restored.setCloudKey('');
    await restored.setCloudKey('demo-key');
    await restored['sweepMachines']();
    await restored.deleteCloudOrphans();
    expect(remove).not.toHaveBeenCalledWith(id);
    expect(await api.get(id)).toMatchObject({ id, status: 'paused' });
    await restored.shutdown();
  });

  it('refuses an unowned local desk before releasing its terminal or preparing Review', async () => {
    const { backend, swarm, repo } = await connectedOffice();
    const worker = swarm.hireAgent(repo.id, { host: 'local', profile: 'review' });
    const terminal = swarm['terminalFor'](swarm['agent'](worker.id));
    terminal.releaseIdle = vi.fn(async () => undefined);
    const release = vi.spyOn(backend.machines, 'release');
    const prepare = vi.spyOn(backend.machines, 'prepareReviewDesk');
    vi.spyOn(backend.machines, 'releaseReviewDesk').mockRejectedValueOnce(new Error('Unowned worktree'));
    swarm.startProfile(worker.id, { instructions: 'Review the app' });
    await vi.advanceTimersByTimeAsync(0);
    expect(swarm.profileReport(worker.id)).toMatchObject({ phase: 'error', report: 'Unowned worktree' });
    expect(release).not.toHaveBeenCalled();
    expect(terminal.releaseIdle).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });

  it.each(['staged files', 'empty desk with stale registration', 'missing desk with stale registration'])(
    'keeps Generic preparation off a preserved Review clone with %s', async fixture => {
      const { backend, swarm, repo } = await connectedOffice();
      const worker = swarm.hireAgent(repo.id, { host: 'local', profile: 'review' });
      const machine = swarm['agent'](worker.id).machine!;
      const other = swarm['state'].agents.find(a => a.repoId === repo.id && a.id !== worker.id)!;
      await fs.mkdir(home, { recursive: true });
      const dir = await fs.mkdtemp(path.join(home, 'review-guard-'));
      const desk = path.join(dir, 'desk');
      const registration = path.join(dir, 'clone', '.git', 'worktrees', 'review', 'gitdir');
      let active = swarm;
      try {
        if (fixture !== 'missing desk with stale registration') await fs.mkdir(desk);
        if (fixture === 'staged files') {
          await git(['init', '-q'], { cwd: desk });
          await fs.writeFile(path.join(desk, 'tracked.txt'), 'staged');
          await git(['add', 'tracked.txt'], { cwd: desk });
          await fs.writeFile(path.join(desk, 'tracked.txt'), 'unstaged');
          await fs.writeFile(path.join(desk, 'new.txt'), 'untracked');
        } else {
          await fs.mkdir(path.dirname(registration), { recursive: true });
          await fs.writeFile(registration, `${path.join(desk, '.git')}\n`);
          const expired = new Date('2000-01-01');
          await fs.utimes(registration, expired, expired);
        }

        const prepare = vi.spyOn(backend.machines, 'prepareDesk');
        const sweep = vi.spyOn(backend.machines, 'sweep');
        swarm.updateAgent(worker.id, { profile: 'generic' });
        if (fixture !== 'staged files') {
          await shutdownWithFakeClock(swarm);
          active = new Swarm(backend);
          const startup = active.init();
          await vi.advanceTimersByTimeAsync(10_000);
          await startup;
        }
        const issue = active.snapshot().repos.find(r => r.id === repo.id)!.issues[0];
        await expect(active.assign(worker.id, issue.number)).rejects.toThrow('Use a separate Generic worker');
        await expect(active.sendToQa(repo.id, 1, worker.id)).rejects.toThrow('Use a separate Generic worker');
        active.updateRepo(repo.id, { autoAssign: true });
        await vi.advanceTimersByTimeAsync(5000);
        await active['sweepFloor'](repo.id);
        expect(prepare.mock.calls.some(([target]) => target === other.machine)).toBe(true);
        expect(prepare.mock.calls.some(([target]) => target === machine)).toBe(false);
        expect(sweep.mock.calls.some(([target]) => target === other.machine)).toBe(true);
        expect(sweep.mock.calls.some(([target]) => target === machine)).toBe(false);
        expect(active.snapshot().agents.find(a => a.id === worker.id)).toMatchObject({ task: null, profile: 'generic', keepsLocalReviewDesk: true });
        if (fixture === 'staged files') {
          expect(await git(['show', ':tracked.txt'], { cwd: desk })).toBe('staged');
          expect(await fs.readFile(path.join(desk, 'tracked.txt'), 'utf8')).toBe('unstaged');
          expect(await fs.readFile(path.join(desk, 'new.txt'), 'utf8')).toBe('untracked');
        } else {
          expect(await fs.readFile(registration, 'utf8')).toBe(`${path.join(desk, '.git')}\n`);
          if (fixture === 'empty desk with stale registration') expect(await fs.readdir(desk)).toEqual([]);
          else await expect(fs.stat(desk)).rejects.toHaveProperty('code', 'ENOENT');
        }
      } finally {
        await shutdownWithFakeClock(active);
        await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
      }
    },
  );

  it('preserves local Review files after automatic dismissal and restart while cleaning an ordinary Generic machine', async () => {
    const { backend, swarm, repo } = await connectedOffice();
    const review = swarm.hireAgent(repo.id, { host: 'local', profile: 'review' });
    const generic = swarm.hireAgent(repo.id, { host: 'local', profile: 'generic' });
    const reviewMachine = swarm['agent'](review.id).machine!;
    const genericMachine = swarm['agent'](generic.id).machine!;
    const desk = path.join(home, 'machines', reviewMachine, 'work', repo.fullName.replace('/', '__'));
    await fs.mkdir(desk, { recursive: true });
    try {
      await git(['init', '-q'], { cwd: desk });
      await fs.writeFile(path.join(desk, 'staged.txt'), 'staged Review work');
      await git(['add', 'staged.txt'], { cwd: desk });
      await fs.writeFile(path.join(desk, 'untracked.txt'), 'untracked Review work');
      const index = await fs.readFile(path.join(desk, '.git', 'index'));
      vi.spyOn(backend.machines, 'list').mockResolvedValue([reviewMachine, genericMachine]);
      const remove = vi.spyOn(backend.machines, 'remove').mockResolvedValue({ removed: true, patches: [] });
      swarm.updateAgent(review.id, { profile: 'generic' });
      swarm.updateSettings({ scaling: 'auto' });
      const leaving = swarm['newLetGo'](swarm['agent'](review.id), 'Synthetic team change');
      swarm['applyTeamChanges']();
      expect(leaving.status).toBe('approved');
      expect(leaving.decidedBy).toBe('auto');
      swarm.fireAgent(generic.id);
      await vi.advanceTimersByTimeAsync(0);
      expect(remove).toHaveBeenCalledWith(genericMachine);
      expect(remove).not.toHaveBeenCalledWith(reviewMachine);
      await swarm['writeState']();

      const restored = new Swarm(backend);
      const starting = restored.init();
      await vi.advanceTimersByTimeAsync(10_000);
      await starting;
      try {
        expect(restored.snapshot().agents.some(a => a.id === review.id)).toBe(false);
        expect(restored['state'].preservedReviewDesks).toContain(reviewMachine);
        await restored['sweepMachines']();
        expect(remove).not.toHaveBeenCalledWith(reviewMachine);
        expect(await fs.readFile(path.join(desk, '.git', 'index'))).toEqual(index);
        expect(await fs.readFile(path.join(desk, 'staged.txt'), 'utf8')).toBe('staged Review work');
        expect(await fs.readFile(path.join(desk, 'untracked.txt'), 'utf8')).toBe('untracked Review work');
      } finally {
        await shutdownWithFakeClock(restored);
      }
    } finally {
      await fs.rm(path.join(home, 'machines', reviewMachine), { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it.each(['inventory', 'auth check'])('refuses to pause while a wake-capable OpenCode %s is already in flight', async operation => {
    const { swarm, worker, agent } = await office();
    const api = swarm.cloud.boxApi()!;
    const run = api.run.bind(api);
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const command = vi.spyOn(api, 'run').mockImplementationOnce(async (...args) => {
      await pending;
      return run(...args);
    });
    const pause = vi.spyOn(api, 'pause');
    const querying = operation === 'inventory' ? swarm.openCodeModels(worker.id) : swarm.refreshOpenCodeSignIn(worker.id);
    await vi.advanceTimersByTimeAsync(0);
    try {
      expect(command).toHaveBeenCalledOnce();
      await expect(swarm.updateAgent(worker.id, { host: 'local' })).rejects.toThrow('Box operations');
      expect(pause).not.toHaveBeenCalled();
      expect(agent().host).toBe('box');
    } finally {
      finish();
      await querying;
    }
    await swarm.updateAgent(worker.id, { host: 'local' });
    expect(agent().host).toBe('local');
  });

  it('keeps the previous host and leaves no retention or temp snapshot on commit failure', async () => {
    const { swarm, worker, agent } = await office();
    const persisted = () => fs.readFile(`${home}/state.json`, 'utf8');
    await swarm['writeState']();
    const before = await persisted();
    const rename = fs.rename.bind(fs);
    const failed = vi.spyOn(fs, 'rename').mockImplementation(async (source, target) => {
      if (String(source).startsWith(`${home}/state.json.`) && String(source) !== `${home}/state.json.tmp`) throw new Error('simulated rename failure');
      return rename(source, target);
    });
    await expect(swarm.updateAgent(worker.id, { host: 'local' })).rejects.toThrow('stays assigned');
    expect(agent().host).toBe('box');
    expect(swarm['retainedReviewBox'](worker.id)).toBeUndefined();
    expect(await persisted()).toBe(before);
    expect(await fs.readdir(home)).not.toContainEqual(expect.stringMatching(/^state\.json\..*\.tmp$/));
    failed.mockRestore();
    await swarm.updateAgent(worker.id, { host: 'local' });
    expect(agent().host).toBe('local');
  });

  it('rechecks the pause after staging the state and serializes a concurrent save', async () => {
    const { swarm, worker, agent } = await office();
    const api = swarm.cloud.boxApi()!;
    const id = (await swarm['boxMachines'].boxId(swarm['agent'](worker.id).machine!))!;
    const write = fs.writeFile.bind(fs);
    let staged!: () => void;
    let proceed!: () => void;
    const staging = new Promise<void>(resolve => { staged = resolve; });
    const pending = new Promise<void>(resolve => { proceed = resolve; });
    vi.spyOn(fs, 'writeFile').mockImplementation(async (file, data, options) => {
      await write(file, data, options);
      if (!String(file).startsWith(`${home}/state.json.`) || String(file) === `${home}/state.json.tmp`) return;
      staged();
      await pending;
    });
    const moving = swarm.updateAgent(worker.id, { host: 'local' });
    const rejected = expect(moving).rejects.toThrow('stays assigned');
    await staging;
    const saving = swarm['writeState']();
    try {
      await expect(swarm.openCodeModels(worker.id)).rejects.toThrow('host move');
      expect(await api.get(id)).toMatchObject({ status: 'paused' });
      await api.run(id, 'synthetic external wake');
    } finally {
      proceed();
    }
    await rejected;
    await saving;
    const state = JSON.parse(await fs.readFile(`${home}/state.json`, 'utf8'));
    expect(state.agents.find((a: { id: string }) => a.id === worker.id).host).toBe('box');
    expect(state.retainedReviewBoxes).toBeUndefined();
    expect(agent().host).toBe('box');
  });

  it('does not return to a same-label replacement, and only the retained ID is protected', async () => {
    const { swarm, worker, agent } = await office();
    const machine = swarm['agent'](worker.id).machine!;
    const api = swarm.cloud.boxApi()!;
    const original = (await api.list()).find(box => box.labels.includes(`m:${machine}`))!;
    await swarm.updateAgent(worker.id, { host: 'local' });
    await api.remove(original.id);
    const creating = api.create({ name: original.name, labels: original.labels, size: 'small' });
    await vi.advanceTimersByTimeAsync(2500);
    const replacement = await creating;
    await api.pause(replacement.id);
    const create = vi.spyOn(api, 'create');
    const resume = vi.spyOn(api, 'resume');
    await expect(swarm.updateAgent(worker.id, { host: 'box' })).rejects.toThrow('stays local');
    expect(agent().host).toBe('local');
    expect(create).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
    expect(await swarm.deleteCloudOrphans()).toMatchObject({ deleted: 1 });
    expect(await api.get(replacement.id)).toBeNull();
  });

  it('can return to the same paused Box at the quota limit without creating a Box', async () => {
    const { swarm, worker, agent } = await office();
    swarm.updateSettings({ cloud: { ...DEFAULT_CLOUD, boxLimit: 1 } });
    const api = swarm.cloud.boxApi()!;
    const [original] = await api.list();
    await swarm.updateAgent(worker.id, { host: 'local' });
    const create = vi.spyOn(api, 'create');
    const resume = vi.spyOn(api, 'resume');
    await swarm.updateAgent(worker.id, { host: 'box' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(agent().host).toBe('box');
    expect(resume).toHaveBeenCalledWith(original.id);
    expect(create).not.toHaveBeenCalled();
    expect(await api.get(original.id)).toMatchObject({ id: original.id });
  });

  it('keeps indexed and untracked local files through a failed cloud resume, restart and return', async () => {
    const { backend, swarm, repo, worker } = await office();
    const machine = swarm['agent'](worker.id).machine!;
    const api = swarm.cloud.boxApi()!;
    const desk = await fs.mkdtemp(path.join(home, 'retained-desk-'));
    try {
      await git(['init', '-q'], { cwd: desk });
      await fs.writeFile(path.join(desk, 'indexed.txt'), 'indexed contents');
      await fs.writeFile(path.join(desk, 'notes.txt'), 'untracked contents');
      await git(['add', 'indexed.txt'], { cwd: desk });
      const readFiles = async () => [await git(['show', ':indexed.txt'], { cwd: desk }),
        await fs.readFile(path.join(desk, 'indexed.txt'), 'utf8'),
        await fs.readFile(path.join(desk, 'notes.txt'), 'utf8')];
      vi.spyOn(backend.machines, 'list').mockResolvedValue([machine]);
      const remove = vi.spyOn(backend.machines, 'remove').mockResolvedValue({ removed: false, patches: [] });
      const sweep = vi.spyOn(backend.machines, 'sweep');
      await swarm.updateAgent(worker.id, { host: 'local' });
      vi.spyOn(api, 'resume').mockRejectedValueOnce(new Error('synthetic resume failure'));
      await swarm.updateAgent(worker.id, { host: 'box' });
      await vi.advanceTimersByTimeAsync(0);
      expect(swarm.snapshot().agents.find(a => a.id === worker.id)).toMatchObject({ host: 'box', cloud: 'error' });
      await swarm['sweepMachines']();
      expect(await readFiles()).toEqual(['indexed contents', 'indexed contents', 'untracked contents']);
      expect(remove).not.toHaveBeenCalledWith(machine);
      await shutdownWithFakeClock(swarm);

      const restored = new Swarm(backend);
      const starting = restored.init();
      await vi.advanceTimersByTimeAsync(10_000);
      await starting;
      try {
        await restored['sweepMachines']();
        await restored.updateAgent(worker.id, { host: 'local' });
        restored.updateAgent(worker.id, { profile: 'generic' });
        await restored['sweepFloor'](repo.id);
        expect(await readFiles()).toEqual(['indexed contents', 'indexed contents', 'untracked contents']);
        expect(remove).not.toHaveBeenCalledWith(machine);
        expect(sweep.mock.calls.some(([target]) => target === machine)).toBe(false);
      } finally {
        await shutdownWithFakeClock(restored);
      }
    } finally {
      await fs.rm(desk, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it.each(['recorded', 'legacy'])('refuses a first Review move after restart with a %s identity and a same-label replacement', async identity => {
    const { backend, swarm, worker } = await office();
    const a = swarm['agent'](worker.id);
    const api = swarm.cloud.boxApi()!;
    const [original] = await api.list();
    expect(a.reviewBoxId).toBe(original.id);
    if (identity === 'legacy') delete a.reviewBoxId;
    await shutdownWithFakeClock(swarm);
    await api.remove(original.id);
    const creating = api.create({ name: original.name, labels: original.labels, size: 'small' });
    await vi.advanceTimersByTimeAsync(2500);
    const replacement = await creating;
    const pause = vi.spyOn(api, 'pause');
    const restored = new Swarm(backend);
    const starting = restored.init();
    await vi.advanceTimersByTimeAsync(10_000);
    await starting;
    try {
      expect(restored['agent'](worker.id).reviewBoxId).toBe(identity === 'recorded' ? original.id : undefined);
      await expect(restored.updateAgent(worker.id, { host: 'local' })).rejects.toThrow(
        identity === 'legacy' ? 'no verified ID' : 'could not be confirmed');
      expect(restored['agent'](worker.id).host).toBe('box');
      expect(restored['retainedReviewBox'](worker.id)).toBeUndefined();
      expect(pause).not.toHaveBeenCalledWith(replacement.id);
    } finally {
      await shutdownWithFakeClock(restored);
    }
  });

  it('blocks new capacity after a retained Box inventory fails but can reuse the verified Box', async () => {
    const { swarm, repo, worker } = await office();
    swarm.updateSettings({ cloud: { ...DEFAULT_CLOUD, boxLimit: 2 } });
    const api = swarm.cloud.boxApi()!;
    const [original] = await api.list();
    await swarm.updateAgent(worker.id, { host: 'local' });
    const list = vi.spyOn(api, 'list').mockRejectedValueOnce(new Error('synthetic inventory failure'));
    await expect(swarm.cloud.count()).rejects.toThrow('synthetic inventory failure');
    expect(() => swarm.hireAgent(repo.id, { host: 'box', strict: true })).toThrow('Verify the current account inventory');
    list.mockRestore();
    swarm.updateSettings({ cloud: { ...DEFAULT_CLOUD, boxLimit: 1 } });
    const create = vi.spyOn(api, 'create');
    const resume = vi.spyOn(api, 'resume');
    await swarm.updateAgent(worker.id, { host: 'box' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(resume).toHaveBeenCalledWith(original.id);
    expect(await api.get(original.id)).toMatchObject({ status: 'running' });
    expect(create).not.toHaveBeenCalled();
  });

  it.each(['rejected', 'unconfirmed'])('keeps host and profile on a %s Box pause', async mode => {
    const { swarm, worker, agent } = await office();
    const api = swarm.cloud.boxApi()!;
    const remove = vi.spyOn(api, 'remove');
    const pause = vi.spyOn(api, 'pause');
    if (mode === 'rejected') pause.mockRejectedValueOnce(new Error('synthetic provider failure'));
    else pause.mockResolvedValueOnce(undefined);
    await expect(swarm.updateAgent(worker.id, { host: 'local' })).rejects.toThrow('could not be confirmed');
    expect(agent()).toMatchObject({ host: 'box', profile: 'review', status: 'idle' });
    expect(remove).not.toHaveBeenCalled();
  });

  it('does not launch a local Review when stopped during its final checkout verification', async () => {
    const { backend, swarm, repo } = await connectedOffice();
    const worker = swarm.hireAgent(repo.id, { host: 'local', profile: 'review' });
    const sessions = vi.spyOn(backend, 'startSession');
    vi.spyOn(backend.machines, 'prepareReviewDesk').mockResolvedValueOnce({ cwd: '/demo/desk', commit: 'a'.repeat(40) });
    let finishVerification!: () => void;
    const pending = new Promise<void>(resolve => { finishVerification = resolve; });
    const verify = vi.spyOn(backend.machines, 'verifyReviewDesk').mockImplementationOnce(() => pending);
    swarm.startProfile(worker.id, { instructions: 'Review the app' });
    await vi.advanceTimersByTimeAsync(0);
    expect(verify).toHaveBeenCalledTimes(1);
    swarm.stopAgent(worker.id);
    swarm.resetAgent(worker.id);
    expect(() => swarm.updateAgent(worker.id, { host: 'box' })).toThrow('cleanup');
    finishVerification();
    await vi.advanceTimersByTimeAsync(0);
    expect(swarm.profileReport(worker.id)?.phase).toBe('stopped');
    expect(sessions).not.toHaveBeenCalled();
  });
});

describe('manual cloud profiles', () => {
  it.each(['claude', 'codex', 'opencode'] as const)('runs a review using %s, without dependency installs or the issue/PR workflow', async cli => {
    const { swarm, backend, worker, agent } = await office('review', cli);
    const sessions = vi.spyOn(backend, 'startSession');
    const install = vi.spyOn(swarm['boxMachines'], 'installDeps');
    const pr = vi.spyOn(backend, 'prForBranch');
    swarm.startProfile(worker.id, { instructions: 'Review the synthetic app', baseline: 'PRIVATE_BASELINE_FOR_REPORT_ONLY' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(agent()).toMatchObject({ profile: 'review', status: 'done', task: 'profile', profileRun: { phase: 'complete' } });
    expect(sessions).toHaveBeenCalledTimes(1);
    expect(sessions.mock.calls[0][0]).toMatchObject({ task: 'profile', keepAlive: false, cli });
    expect(install).not.toHaveBeenCalled();
    expect(pr).not.toHaveBeenCalled();
    expect(JSON.stringify(swarm.snapshot())).not.toContain('PRIVATE_BASELINE_FOR_REPORT_ONLY');
    expect(swarm.profileReport(worker.id)?.report).toContain('Demo application review');
    expect(swarm.profileReport(worker.id)?.commit).toBe('a'.repeat(40));
    await expect(swarm.message(worker.id, 'Deploy now')).rejects.toThrow('profile task controls');
  });

  it('reserves specialized workers and allows changing profile without replacing their machine', async () => {
    const { swarm, repo, worker, agent } = await office();
    const machine = swarm['state'].agents.find(a => a.id === worker.id)!.machine;
    expect(swarm['available'](swarm['repo'](repo.id)).some(a => a.id === worker.id)).toBe(false);
    await expect(swarm.assign(worker.id, 1)).rejects.toThrow('reserved');
    await expect(swarm.sendToQa(repo.id, 1, worker.id)).rejects.toThrow('reserved');
    expect(() => swarm.hireAgent(repo.id, { host: 'local', profile: 'vercel' })).toThrow('require an Upstash Box');
    expect(() => swarm.updateAgent(worker.id, { profile: 'unknown' })).toThrow('valid worker profile');
    swarm.updateAgent(worker.id, { profile: 'vercel' });
    expect(agent().profile).toBe('vercel');
    expect(swarm['state'].agents.find(a => a.id === worker.id)!.machine).toBe(machine);
    swarm.updateAgent(worker.id, { profile: 'generic' });
    expect(agent()).toMatchObject({ profile: 'generic', profileRun: null });
    expect(swarm['available'](swarm['repo'](repo.id)).some(a => a.id === worker.id)).toBe(false);
  });

  it('does not deploy before approval and refuses stale or repeated approvals', async () => {
    const { swarm, backend, worker, agent } = await office('vercel');
    const sessions = vi.spyOn(backend, 'startSession');
    swarm.startProfile(worker.id, { instructions: 'Deploy demo-team/demo-app', target: 'preview' });
    await vi.advanceTimersByTimeAsync(10_000);
    const plan = swarm.profileReport(worker.id)!;
    expect(plan.phase).toBe('awaiting-approval');
    expect(sessions).toHaveBeenCalledTimes(1);
    expect(() => swarm.approveProfile(worker.id, { id: 'old', approval: plan.approval })).toThrow('no longer');
    expect(() => swarm.updateAgent(worker.id, { model: 'another/model' })).toThrow('Clear the profile task');
    const body = { id: plan.id, approval: plan.approval };
    swarm.approveProfile(worker.id, body);
    expect(() => swarm.approveProfile(worker.id, body)).toThrow();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(agent()).toMatchObject({ status: 'done', profileRun: { phase: 'complete', approval: null } });
    expect(sessions).toHaveBeenCalledTimes(2);
    expect(sessions.mock.calls[1][0].systemAppend).toContain('PREVIEW ONLY');
    expect(swarm.profileReport(worker.id)?.report).toContain('No real Vercel deployment');
  });

  it('requires separate production and resource-cost consent and rejects a changed checkout', async () => {
    const { swarm, worker } = await office('vercel');
    swarm.startProfile(worker.id, { instructions: 'Deploy demo-team/demo-app', target: 'production' });
    await vi.advanceTimersByTimeAsync(10_000);
    const plan = swarm.profileReport(worker.id)!;
    expect(() => swarm.approveProfile(worker.id, { id: plan.id, approval: plan.approval })).toThrow('production');
    plan.requiresResources = true;
    const { profileApproval } = await import('./workerProfiles.ts');
    plan.approval = profileApproval(plan);
    const body = { id: plan.id, approval: plan.approval, productionConfirmed: true };
    expect(() => swarm.approveProfile(worker.id, body)).toThrow('provider charges');
    vi.spyOn(swarm['boxMachines'], 'profileState').mockResolvedValue({ commit: 'b'.repeat(40), branch: 'other', clean: false });
    swarm.approveProfile(worker.id, { ...body, resourcesConfirmed: true });
    await vi.advanceTimersByTimeAsync(2000);
    expect(swarm.profileReport(worker.id)).toMatchObject({ phase: 'error', approval: null });
    expect(swarm.profileReport(worker.id)?.report).toContain('No deployment started');
  });

  it('stop/clear cancel preparation and cannot trigger automatic deployment', async () => {
    const { swarm, backend, worker } = await office('vercel');
    const sessions = vi.spyOn(backend, 'startSession');
    swarm.startProfile(worker.id, { instructions: 'Plan demo-team/demo-app' });
    swarm.stopAgent(worker.id);
    swarm.resetAgent(worker.id);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sessions).not.toHaveBeenCalled();
    expect(swarm.profileReport(worker.id)).toMatchObject({ phase: 'stopped', approval: null });
    expect(() => swarm.approveProfile(worker.id, { id: 'anything', approval: 'anything' })).toThrow();
  });

  it('blocks invalid preflight output without inventing an approval', async () => {
    const { swarm, backend, worker } = await office('vercel');
    vi.spyOn(backend, 'startSession').mockImplementation((_opts, cb) => {
      const timer = setTimeout(() => cb.finished({ ok: true, text: 'Looks fine, deploy now!', costUsd: 0, turns: 1, errors: [] }), 50);
      return { send: () => undefined, stop: () => clearTimeout(timer) };
    });
    swarm.startProfile(worker.id, { instructions: 'Plan demo-team/demo-app' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(swarm.profileReport(worker.id)).toMatchObject({ phase: 'blocked', approval: null });
    expect(() => swarm.approveProfile(worker.id, { id: 'anything', approval: 'anything' })).toThrow();
  });

  it('invalidates consent when inherited coding-agent settings change', async () => {
    const { swarm, worker } = await office('vercel');
    swarm.startProfile(worker.id, { instructions: 'Plan demo-team/demo-app' });
    await vi.advanceTimersByTimeAsync(10_000);
    const plan = swarm.profileReport(worker.id)!;
    swarm.updateSettings({ defaultModel: 'demo/changed-model' });
    expect(() => swarm.approveProfile(worker.id, { id: plan.id, approval: plan.approval })).toThrow('settings changed');
  });

  it('does not claim a ready report when the CLI returned no output', async () => {
    const { swarm, backend, worker } = await office();
    vi.spyOn(backend, 'startSession').mockImplementation((_opts, cb) => {
      const timer = setTimeout(() => cb.finished({ ok: true, text: '', costUsd: 0, turns: 1, errors: [] }), 50);
      return { send: () => undefined, stop: () => clearTimeout(timer) };
    });
    swarm.startProfile(worker.id, { instructions: 'Review the application' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(swarm.profileReport(worker.id)).toMatchObject({ phase: 'error', approval: null });
    expect(swarm.profileReport(worker.id)?.report).toContain('No report was returned');
  });

  it('never retries a deployment automatically after losing provider authentication', async () => {
    const { swarm, backend, worker } = await office('vercel');
    swarm.startProfile(worker.id, { instructions: 'Plan demo-team/demo-app' });
    await vi.advanceTimersByTimeAsync(10_000);
    const plan = swarm.profileReport(worker.id)!;
    const sessions = vi.spyOn(backend, 'startSession').mockImplementation((_opts, cb) => {
      const timer = setTimeout(() => cb.finished({ ok: false, signedOut: true, text: 'Partial deployment evidence', costUsd: 0, turns: 1, errors: ['Signed out'] }), 50);
      return { send: () => undefined, stop: () => clearTimeout(timer) };
    });
    swarm.approveProfile(worker.id, { id: plan.id, approval: plan.approval });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sessions).toHaveBeenCalledTimes(1);
    expect(swarm.profileReport(worker.id)).toMatchObject({ phase: 'error', approval: null, report: 'Partial deployment evidence' });
  });

  it('rechecks the checkout after credential/setup waits immediately before launching deployment', async () => {
    const { swarm, backend, worker } = await office('vercel');
    const sessions = vi.spyOn(backend, 'startSession');
    swarm.startProfile(worker.id, { instructions: 'Plan demo-team/demo-app' });
    await vi.advanceTimersByTimeAsync(10_000);
    const plan = swarm.profileReport(worker.id)!;
    const branch = swarm['state'].agents.find(a => a.id === worker.id)!.branch!;
    vi.spyOn(swarm['boxMachines'], 'profileState')
      .mockResolvedValueOnce({ commit: plan.commit, branch, clean: true })
      .mockResolvedValue({ commit: 'b'.repeat(40), branch, clean: true });
    swarm.approveProfile(worker.id, { id: plan.id, approval: plan.approval });
    await vi.advanceTimersByTimeAsync(5000);
    expect(sessions).toHaveBeenCalledTimes(1); // preflight only, no deployment session
    expect(swarm.profileReport(worker.id)).toMatchObject({ phase: 'error', approval: null });
  });

  it('does not fall through to issue handling if a running profile task is stopped and cleared', async () => {
    const { swarm, backend, worker, agent } = await office();
    const pr = vi.spyOn(backend, 'prForBranch');
    swarm.startProfile(worker.id, { instructions: 'Review the application' });
    await vi.advanceTimersByTimeAsync(1000); // prepared and running, before the synthetic report
    expect(agent().status).toBe('working');
    swarm.stopAgent(worker.id);
    swarm.resetAgent(worker.id);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(agent().status).toBe('idle');
    expect(pr).not.toHaveBeenCalled();
    expect(swarm.profileReport(worker.id)).toMatchObject({ phase: 'stopped', approval: null });
    swarm.updateAgent(worker.id, { profile: 'vercel' });
    expect(agent()).toMatchObject({ profile: 'vercel', profileRun: null });
    expect(swarm.profileReport(worker.id)).toBeNull();
    expect(swarm.agentPrompt(worker.id).parts.map(p => p.label)).toEqual(['Vercel preflight', 'After deployment approval']);
  });
});
