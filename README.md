# zita

zita is a pi extension. It moves a codebase toward a fixed target for architecture and code quality, and keeps the coding agent from making things worse.

It does three things:

- **Teaches.** It gives the agent skills: zita's way of writing code, plus notes on how this repo does it.
- **Checks.** It checks the agent's code after each edit and when the agent stops. It does not check at commit or push: CI runs the full test suites.
- **Holds.** When a check finds a problem, the agent must fix it, or dispute it with a reason, before it goes on.

The full reference is in [docs/reference.md](docs/reference.md). Work is tracked in Linear, in the "Engineering harness" project.

## Install

Needs Node 24 or later.

```bash
git clone git@github.com:theogrillat/zita-harness.git
cd zita-harness && npm install    # also builds dist/
pi install "$PWD"
```

To try it once without installing: `pi -e /path/to/zita-harness`.

Optional:

- `TYPESAFE_API_KEY`: filters out review findings the change did not cause. Without it, reviews still run.
- [opengrep](https://github.com/opengrep/opengrep#installation) and a rule pack, for the security check (`PRD-17`):

  ```bash
  curl -fsSL --create-dirs -H 'Accept-Encoding: identity' \
    -o ~/.pi/agent/zita/rules/opengrep.yaml https://semgrep.dev/c/p/default
  ```

- gitleaks, for the secrets check (`PRD-13`).

zita replaces pi-pair-programmer. Uninstall it, or every edit is reviewed twice.

## Turn it on in a repo

zita is on only in a git repo that has a `.zita/` folder. Otherwise it does nothing.

In pi, at the repo root, run:

```
/zita align-harness
```

This creates `.zita/` and starts a guided setup with you. It goes in stages, and you can stop and come back:

1. **Roles**: which folders are features, shared code, adapters, tests and so on (`roles.json`).
2. **Stack**: each project's language, compiler config, type checker and test command (`stack.json`).
3. **Check statuses**: which checks apply to this repo (`checks.json`).
4. **Applied text and rules**: how each skill looks in this repo, plus rules and lint rules.

Then record what is already wrong, so only new problems block:

```
/zita baseline
```

Commit `.zita/`. Teammates without zita see no change.

## The `.zita/` folder

| File | What it holds |
|---|---|
| `zita.json` | Turns zita on. Also the repo's own agent rule files that zita sessions hide. |
| `roles.json` | Which paths play which role, per project. |
| `stack.json` | Languages, compiler configs, type and test commands, manifests, lockfiles. |
| `checks.json` | Each check's status, whether it blocks, and zones turned off. |
| `thresholds.json` | Changes to zita's default numbers. |
| `reviewers.json` | Notes for zita's reviewers on this repo. |
| `rules/` | ast-grep rules, each tied to one check. |
| `lint.json` | Biome and ruff rules, each tied to one check. |
| `skills/<name>.md` | How each skill is done in this repo. |
| `baseline.json` | What was already wrong when it was recorded. |
| `onboarding.md` | Setup notes and progress. |

The agent cannot read or write `.zita/`. Otherwise it would write code to pass the checks instead of good code. A person opens it with `/zita unlock` and closes it with `/zita lock`.

## Main ideas

- **Checks.** zita has a fixed list of check IDs (`DAT-2`, `TST-8`, ...), grouped by area. The repo marks each one `applied`, `pending` or `not-applicable`. Only applied checks run.
- **Blocking.** Nothing blocks unless `checks.json` says so. For a blocking finding, the agent fixes it or disputes it. For the rest, it accepts or rejects.
- **Disputes.** A person, or a separate judge model, settles a dispute: the finding is right (fix it) or wrong here (drop it).
- **Baseline.** Old problems stay quiet. Only what a change makes worse can block. A check whose definition changed since it was recorded is stale and never blocks: zita says how many at session start and once per run at the gates, and `/zita status` lists them, until `zita baseline` records them again.
- **Zones.** Turn a whole group of checks off for the repo or for one session (`/zita zone off PRD`).

## When checks run

| When | What runs |
|---|---|
| After each edit | Model reviewers, rules, lint, the type check (TypeScript only). |
| When the agent stops | Git and tool checks, the tests the change affects (each project's `related` command; zita never runs a full suite), the secrets scan on the changed files, history checks, the refactor-survival test (`TST-1`), code scans, judged checks, then rules, lint and types again. |

When the agent stops, zita sends it back once when a finding blocks or a non-blocking one is still undecided. The agent then decides on each. The change's size (`CTX-1`) and the history checks (`FEA-5`, `DES-15`, `DES-22`, `DES-23`) ride along: on their own they never send the agent back and get no notice; they are only logged (`/zita findings` and `/zita report` show them). Beside a finding that sends the agent back, they are put to it too. A repo that marks one of them blocking still blocks on it.

A check run takes a lot of memory, so zita queues its runs: at most 2 at once on a machine, across every repo, worktree and session. The queue covers the turn-end run, the run on the base commit, and `zita baseline`. A run that finds both slots taken waits its turn, first come first served. It reads the change first, to know there is something to check, then waits before it loads the code or starts a tool. The status line shows its place in the queue. Its time limits start when it gets a slot. A turn end with no change does not wait. To change the number of slots on a machine, write `{ "runSlots": 1 }` to `~/.pi/agent/zita/host.json`.

zita installs no git hooks. An older zita did: at session start, zita removes its own hooks from the checkout (those marked `# zita-hook`), puts back the hook each one kept, and says so in one line. In a checkout no session opens, run `node <zita>/dist/cli.js hooks uninstall`. The findings report still shows the commit and push runs of older logs.

## Commands

In pi:

| Command | What it does |
|---|---|
| `/zita` | Is zita on here, and which skills it serves. |
| `/zita status` | Every check, its status, what enforces it, and what is off. |
| `/zita align-harness` | Set up or update `.zita/`. |
| `/zita baseline` | Record what is already wrong. |
| `/zita disputes` | List disputes. Settle one with `waive` or `uphold`. |
| `/zita findings` | Summary of findings in this checkout. |
| `/zita report` | One HTML page with findings across repos. |
| `/zita zones`, `/zita zone on\|off\|reset` | Show or change zones for this session. |
| `/zita unlock`, `/zita lock` | Open or close `.zita/` to the agent. |
| `/zita toggle`, `/zita clear` | Turn reviewers off/on, clear findings. |
| `/zita feed` (`alt+r`), `/zita stats` | Live review sidebar, session stats. |

From the shell (`node <zita>/dist/cli.js <command>`): `hooks uninstall`, `baseline`, `report`, `findings`, `disputes`, `test-rules`, and the setup previews `roles`, `stack`, `statuses`, `applied`.

## Where files go

zita writes nothing in the repo except `.zita/`. Everything else goes in `~/.pi/agent/zita/` (or `$ZITA_HOME`, or `$PI_CODING_AGENT_DIR/zita`), with one folder per repo checkout.

## Develop

```bash
npm install
npm test          # builds dist/, then runs vitest
npm run typecheck
```

## Credits

The reviewers in `src/reviews/` come from [pi-pair-programmer](https://github.com/T-moz/pi-pair-programmer) by Matthieu Pernelle, under the MIT licence. See [NOTICE.md](NOTICE.md).
