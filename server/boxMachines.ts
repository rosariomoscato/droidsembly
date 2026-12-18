// Cloud agents' machines (docs/cloud.md): one Upstash Box per agent, behind the same MachineProvider as the local
// folders (server/machines.ts). A Box is created and set up the first time its agent needs it (tools, the pinned CLIs,
// git and the office's helper programs), keeps its clone and worktree between tasks, pauses when idle and is deleted,
// with its unpushed work saved to leftovers first, when its agent leaves. Housekeeping never wakes a paused Box.

import fs from 'node:fs/promises';
import path from 'node:path';
import { HOME_DIR } from './config.ts';
import { boxLabels, boxName, machineOfBox, redact } from './cloud.ts';
import { BOX_HELPERS } from './boxHelpers.ts';
import { sweepStrayClis } from './boxCli.ts';
import {
  BOX_BIN,
  BOX_LEFTOVERS,
  BOX_TMUX_CONF,
  boxDeskDir,
  boxLinkedDir,
  depsOutcome,
  depsScript,
  leftoversScript,
  linkedReposScript,
  prepareDeskScript,
  profileDeskScript,
  releaseScript,
  setupScript,
  signInCheckScript,
  signInOutcome,
  signOutScript,
  sq,
  sweepScript,
  TMUX_CONF,
  worktreesScript,
  type BoxVersions,
} from './boxScripts.ts';
import type { BoxApi, BoxInfo } from './box.ts';
import { removeBoxVerified } from './boxRemoval.ts';
import type { MachineProvider } from './machines.ts';
import type { DeskBase } from './workspace.ts';
import type { DepsCallbacks, DepsOutcome } from './deps.ts';
import type { AgentCli, BoxSize, CloudMachineState } from '../shared/types.ts';
import { OPENCODE_BOX_ENV, openCodeBoxQuery, parseOpenCodeReadiness } from './openCodeBox.ts';
import type { OpenCodeReadiness } from '../shared/opencodeReadiness.ts';
import { GateDiagnosticError } from '../shared/opencodeGateDiagnostics.ts';
import { sanitizeCatalog } from './opencodeModels.ts';
import { sanitizeConnections } from '../shared/opencodeConnections.ts';

/** Bump when setupScript changes in a way existing Boxes need. */
const SETUP_REV = 4;
const SETUP_TIMEOUT_MS = 20 * 60_000;
const LIVE: BoxInfo['status'][] = ['running', 'idle', 'creating'];

export interface BoxMachinesDeps {
  api: () => BoxApi | null;
  office: () => string;
  retainedId?: (machine: string) => string | undefined;
  reviewBoxId?: (machine: string) => string | undefined;
  reviewBoxCreated?: (machine: string, box: BoxInfo, api: BoxApi) => void;
  beforeCreate?: (machine: string, api: BoxApi) => Promise<void> | undefined;
  unresolvedRetention?: (machine: string) => boolean;
  protects?: (box: Pick<BoxInfo, 'id' | 'labels'>) => boolean;
  size: () => BoxSize;
  versions: BoxVersions;
  /** Install only this machine's coding agent. Omitted by legacy callers: all CLIs. */
  cli?: (machine: string) => AgentCli;
  browser?: (machine: string) => boolean;
  /** Who the Box's commits are by (the manager's git identity). */
  git: () => Promise<{ name: string; email: string }>;
  /** GitHub's token for a command that clones or fetches (as its environment only). */
  githubEnv: () => Promise<Record<string, string>>;
  /** A machine's Box changed state (for its agent's card). */
  state: (machine: string, s: CloudMachineState) => void;
  /** Values to scrub from any output the office shows. */
  secrets: () => string[];
  log: (line: string) => void;
}

/** The last lines of a failed command, cleaned for the manager. */
function failure(what: string, output: string, secrets: string[]) {
  const tail = redact(output, secrets)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-3)
    .join(' · ');
  return new Error(`${what}${tail ? `: ${tail.slice(0, 400)}` : ''}`);
}

