// Real Git with a throwaway filesystem remote; no provider or network.
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import * as exec from './exec.ts';
import { MACHINES_DIR, machineDesk, prepareMachineDesk, prepareMachineReviewDesk, releaseMachineReviewDesk, setLocalPath, verifyMachineReviewDesk } from './workspace.ts';

const repo = 'test/local-review';
let source: { root: string; main: string; commit: string; localCommit: string };
const machines: string[] = [];

beforeAll(async () => {
  await fs.mkdir(path.dirname(MACHINES_DIR), { recursive: true });
  const root = await fs.mkdtemp(path.join(path.dirname(MACHINES_DIR), 'review-'));
  const main = path.join(root, 'source');
  const origin = path.join(root, 'origin.git');
  await fs.mkdir(main);
  const g = (args: string[]) => exec.git(args, { cwd: main });
  await g(['init', '-q', '--initial-branch=main']);
  await fs.writeFile(path.join(main, 'app.txt'), 'original');
  await fs.writeFile(path.join(main, '.gitignore'), 'stay.cache\n');
  await g(['add', '.']);
  const commitArgs = ['-c', `core.hooksPath=${path.join(root, 'no-hooks')}`, '-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit'];
  await g([...commitArgs, '-qm', 'Fixture']);
  const localCommit = await g(['rev-parse', 'HEAD']);
  await g(['checkout', '-qb', 'review-default']);
  await g([...commitArgs, '--allow-empty', '-qm', 'Remote default differs from the local checkout']);
  source = { root, main, localCommit, commit: await g(['rev-parse', 'HEAD']) };
  await g(['clone', '-q', '--bare', main, origin]);
  await g(['checkout', '-q', 'main']);
  await g(['remote', 'add', 'origin', origin]);
  setLocalPath(repo, main);
}, 25_000);

function fixture(name: string) {
  const machine = `${path.basename(source.root)}-${name}`;
  machines.push(machine);
  const cwd = machineDesk(machine, repo);
  const clone = path.join(MACHINES_DIR, machine, 'repos', 'test__local-review');
  const g = (args: string[]) => exec.git(args, { cwd });
  const inClone = (args: string[]) => exec.git(args, { cwd: clone });
  const branch = `swarm/profile-${name}`;
  const prep = (next = branch) => prepareMachineReviewDesk(machine, repo, next);
  return { machine, cwd, g, inClone, branch, prep };
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const machine of machines.splice(0)) await fs.rm(path.join(MACHINES_DIR, machine), { recursive: true, force: true, maxRetries: 5 });
});

afterAll(async () => {
  setLocalPath(repo, null);
  if (source) await fs.rm(source.root, { recursive: true, force: true, maxRetries: 5 });
});

it('preserves staged, unstaged and untracked files on a dirty desk', { timeout: 25_000 }, async () => {
  const f = fixture('dirty');
  await f.prep();
  const app = path.join(f.cwd, 'app.txt');
  const untracked = path.join(f.cwd, 'notes.txt');
  await fs.writeFile(app, 'staged');
  await f.g(['add', 'app.txt']);
  await fs.writeFile(app, 'unstaged');
  await fs.writeFile(untracked, 'notes');
  await expect(f.prep('swarm/profile-refused')).rejects.toThrow('has changes');
  expect(await f.g(['show', ':app.txt'])).toBe('staged');
  expect(await fs.readFile(app, 'utf8')).toBe('unstaged');
  expect(await fs.readFile(untracked, 'utf8')).toBe('notes');
});

it('pins the remote default SHA and preserves ignored files when switching branches', { timeout: 25_000 }, async () => {
  const f = fixture('pin');
  expect(await f.prep()).toEqual({ cwd: f.cwd, commit: source.commit });
  const cache = path.join(f.cwd, 'stay.cache');
  await fs.writeFile(cache, 'keep');
  expect(await f.prep('swarm/profile-fresh')).toEqual({ cwd: f.cwd, commit: source.commit });
  expect(await fs.readFile(cache, 'utf8')).toBe('keep');
});

