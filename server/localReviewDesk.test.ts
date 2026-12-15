// Real Git with a throwaway filesystem remote; no provider or network.
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import * as exec from './exec.ts';
import { MACHINES_DIR, machineDesk, prepareMachineReviewDesk, setLocalPath } from './workspace.ts';

const repo = 'test/local-review';
let source: { root: string; main: string; commit: string };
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
  await g(['-c', `core.hooksPath=${path.join(root, 'no-hooks')}`, '-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-qm', 'Fixture']);
  source = { root, main, commit: await g(['rev-parse', 'HEAD']) };
  await g(['clone', '-q', '--bare', main, origin]);
  await g(['remote', 'add', 'origin', origin]);
  setLocalPath(repo, main);
}, 25_000);

function fixture(name: string) {
  const machine = `${path.basename(source.root)}-${name}`;
  machines.push(machine);
  const cwd = machineDesk(machine, repo);
  const g = (args: string[]) => exec.git(args, { cwd });
  const branch = `swarm/profile-${name}`;
  const prep = (next = branch) => prepareMachineReviewDesk(machine, repo, next);
  return { machine, cwd, g, branch, prep };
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