const stamp = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

export class BoxMachines implements MachineProvider {
  private ids = new Map<string, string>(); // machine -> Box id
  private ready = new Map<string, { profile: string; promise: Promise<string> }>();
  private states = new Map<string, CloudMachineState>();
  private pausing = new Map<string, Promise<void>>();

  constructor(private deps: BoxMachinesDeps) {}

  private api(): BoxApi {
    const api = this.deps.api();
    if (!api) throw new Error('Cloud agents need your Upstash Box API key: Settings → Cloud agents.');
    return api;
  }

  private setState(machine: string, s: CloudMachineState) {
    if (this.states.get(machine) === s) return;
    this.states.set(machine, s);
    this.deps.state(machine, s);
  }

  /** The office's connection to a cloud agent's CLI dropped (false) or came back (true). */
  connection(machine: string, up: boolean) {
    this.setState(machine, up ? 'ready' : 'disconnected');
  }

  /** How a machine's Box is doing ('none' before it has one). */
  stateOf(machine: string): CloudMachineState {
    return this.states.get(machine) ?? (this.ids.has(machine) ? 'ready' : 'none');
  }

  private expectedReviewBoxId(machine: string) {
    return this.deps.retainedId?.(machine) ?? this.deps.reviewBoxId?.(machine);
  }

  /** The machine's Box id, looked up on the account once (null: it has none). */
  async boxId(machine: string): Promise<string | null> {
    const retained = this.expectedReviewBoxId(machine);
    if (retained) return (await this.existingReviewBox(machine, retained)).id;
    if (this.deps.unresolvedRetention?.(machine)) throw new Error('The previous Review Box has no verified ID.');
    const known = this.ids.get(machine);
    if (known) return known;
    const api = this.deps.api();
    if (!api) return null;
    const office = this.deps.office();
    const found = (await api.list()).find((b) => b.status !== 'deleted' && machineOfBox(b, office) === machine);
    if (found) this.ids.set(machine, found.id);
    return found?.id ?? null;
  }

  /** Its Box when it's running right now, else null (housekeeping leaves paused Boxes asleep). */
  private async running(machine: string): Promise<string | null> {
    const api = this.deps.api();
    const bound = this.expectedReviewBoxId(machine) || this.deps.unresolvedRetention?.(machine);
    const cached = bound ? undefined : this.ids.get(machine);
    const id = cached ?? await this.boxId(machine).catch(() => null);
    if (!id) return null;
    if (!api || this.deps.api() !== api) return null;
    const info = await api.get(id).catch(() => null);
    if (this.deps.api() !== api) return null;
    if (!info) {
      if (info === null) this.ids.delete(machine);
      return null;
    }
    if (info.status === 'paused') this.setState(machine, 'paused');
    return LIVE.includes(info.status) ? id : null;
  }

