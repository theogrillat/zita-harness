# Capacity report: why this Mac runs 4 to 6 workers, and what gets it further

Written 2026-12-10, on the M1 Pro (10 cores: 8 fast, 2 slow; 32 GB).

- Zita: `/Users/theogrillat/dev/prj/zita-harness` (at `511fd5f`, installed in Pi from this path)
- App: `/Users/theogrillat/dev/prj/belidor` (main checkout, branch `staging`, 40 commits behind origin)

**How this was measured.** You chose "no quiet window", so I ran no check of my own. Every
number comes from Zita's findings logs (233 runs in 25 checkouts), 32 Pi worker sessions,
and passive `ps`/`top` sampling of the live machine while 3 to 5 workers were busy. There
is **no clean quiet-machine baseline and no controlled 2-or-3-pushes experiment** in this
report, and you decided against a later quiet run, so those gaps stay. No scratch worktree or test database was created; nothing was changed in either
repo except this file. Labels used below: **[measured]** = read from logs or live samples,
**[code]** = read in source or config, **[inferred]** = my estimate.

---

## 1. The answer

**Memory limits the worker count, not CPU.** CPU is pinned too, but the machine becomes
unusable because it is swapping.

At the time of sampling [measured]: 31 GB used, 15 GB in the compressor, 12 GB of swap
used out of 12, load average 50 to 130. Where the memory was:

| What | Footprint | Note |
| --- | --- | --- |
| Pi sessions (18 open) | 16.3 GB | 12 of them idle, about 0.45 to 0.55 GB each; busy ones 1 to 3 GB |
| Docker VM (OrbStack) | 11.3 GB | WireMock 4.3 GB, Postgres tmpfs 4.1 GB (2.2 GB of it WAL); the test databases are 126 MB |
| Check tools (vitest, mypy, opengrep, hooks) | 1.5 to 7.4 GB | from only 2 to 3 check runs at once |
| Orca | 3.1 GB | shared, not per worktree |
| Phi browser | 3.0 GB | |
| Everything else | about 11 GB | |

One check run peaks at 6 to 10 GB [measured, under load]: the hook process itself reached
5.1 GB (type check, lint and code scans run inside it), one `vitest related` reached 5.0 GB,
one `mypy .` 2.0 GB. Four or five of those at once need 30 to 50 GB. The fixed load already
takes about 25 GB.

Three things make each run that big, and none was in your list of leads:

1. **Stacked branches are checked against `staging`, so each layer rechecks the whole
   stack.** The change Zita reads is the working tree against the merge base with the
   default branch [code: `git-repo.ts` `baseCommit`]. Median change size at push is 136
   files, at commit 149, with runs at 510 files and 38,603 lines after a merge [measured].
   A worker makes about 41 edit calls per ticket. `vitest related` on about 130 files runs
   a large share of the front-end suite, with coverage, at every turn end and every push.
2. **Turn end costs about the same as push.** Both run `vitest related` with coverage,
   knip, the import graph, jscpd, opengrep, tsc and `mypy .` on the whole backend. The
   worst runs in the logs are turn ends: 10 turn ends took 11 to 37 minutes each on
   Dec 10 around 11:00 to 12:00 UTC, with 3 to 5 heavy runs side by side [measured].
3. **Flaky tests feed the load.** A test that fails under load makes TST-21 rerun its file
   3 more times on a copy of the tree. Load causes failures, failures cause reruns,
   reruns add load.

**After the best three changes: 10 to 12 workers on this Mac [inferred].** 15 is reachable
only if the heavy checks leave the workers (the design question below) or the second host
takes half of them. 20 on this machine alone is not realistic with 32 GB: 20 Pi sessions
are 10 to 12 GB before any check runs.

The three changes:

1. **A host-wide queue: at most 2 heavy steps at a time**, across all worktrees.
2. **Check each stack layer against its parent branch, not `staging`**, and stop running
   the same checks three times on the same tree (one cache for all stages).
