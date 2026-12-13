# Validation throughput baseline — 11 December 2026

[#134](https://github.com/rosariomoscato/droidsembly/issues/134) · clean `dev` at `552ae6e08ff7d53c49ba4946d70cd2b0dca7df27`

The local install was the first bottleneck: both online samples exceeded four minutes. That blocked the local test, build and smoke measurements. On the exact same commit, the four hosted jobs that ran spent **60–68% of their validation-step time in tests**. The first file in the serialized timing-sensitive phase, `server/workspace.test.ts`, alone took **7.5–86.1 s** across runners. The ARM64 job ended without executing any steps, roughly 15 minutes after the workflow started. Neither this run nor the local install attempts establish a safe five-worker operating point.

## Local cycle: bounded and incomplete

Windows x64 `10.0.26300`, Ryzen 5 3550H (4 physical cores, 8 logical and 8 available to Node), 29.95 GiB RAM (16.41 GiB free before the run), Node `22.23.1`, npm `10.9.8`, Git `2.54.0.windows.1`. The clean worktree started with no `node_modules`. The project manager released the exclusive validation slot after #119–125 recovery; one benchmark process tree ran at a time. This was an ordinary workstation with background services, not a CPU-isolated lab. No concurrent validation stress test was run.

| Stage | Wall time | Outcome |
| --- | ---: | --- |
| `npm ci`, empty download cache | 242.96 s | Hit 240 s cap, including process-tree teardown in the reported wall time. 332 HTTP 200 tarball cache misses; the slowest completed fetch was 220.88 s as logged by npm. |
| `npm ci`, cache populated only by the cold attempt | 240.87 s | Hit 240 s cap. Four HTTP 200 tarball misses (184.62–209.25 s), five metadata revalidations. **Partially warm**; no fully warm sample or cold/warm speedup available. |
| `npm ci --offline`, same cache after both online samples | 91.78 s | Separate cache completeness diagnostic; hit 90 s cap. Zero HTTP fetches logged; log ended during extraction/reification with missing-local-data records. This does not isolate a disk, cache corruption, or npm defect. |
| `npm run typecheck` | — | Not run: install never completed and the local `tsc` shim was absent. |
| `npm test` (both phases; import/transform) | — | Not run: local Vitest shim was absent. Configured maximums would have been 7 fork workers for functional (Vitest 5 default: available CPUs minus one) and 1 for timing-sensitive. Observed workers: zero. |
| `npm run build`; `node scripts/smoke-package.mjs` | — | Not run: no complete dependencies or build artifacts. No office was booted. |

npm recorded no terminal status or lifecycle starts in the three truncated logs, and no `ECONNRESET`, `EPERM`, `ETIMEDOUT`, `EINTEGRITY` or `ENOTCACHED` entries. The external timeout is the observed failure. npm fetch timers can include queueing and retries and overlap each other; they do not measure wire speed or add up to command wall time. The drop from 332 to four HTTP tarball misses shows substantial download reuse; it did not produce a successful install within the cap. No other dependency tree was substituted and no install was rerun under the same cache condition to obtain a pass.

### Reproduce the local cycle

1. Use a clean, disposable worktree at the SHA above, verify `git status --porcelain` is empty, and start without `node_modules`, `dist` or `dist-server`. Record Node/npm, OS/arch, hardware, available CPUs and background load. On Windows use `npm.cmd`; make Git for Windows Bash available for shell fixtures if the system `bash` points to an unusable WSL stub.
2. Use a new absolute scratch directory (this run used ignored `test-results/issue-134-baseline`). Set `CI=true`, `SWARM_PORT=0`, `SWARM_HOME=<scratch>/demo-home`, `TMP`, `TEMP` and `TMPDIR` to an existing private `<scratch>/tmp`, and clear inherited `DROIDSEMBLY_*` overrides. Set `npm_config_cache=<scratch>/npm-cache` and `npm_config_userconfig` and `npm_config_globalconfig` to separate unused paths in scratch. The recorded online samples used npm's ordinary registry behavior with `npm_config_fetch_timeout=90000` and `npm_config_fetch_retry_maxtimeout=30000`; no package or npm policy changed.
3. Use a monotonic wall timer around each command, record UTC start, elapsed time, exit status, stdout and stderr separately, and enforce the external cap on the **child process tree** (e.g. `taskkill /PID <child> /T /F` on Windows, an isolated process group on macOS/Linux). Run `npm ci` once with an empty cache (240 s), then once with the same cache (240 s); npm reconstructs the worktree's own dependency tree on both. Mark the second sample **partially warm** if the first failed. An optional `npm ci --offline` (90 s) is a different diagnostic; record it separately. Keep raw npm logs private.
4. After a successful install, use the same commands as CI in order: `npm run typecheck`, `npm test`, `npm run build`, `node scripts/smoke-package.mjs`. For a repeat on this host, set external caps up front (e.g. 120/1200/300/300 s); never change a fixture deadline to fit the measurement. If tests fail, retain their exit and record any independently runnable build/smoke outcomes. Do not smoke a stale build. The smoke script handles the fresh tarball install, demo-only launch, private data home and loopback port. Vitest derives its own temp home under `os.tmpdir()` and retains its two-project barrier; do not time the projects as independent commands for the primary baseline. Timestamp file completions alongside Vitest's overall duration and import/transform breakdown. For exact boundaries in a later diagnostic, record module starts and ends with a local reporter; label the instrumentation overhead and compare to ordinary `npm test`.

## Same-commit hosted CI

[Existing push run 48763739739, attempt 1](https://github.com/rosariomoscato/droidsembly/actions/runs/48763739739) (no rerun or dispatch). Times in seconds, from the Jobs API. Queue is job `started_at − created_at` when a runner executes steps; it excludes waiting for `changes` before dependent jobs are created. Execution is `completed_at − started_at`, including setup and post-steps. The workflow was created and marked started in the same API second at `10:27:04Z`; reported completion was at `10:42:12Z` (908 s elapsed). The branch-policy and changes jobs each queued 2 s and executed for 3 s successfully.

| Job | Node / npm | Queue | Execution | `ci` / typecheck / test / build / smoke | Result |
| --- | --- | ---: | ---: | --- | --- |
| [Ubuntu](https://github.com/rosariomoscato/droidsembly/actions/runs/48763739739/job/149910014523) | 24.22.3 / 11.19.1 | 2 | 119 | 7 / 3 / 72 / 4 / 22 | Pass |
| [macOS Intel](https://github.com/rosariomoscato/droidsembly/actions/runs/48763739739/job/149910068711) | 24.19.0 / 11.17.0 | 2 | 357 | 33 / 12 / 225 / 13 / 47 | Pass |
| [Windows](https://github.com/rosariomoscato/droidsembly/actions/runs/48763739739/job/149910068743) | 24.22.3 / 11.19.1 | 2 | 326 | 21 / 4 / 175 / 8 / 79 | Pass |
| [Windows minimum Node](https://github.com/rosariomoscato/droidsembly/actions/runs/48763739739/job/149910068806) | 22.23.5 / 10.9.9 | 1 | 352 | 19 / 4 / 197 / 7 / 103 | Pass |
| [macOS ARM64](https://github.com/rosariomoscato/droidsembly/actions/runs/48763739739/job/149910068737) | — | See note | No steps | — | Canceled |

ARM64's creation and `started_at` timestamps are both `10:27:11Z`, with `completed_at` at `10:42:11Z` and an empty step list. That is **900 s of job lifetime with no observed runner execution**; the API does not separate queue and other pre-execution wait for this job. The run concluded failure. All four executing jobs logged an npm download-cache miss at setup; the subsequent smoke still used normal npm caching while installing into a fresh directory. These jobs are different machines and runtimes, not controlled platform comparisons.

| Job | Vitest wall | Functional last file completion | Timing-sensitive first → last completion | First quiet file (`workspace.test.ts`) | Vitest import / transform |
| --- | ---: | ---: | ---: | ---: | ---: |
| Ubuntu | 71.72 s | 31.89 s | 39.58 → 71.71 s | 7.54 s | 19% / 5% |
| macOS Intel | 223.70 s | 98.23 s | 148.59 → 223.66 s | 49.91 s | 23% / 10% |
| Windows 24 | 174.01 s | 44.53 s | 115.37 → 173.99 s | 70.64 s | 12% / 4% |
| Windows 22 | 195.20 s | 50.62 s | 136.96 → 195.18 s | 86.07 s | 14% / 4% |

Time offsets are estimates from Actions log timestamps relative to summary timestamp minus reported Vitest duration. These are completion landmarks, not exact phase starts. The gap after the last functional completion is consistent with the first quiet file running, not evidence of scheduler idle time. Import/transform percentages are Vitest's aggregate breakdown, not additive opportunities to reduce wall time. The logs do not report actual concurrent functional worker counts; the config uses platform-dependent Vitest defaults for functional and a single worker for timing-sensitive.

All four runs report **330 files / 3,660 cases**: functional **308 files / 3,386 passed**; timing-sensitive **22 files / 274 cases** (266 passed, eight existing skips on Ubuntu/macOS; 269 passed, five existing skips on Windows). Get the same metadata and file lines with:

```text
gh api repos/rosariomoscato/droidsembly/actions/runs/48763739739
gh api repos/rosariomoscato/droidsembly/actions/runs/48763739739/attempts/1/jobs
gh run view 48763739739 --job <job-id-from-table> --log
```

Strip ANSI codes; sum the `functional` and `timing-sensitive` file rows and use the `Test Files`, `Tests` and `Duration` summary as cross-checks. The smoke `npm-install` phase was **6.35 / 25.23 / 59.02 / 77.95 s** in table order (29–76% of smoke wall time). Vite reported **0.94 / 2.50 / 1.52 / 1.43 s**. `package.json` invokes the same `tsc --noEmit -p tsconfig.json` standalone and first in `build`; the standalone **3–12 s** is a proxy for the duplicated work, not a measured saving or a decomposition of `build`.

## Proposed operating loop and follow-up backlog

For edits, start with `npm test -- path/to/relevant.test.ts` and `npm run typecheck`. Include related integration fixtures when crossing boundaries, and use the exclusive slot even for a focused timing-sensitive fixture. Coordinate **one host-wide full-local-validation slot** across developers and local QA: queue installs, full tests, build and smoke sequentially; do not run competing heavy jobs while it is occupied. Hosted full CI and independent QA remain separate evidence; the focused loop does not satisfy the existing pre-PR gates. No new approval, scheduling or release policy is proposed as already in force.

| Priority / scope | Comparison and acceptance | Depends on |
| --- | --- | --- |
| 1. Characterize install and package-smoke I/O | Complete one cold/warm pair in a reserved slot, counting downloads, revalidations, extraction/lifecycle and installed-smoke phases. Then compare a candidate worktree-local cache seeded with integrity-checked public npm blobs against empty-cache controls (three predeclared pairs; publish every timeout). Target ≥25% median install improvement for any cache proposal; require the same lockfile, resolved tree including platform natives, lifecycle scripts and fresh installed smoke on Windows/macOS/Linux. | First obtain a completed local install; distinguish npm reification from registry delay. Policy changes need approval. |
| 2. Profile one expensive test fixture at a time | Start with `server/workspace.test.ts`, then separately profile import/transform hotspots and subprocess fixture startup. Compare three paired exclusive runs with `npm test`; target ≥15% median reduction in the selected fixture or targeted import cost and a measurable reduction in its full phase. Preserve Git operations, child lifecycle, per-file isolation, deadlines, platform cases, and all test IDs/counts. | Working local install and replayable phase instrumentation; keep #39/#42/#126 fixes separate. |
| 3. Prove compilation equivalence before proposing deduplication | Compare the existing sequence with an isolated prototype that checks the same `tsconfig.json` exactly once per CI validation sequence. Confirm identical diagnostics including a seeded type error, equivalent client/server/license/package files, and unchanged standalone build/release behavior. Target recovery of ≥75% of the measured redundant invocation with three paired runs. Prioritize after tests/smoke unless fresh data reverses the order. | Maintainer approval before changing any workflow or permanent validation gate. |
| 4. Measure parallel development capacity | After local baseline completion, compare 1, 2, 3 and only then up to 5 development workers running representative focused loops in isolated worktrees, with three declared trials per tier. Track completed loops/hour, median and worst focused latency, slot wait, memory/CPU, failures and timeouts. Raise concurrency only if throughput improves ≥15% versus the prior tier, median focused latency grows ≤20%, and no new failures or timeouts appear; pause competing validation during the exclusive slot. | Agreed slot coordination, baseline and explicit maintainer approval for any factory parallelism change. |

Cache **immutable inputs**: npm registry tarballs verified against lockfile integrity, and versioned tool downloads. Use a key covering lockfile hash, OS/arch, Node/npm versions and relevant install options; copy or restore into each worktree's cache as needed, and keep `node_modules`, generated outputs, writable fixtures and credentials private to each worktree/session. Never use a junction, symlink or shared writable dependency tree. Limit metadata reuse to npm's normal registry validation; the installed-smoke dependency resolution is a separate workload. A future result or build cache would additionally need all source/config/toolchain inputs and clean-build equivalence before anyone relies on it for a gate.

The reported **45–57 failures with five simultaneous workers** versus **0–7 in exclusive runs** motivate measuring contention. The observations do not share enough controls to attribute every failure to contention or estimate failure probability. Keep operation/rendering benchmark #109 and investigations #39/#42/#126 separate. Do not change assertions, timeouts, workloads, selection, CI matrix, branch rules, provider permissions or release gates based on this snapshot.

## Sintesi italiana

Sul commit `dev` indicato, entrambi gli `npm ci` online hanno superato il limite di 240 s; il secondo ha riusato gran parte dei download, ma la cache era solo parzialmente popolata. Anche la prova offline si è fermata al limite. Typecheck, test, build e smoke locali non sono stati eseguiti. Nella CI dello stesso commit quattro job hanno completato 330 file e 3.660 casi con i salti preesistenti; il job ARM64 è stato annullato senza eseguire step. I test sono la voce principale nei job eseguiti. Il piano propone test mirati e typecheck durante lo sviluppo, un solo slot esclusivo per la validazione locale completa e CI/QA indipendenti. Prima di aumentare il parallelismo, misurare installazione, fixture e capacità effettiva; nessuna modifica permanente ai controlli senza approvazione.

## Subsequent evidence (separate from the baseline)

- **WebSocket work, [`e946a6d`](https://github.com/rosariomoscato/droidsembly/commit/e946a6d6303102688578f3bfb97bf967cc3a104e):** a clean `npm ci` with a private cache completed in **3m59s** (335 packages). The full suite with one worker completed in **16m50s** (3,762 passed, 5 skipped). A previous run hit a notifier timeout; another did not finish by its roughly **25-minute** deadline, with **78%** average CPU utilization.
- **[#125](https://github.com/rosariomoscato/droidsembly/issues/125) documentation, [`bcde8e6`](https://github.com/rosariomoscato/droidsembly/commit/bcde8e6b051bce49d4e06d2867715cb7705b8612):** the serial suite completed in **19m18s** (3,762 passed, 5 skipped) with existing dependencies and **68.9%** average CPU utilization. That run does not establish a clean-install result.

The revisions and run conditions differ from each other and from the original baseline. The timings are not a before/after comparison, and the CPU readings do not establish the cause of the timeouts or justify raising concurrency. Keep **one exclusive slot for heavy local validation**; the backlog and validation gates above still apply.

**Italiano:** l’installazione pulita WebSocket è riuscita in 3m59s; le suite seriali sono terminate in 16m50s e 19m18s, ma #125 usava dipendenze già presenti e altri run hanno raggiunto i limiti. Revisioni e condizioni diverse non consentono un confronto prima/dopo né conclusioni causali. Resta raccomandato un solo slot esclusivo per la validazione locale pesante.