  /** The machine's Box, created, running and set up: the first time takes a few minutes. */
  ensure(machine: string, note?: (text: string) => void): Promise<string> {
    if (!this.expectedReviewBoxId(machine) && this.deps.unresolvedRetention?.(machine)) {
      return Promise.reject(new Error('The previous Review Box has no verified ID.'));
    }
    // A new task must wake the Box after, not race against, an idle pause.
    const pausing = this.pausing.get(machine);
    if (pausing) return pausing.catch(() => undefined).then(() => this.ensure(machine, note));
    const cli = this.deps.cli?.(machine);
    const browser = this.deps.browser?.(machine) ?? !cli;
    const profile = `${cli ?? 'all'}:${browser}`;
    const previous = this.ready.get(machine);
    if (!previous || previous.profile !== profile) {
      // A profile change is serialized after setup, never a second concurrent create for this machine.
      const p = (previous ? previous.promise : Promise.resolve()).then(() => this.bringUp(machine, note, cli, browser)).catch((err) => {
        if (this.ready.get(machine)?.promise === p) this.ready.delete(machine);
        this.setState(machine, 'error');
        throw err;
      });
      this.ready.set(machine, { profile, promise: p });
      return p;
    }
    // Set up earlier this run: just make sure it's awake.
    return previous.promise.then(async (id) => {
      const api = this.api();
      const retained = this.expectedReviewBoxId(machine);
      if (retained && (await this.existingReviewBox(machine, retained)).id !== id) {
        throw new Error('The previous Box is not the retained Review Box.');
      }
      const info = await api.get(id);
      if (retained && (this.deps.api() !== api || info?.id !== id || !['paused', 'running', 'idle'].includes(info.status))) {
        throw new Error('The retained Review Box is unavailable.');
      }
      if (!info) {
        this.ready.delete(machine);
        this.ids.delete(machine);
        return this.ensure(machine, note);
      }
      if (info.status === 'paused') {
        note?.('Waking their cloud machine…');
        try {
          await api.resume(id);
        } catch (err) {
          if (retained) this.setState(machine, 'error');
          throw err;
        }
      }
      this.setState(machine, 'ready');
      return id;
    });
  }

  private async bringUp(machine: string, note?: (text: string) => void, cli?: AgentCli, browser = false): Promise<string> {
    const api = this.api();
    const retained = this.expectedReviewBoxId(machine);
    let id = await this.boxId(machine);
    if (id) {
      const info = await api.get(id);
      if (retained && (this.deps.api() !== api || info?.id !== id || !['paused', 'running', 'idle'].includes(info.status))) {
        throw new Error('The retained Review Box is unavailable.');
      }
      if (!info) {
        this.ids.delete(machine);
        id = null;
      } else if (info.status === 'paused') {
        note?.('Waking their cloud machine…');
        await api.resume(id);
      }
    }
    if (!id) {
      if (retained) throw new Error('The retained Review Box is missing.');
      const admission = this.deps.beforeCreate?.(machine, api);
      if (admission) await admission;
      this.setState(machine, 'creating');
      note?.('Creating their cloud machine (an Upstash Box)…');
      const office = this.deps.office();
      const box = await api.create({ name: boxName(office, machine), labels: boxLabels(office, machine), size: this.deps.size() });
      id = box.id;
      this.ids.set(machine, id);
      this.deps.reviewBoxCreated?.(machine, box, api);
    }
    this.setState(machine, 'setting-up');
    const git = await this.deps.git();
    // Isolate errexit/exit from the SDK command shell, preserving the child's
    // actual status instead of treating success-looking stdout as success.
    const setup = await api.run(id, `sh -c ${sq(setupScript({ versions: this.deps.versions, rev: SETUP_REV, gitName: git.name, gitEmail: git.email, cli, browser }))}`, { timeoutMs: SETUP_TIMEOUT_MS });
    const setupMarkerPresent = setup.output.includes('CUBEFARM_SETUP_OK');
    if (setup.code !== 0 || !setupMarkerPresent) {
      const exit = Number.isInteger(setup.code) ? String(setup.code) : 'unverified';
      throw failure(`Couldn't set up the cloud machine (exit ${exit}; setup marker ${setupMarkerPresent ? 'present' : 'missing'})`, setup.output, this.deps.secrets());
    }
    for (const [name, source] of Object.entries(BOX_HELPERS)) await api.write(id, `${BOX_BIN}/${name}`, source);
    await api.write(id, BOX_TMUX_CONF, TMUX_CONF);
    this.setState(machine, 'ready');
    return id;
  }

  // ---------- MachineProvider ----------

  deskDir(_machine: string, fullName: string): string {
    return boxDeskDir(fullName);
  }

