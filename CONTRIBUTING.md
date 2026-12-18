# Contributing

**English** · [Italiano](CONTRIBUTING.it.md)

How to develop Droidsembly, the fork of [leonvanzyl/cubefarm](https://github.com/leonvanzyl/cubefarm). The published package/CLI is `droidsembly`; its canonical entry is `bin/droidsembly.js`, with `bin/cubefarm.js` retained as a compatibility wrapper for older checkout launchers. Agent sessions working on this repo also follow [CLAUDE.md](CLAUDE.md), whose historical npm examples refer to the upstream package.

## Ways to contribute

- Report reproducible bugs or suggest improvements using the [English/Italian issue forms](https://github.com/rosariomoscato/droidsembly/issues/new/choose). Search existing issues first and keep one problem or proposal per issue. For bugs, include the installed version, environment, steps, expected and actual results. A blank issue remains available if no form fits.
- Issues are public: remove credentials, private project information and personal data from text, logs and screenshots; never attach full state/configuration files. For sensitive details or suspected vulnerabilities, use the contact form on [the website](https://droidsembly.com/en/) first, without credentials or public exploit details. If GitHub Issues is unavailable, the website contact form is also the fallback for feedback. You do not need to run paid agents or change real data to report a problem.
- Help with documentation, translations, accessibility and desktop/mobile usability.
- Before a substantial change, open an issue to agree on scope. Create a focused branch from this fork's `dev` and submit the pull request against `dev`, explaining the change and reporting checks and any failures. Only a reviewed release promotion from this repository's `dev` targets `main`. Preserve English/Italian coverage and original license notices. See [the branch workflow and transition](docs/BRANCH_WORKFLOW.md).

Project code is [MIT licensed](LICENSE). Original CubeFarm attribution and third-party license notices remain applicable. See [credits and license](README.md#credits-and-license).

For installation and isolated demo commands, start with the [English README](README.md) or [README italiano](README.it.md). The development launcher below can update its own checkout; use a separate development copy and dedicated data/ports as described in `CLAUDE.md`. In PowerShell, use `npm.cmd` in place of `npm`.

## Run it from source

```bash
git clone https://github.com/rosariomoscato/droidsembly.git
cd droidsembly
git switch dev
npm install
```

Set a dedicated `DROIDSEMBLY_HOME`, a free loopback `DROIDSEMBLY_PORT` for the server and, for `npm run dev`/`npm run demo`, a separate free `DROIDSEMBLY_CLIENT_PORT` for Vite before opening the office. Do not use the live-office defaults 4317/5317 or an existing office home; the [operational guide](docs/how-it-works.md#current-defaults-and-compatibility) shows a safe example. The server restarts when code in `server/` or `shared/` changes, and the client reloads itself.

For the build that gets published, first keep those dedicated home/loopback settings in the environment, then run `npm run build && npm start`.

All three run `scripts/office.mjs`, the launcher: `--dev` runs the server from source plus Vite, and without it (`npm start`) it runs `bin/droidsembly.js` on the build. It also keeps the checkout up to date: when the office has finished its work and a new commit is on `origin`, or when you type `u` + Enter in its terminal, it stops the office, fast-forwards, installs and builds as needed, and starts it again. See [Updating the office](docs/how-it-works.md#updating-the-office).

## Testing

```bash
npm test             # run every test once (Vitest)
npm run test:watch   # re-run tests as you edit
npm run typecheck
npm run build
# Optional e2e is described below; set its isolated home and free port first.
```

- Tests sit next to the code they cover as `*.test.ts`, anywhere under `client/`, `server/`, `shared/` or `scripts/` (e.g. `shared/issues.test.ts`). Vitest finds them through `vitest.config.ts`; `tsc` type-checks them and the Vite build leaves them out, since nothing in the app imports them.
- Keep them fast and offline: no network, no GitHub (`gh`), no Claude sessions and no real `~/.cubefarm`. Test pure logic directly, fake anything that would spend usage, and use a temp `DROIDSEMBLY_HOME`/`SWARM_HOME` and random free ports for anything that needs a server. `npm test` already points `SWARM_HOME` at a temp folder.
- e2e is not part of CI. Before a pull request, `typecheck`, `test` and `build` must pass locally unless the [maintainer-authorized fallback for drafts to `dev`](docs/BRANCH_WORKFLOW.md#english-hosted-pre-draft-validation) applies. Don't run `test:e2e` unless an issue asks for it. If your change shows up in the office, boot your own demo office, check it in a real browser with the Playwright tools, and put screenshots in the pull request. QA then tests every pull request in a real browser in a demo office.
- `npm run test:e2e` is an optional local tool. It runs `e2e/*.spec.ts` headless with software WebGL against a demo office on port 4399 (`E2E_PORT` changes it) with a temp `SWARM_HOME`. Playwright's web server sets only the legacy `SWARM_HOME`/`SWARM_PORT` aliases; canonical inherited `DROIDSEMBLY_HOME`/`DROIDSEMBLY_PORT` values take precedence. Before running it, clear those canonical variables or set them explicitly to the same dedicated E2E home and free `E2E_PORT` (and do not use 4317 or 5317). It uses your installed Google Chrome when there is one, otherwise (or with `E2E_BROWSER=chromium`) Playwright's Chromium. If that browser is missing it stops at once and says so: run `npx playwright install chromium` once, into the shared cache (leave `PLAYWRIGHT_BROWSERS_PATH` unset). Just built? `E2E_SKIP_BUILD=1` reuses `dist/` instead of building again. Wait on what the page shows rather than sleeping, and don't rely on pointer lock, which a headless browser may not grant.
- One e2e spec file per feature (`e2e/coffee.spec.ts`, `toys.spec.ts`, …), sharing `e2e/helpers.ts` (the `test` that fails on console errors and failed requests, `enterOffice`, `startAt`). New e2e tests go in their feature's spec file or a new one, never appended to `smoke.spec.ts`, which keeps only the core boot and runs first (`playwright.config.ts`).
- GitHub Actions (`.github/workflows/ci.yml`) runs `npm ci`, `npm run typecheck`, `npm test` and `npm run build` for pull requests to `dev`/`main` and pushes to either branch, then packs the npm package, installs it into an empty folder and boots it in demo mode (`scripts/smoke-package.mjs`). Ubuntu always runs on Node 24. For OS-sensitive changes, the matrix also covers Windows Node 24, Intel macOS Node 24, native ARM64 macOS Node 24, and additive Windows Node 22 minimum-major coverage. Promotions to `main`, pushes, and manual runs run the OS jobs; client/e2e/docs-only PRs to `dev` may skip them under the existing path filter. A skip is not fresh platform verification. A required `branch policy` check rejects PRs to `main` unless they come from this repository's `dev`. CI publishes nothing, runs no browser tests and needs no secrets.
- Local `npm run test:e2e` is a separate optional Playwright smoke tool; it is not part of CI. CI's demo package smoke is not real-provider validation: it uses simulated GitHub and agents. Real Claude, Codex or OpenCode sign-in/provider and cloud validation are separate, explicitly bounded checks documented in the relevant validation guides.

### The agents' browser tool

Agents test in a browser through the Playwright MCP server, a pinned dependency (`@playwright/mcp` at an exact version in `package.json`) started as `node <its cli.js>` from the installed package (`server/browser.ts`), so a session never runs npx or touches the npm registry. It drives the installed Google Chrome. To bump it:

```bash
npm install --save-exact @playwright/mcp@<version>
node node_modules/@playwright/mcp/cli.js --help   # the flags in server/browser.ts still exist
npm test && npm run build && node scripts/smoke-package.mjs
```

Read its release notes first: a release that moves to a new Playwright may change which Chrome versions it supports.

## Architecture

```
client/  Vite + React + react-three-fiber (toon materials, canvas textures)
  src/world/   the 3D building: floors, desks, characters, laptops, whiteboard, elevator, player
  src/ui/      HUD and panels: terminal, Kanban, elevator, manager's console
  src/photo/   photo mode: a free camera over a frozen office, filters, shots, clips and instant replay
bin/droidsembly.js  the `droidsembly` command: checks the machine, starts the server, opens the browser
bin/cubefarm.js     compatibility wrapper for older checkout launchers
scripts/office.mjs  the launcher for a checkout (npm run dev / demo / start): runs the office and updates it
server/  Node + Express + ws
  swarm.ts        orchestrator: floors, agents, scheduling, persistence, websocket fan-out
  agentRunner.ts  the older Agent SDK runtime (Settings → How agents run): Claude Code through the SDK, as a log
  cliRunner.ts    the default: one agent as the real CLI (Claude Code, Codex, OpenCode) in a pseudo-terminal: hooks, turn endings, the CEO's tools over MCP
  ptyHost.ts      the terminal keeper: its own process holding the CLIs' terminals and hooks through office restarts
  ptyClient.ts    the office's side of the keeper (ptyProtocol.ts: their messages)
  clis.ts         the CLIs agents can run (Claude Code, Codex, OpenCode): finding them, their command lines
  terminal.ts     each agent's terminal: a headless xterm mirror, its viewers, keystrokes to the running CLI
  github.ts       everything GitHub, via the gh CLI
  workspace.ts    clones + per-agent git worktrees
  previews.ts     one preview per floor, and the PR theatre's PR previews: ports, statuses, start / stop
  previewRunner.ts  checkout, install and run a floor's app in its preview worktree
  demo.ts         fake GitHub and fake agents for `npm run demo`
shared/types.ts   the websocket / REST contract
```

The server streams everything to the browser over one websocket (`/ws`); an open terminal panel has its own (`/ws/term?agent=<id>`). Laptop screens and the whiteboard are canvases drawn from that data and used as textures. They only repaint when something changed, and less often when you're far away.

## Publishing

**Fork status (November 24, 2026):** [`droidsembly@0.5.0-beta.2`](https://www.npmjs.com/package/droidsembly) is published on `next`; `latest` remains `0.5.0-beta.1`. See the [GitHub prerelease](https://github.com/rosariomoscato/droidsembly/releases/tag/droidsembly-v0.5.0-beta.2) for release notes and known validation limits. #39/#42 remain monitoring; #109 remains unresolved. The sole public command is `droidsembly`. See [the release guide](docs/NPM_RELEASE.md) for validation and the manual release process. Publication, tags and remote workflow execution require explicit maintainer authorization.

The npm package holds `bin/droidsembly.js` (the command), `bin/cubefarm.js` (the legacy wrapper), `dist/` (the built client) and `dist-server/` (the server, bundled into plain JavaScript by `scripts/build-server.mjs`, because Node won't run TypeScript from inside `node_modules`). The client's libraries are bundled into `dist/`, so users only install the server's dependencies.

The prepared workflow `.github/workflows/release.yml` is manual-only on the fork's `main`. It accepts an existing `droidsembly-v<version>` tag, requires matching package/lock metadata and a commit belonging to main's history, and verifies typecheck, tests, build and installed-package demo on Windows, macOS and Linux before the publish job. It does not bump versions, push main, create Git tags or run on a tag push. Version changes are reviewed through PRs.

The publish job uses [trusted publishing](https://docs.npmjs.com/trusted-publishers) with npm 11 on Node 24. OIDC publication has been validated for this fork and `release.yml`; the initial beta was published manually. No credentials belong in repository files. Beta releases normally go to `next`, stable versions to `latest`; the explicitly approved `0.5.0-beta.1` public beta is the sole beta exception on `latest`. `publishConfig.tag` must agree with the version's distribution rules. Beta.2's workflow remains failed at its post-publish availability deadline; later canonical byte verification and public-package smoke passed. Never rerun Release to repair metadata for an already published identity.

`npm pack --dry-run --ignore-scripts` lists package contents without publishing. After building, `node scripts/smoke-package.mjs` packs into a temporary folder, installs the tarball there, exercises the installed command, and starts a demo with an isolated home and unused loopback port. It disables update registry checks and deletes only its own temporary installation. Windows shells use `npm.cmd`.