3. **Take back about 12 GB of fixed memory**: trim the Docker stack (about 6 GB), close
   idle Pi sessions when a ticket is done (about 6 GB today).

---

## 2. Ranked changes

Gains are estimates from the numbers in section 5. None was tried.

| # | Change | Expected gain | Effort | Risk |
| --- | --- | --- | --- | --- |
| 1 | Host-wide queue, 2 slots | Caps check memory near 12 to 16 GB whatever the worker count. Ends the 30 to 57 minute runs and most timeouts. | Medium, in Zita | Workers wait instead of thrash. Time limits must not count the wait. |
| 2 | Diff against the parent branch of the stack | Change size from about 135 files to the ticket's own (likely 10 to 30). Cuts vitest time and memory most. | Medium, in Zita | A layer no longer sees breakage it causes in lower layers' tests; CI on the stack must. |
| 3 | One result cache for all stages, keyed by tree | Removes most commit and push runs: about 4 of the 5 heavy runs per ticket repeat a tree already checked. | Medium, in Zita | Key must be right; see section 3. |
| 4 | Trim the Docker stack | About 6 GB back, once. | Small, in `~/.config/belidor/test-stack/compose.yml` | Needs a stack restart; test databases are rebuilt. Your call. |
| 5 | Close idle Pi sessions | About 0.5 GB per session; 6 GB today. | Small, orchestrator rule | You lose the open chat. |
| 6 | Cap vitest workers and Node heap in `stack.json` | vitest peak from 5 GB to about 2 to 3 GB; slower per run when alone. | Small, app repo | Slower solo run. |
| 7 | Make `mypy` incremental or scoped | `mypy .` reads 4,240 files and 1.3 to 2 GB at every stage. | Small to medium | Cache per worktree must not be shared wrongly. |
| 8 | Fix or quarantine the flaky front-end files | Fewer TST-21 reruns, fewer blocked pushes. | Medium, app repo | None. |
| 9 | Put the workers' own test runs in the queue | Workers spend about 60 wall minutes per ticket in their own `vitest`, `pytest` and `btest -n auto`, outside Zita. | Medium | Agents must use the wrapper. |
| 10 | Move push-only checks to CI or a runner | See section 3. | Large | Later feedback. |
| – | Containers per worker on macOS | None. Not practical, see 2.6. | – | – |
| – | Spotlight exclusions, shared dependencies | Small. | Small | – |
| – | Stryker settings | None here: mutation testing is off in this repo. | – | – |

### 2.1 Host-wide queue

- **Where it hooks in.** Two levels are possible [code]:
  - Coarse: around the whole run, in `checkStageWith` (`src/gate.ts`) and in the
    `agent_before_settle` handler (`src/turn-end/index.ts`), both just before
    `checkChange`. Simple, but the hook process holds 5 GB while it waits unless the wait
    comes before anything is loaded. Do the wait first.
  - Fine: in `Toolbox.exec` (`src/turn-end/toolbox.ts`, which wraps `execTool`). Every
    tool process passes there: test commands, knip, depcruise, jscpd, opengrep, gitleaks,
    stryker. The type commands (`type-command.ts`) and ruff (`lint.ts`) start their own
    processes and need the same wrapper. The in-thread work (tsc, code scans) is not
    covered at this level.
  - I would start coarse: one slot per check run, 2 slots per host.
- **Can `base-run-lock.ts` be reused?** Yes, almost as is. `lockBaseRun(dir, name, waiting)`
  takes any string as the name. A slot pool is `slot-0` and `slot-1` in one folder, and a
  run takes the first free one. The safe parts are already there: atomic take by `link`,
  owner named by pid and start time, takeover of a dead owner, release only by the holder.
  Two gaps: it has no "try once" call (it waits forever on one name), and no order, so a
  waiting run can be passed by a newer one. Add a `tryLock` and a ticket file per waiter.