  /** Read a profile worktree without trusting an AI-reported revision or exposing its files. */
  async profileState(machine: string, fullName: string): Promise<{ commit: string; branch: string; clean: boolean }> {
    const id = await this.ensure(machine);
    const r = await this.api().run(id, `# droidsembly-profile-state
set -e
cd ${sq(boxDeskDir(fullName))}
git rev-parse HEAD
git branch --show-current
git status --porcelain=v1 --untracked-files=normal`, { timeoutMs: 60_000 });
    const [commit, branch, ...status] = r.output.trim().split(/\r?\n/);
    if (r.code !== 0 || !/^[a-f0-9]{40}$/.test(commit ?? '') || !branch) throw new Error('Could not verify the profile worktree revision.');
    return { commit, branch, clean: status.every(line => !line.trim()) };
  }

  /** Manual profile preparation must never reset a previous worker's files or run project scripts. */
  async prepareProfileDesk(machine: string, fullName: string, defaultBranch: string, branch: string): Promise<string> {
    const id = await this.ensure(machine);
    const r = await this.api().run(id, profileDeskScript(fullName, defaultBranch, branch), { env: await this.deps.githubEnv(), timeoutMs: 15 * 60_000 });
    if (r.code !== 0) throw new Error('Could not prepare the profile checkout. Existing files were not reset; inspect the worker terminal and repository before retrying.');
    const seeded = await this.api().run(id, `node ${sq(`${BOX_BIN}/seed-claude.cjs`)} ${sq(boxDeskDir(fullName))}`);
    if (seeded.code !== 0) throw new Error('Could not prepare the coding agent for this profile checkout.');
    return boxDeskDir(fullName);
  }

  async prepareDesk(machine: string, fullName: string, base: DeskBase, branch: string, note?: (text: string) => void): Promise<string> {
    const api = this.api();
    const id = await this.ensure(machine, note);
    const r = await api.run(id, prepareDeskScript(fullName, base, branch), { env: await this.deps.githubEnv(), timeoutMs: 15 * 60_000 });
    const lines = r.output.trim().split('\n');
    if (r.code !== 0) throw failure(`Couldn't set up the desk in ${fullName}'s cloud machine (exit ${r.code})`, r.output, this.deps.secrets());
    for (const l of lines.slice(0, -1)) if (/stale git lock|rebuilt/.test(l)) note?.(l.trim());
    await api.run(id, `node ${sq(`${BOX_BIN}/seed-claude.cjs`)} ${sq(boxDeskDir(fullName))}`);
    return boxDeskDir(fullName);
  }

  /** Fresh read-only copies of the floor's linked repos; their paths in the Box (never fails the task). */
  async linkRepos(machine: string, fullNames: string[], note?: (text: string) => void): Promise<string[]> {
    if (!fullNames.length) return [];
    const id = await this.ensure(machine);
    const r = await this.api().run(id, linkedReposScript(fullNames), { env: await this.deps.githubEnv(), timeoutMs: 10 * 60_000 });
    for (const l of r.output.split('\n')) if (l.startsWith('⚠')) note?.(l.trim());
    return fullNames.map(boxLinkedDir);
  }

  env(): Record<string, string> {
    return {};
  }

  async release(machine: string, fullName: string, port: number): Promise<void> {
    const id = await this.running(machine);
    if (id) await this.api().run(id, releaseScript(port, fullName), { timeoutMs: 60_000 }).catch(() => undefined);
  }

  async trimDesk(): Promise<null> {
    return null; // a Box keeps its node_modules: its disk is its own, and trimming would wake it
  }

  async sweep(machine: string, fullName: string, keep: string[], stillAllowed: () => boolean = () => true): Promise<number> {
    const id = await this.running(machine);
    if (!id || !stillAllowed()) return 0;
    const r = await this.api().run(id, sweepScript(fullName, keep), { timeoutMs: 60_000 });
    return r.output.split('\n').filter((l) => l.startsWith('SWEPT ')).length;
  }