it('pins origin HEAD while a concurrent fetch rewrites the shared FETCH_HEAD', { timeout: 25_000 }, async () => {
  const f = fixture('concurrent-fetch');
  const git = exec.git;
  vi.spyOn(exec, 'git').mockImplementation(async (args, opts) => {
    const result = await git(args, opts);
    if (args.some(arg => arg.startsWith('HEAD:refs/cubefarm/review-fetch/'))) {
      await git(['fetch', '--no-tags', 'origin', 'refs/heads/main'], opts);
    }
    return result;
  });
  expect(source.commit).not.toBe(source.localCommit);
  expect(await f.prep()).toEqual({ cwd: f.cwd, commit: source.commit });
  expect(await f.inClone(['rev-parse', 'FETCH_HEAD'])).toBe(source.localCommit);
  expect(await f.inClone(['for-each-ref', 'refs/cubefarm/review-fetch/'])).toBe('');
});

it.each(['failure', 'cancellation'])('cleans only its pin on fetch %s', { timeout: 25_000 }, async mode => {
  const f = fixture(`fetch-${mode}`);
  const git = exec.git;
  const other = 'refs/cubefarm/review-fetch/other-attempt';
  let preparing = true;
  vi.spyOn(exec, 'git').mockImplementation(async (args, opts) => {
    const result = await git(args, opts);
    if (args.some(arg => arg.startsWith('HEAD:refs/cubefarm/review-fetch/'))) {
      await git(['update-ref', other, source.localCommit], opts);
      if (mode === 'failure') throw new Error('simulated fetch failure after writing the pin');
      preparing = false;
    }
    return result;
  });
  await expect(prepareMachineReviewDesk(f.machine, repo, f.branch, () => preparing))
    .rejects.toThrow(mode === 'failure' ? 'simulated fetch failure' : 'cancelled');
  expect(await f.inClone(['for-each-ref', '--format=%(refname)', 'refs/cubefarm/review-fetch/'])).toBe(other);
  expect(await f.inClone(['rev-parse', other])).toBe(source.localCommit);
  await expect(fs.lstat(f.cwd)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('preserves a dirty tracked file created just before checkout rejects the new tree', { timeout: 25_000 }, async () => {
  const f = fixture('race');
  await f.prep();
  const collision = path.join(f.cwd, 'app.txt');
  const git = exec.git;
  const raced = vi.spyOn(exec, 'git').mockImplementation(async (args, opts) => {
    if (args.includes('checkout')) {
      await fs.writeFile(collision, 'edited just before checkout');
      throw new Error('simulated checkout error');
    }
    return git(args, opts);
  });
  await expect(f.prep('swarm/profile-rejected')).rejects.toThrow('simulated checkout error');
  raced.mockRestore();
  expect(await fs.readFile(collision, 'utf8')).toBe('edited just before checkout');
});

it('refuses an occupied directory without replacing it', { timeout: 25_000 }, async () => {
  const f = fixture('occupied');
  await fs.mkdir(f.cwd, { recursive: true });
  const notes = path.join(f.cwd, 'notes.txt');
  await fs.writeFile(notes, 'keep');
  await expect(f.prep()).rejects.toThrow('not a worktree');
  expect(await fs.readFile(notes, 'utf8')).toBe('keep');
});

it('refuses a worktree belonging to a different clone', { timeout: 25_000 }, async () => {
  const f = fixture('foreign');
  await fs.mkdir(path.dirname(f.cwd), { recursive: true });
  await exec.git(['worktree', 'add', '--detach', f.cwd, source.commit], { cwd: source.main });
  await expect(f.prep()).rejects.toThrow('another checkout');
  expect(await fs.readFile(path.join(f.cwd, 'app.txt'), 'utf8')).toBe('original');
});

it.each(['unpopulated', 'populated', 'initializing', 'missing-link', 'aliased-missing-link'])('preserves an unattributable %s registration in the same clone', { timeout: 25_000 }, async mode => {
  const f = fixture(mode === 'aliased-missing-link' ? 'alias' : `external-${mode}`);
  const missingLink = mode === 'missing-link' || mode === 'aliased-missing-link';
  let registeredDesk = f.cwd;
  if (mode === 'aliased-missing-link') {
    const physical = await fs.mkdtemp(path.join(source.root, 'physical-'));
    await fs.mkdir(path.dirname(path.dirname(f.cwd)), { recursive: true });
    await fs.symlink(physical, path.dirname(f.cwd), process.platform === 'win32' ? 'junction' : 'dir');
    registeredDesk = path.join(physical, path.basename(f.cwd));
  }
  const git = exec.git;
  const external = vi.spyOn(exec, 'git').mockImplementation(async (args, opts) => {
    if (args.includes('worktree') && args.includes('add')) {
      await git(['worktree', 'add',
        ...(mode === 'populated' ? [] : ['--no-checkout']),
        ...(mode === 'initializing' ? ['--lock', '--reason', 'initializing'] : []),
        '-b', 'swarm/profile-external', registeredDesk, source.commit], opts);
      throw new Error('external registration won the race');
    }
    return git(args, opts);
  });
  await expect(f.prep()).rejects.toThrow('external registration');
  external.mockRestore();
  const gitDir = await f.g(['rev-parse', '--absolute-git-dir']);
  const snapshot = async () => Promise.all((await fs.readdir(gitDir, { recursive: true })).sort()
    .map(async name => {
      const file = path.join(gitDir, name);
      return [name, (await fs.lstat(file)).isDirectory() ? null : await fs.readFile(file)];
    }));
  const before = await snapshot();
  if (missingLink) await fs.unlink(path.join(f.cwd, '.git'));
  const commands = vi.spyOn(exec, 'git');
  await expect(f.prep()).rejects.toThrow(missingLink ? 'incomplete Git registration' : 'no verifiable app registration or ownership');
  expect(commands.mock.calls.every(([args]) =>
    !args.some(arg => ['prune', 'repair', 'remove', 'unlock', 'checkout', 'read-tree', 'fetch'].includes(arg)))).toBe(true);
  expect(await snapshot()).toEqual(before);
  expect(await f.inClone(['rev-parse', 'swarm/profile-external'])).toBe(source.commit);
  if (mode === 'populated') {
    expect(await f.g(['symbolic-ref', '--short', 'HEAD'])).toBe('swarm/profile-external');
    expect(await fs.readFile(path.join(f.cwd, 'app.txt'), 'utf8')).toBe('original');
    await expect(verifyMachineReviewDesk(f.machine, repo, 'swarm/profile-external', source.commit))
      .rejects.toThrow('no verifiable app registration or ownership');
    const processLookup = vi.spyOn(exec, 'run').mockResolvedValue('');
    await expect(releaseMachineReviewDesk(f.machine, repo, 0, { pids: [], markers: [] }))
      .rejects.toThrow('no verifiable app registration or ownership');
    expect(processLookup).not.toHaveBeenCalled();
  }
});

it('converts an app-created Generic desk and keeps its files and branch', { timeout: 25_000 }, async () => {
  const f = fixture('owned-generic');
  const generic = 'swarm/issue-1-generic';
  await prepareMachineDesk(f.machine, repo, { defaultBranch: 'main' }, generic);
  const file = path.join(f.cwd, 'stay.cache');
  await fs.writeFile(file, 'kept on conversion');
  const processLookup = vi.spyOn(exec, 'run').mockResolvedValue('');
  await releaseMachineReviewDesk(f.machine, repo, 0, { pids: [], markers: [] }, () => false);
  expect(processLookup).not.toHaveBeenCalled();
  await releaseMachineReviewDesk(f.machine, repo, 0, { pids: [], markers: [] });
  expect(processLookup).toHaveBeenCalled();
  processLookup.mockRestore();
  expect(await f.prep()).toEqual({ cwd: f.cwd, commit: source.commit });
  expect(await f.g(['rev-parse', generic])).toBe(source.localCommit);
  expect(await fs.readFile(file, 'utf8')).toBe('kept on conversion');
});

it('recovers a populated registration and starts the next Review at the advanced remote default', { timeout: 25_000 }, async () => {
  const f = fixture('populated-retry');
  const git = exec.git;
  const interrupted = vi.spyOn(exec, 'git').mockImplementation(async (args, opts) => {
    const result = await git(args, opts);
    if (args.includes('read-tree')) throw new Error('simulated exit after population');
    return result;
  });
  await expect(f.prep()).rejects.toThrow('simulated exit after population');
  interrupted.mockRestore();
  expect(await fs.readFile(path.join(f.cwd, 'app.txt'), 'utf8')).toBe('original');
  const origin = path.join(source.root, 'origin.git');
  const remote = (args: string[]) => git(args, { cwd: origin });
  const tree = await remote(['rev-parse', `${source.commit}^{tree}`]);
  const advanced = await remote(['-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test',
    'commit-tree', tree, '-p', source.commit, '-m', 'Advance remote default']);
  await remote(['update-ref', 'refs/heads/review-default', advanced, source.commit]);
  try {
    expect(await f.prep('swarm/profile-after-restart')).toEqual({ cwd: f.cwd, commit: advanced });
    expect(await f.g(['rev-parse', f.branch])).toBe(source.commit);
    expect(await f.inClone(['worktree', 'list', '--porcelain'])).not.toContain('locked');
  } finally {
    await remote(['update-ref', 'refs/heads/review-default', source.commit, advanced]);
  }
});

it.each(['interruption', 'cancellation'])('recovers after %s immediately after registration', { timeout: 25_000 }, async mode => {
  const f = fixture(`registration-${mode}`);
  const git = exec.git;
  let preparing = true;
  const raced = vi.spyOn(exec, 'git').mockImplementation(async (args, opts) => {
    const result = await git(args, opts);
    if (args.includes('worktree') && args.includes('add')) {
      if (mode === 'interruption') throw new Error('simulated exit immediately after registration');
      preparing = false;
    }
    return result;
  });
  await expect(prepareMachineReviewDesk(f.machine, repo, f.branch, () => preparing))
    .rejects.toThrow(mode === 'interruption' ? 'simulated exit' : 'cancelled');
  expect(raced.mock.calls.some(([args]) => args.includes('read-tree'))).toBe(false);
  raced.mockRestore();
  expect(await fs.readdir(f.cwd)).toEqual(['.git']);
  const file = path.join(f.cwd, 'stay.cache');
  await fs.writeFile(file, 'user file');
  await expect(f.prep('swarm/profile-recovery')).rejects.toThrow('has changes');
  expect(await fs.readFile(file, 'utf8')).toBe('user file');
  await fs.rename(file, path.join(source.root, `saved-${mode}`));
  expect(await f.prep('swarm/profile-recovery')).toEqual({ cwd: f.cwd, commit: source.commit });
  expect(await f.g(['rev-parse', f.branch])).toBe(source.commit);
  expect(await f.inClone(['worktree', 'list', '--porcelain'])).not.toContain('locked');
});

it('preserves a file raced into the first checkout and retries once it is moved aside', { timeout: 25_000 }, async () => {
  const f = fixture('new');
  const file = path.join(f.cwd, 'app.txt');
  const git = exec.git;
  const raced = vi.spyOn(exec, 'git').mockImplementation(async (args, opts) => {
    if (args.includes('read-tree')) await fs.writeFile(file, 'user file before first checkout');
    return git(args, opts);
  });
  await expect(f.prep()).rejects.toThrow();
  raced.mockRestore();
  expect(await fs.readFile(file, 'utf8')).toBe('user file before first checkout');
  await fs.rename(file, path.join(source.root, 'saved-user-file'));
  expect(await f.prep('swarm/profile-retry')).toEqual({ cwd: f.cwd, commit: source.commit });
  expect(await fs.readFile(file, 'utf8')).toBe('original');
  expect(await fs.readFile(path.join(source.root, 'saved-user-file'), 'utf8')).toBe('user file before first checkout');
});

it('preserves a file staged after the empty-index check', { timeout: 25_000 }, async () => {
  const f = fixture('staged-registration');
  const file = path.join(f.cwd, 'app.txt');
  const git = exec.git;
  vi.spyOn(exec, 'git').mockImplementation(async (args, opts) => {
    if (args.includes('read-tree')) {
      await fs.writeFile(file, 'staged by user');
      await git(['add', 'app.txt'], opts);
    }
    return git(args, opts);
  });
  await expect(f.prep()).rejects.toThrow('has changes');
  expect(await f.g(['show', ':app.txt'])).toBe('staged by user');
  expect(await fs.readFile(file, 'utf8')).toBe('staged by user');
});
