import fs from 'node:fs/promises';
import path from 'node:path';
import { git } from './exec.ts';

/** An existing desk must be rooted at its expected path and belong to this clone. */
export async function assertDeskCheckout(main: string, desk: string) {
  const [root, common, gitDir] = (await git(['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--absolute-git-dir'], { cwd: desk })).split(/\r?\n/);
  const expected = await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: main });
  if (await fs.realpath(root) !== await fs.realpath(desk) || await fs.realpath(common) !== await fs.realpath(expected)) {
    throw new Error('The existing desk belongs to another checkout; its files were left untouched.');
  }
  return gitDir;
}

/** Explicit recovery only. Never reset, clean, rebuild or move an existing desk.
 * Refuse an unexpected checkout rather than guessing where its work belongs.
 */
export async function resumeDesk(main: string, desk: string, branch: string, defaultRef: string): Promise<string> {
  const g = (cwd: string, args: string[]) => git(args, { cwd });
  await g(main, ['check-ref-format', '--branch', branch]);
  const entries: string[] = await fs.readdir(desk).catch((error: NodeJS.ErrnoException): string[] => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  if (entries.includes('.git')) {
    await assertDeskCheckout(main, desk);
    const current = await g(desk, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '');
    if (current !== branch) throw new Error('The existing desk is not on the interrupted branch; its files were left untouched.');
    return desk;
  }
  if (entries.length) throw new Error('The desk folder contains files but is not a worktree; its files were left untouched.');
  // Preparation may have been stopped before the worktree was created. Reuse an
  // existing branch (including unpushed commits), or create it without -B/force.
  const exists = (ref: string) => g(main, ['show-ref', '--verify', '--quiet', ref]).then(() => true, () => false);
  const local = await exists(`refs/heads/${branch}`);
  // Unpushed local work is recoverable even when the remote is unavailable.
  if (!local) await g(main, ['fetch', 'origin', '--prune']);
  await fs.mkdir(path.dirname(desk), { recursive: true });
  if (local) await g(main, ['worktree', 'add', desk, branch]);
  else {
    const ref = await exists(`refs/remotes/origin/${branch}`) ? `origin/${branch}` : defaultRef;
    await g(main, ['worktree', 'add', '-b', branch, desk, ref]);
  }
  return desk;
}