  async remove(machine: string): Promise<{ removed: boolean; patches: string[] }> {
    const api = this.deps.api();
    if (this.deps.retainedId?.(machine)) return { removed: false, patches: [] };
    const id = api ? await this.boxId(machine) : null;
    if (!api || !id) return { removed: !!api, patches: [] }; // without the key it can't be deleted yet: the next sweep tries
    return this.removeBox(api, { id, labels: boxLabels(this.deps.office(), machine) }, machine);
  }

  private async removeBox(api: BoxApi, box: Pick<BoxInfo, 'id' | 'labels'>, machine: string, orphan?: () => boolean): Promise<{ removed: boolean; patches: string[] }> {
    const { id } = box;
    const allowed = () => this.deps.api() === api && !this.deps.protects?.(box) && (!orphan || orphan());
    if (!allowed()) return { removed: false, patches: [] };
    const patches: string[] = [];
    try {
      const info = await api.get(id);
      if (!allowed()) return { removed: false, patches };
      if (info?.status === 'paused') await api.resume(id);
      if (info) {
        const repos = (await api.run(id, worktreesScript())).output.split('\n').map((l) => l.trim()).filter((l) => /^[\w.-]+\/[\w.-]+$/.test(l));
        for (const fullName of repos) {
          const r = await api.run(id, leftoversScript(fullName));
          if (!r.output.includes('SAVED')) continue;
          const data = await api.read(id, BOX_LEFTOVERS, { base64: true });
          if (data) patches.push(await this.saveLeftovers(fullName, machine, Buffer.from(data, 'base64')));
        }
      }
    } catch (err) {
      // Its work couldn't be saved: keep the Box for the next sweep rather than lose it.
      this.deps.log(`could not save the leftovers of cloud machine ${machine}: ${(err as Error).message}`);
      return { removed: false, patches };
    }
    if (!allowed()) return { removed: false, patches };
    if (!await removeBoxVerified(api, id)) {
      this.deps.log(`Removal of cloud machine ${machine} is not confirmed; its Box may still exist.`);
      return { removed: false, patches };
    }
    if (this.ids.get(machine) === id) {
      this.ids.delete(machine);
      this.ready.delete(machine);
      this.states.delete(machine);
    }
    return { removed: true, patches };
  }

  async list(): Promise<string[]> {
    return this.scanBoxes().then(boxes => boxes.map(({ machine }) => machine));
  }

  /** Sweep the exact observed Box, never a cached or replacement ID for the same machine. */
  async sweepOrphans(active: (machine: string, id: string) => boolean, report: (result: { removed: boolean; patches: string[] }) => void): Promise<void> {
    for (const { api, box, machine } of await this.scanBoxes()) {
      const orphan = () => !active(machine, box.id);
      if (orphan()) report(await this.removeBox(api, box, machine, orphan));
    }
  }

  private async scanBoxes() {
    const api = this.deps.api();
    if (!api) return [];
    const office = this.deps.office();
    const boxes = await api.list();
    if (this.deps.api() !== api || this.deps.office() !== office) return [];
    const out: { api: BoxApi; box: BoxInfo; machine: string }[] = [];
    for (const box of boxes) {
      const machine = box.status === 'deleted' ? null : machineOfBox(box, office);
      if (!machine) continue;
      out.push({ api, box, machine });
    }
    return out;
  }

  /** A Box's desk can't be looked at without waking it: it's taken to be there (a session started in a missing one fails). */
  async exists(): Promise<boolean> {
    return true;
  }