- **Per host.** Put the folder under `zitaHome()` (`~/.pi/agent/zita/slots`). That path is
  per machine, so the M4 Pro and a cloud VM each get their own queue with no extra work.
  Make the slot count a per-host setting (2 here, 2 on the 24 GB M4, more on a VM).
- **Must also change.** `test-command-seconds-max` and ruff's 1 minute limit must start
  when the step starts, not when it queues. Ruff already times out under load: 6 runs
  failed with "ran past its time limit of 1 min", each reported under 15 check IDs
  [measured].
- **The agents' bash limit.** Commits and pushes run by the agent's bash die at 120 to
  600 s: 19 "timed out" or aborted commit and push commands in the sessions since Dec 9
  [measured]. Workers then retry or move the command to an Orca pane, which doubles the
  load. A queue makes waits longer, so the pre-check in Pi (`push-check.ts`) should exist
  for commit too, so the wait is outside the bash limit.

### 2.2 `tests.related`, worker caps

What the app repo sets [code, `.zita/stack.json`]:

| Project | `command` | `related` | Runs at |
| --- | --- | --- | --- |
| frontend | `vitest run` + JUnit + lcov | `vitest related --run {changedAbsolute}` + coverage | turn end and push (related) |
| belidor-mcp | `uv run --no-project --with-editable .[dev] --with pytest-cov python -m pytest` | not set | push only, full suite, on every push |
| backend | **no tests entry** | – | never |
| lambda | none | – | never |

- **The Django tests never run under Zita.** The shared Postgres is used only by the
  workers' own `btest` and `pytest` calls. `btest full` uses `-n auto` (10 processes).
- No worker count is set anywhere. vitest uses its default, with `pool: vmThreads` and
  `vmMemoryLimit: "1GB"` per worker in `vitest.config.ts`. That is where the 5 GB comes
  from [inferred].
- Gain of capping: add `--maxWorkers=3` (and `--minWorkers=1`) to both front-end
  commands. Expect peak memory near 3 GB and 300% CPU instead of 5 GB and up to 540%
  [inferred]. Alone, a run gets slower; with 2 queued slots, it gets faster than today.
- Gain of `related` on belidor-mcp: small in seconds, but today it starts `uv` and a
  pytest on every push even when no file there changed.
- Adding backend tests to `stack.json` would add load. If you add them, add `related`
  (testmon is already in `btest affected`) and never the full suite on workers.

### 2.3 Stryker

Not running. `TST-7`, `DES-1`, `TST-1` and `FEA-4` are `pending` in `.zita/checks.json`
[code], and none appears in any logged run [measured]. Keep them off the workers. If you
turn them on, do it on the runner only; with `perTest` coverage and no concurrency setting,
Stryker would start about 9 vitest processes.

### 2.4 Base-commit run

- Sharing across worktrees already exists since TECH-510 (`4d48465`, installed
  Dec 10 13:14): the cache and lock live in `~/.pi/agent/zita/base-runs/<repo>/`, keyed by
  commit, check fingerprint, `stack.json` and lockfiles [code].
- It does not run at all in the worker worktrees today. There, **all 70 recorded checks
  are stale** (0 of 70 fingerprints match; in the main checkout 70 of 70 match)
  [measured, with Zita's own fingerprint code]. No `base-runs` folder exists, and no
  worker checkout has a `base-run.json` since Dec 9 [measured]. Cause [inferred]: commit
  `5576b9999` at the bottom of the stack changed rules and `zita.json` without recording
  the baseline again.
- **This is a correctness problem, not a cost.** A stale check never blocks. Every finding
  of those 70 checks is printed as "stale in the baseline, never blocking (4,500 to 14,600
  findings)". The ratchet is off in every worker.
- When the baseline is recorded again, the base run comes back at push, beside the
  change's checks (`startedEarly`). It runs knip, depcruise, jscpd, opengrep, tsc and
  `mypy .` over the whole base tree: about one more commit-sized run, 5 to 7 GB
  [inferred]. Then "after, not beside" matters: move the `startedEarly` call after
  `toolsRun` settles, or put it in the queue as its own slot. With the shared cache it runs
  once per base commit per host, so the cost is small if it is queued.