  async installDeps(machine: string, fullName: string, cb: DepsCallbacks): Promise<DepsOutcome> {
    try {
      const id = await this.ensure(machine);
      const api = this.api();
      // No credentials of any kind in an install's environment.
      const look = await api.run(id, depsScript(fullName, false), { timeoutMs: 60_000 });
      const first = depsOutcome(look.output, look.code);
      if (first === 'failed') throw new Error("couldn't look at the desk's package.json");
      if (first === 'none') return 'none';
      if (first === 'agent') {
        cb.log(['No package-lock.json; leaving the dependencies to the agent.']);
        return 'agent';
      }
      if (first === 'skipped') {
        cb.log(['Dependencies unchanged since the last install; skipping it.']);
        return 'skipped';
      }
      cb.log(['Installing dependencies in the cloud machine…', '$ npm ci']);
      cb.installing();
      const r = await api.run(id, depsScript(fullName), { timeoutMs: 20 * 60_000 });
      const outcome = depsOutcome(r.output, r.code);
      if (outcome === 'installed') cb.log(['Dependencies installed.']);
      else cb.log([`⚠ Could not install the dependencies (${redact(r.output, this.deps.secrets()).trim().split('\n').slice(-2, -1)[0]?.slice(0, 300) ?? 'npm ci failed'}); the agent will run npm install itself.`]);
      return outcome === 'installed' ? 'installed' : 'failed';
    } catch (err) {
      cb.log([`⚠ Could not install the dependencies (${(err as Error).message.split('\n')[0].slice(0, 300)}); the agent will run npm install itself.`]);
      return 'failed';
    }
  }

  /** Stop CLIs in a running Box that no record names (a paused Box has none: its tmux went with the pause). */
  async sweepStrays(machine: string, keepTokens: string[]): Promise<number> {
    const id = await Promise.race([this.running(machine), new Promise<null>((r) => setTimeout(() => r(null), 20_000))]);
    return id ? sweepStrayClis(this.api(), id, keepTokens) : 0;
  }

  /**
   * Is the Box's own CLI signed in (its login in the Box user's home)? Run with no credentials of any kind, so only that
   * login counts. Wakes the Box. Throws when Upstash can't say.
   */
  async signedIn(machine: string, cli: AgentCli, directory?: string, model = ''): Promise<boolean> {
    const id = await this.ensure(machine);
    const r = await this.api().run(id, cli === 'opencode' ? openCodeBoxQuery('status', directory, model) : signInCheckScript(cli), { timeoutMs: 60_000, ...(cli === 'opencode' ? { env: OPENCODE_BOX_ENV } : {}) });
    const out = signInOutcome(r.output);
    if (r.code !== 0 || out === null) throw new Error(`Couldn't check the coding agent's connection in the cloud machine. Check its provider and model setup.`);
    return out;
  }

  async openCodeConnections(machine: string, directory: string) {
    const id = await this.boxId(machine);
    if (!id) throw new Error('The cloud machine is not ready. Connection settings never create a Box.');
    const r = await this.api().run(id, openCodeBoxQuery('connections', directory), { env: OPENCODE_BOX_ENV, timeoutMs: 60_000 });
    if (r.code !== 0) throw new Error('Could not read OpenCode connections in the cloud machine.');
    try { return sanitizeConnections(JSON.parse(r.output)); }
    catch { throw new Error('Invalid OpenCode connections from the cloud machine.'); }
  }

  /** Post-login metadata check. Unlike task setup, this must never provision a missing Box. */
  async openCodeConnectionReady(machine: string, directory: string, model: string) {
    const id = await this.boxId(machine);
    if (!id) return false;
    const r = await this.api().run(id, openCodeBoxQuery('status', directory, model), { env: OPENCODE_BOX_ENV, timeoutMs: 60_000 });
    const outcome=signInOutcome(r.output);
    if(r.code!==0||outcome===null)throw new GateDiagnosticError('remote-query-output-failed');
    return outcome;
  }

  /** OAuth-only gate probe: existing Box only, no resume/setup, no raw remote output in the result. */
  async openCodeReadiness(machine: string, directory: string, model: string): Promise<OpenCodeReadiness> {
    try {
      const id=await this.boxId(machine);
      if(!id)return {state:'query-failed',check:'box'};
      const r=await this.api().run(id,openCodeBoxQuery('readiness',directory,model),{env:OPENCODE_BOX_ENV,timeoutMs:60_000});
      return parseOpenCodeReadiness(r.code,r.output);
    }catch {return {state:'query-failed',check:'transport'};}
  }

  async openCodeModels(machine: string, directory: string) {
    // Browsing must never provision another machine or use the PC's provider connections.
    const id = await this.boxId(machine);
    if (!id) throw new Error('The cloud machine is not ready yet. Wait for setup before browsing its models.');
    const r = await this.api().run(id, openCodeBoxQuery('models', directory), { env: OPENCODE_BOX_ENV, timeoutMs: 60_000 });
    if (r.code !== 0) throw new Error('Could not read OpenCode models in the cloud machine.');
    try {
      const data = JSON.parse(r.output);
      return sanitizeCatalog(data.list, data.selected, directory);
    } catch { throw new Error('Invalid OpenCode model inventory from the cloud machine.'); }
  }

  /** Forget a login its CLI's servers turned away (an expired one), so it reads as signed out until it's signed in again. */
  async signOut(machine: string, cli: AgentCli): Promise<void> {
    const id = await this.ensure(machine);
    await this.api().run(id, signOutScript(cli), { timeoutMs: 60_000 });
  }

  /** An existing, unambiguous Box in this office on the current connection. */
  private async existingReviewBox(machine: string, expectedId?: string) {
    const api = this.api();
    const office = this.deps.office();
    const matches = (await api.list()).filter(box => box.status !== 'deleted' && machineOfBox(box, office) === machine);
    if (matches.length !== 1 || (expectedId && matches[0].id !== expectedId) ||
        this.deps.api() !== api || this.deps.office() !== office) {
      throw new Error('The Review Box could not be identified on the current account.');
    }
    const { id } = matches[0];
    return { api, id, office };
  }

  async verifyPausedReviewBox(machine: string, expectedId: string): Promise<void> {
    const { api, id, office } = await this.existingReviewBox(machine, expectedId);
    const info = await api.get(id);
    if (info?.id !== id || info.status !== 'paused' || this.deps.api() !== api || this.deps.office() !== office) {
      throw new Error('Could not confirm the same Review Box is paused.');
    }
  }

  /** Pause the existing Box without running any commands in it. */
  async pauseForReviewMove(machine: string, expected: string, stillIdle: () => boolean): Promise<void> {
    const { api, id, office } = await this.existingReviewBox(machine, expected);
    const info = await api.get(id);
    if (!stillIdle() || this.deps.api() !== api || this.deps.office() !== office) throw new Error('The Box move was interrupted.');
    if (info?.id !== id) throw new Error('The Review Box is unavailable for pausing.');
    if (info.status === 'running' || info.status === 'idle') await api.pause(id);
    await this.verifyPausedReviewBox(machine, id);
    this.setState(machine, 'paused');
  }

  /** Automatic pause for an idle cloud agent. */
  pause(machine: string, stillIdle: () => boolean = () => true): Promise<void> {
    const previous = this.pausing.get(machine);
    if (previous) return previous;
    const pending = (async () => {
      const id = await this.running(machine);
      // Looking up status is asynchronous: a task/sign-in may have started.
      if (!id || !stillIdle()) return;
      await this.api().pause(id);
      this.setState(machine, 'paused');
    })().finally(() => { this.pausing.delete(machine); });
    this.pausing.set(machine, pending);
    return pending;
  }

  private async saveLeftovers(fullName: string, machine: string, data: Buffer): Promise<string> {
    const dir = path.join(HOME_DIR, 'leftovers', fullName.replace('/', '__'));
    await fs.mkdir(dir, { recursive: true });
    const base = `machine-${machine}-${stamp(new Date())}`;
    let file = path.join(dir, `${base}.patch`);
    for (let n = 2; await fs.stat(file).then(() => true, () => false); n++) file = path.join(dir, `${base}-${n}.patch`);
    await fs.writeFile(file, data);
    return file;
  }
}