### 2.5 Cap inside one run

Today nothing caps it [code]. Sampling saw 8 to 14 tool processes and 300 to 540% CPU
from 2 or 3 runs [measured]. A cap of 2 tool processes per run in `Toolbox.exec` is a few
lines. It helps less than the host queue, because the hook process itself is the biggest
part (5 GB) and vitest is one process with many threads. Do it after the queue.

`9d4fc0b` ("run every project's tests side by side, and start them before any other
check") raised the peak of a single run. Under a queue it is fine; without one it hurts.

### 2.6 Containers per worker

Not practical on macOS:

- Docker on a Mac runs every container in one Linux VM. A memory cap applies inside that
  VM; the VM's own memory is still taken from the host.
- The worktrees would be bind mounts through virtiofs. `node_modules` and `.venv` access
  gets several times slower, and vitest and mypy are file-heavy.
- Pi, Orca's terminals and the git hooks are host processes. macOS has no cgroups to cap
  them.

On the Mac, use what works on host processes: the queue, `--maxWorkers`,
`NODE_OPTIONS=--max-old-space-size`, and `taskpolicy -b` or `nice` on check processes so
the UI stays usable. On a Linux cloud VM, containers or `systemd-run` scopes with
`MemoryMax` and `CPUWeight` are practical, next to that host's own stack.

### 2.7 Docker memory, dependencies, Spotlight

- **Docker VM** [measured]: limit 16 GB, 10 CPUs, 11.3 GB in use.
  - WireMock: 4.3 GB of heap, 33,140 journaled requests and 46,508 stub mappings, never
    reset. Start it with `--no-request-journal` (or `--max-request-journal-entries 1000`),
    a JVM limit of 512 MB, and delete stubs after each test session. About 4 GB back.
  - Postgres: the tmpfs holds 4.1 GB of its 6 GB; 2.2 GB is WAL (`max_wal_size=4GB`,
    `checkpoint_timeout=30min`). The databases total 126 MB. Set `max_wal_size=256MB`.
    About 2 GB back.
  - Then set OrbStack `memory_mib` to 6144.
  - These change the stack's config, not its data, and need a restart. I did not touch it.
- **Dependencies**: each worktree has 1.1 GB of `node_modules` and 1.3 GB of `.venv`.
  With 35 worktrees that is disk, not memory. pnpm already links from its store. Not a
  limiter. Remove finished worktrees.
- **Spotlight** [measured]: indexing is on, with no exclusions. Worktree sources are
  indexed, and so is `backend/.venv` (7,239 `.py` hits in one worktree with 4,901 tracked
  files). `node_modules` and `~/.pi/agent/zita` are not indexed. `mds` and `mds_stores`
  used 3% CPU while sampling and about 400 CPU minutes in 13 days. Small. Adding
  `~/orca/workspaces` to Spotlight's privacy list is free; expect little.
- **Time Machine** includes `~/orca/workspaces` and `~/.pi/agent/zita` (1.7 GB of state,
  with left-over `run-*` and `base-tree-*` folders). Exclude both.

---

## 3. Verdict on the design question

**Do it.** Two real stages (per edit, turn end), hooks as a lookup, heavy checks off the
workers. In this repo the hooks earn little today: turn end, commit and push run almost the
same checks on the same tree, three times.

### What runs only at commit or only at push

From `checksOf` [code] and the `ran` lists of the latest logged runs [measured]:

| Check | Stage | Protects against | Cost here | Where it should go |
| --- | --- | --- | --- | --- |
| PRD-13 gitleaks on staged files | commit only | a secret in a commit | seconds | Stay in the commit hook; it is cheap and must see what is staged |
| TST-8 new lines covered | push (turn end in code, but not in the logged turn-end runs) | untested new code | free, reads the test run's lcov | Turn end, with the tests |
| TST-19 test timings | push | slow tests | free | Runner |
| TST-21 flaky reruns | push | flaky tests | 3 reruns of each failed file, on a tree copy | Runner. On a loaded worker it mostly measures the load |
| DES-15, DES-22, DES-23, FEA-5 | push | history: hotspots, hidden coupling. Report only | seconds of `git log` and blame | Runner, or drop from blocking paths |
| belidor-mcp full suite | push | broken MCP package | one `uv` + pytest | Turn end with `related`, or runner |
| TST-7, DES-1, TST-1, FEA-4 | push | weak tests, shallow modules, features that cannot be removed | off here | Runner only, if turned on |
| Base-commit run | push | telling new findings from drift | none today (stale), one commit-sized run when fixed | Runner, once per base commit |

Commit runs no tests by design. Everything else at commit also runs at turn end. The
commit and push lists show TST-2, 3, 4, 5, 9, 10, 11, 13, 14, 16, 17, 20 where the
turn-end list does not; I did not find a stage rule for that in the code, so check
whether the turn end skips them (open question 5).

### What would be lost, and what could leave unchecked

- **Commits and pushes outside Pi**: still covered. The hook misses the lookup and runs
  the turn-end pass once. Keep the hooks for that reason.
- **Push after a rebase**: covered only if the key is the tree. Today's key is the changed
  files and their content, on purpose "not the base commit" (`check-change.ts`). After a
  rebase with no conflict the old result is reused, though the tree-wide checks (types,
  dead code, import graph) read files that changed underneath. That is unsafe today and
  must change.
- **Stacked branch whose parent changed**: after a restack the child's tree changes, so the
  lookup misses and the pass runs. Without a restack nothing is rechecked, and the merged
  result is checked nowhere on the worker. That needs CI on the stack.
- **A gap that exists already**: the commit and push hooks check the working tree, not the
  staged index or the pushed commits (`gitRepo` diffs the working tree against the base).
  An uncommitted fix makes a push pass. The lookup should use the tree of the commit being
  pushed, read from the hook's input.
- **Lost for good on the worker**: flaky detection before the push, history notes before
  the push, and the time between push and a CI failure.

### The cache key

Must contain:

1. The git tree hash of the exact tree checked (for push: the pushed commit's tree; for
   turn end: a tree written from the working files). Not the diff.
2. The base it was compared with (parent branch tip), because findings are "new against
   the base".
3. `.zita/` content and Zita's version and build.
4. The applied IDs after zone overrides.
5. The lockfiles and tool versions (node, vitest, mypy, opengrep rule pack), since
   `node_modules` and `.venv` are not in the tree.
6. Not the stage.

What exists [code]:

- `checksKey` (`run-key.ts`) covers 3 fully.
- The `ids` in the key cover 4.
- `fingerprintOf` covers changed files only: replace with 1 and 2.
- `copyKey` in `base-run.ts` already hashes `stack.json` and the lockfiles: reuse for 5.
- `push-run.json` is the right store shape (atomic write, `reusable` and `keepable`
  rules, disputes read fresh), but it is one file per checkout and push only. Make it a
  small folder of passed keys per repo, shared like `base-runs`.
- The turn end's `lastFound` is in memory and reset at `session_start`. It must read the
  same store.

A run with a failed check or an unjudged question is not stored today. Keep that rule.

### Load removed per ticket

From section 5.3: per ticket, about 2.7 heavy commit runs (12 min), 1.4 heavy push runs
(18 min) and, for workers that take several turns, 16 min of turn ends. With the lookup,
commit and push cost seconds when the tree already passed. That removes about 30 of the
46 heavy wall minutes per ticket, about 65% [inferred]. Moving TST-21 and the history
checks out removes the worst tail (the 19 to 57 minute pushes all include reruns).

Compared with section 2: the queue fixes the peak but not the total; the stack diff cuts
the size of every run; the lookup cuts the number of runs. They multiply. The design
change alone, without a queue, still lets 5 turn ends collide, which is exactly what
happened on Dec 10.

### How a late failure gets back

- The runner (CI, or one dedicated host process that takes the same queue) checks each PR
  head, bottom of the stack first, and reports a GitHub check on the PR.
- On failure it also sends the finding to the orchestrator with
  `orca orchestration send`, naming the ticket and the PR. The orchestrator knows the
  task-to-PR map, so it resumes the worker in that worktree if it is still open, or
  starts a new worker there.
- In a stack, a failure at layer k blocks the merge of k and above. The fix lands in
  layer k, the layers above are restacked, their trees change, and the runner checks them
  again. Layers below k are not touched.
- Per host: each host runs its own runner for its own worktrees; GitHub is the shared
  record.

---

## 4. Your leads

| # | Lead | Verdict |
| --- | --- | --- |
| 1 | Checks start side by side, no cap | **Right** [code]. 8 to 14 tool processes from 2 or 3 runs [measured]. |
| 2 | Mutation testing at push | **Wrong for this repo.** The code is as you read it, but TST-7 and DES-1 are `pending`. Stryker never runs. |
| 3 | Base-commit run, cache per checkout | **Out of date, and not running.** Shared per repo since TECH-510. In workers every baseline check is stale, so it never starts. See 2.4. |
| 4 | Gate queue is per run | **Right** [code]. And it has nothing to queue here: only TST-21 uses it. |
| 5 | Test scope from the app repo | **Half right.** Front end has `related`. belidor-mcp has none. The backend has no test command at all. No worker counts. |
| 6 | Other push gates copy the tree | **Mostly wrong here.** TST-1 and FEA-4 are `pending`. Only TST-21 copies the tree, and only when a test failed. |
| 7 | Reuse only within a stage | **Right** [code], and worse: the turn end's reuse is per session in memory. |

How the stages feel, checked:

- **Per edit**: fine. 486 single edit or write calls: median 0.02 s, p99 0.64 s, max
  3.1 s [measured].
- **Turn end after a turn with no change**: fixed. 142 such turn ends: median 0.1 s, one
  over 30 s, on Dec 8 before the fix [measured].
- **Commit**: 150 s median alone, up to 940 s; 37% of the heavy wall time.
- **Push**: your recent work, from git history:
  - TECH-508 (`a29261f`, reuse and run before git connects): **helps.** 6 reused pushes,
    median 8 s [measured].
  - TECH-510 (`9d4fc0b`, `e82773c`, `9a286c4`, `4d48465`, `45ad54a`): **no clear
    result.** Only 3 heavy pushes since it was installed (221, 264, 364 s, against a
    median of 722 s before), under different load. The base-run parts do nothing here
    while the baseline is stale. `45ad54a` (rerun only failed files) is the part that
    should matter.
  - TECH-491 and TECH-489 (Dec 7): no before and after data in the logs.

---

## 5. Measurements

### 5.1 What each stage runs in the app repo

103 checks applied, 8 pending. A run logs 63 IDs at turn end, 75 at commit, 83 at push
[measured].

Order inside one run [code: `check-change.ts`, `run.ts`]:

1. Read the change (git, in thread).
2. Start the test commands of every project, side by side (not at commit).
3. Start every other tool check at once.
4. One second later, the git checks, in thread.
5. Beside the running tools, in thread and in this order: code scans (ts-morph), rules,
   lint, type check.
6. At turn end only: the judged checks (LLM).
7. Sort by the baseline; at push, wait for the base run if it started.

| Step | Command | Scope | Processes | Turn end | Commit | Push |
| --- | --- | --- | --- | --- | --- | --- |
| Front-end tests | `vitest related --run --root .. <changed files> --coverage… [--sequence.shuffle]` | tests reached from changed files (the whole stack) | 1 + worker threads, forks for 21 isolated files | yes | no | yes |
| belidor-mcp tests | `uv run … python -m pytest --cov` | full suite | 2 | no | no | yes |
| Dead code | `knip --reporter json` | whole front end | 1 | yes | yes | yes |
| Import graph | `depcruise` | whole front end | 1 | yes | yes | yes |
| Copy-paste | `jscpd` | whole tree | 1 | yes | yes | yes |
| Security | `opengrep scan backend frontend/src …` | whole tree, with a memory of earlier trees | 1, multi-core | yes | yes | yes |
| Secrets | `gitleaks` | staged files | 1 | no | yes | no |
| Type check, front end | tsc, in thread | whole project of each changed file | 0 | yes (session's loaded program) | yes | yes |
| Type check, backend | `.venv/bin/mypy -O json .` | whole backend, 4,240 files | 1 | yes | yes | yes |
| Type check, belidor-mcp | `uv run … mypy belidor_mcp` | whole package | 2 | when touched | when touched | when touched |
| Lint | biome in thread, ruff per file | changed files | 1 per file for ruff | yes | yes | yes |
| Rules, code scans, git checks | in thread | changed files, some whole tree | 0 | yes | yes | yes |
| TST-21 reruns | `vitest related` on failed files, 3 times, on a tree copy | failed test files | 1 each, one after the other | no | no | on failure |
| History gates | `git log`, `git blame` | 4 checks | short | no | no | yes |
| Base-commit run | child process, same tools on a base copy | whole base tree | would be 6 or more | – | – | not running (stale) |

At turn end the run lives inside the Pi process; at commit and push in `node cli.js check`,
and for a push by the agent first in a child of Pi, then the hook reuses it.

### 5.2 Time and memory per step

Under load only, from one 7 minute passive sample with 2 to 3 runs alive [measured]:

| Process | Peak footprint | CPU seconds seen | Seen for |
| --- | --- | --- | --- |
| `cli.js check commit` (tsc, scans, lint inside) | 5.1 GB | 125 | 166 s |
| `vitest related` (turn end, tech-587) | 5.0 GB | 161 | 155 s |
| `vitest related` (others) | 1.2 to 2.9 GB | 57 to 110 | 51 to 109 s |
| `mypy .` | 1.3 to 2.0 GB | 28 to 51 | 37 to 90 s |
| `opengrep` | 0.9 GB | 224 | 89 s |
| knip, jscpd, gitleaks | under 0.4 GB | small | short |
| All tool processes together | 1.5 to 7.4 GB | 100 to 540% CPU | 8 to 14 processes |

Wall time by how many other heavy runs were alive, from the sessions since Dec 9
(85 runs of 45 s or more) [measured]:

| Stage | Alone | With about 1 other | With 1 to 2 | With 3 or more |
| --- | --- | --- | --- | --- |
| Commit | 150 s median (29 runs) | 412 s (8) | 170 s (10) | 600 s (1) |
| Push | 364 s (13) | 701 s (6) | 1,337 s (6) | – |
| Turn end | – | 1,300 s (1) | 1,862 s (1) | 1,032 s median, 2,221 s max (10) |

Peak seen: 5 heavy runs at once, for 42 minutes. "Alone" means no other Zita run; the
workers' own test commands may still have been running, so this is not an idle baseline.
Your "8 minutes idle, 50 to 60 loaded" fits: 6 minutes alone, 22 to 57 with two others.

Not measured: per-step CPU and memory on a quiet machine, and peak process counts per
step. `--timings` was not run for any stage.

### 5.3 Cost times frequency, per ticket

18 worker sessions since Dec 9 20:00 UTC, median 3.5 hours each [measured]:

| Stage | Fires per ticket | Heavy runs per ticket | Wall minutes per ticket | Share of heavy time |
| --- | --- | --- | --- | --- |
| Per edit | 41 edit calls, 75 reviews | 0 | under 1 | – |
| Turn end | 0 for one-turn night workers; 4 to 5 for the Dec 10 workers | 0.7 mean | 16 mean, 87 max | 34% (4.7 h) |
| Commit | 3.5 logged runs | 2.7 | 12 mean, 38 max | 27% (3.7 h) |
| Push | 3.2 logged runs | 1.4 (the rest reused or refused) | 18 mean, 57 max | 39% (5.5 h) |

- Push costs the most over a session, then turn end, then commit. Per run, turn end under
  load was the worst.
- CPU per run is rough: about 400 to 600 CPU seconds for a commit-sized run, more with
  vitest [inferred from 5.2].
- Outside Zita, per ticket: 16 `vitest` calls (19 min), 17 `pytest` or `btest` calls
  (37 min), mypy and tsc (6 min), and 74 minutes of `orca terminal wait` on panes that
  mostly run pushes and "full checks" [measured, attribution rough].

### 5.4 An idle worker

- Pi with Zita loaded, idle: 0.43 to 0.55 GB footprint (20 to 70 MB resident, the rest
  compressed or swapped), plus 2 child processes of about 110 MB together [measured].
  I did not identify those two children.
- A busy or long-lived Pi: 1 to 3 GB (tech-587 after 6 hours: 2.96 GB) [measured].
- 12 of 18 open sessions were idle: about 6.5 GB.
- Orca: 16 processes, 3.1 GB, 50 to 85% CPU in total while agents run. One file watcher
  process (parcel-watcher, 35 MB) for all worktrees, not one per worktree. It also starts
  short CLI processes (`worktree list`, `orchestration inbox`) of about 80 MB each.
- Docker VM: 11.3 GB (2.7).
- Spotlight: see 2.7.

### 5.5 Flaky under load

TST-21 findings in the logs, by file (findings, checkouts) [measured]:

- `scope-generation/steps/__tests__/MultiPackageScopeEditor.packageTierAffordances.test.tsx`: 7 tests, up to 27 findings each, 8 checkouts
- `scope-generation/__tests__/ProjectScopeReviewPage.newRfi.test.tsx`: 8 tests, up to 23, 9 checkouts
- `scope-generation/__tests__/ProjectScopeReviewPage.documentsCitationDrawer.test.tsx`: 8 tests, up to 24, 5 checkouts
- `scope-generation/__tests__/ProjectScopeReviewPage.raiseRfi.test.tsx`, `.packageGrouping.test.tsx`, `.test.tsx`: 13 to 18 each
- `scope-generation/__tests__/ScopeCitationDrawer.addAtEveryLevel.test.tsx`: up to 20, 7 checkouts

All are large page-level React tests in `scope-generation`; failures are Testing Library
"unable to find element" waits. Also failing without a rerun verdict:

- `RawPdfPlansViewer per-page pdf.js cleanup` (2 tests, 11 each, 2 checkouts)
- `RfisPage selection and bulk actions` (10 tests, 2 checkouts)
- "Uncaught Exception: Pattern matching error: no pattern matches value undefined": 90
  times, in one checkout only, so likely that branch's bug, not a flake.

Tools that fail under load: ruff past its 1 minute limit (6 runs), the front-end test
command failing to run (5 turn ends).

---

## 6. Open questions

1. The baseline is stale in every worker worktree, so 70 checks never block there. Is that
   known? Who records it again after a `.zita/` change on a stack?
2. Is checking a layer against the whole stack wanted, or an accident of using the default
   branch as the base?
3. The backend has no test command in `stack.json`. Intended? If the Django suite is added,
   it should go to the runner, not the workers.
4. May I change the test stack's WireMock and Postgres settings, with a restart?
5. Does the turn end skip the test-quality scans (TST-2 to TST-20) that commit and push
   log, or did those turn-end changes just touch no test file?
6. What bash time limit do the workers use? 120 to 600 s appear; every one is shorter than
   a loaded commit.
7. Should the orchestrator close a worker's Pi session when its PR is open, and reopen on
   review comments?
8. For the runner: GitHub Actions, or one process on the second host? The M4 has 24 GB;
   with its own stack trimmed, plan for 6 to 8 workers there, or use it as the runner.
