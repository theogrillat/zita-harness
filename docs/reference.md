# zita reference

The full reference for zita: every file, check and command. For a short intro, see the [README](../README.md).

Work is tracked in Linear, in the "Engineering harness" project.

## Install

zita is a pi package. It runs on Node 24 or later and needs no Bun.

```bash
git clone git@github.com:theogrillat/zita-harness.git
cd zita-harness && npm install    # `prepare` builds dist/
pi install "$PWD"
```

To try it for one run without installing: `pi -e /path/to/zita-harness`.

The security check (`PRD-17`) needs two things zita does not ship; without them it is off, and says so:

- **opengrep**, on `PATH`: see [opengrep's install page](https://github.com/opengrep/opengrep#installation).
- **A rule pack.** By default, the Semgrep registry's default pack, in zita's folder (`$ZITA_HOME`, else `$PI_CODING_AGENT_DIR/zita`, else `~/.pi/agent/zita`). The registry answers with JSON unless the request asks for no compression, hence the header:

  ```bash
  curl -fsSL --create-dirs -H 'Accept-Encoding: identity' \
    -o ~/.pi/agent/zita/rules/opengrep.yaml https://semgrep.dev/c/p/default
  ```

  With `ZITA_HOME` or `PI_CODING_AGENT_DIR` set, change the path to match. Or set `ZITA_OPENGREP_RULES` to any rule file. `/zita align-harness` checks both and gives the exact line for your machine.

zita replaces pi-pair-programmer: its reviewers now run from zita. Uninstall pi-pair-programmer when you install zita. If both are loaded they do not collide (different tool, entries and commands), but every edit is reviewed twice, by two sets of reviewers, and both claim the `alt+r` shortcut (pi keeps the last one loaded).

## When zita is on

zita looks for a `.zita/` directory from the session's working directory up to the git root. The nearest one wins.

| Situation | zita |
|---|---|
| Not inside a git repo | off |
| No `.zita/` up to the git root | off, silent |
| `.zita/zita.json` missing or invalid | off; one warning at session start names the file and the problem |
| `.zita/zita.json` valid | active |

When zita is off it does nothing and says nothing, except that warning, or when you run `/zita`. A teammate without zita installed sees no change from a committed `.zita/`.

`.zita/zita.json` is strict JSON. Unknown keys are rejected:

```json
{ "version": 1 }
```

It may also hold a `code` section, the library names the [code scans](#code-scans) read (see there), a `judge` section, the model of the [judge that settles disputes](#the-judge) (see there), and a `closed` list, the repo's own agent rules a zita session closes to the agent (see [The repo's own agent rules](#the-repos-own-agent-rules)).

zita writes nothing inside the repo, except `.zita/zita.json` and `.zita/onboarding.md` during an alignment (`/zita align-harness`, `/zita onboarding`), and `.zita/baseline.json` when a person runs [`zita baseline`](#the-baseline-zita-baseline). What it builds goes in its own folder on the machine: `$ZITA_HOME`, else `$PI_CODING_AGENT_DIR/zita`, else `~/.pi/agent/zita`, with one `repos/<name>-<hash>/` folder per repo.

## Skills

When zita is active, it serves pi its skills. Each one is built from two parts:

- **The paradigm**, shipped in zita (`paradigms/<name>.md`): the whole way of thinking. It names no language, library or repo.
- **The applied part**, written by the repo in `.zita/skills/<name>.md`, free-form: how the paradigm is carried out in this codebase.

The served skill is the paradigm, then `## In this codebase`, then the applied part. It says that the paradigm wins if the two disagree. With no applied file, or an invalid one, the skill is the paradigm alone, and `/zita` says so.

The skill's name and description come from zita. The applied file can add trigger words to the description in its frontmatter (the only key allowed):

```markdown
---
triggers: atoms, search params, query atoms
---
Server data is read through query atoms...
```

Skills are rebuilt at every session start and `/reload`, so an edit to `.zita/` or an update to zita shows after a reload.

pi keeps the first skill of a name it finds, and skills from an extension come last. A user or project skill with the same name as one of zita's hides zita's. zita warns at session start and in `/zita`, naming the skill pi kept. Remove it to get zita's.

Served today as paradigm plus applied: `choose-the-right-state`, `design-doctrine`, `deep-modules`, `functional-core`, `feature-slices`, `testing`, `outside-services`, `server-use-case`, `frontend-dialect`, `quality-check` and `skills-retrospective`. A repo cannot add a skill of its own: every skill has a paradigm in zita. Where a paradigm speaks of where code lives, it names roles (feature, registry, shared code, action, adapter, domain, edge, wire types, UI kit), not folders. `skills-retrospective` is served with `disable-model-invocation: true`: the model never picks it, and only a person starts it with `/skill:skills-retrospective`.

pigen's applied files live in `test/fixtures/pigen/.zita/` until pigen carries its own `.zita/`. The tests serve every skill from it.

The `align-harness` skill is not one of these: see below.

## Aligning a repo: `/zita align-harness`

`align-harness` is a skill shipped with zita (`skills/align-harness/SKILL.md`). pi never lists it and the agent cannot load it by itself: only `/zita align-harness [args]` starts it. The command:

1. creates `.zita/` at the git root with `zita.json` when there is none (outside a git repo it refuses; an invalid `zita.json` is left for the skill to fix);
2. rewrites the counts in `.zita/onboarding.md`;
3. checks the machine and the repo: Node 24 or later, git, pi, the tools zita brings (knip, dependency-cruiser, jscpd, Stryker), the tools the machine must have (gitleaks, opengrep and its rule pack), `TYPESAFE_API_KEY`, and each [test command](#the-repos-test-commands) `.zita/stack.json` gives, with whether its program is found (with none given, it says the tests are not set in `.zita/stack.json`);
4. opens `.zita/` for the session and starts the skill with the tool check and `onboarding.md` as it is now, so a second run starts where the last one stopped.

The skill runs in stages (role map, the stack, check statuses, applied text and rules), and ends by asking the developer to record the baseline. Each stage can be run alone and run again.

**Stage 1, the role map.** The skill reads the repo (its files, its layout, its own docs) and proposes the projects and which paths play which role. It writes the proposal to a file outside the repo and runs `zita roles` on it (see [Previewing a role map](#previewing-a-role-map-zita-roles)), then shows the developer, per project and role, the patterns, the file count and a few example files; the files that play no role and the folders in no project; the paths no check reads (generated, built and vendored files go on the map's `unread` list, the one place that says which files those are); and the roles left unmapped with the checks that turns off. A role the repo does not have yet stays unmapped; the skill never stretches a role to fit the repo, and names a folder that mixes roles as a gap. The developer corrects the proposal until they agree. Only then does the skill write `.zita/roles.json`, check it with `zita roles`, and update its notes in `onboarding.md` (the map, each unmapped role and why, the gaps, the next stage). The generated part then shows the stage as done, with the roles not mapped. Run again, the stage starts from the written map and proposes changes the same way.

**Stage 2, the stack.** After the role map, the skill writes `.zita/stack.json` (see [The stack](#the-stack)): what zita must know about each project and never guesses from the files it finds. It reads the repo (each project's manifests and tool configs, its scripts, its CI, a few of its tests) and proposes every key the repo has an answer for: each project's `language`; for a TypeScript project, the compiler configs it is read with (`typeConfig`) and its compiler (`types.compiler`); for a Python project, its type checker and the command that runs it (`types.checker`, `types.command`); its [test commands](#the-repos-test-commands); its dependency manifests, each with its format, and the folders its packages are installed in (`manifests`, `installed`), proposed from `git ls-files` and the folders on disk; the repo's lockfiles (`files.lockfiles`); and the names its [Python test idioms](#python) use. The command of the repo's ruff goes in `lint.json`. It writes the proposal to a file outside the repo and runs `zita stack` on it (see [Previewing a stack](#previewing-a-stack-zita-stack)) until no entry is ignored and every config and compiler it names can be read, then shows the developer each project's language and why, each config with the files it includes and the files none includes, each test command, each manifest and installed folder, the lockfiles, and what it left out with the checks that turns off. The developer corrects the proposal until they agree. Only then does the skill write `.zita/stack.json`, check it with `zita stack`, and update its notes in `onboarding.md`. The generated part shows the stage as done once every project of the role map has an entry, every TypeScript project names a config and nothing is flagged, and lists what is not set. A project in a language zita does not read gets an empty entry: it has no language, and the stage can still be done. The check statuses need this stage: the evidence they rest on reads the stack. Run again, the stage starts from the written file.

**Stage 3, the check statuses.** The skill runs `zita statuses` on `.zita/checks.json` (see [Previewing check statuses](#previewing-check-statuses-zita-statuses)), even before the file exists, and proposes a status and a reason for every check ID from that evidence and from the repo: `not-applicable` when the repo does not have what the check is about, `applied` when something enforces it here and can run, whether or not the repo's code passes it today, `pending` when it can't be checked here yet (a role not mapped, a tool missing, a setting not written in `.zita/stack.json`, or nothing written yet to enforce it). Nothing enforcing a check, or a missing tool, is never a reason for `not-applicable`, and code that goes against a check is never a reason for `pending`. Every status carries its reason, `applied` included. It writes the proposal to a file outside the repo, checks it with `zita statuses`, and shows it one skill at a time. Once the developer has corrected and agreed a skill's batch, it writes `.zita/checks.json` with every agreed ID as agreed and every other ID `pending`, with a reason that starts with `not decided yet` (the proposal follows it). So the developer can stop after any batch: `/zita status` flags nothing, and the generated part shows the stage `in progress` with the count not decided yet. At the end the skill updates its notes in `onboarding.md` (the IDs not applicable and why, the gaps that keep IDs pending, the next stage). Run again, it proposes for the IDs not decided yet and for the IDs a zita update added, which have no status and show as `UNDECIDED`, and leaves the decided ones alone unless the evidence for them changed.

**Stage 4, applied text and rules.** One skill at a time, in the order the developer picks, the skill writes the skill's applied part: the applied text (`.zita/skills/<skill>.md`), rules and lint rules on the skill's check IDs, the notes of the reviewers that cover them, and those IDs' statuses. It reads the paradigm whole, then the repo: how it does what the paradigm is about, and where it goes against it. It drafts everything in a copy of `.zita/` in the system's temporary folder and runs `zita applied <skill> <copy>` on it (see [Previewing a skill's applied part](#previewing-a-skills-applied-part-zita-applied)) until nothing is refused, every fixture behaves and no status is set against the evidence. The applied text describes how the paradigm is carried out here, from the repo's own code; where the repo goes against the paradigm, it names the gap and does not excuse it. An ID moves to `applied` when something enforces it here and can run, even where the repo goes against it today: `zita applied` then says how many places go into the baseline. An ID stays `pending` only while it can't be checked here yet, with what is missing as its reason. The skill reports, per ID, where the repo goes against the paradigm, with the places the rules flag, and does not fix the code. It shows the developer the gaps, the applied text, each rule with its fixtures and what it flags today, the lint rules, the notes and the statuses, and copies each file to `.zita/` only once the developer has agreed to it, `checks.json` last. Then it checks `.zita/` with `zita applied`, `zita test-rules` and `zita statuses`, updates its notes in `onboarding.md` (what each ID is applied by or why it waits, and what the code does where the repo goes against an applied ID) and asks whether to go on to the next skill. The generated part lists the skills with and without an applied file. Run again, the stage starts from the written part, for example to apply an ID an earlier run kept `pending` because the repo went against it. Once the first skill's applied text is written, the stage also reads the repo's own agent-facing rules (its instruction file and the files it points to, rule folders, learnings logs, skills that teach how to code), proposes which to close to zita sessions and why, naming the zita skill that replaces a file when one does, and writes the `closed` list in `.zita/zita.json` once the developer agrees (see [The repo's own agent rules](#the-repos-own-agent-rules)). Workflow files (opening a PR, deploying) and the instruction file stay open, and none of the repo's files is changed.

**Last, the baseline.** The agent cannot record the [baseline](#the-baseline-zita-baseline): the command refuses in its shell. So a run ends by asking the developer to type `/zita baseline` when a check is applied and there is no baseline yet, or when the run wrote something a recorded check reads (a status, a rule, a lint rule, the role map). The skill says what the command does, that it needs the code committed, and that `.zita/` is committed after it; when a baseline is already there, it gives the IDs to record again with `/zita baseline --check <ID>`. It writes the step in its notes in `onboarding.md` before it stops, and keeps it there until the developer says it is recorded.

`.zita/onboarding.md` has two parts. Between `<!-- zita:generated:start ... -->` and `<!-- zita:generated:end -->`, zita writes, from `.zita/` only: the stages done (the role map, the stack, the check statuses, the applied text), the check IDs by status, the skills with and without an applied file, the blocking overrides, and the threshold overrides beside zita's defaults. Never edit that part: it is rewritten when `/zita align-harness` starts, on `/zita onboarding`, and when a turn ends in a session where `.zita/` is open. Everything outside it (decisions, open questions, next steps) belongs to the skill and is kept as it is. If the markers are gone, zita puts a new generated part on top and keeps the old text below it.

## `.zita/` is closed to the agent

An agent that can read the rules and thresholds writes code for the detector. So any tool call that names a path under an existing `.zita/` is refused:

- a path argument of any tool (`path`, `paths`, `file`, `cwd`, ...), including tools other extensions add; a glob is judged by the part before its first wildcard;
- a word in a command or a script (`bash`, `codemode`), read from the working directory and from every folder the text moves into with `cd`.

The refusal tells the agent to load the skill the finding names, and to dispute a finding that looks wrong.

`.zita/` opens only through a command the developer runs (`/zita unlock`, `/zita align-harness`; `/zita lock` closes it). zita gives the agent no tool that opens it, and the open state lives in memory for that session only. The paths the repo closes (below) open and close with it. A session that had `.zita/` open should not go on to product work.

Known limits: a search over the whole repo still shows matching lines, and a command can be written to get around the guard (a wildcard inside the folder name, for example). It stops an agent that goes looking; it is not a sandbox. A command with `.zita/` in it is refused even when the path only appears in a message.

### The repo's own agent rules

A repo that adopts zita usually has its own rules for agents: rule files, a learnings log, a retrospective skill. zita's skills replace them, but an agent that still reads them gets two sets of rules. Teammates without zita still use them, so they stay in the repo, unchanged. Instead, the repo lists them under `closed` in `.zita/zita.json`, and a zita session closes them to the agent:

```json
{
  "version": 1,
  "closed": [
    "docs/rules/backend.md",
    "docs/rules/learnings/**",
    { "path": "docs/rules/testing.md", "skill": "testing" }
  ]
}
```

- Each entry is a path or a glob relative to the folder holding `.zita/`, or an object with that `path` and the zita `skill` that replaces it. A path closes what is under it too, and a glob ending in `/**` closes its folder as well. Matching ignores case.
- An invalid entry (absolute, leaving the folder, empty, an unbalanced glob, not a string) is ignored; zita stays on. An unknown `skill` or an unknown key is dropped, and its path stays closed. Each is flagged: once at session start, and in `/zita status`. No list closes nothing beyond `.zita/`.
- Every tool call that names a closed path, in its arguments or its command words, reads and writes alike, is refused like a call into `.zita/`: through a link to it, under a closed folder that is a link, and through a wildcard that can reach it (`cat docs/rules/*`). The refusal says the file is closed in zita sessions and, when the entry names a skill, to load that skill instead; for a skill only a person starts (`skills-retrospective`) it says so and never tells the agent to load it; otherwise it says to follow the zita skills already given.
- They open and close with `.zita/`: `/zita unlock` and `/zita align-harness` open them for the session, so the skill can read them while writing the applied part; `/zita lock` and the session's end close them again.
- While they are closed, the agent's system prompt holds one line naming them, saying zita's skills replace them and that the repo's instruction file may still point there. zita never changes that file or the closed files.
- `/align-harness` proposes the list from the repo's own rule files (see [Aligning a repo](#aligning-a-repo-zita-align-harness)).

The same known limits hold: a search over a folder that holds a closed file still shows its lines.

## Check IDs and their status

zita defines the target as a fixed list of check IDs (`FEA-1`, `DAT-2`, `TST-7`, ...), grouped as features, architecture, data and state, code design, simplicity, tests, production, context and build. Each ID has a name, what it protects, and the skill that teaches the fix (`src/checks.ts`). A repo cannot add IDs.

The repo gives each ID a status in `.zita/checks.json`:

```json
{
  "checks": {
    "DAT-2": { "status": "applied" },
    "FEA-5": { "status": "pending", "reason": "history too short to read" },
    "PRD-17": { "status": "not-applicable", "reason": "nothing listens on a port" }
  }
}
```

- `applied`: the check runs here. No reason needed. A check the repo's code goes against is `applied` too: the [baseline](#the-baseline-zita-baseline) holds what is already wrong.
- `pending`: it can't be checked here yet: a role is not mapped, a tool is missing, nothing is written to enforce it, or it is not decided yet. Needs a reason.
- `not-applicable`: it has no meaning in this repo. Needs a reason.

The pending IDs, with the findings the baseline holds, are the distance left to the target.

Only `applied` checks run, whatever their kind, and only while their [zone](#zones) is on. These are flagged, and none of them turns zita off:

- an ID with no status (it does not run);
- a status for an ID zita does not define (it is ignored);
- `pending` or `not-applicable` with no reason (the status still holds).

A `pending` status whose reason starts with `not decided yet` is one the alignment has not decided: it holds like any `pending`, and the generated part of `onboarding.md` counts it as not decided.

With no `checks.json`, zita stays on, every ID has no status, and nothing tied to an ID runs. A file that is not valid JSON or has the wrong shape counts the same, and is named in the warning. When anything is flagged, zita warns once at session start with the counts.

`/zita status` prints the role map (each project with its patterns per role, the roles no project maps, the paths no check reads with how many files they match, and how many of the repo's files play no role), then, per ID: its name, status, whether it blocks, its reason and what enforces it here (the reviewers that list it, the rules that name it, the lint rules mapped to it and, for `BLD-1`, the type check, each tagged `(blocks)` or `(does not block)`, `nothing yet`, `off` when it is not applied, or `off: zone <ZONE> off` when its zone is off; a reviewer or rule whose roles are unmapped shows `(off: role not mapped)`, a check whose tool is missing `(off: tool missing)`, one waiting on a setting `(off: not set in .zita/stack.json: <key>)`, and a check this repo runs at fewer stages the stage and why). Then the zones that are off and why (repo default or session override), every flag, the threshold overrides beside zita's defaults and the flagged ones, the stack with each project's language, compiler configs, compiler, type command, test commands, manifests and installed folders, the lockfiles and the entries ignored, the applied checks that are off here and why, the refused rules and lint rules, the projects the type check loaded, each with its config and the TypeScript that checks it, and each project a command type-checks, with its checker's version (`api: mypy 2.3.1`) or why the type check is off there, while `BLD-1` is applied, the findings the agent disputed in this session with its reasons, then the counts by status. Then the [baseline](#the-baseline-zita-baseline): per recorded check, how many findings in how many files, `nothing left` when it reached zero, and `stale` when its definition changed since it was recorded; under it, each entry a person added, with its ID and reason; then the applied checks that are stale, by ID and name; then the applied checks the baseline has not recorded. It says what each case does [at the gates](#at-the-gates-old-new-and-drift): with no baseline every finding counts as new, and a stale or unrecorded check never blocks until it is recorded. Then the paths the repo [closes to the agent](#the-repos-own-agent-rules), each with how many files it matches and the skill that replaces it, a `!` on a path that matches no file, and each flagged entry. Last, the state of zita's [git hooks](#checks-at-commit-and-push) in this checkout (installed, missing, another tool's, a kept `.before-zita` left over, or a hooks folder outside the git folder), with the command that installs them when one is not zita's.

## Zones

The check IDs fall into zones by their prefix: `ARC` (architecture), `BLD` (build), `CTX` (context), `DAT` (data and state), `DES` (design), `FEA` (features), `PRD` (production), `SIM` (simplicity) and `TST` (tests). The list is fixed in zita (`src/zones.ts`); a repo cannot define a zone.

A zone only filters applied checks: a check runs when its status is `applied` and its zone is on. Turning a zone on never runs a `pending` or `not-applicable` check. Every kind of check follows the zones: rules, lint, the type check, reviewers, the turn-end checks, the code scans, the judged checks and the push gates. A reviewer runs while any of its IDs is in a zone that is on; its findings for an ID in a zone that is off are dropped.

**The repo default** is a `zones` section in `.zita/checks.json`:

```json
{
  "checks": { "...": {} },
  "zones": { "PRD": "off" }
}
```

A zone not listed, or listed `on`, is on. An unknown zone name, a value other than `on` or `off`, or a `zones` that is not an object is flagged and ignored, as for check entries; it never turns zita off.

**A session override.** The developer types these; the agent cannot run them:

- `/zita zones`: each zone, on or off, and why: `repo default` or `session override (this session, pi process <pid>)`.
- `/zita zone off <ZONE>` and `/zita zone on <ZONE>`: overrides one zone for this session, either way.
- `/zita zone reset`: back to the repo default.

The override lives in the session's memory: `/reload`, a new session or a resume starts from the repo default again. The per-edit checks follow the repo default as it was at session start, as they do the statuses; `/zita zones`, `/zita status`, the turn end and the hooks read `.zita/checks.json` as it is now. It takes effect at once. The next edit runs only the checks of zones that are on, and the turn end follows it too. A finding already open in a zone that is turned off stops holding the agent and is not shown to it; it is not deleted, and it comes back when the zone is turned on again.

**The hooks follow a live session, and only a live one.** While the override is set, the session keeps an override record in zita's folder for the checkout (`zone-overrides/<pid>.json`), naming its pi process and that process's start time. It removes the record on `/zita zone reset`, `/reload` and when the session ends. `zita check commit|push` honours a record only while that pi process runs and is the one that wrote it (same process ID and start time, read with `ps`); a record from a dead or reused process is ignored and removed. A record whose process runs but whose start time `ps` cannot give is ignored and kept. With several live sessions holding an override in one checkout, a zone runs if any of them has it on. When the start time of the pi process cannot be read, no record is written, and `/zita zone` says the hooks follow the repo default.

`/zita status` lists the zones that are off and why, and shows `off: zone <ZONE> off` for an applied ID in one. `zita check` prints the zones off at that commit or push and why (`repo default`, or `session override (pi process <pid>)`).

## Blocking checks: fix or dispute

Each check is blocking or non-blocking. The agent decides on each finding with `zita_decide(findingId, decision, reason)`, or on several in one call with `zita_decide(decisions: [{findingId, decision, reason}, ...])`, and the decisions it may take depend on that:

| Finding from | `accept` | `reject` | `dispute` |
|---|---|---|---|
| a blocking check | "I will fix it" | refused | taken |
| a non-blocking check | taken | taken, and it stands | refused |

A refused decision is not recorded: the tool says why, and the agent's next tool call stays held until it decides again. Every decision needs a reason.

A dispute is for a finding the agent believes is wrong. It is recorded with its reason and shown as the same card as the other decisions, marked `disputed`. It releases the hold, so the agent goes on, and the finding cannot be decided again; `/zita status` lists it with its reason. A dispute of a finding from a rule, lint, the type check or a turn-end check is **open** until a person settles it: **upheld** (the finding is right: fix it) or **waived** (the finding is wrong here). See [Disputes](#disputes) for what each state does at each gate, and how a person settles one.

**Nothing blocks unless `.zita/checks.json` says so.** With no setting, every finding, whatever produced it (a rule, lint, the type check, a reviewer, a turn-end check, a code scan, a judged check or a push gate), is accepted or rejected. A check ID blocks when the repo sets `"blocking": true` on it, for every finding of that ID whatever produced it:

```json
{
  "checks": {
    "DAT-6": { "status": "applied", "blocking": true }
  }
}
```

`"blocking": false` is the default written out. Two things block whatever the setting: a finding whose dispute was [upheld](#disputes), until it is fixed, and a finding that says its check did not run, so that a crash is never waved through.

A few checks report minor findings beside their real ones, and those never block, even on an ID marked blocking: a security rule below error level (`PRD-17`), an edit to a test runner's config (`TST-6`), and a file whose tests catch enough of the planted bugs (`TST-7`). `/zita status` names them on a blocking ID.

A rule names one ID. A reviewer lists several, and its finding names none of them, so it blocks when any applied ID it lists blocks. Blocking belongs to the manifest only: a rule, a reviewer or a check cannot make itself blocking or non-blocking. `/zita status` shows `no (default)`, `yes (override)` or `no (override)` per ID, tags each enforcer `(blocks)` or `(does not block)`, and counts the overrides.

## Thresholds

Every number a check judges by is a threshold: it has a name that says what it measures, and a default in zita (`src/thresholds.ts`). A repo overrides any of them in `.zita/thresholds.json`:

```json
{
  "thresholds": {
    "test-lines-max": 50,
    "planted-bugs-caught-share-min": 0.6
  }
}
```

A count is a whole number, at least the minimum below; a share is a number from 0 to 1; a time limit is a whole number of seconds. The overrides apply wherever the check runs: at turn end, commit and push. They do not reach the per-edit checks (reviewers, rules, lint, the type check), which hold no thresholds of zita's: a lint rule's options live in `.zita/lint.json`.

**Time limits.** The last three thresholds limit the repo's own commands, per kind of command, never per program: its test commands, its type commands and its linter. Each limits one run of a command, not a whole gate or baseline: a baseline that runs two projects' test suites gives each the full limit. They apply wherever those commands run: `zita baseline`, turn end, commit, push, and [the run on the base commit](#at-the-gates-old-new-and-drift); not per edit, where ruff runs with no limit. A command still running at its limit is stopped, with every process it started, and its checks did not run: at the gates that is a blocking finding, as for any check that could not run, and `zita baseline` lists them as not recorded. The reason names the command, its project (the file, for the linter), the limit and the threshold to raise: `the test command of api (.venv/bin/python -m pytest …) ran past its time limit of 30 min, and it and what it started were stopped. If it needs longer, raise test-command-seconds-max in .zita/thresholds.json`. A time limit says whether a command ran, not what a check finds, so it is no part of a check's [fingerprint](#the-baseline-zita-baseline): raising one does not make a recorded check stale. zita's own tools and the judge's model call have no time limit.

These are flagged, and none of them turns zita off:

- a name zita does not define: that override is ignored;
- a value of the wrong type or out of range: that override is ignored and zita's default holds.

The other overrides still apply. A file that is not valid JSON or has the wrong shape counts as no overrides, every threshold keeps its default, and the file is named. zita warns once at session start when anything is flagged.

`/zita status` lists the overrides only, each with the checks that read it, its value and zita's default beside it, then the flags. `.zita/onboarding.md` lists them too.

| Threshold | Read by | Default | Values | Measures |
|---|---|---|---|---|
| `state-combinations-max` | DAT-1 | 4 | whole, 1 or more | the most combinations of flags, options and modes a state type may allow |
| `state-type-depth-max` | DAT-1 | 4 | whole, 0 or more | how deep into nested types the combinations are counted |
| `forwarding-methods-share-min` | DES-3 | 0.5 | 0 to 1 | the share of a class's methods that only forward to a field, from which the class is reported |
| `pass-through-functions-min` | DES-4 | 3 | whole, 1 or more | the functions a value is handed on through, unused, before it is reported |
| `pass-through-chain-max` | DES-4 | 12 | whole, 1 or more | the most functions followed along one chain of hand-ons |
| `layer-shared-parameters-min` | DES-5 | 2 | whole, 1 or more | the fewest parameters a function shares with one it calls in another folder before it is judged |
| `layer-shared-parameters-share-min` | DES-5 | 0.8 | 0 to 1 | the share of a function's parameters that repeat those of the function it calls, from which it is reported |
| `common-case-callers-min` | DES-6 | 5 | whole, 1 or more | the fewest callers a function has before their arguments are compared |
| `common-case-literal-share-min` | DES-6 | 0.9 | 0 to 1 | the share of callers passing the same literal for a parameter, from which it should be the default |
| `repeated-guard-callers-min` | DES-7 | 3 | whole, 1 or more | the callers that write the same guard around a function before it is reported |
| `guarding-try-statements-max` | DES-7 | 2 | whole, 1 or more | the most statements in a try block that exists for the one call inside it |
| `format-literal-length-min` | DES-12 | 6 | whole, 1 or more | the shortest string that is read as a key, a path or a format |
| `interface-members-min` | DES-18 | 4 | whole, 1 or more | the fewest members a parameter's type has before it counts as large |
| `interface-read-share-max` | DES-18 | 0.34 | 0 to 1 | the share of a large parameter's members a function reads, up to which it is reported |
| `data-clump-parameters-min` | SIM-8 | 3 | whole, 2 or more | the fewest parameter names that travel together to make a clump |
| `data-clump-functions-min` | SIM-8 | 3 | whole, 2 or more | the functions whose signatures share the same names before they are a clump |
| `feature-envy-reads-min` | SIM-12 | 3 | whole, 1 or more | the reads of another object's members below which a method is just using it |
| `complex-function-complexity-min` | TST-11 | 5 | whole, 1 or more | the complexity from which a function decides a lot |
| `complex-function-imports-min` | TST-11 | 3 | whole, 1 or more | the imports a function calls on from which it coordinates a lot |
| `test-lines-max` | TST-13 | 30 | whole, 1 or more | the most lines a test may take |
| `test-setup-statements-max` | TST-13 | 8 | whole, 0 or more | the most statements a test may run before its first assertion |
| `copy-tokens-min` | SIM-5 | 60 | whole, 1 or more | the smallest copy that counts, in tokens |
| `planted-bugs-caught-share-min` | TST-7 | 0.8 | 0 to 1 | the share of bugs planted in the new lines that the tests must catch for the push to go on |
| `flaky-test-reruns` | TST-21 | 3 | whole, 2 or more | how many times the test files where a test failed are rerun to find one that passes and fails on the same code |
| `history-commits-max` | FEA-5, DES-15, DES-22, DES-23 | 500 | whole, 1 or more | the most commits of history the history gates read |
| `coupled-commits-min` | FEA-5 | 4 | whole, 1 or more | the commits two files share before their changing together is more than a coincidence |
| `coupled-commits-share-min` | FEA-5 | 0.7 | 0 to 1 | the share of a file's commits that also changed the other file, from which they usually change together |
| `commit-files-max` | FEA-5 | 30 | whole, 1 or more | the most files a commit may touch and still say which files change together; a wider one is a rename or a reformat |
| `hotspots-ranked` | DES-22 | 10 | whole, 1 or more | how many of the worst hotspots a change may not make longer |
| `hotspot-changes-min` | DES-22 | 5 | whole, 1 or more | the commits a file needs before it is hot, however complex it is |
| `young-code-days` | DES-23 | 14 | whole, 1 or more | the age in days under which shared code that is rewritten was not settled |
| `redone-lines-min` | DES-23 | 5 | whole, 1 or more | the young lines a change rewrites before it is a redo, not a fix |
| `judged-questions-max` | SIM-6, DES-13, FEA-11, DES-19 | 6 | whole, 0 or more | the most new questions one turn-end run puts to the model; the rest wait for the next run |
| `reuse-name-similarity-min` | SIM-6 | 0.33 | 0 to 1 | the share of meaningful words two function names must have in common before the model is asked whether the new one repeats the old |
| `layer-calling-functions-share-min` | DES-13 | 0.5 | 0 to 1 | the share of a new file's exported functions that call into an existing module before the model is asked whether it is a second path |
| `one-way-siblings-max` | FEA-11 | 2 | whole, 1 or more | the most files from other features shown to the model beside a changed feature file |
| `test-command-seconds-max` | BLD-2, TST-8, TST-19, TST-21 | 1800 (30 min) | seconds, 1 or more | the longest one run of a project's test command may take before it is stopped and its checks did not run |
| `type-command-seconds-max` | BLD-1 | 600 (10 min) | seconds, 1 or more | the longest one run of a project's type command may take before it is stopped and the type check did not run |
| `lint-command-seconds-max` | any ID a ruff rule maps to | 60 (1 min) | seconds, 1 or more | the longest one run of the repo's linter on a file may take before it is stopped and its lint rules did not run |

The defaults were chosen for pigen, several of them guesses. The numbers in the check tables below are these defaults.

A number a skill states as its rule is not a threshold, and no repo can move it: zita's target does not bend. These stay fixed in their check: an interface earns its place with a second implementation (SIM-2), code is extracted on its second caller (SIM-3), methods that fall into more than one group are more than one class (DES-14), a class needs two methods before its forwarding is judged (DES-3), two features may each keep a copy and the third shares it (SIM-5), and a shared file changed alongside three features has more than one reason to change (DES-15).

## Roles

zita's checks are written against a fixed list of roles, not folder names (`src/roles.ts`): `feature`, `registry`, `core` (code an app's features share, which speaks the product), `platform` (building blocks with no product knowledge), `action`, `adapter`, `domain`, `edge`, `wire-types`, `ui-kit` and `test`. A repo cannot add roles.

The repo maps its paths onto them in `.zita/roles.json`, one map per project:

```json
{
  "projects": [
    {
      "name": "server",
      "root": "apps/server/src",
      "roles": {
        "feature": { "include": ["features/<feature>/**"] },
        "registry": { "include": ["app/**"] },
        "core": { "include": ["**"], "exclude": ["features/**", "app/**", "common/**"] },
        "platform": { "include": ["common/**"] },
        "action": { "include": ["features/*/actions/**"] }
      }
    },
    { "name": "backend", "root": "backend", "roles": { "feature": { "include": ["<feature>/**"], "exclude": ["config/**"] } } }
  ]
}
```

- `root` is relative to the folder holding `.zita/` (`.` for that folder). Roots are unique; a file belongs to the project with the deepest root that holds it.
- Patterns are globs relative to the project's root; exclusions win. Unknown roles and keys are rejected.
- A file can play several roles, for example a feature's action. A file that plays none is skipped by every role-based check. Nothing is inferred: `core` is a pattern like any other.
- `<feature>` captures the feature's name. It may appear once per pattern, in a segment with no other wildcard (`features/<feature>/**`, `wire/<feature>.ts`).
- A check that needs only roles no project maps is off, with the reason "role not mapped".

`unread` (optional) lists the paths no check reads: generated files, built output and vendored code. One list per repo, globs relative to the folder holding `.zita/`:

```json
{
  "unread": ["**/*.gen.ts", "**/dist/**", "packages/ui/src/components/ui/**"],
  "projects": []
}
```

It is the one place that says which files are generated or built. zita knows none by its name: a `*.gen.*` file or a `dist/` folder that is not on the list is read like any other file.

A file on the list plays no role and sits in no project, so FEA-8 does not report it as a file with no role. No check reports on it, whatever kind: rules, lint, the type check, reviewers, the turn-end checks, the tool checks, the code scans and the push gates. A change to it alone is no change. One exception: the secrets scan (PRD-13) still reads it: a secret in it is still reported at turn end, and still stops the commit. A key committed in a vendored or generated folder leaks like any other: that is a production risk, not a judgement of code someone wrote. The tools still see it where the code needs it: a file that imports a generated one still types, and the push gates' copy of the tree holds it. `/zita status` and `zita roles` list the patterns and how many files they match.

With no `roles.json`, no role is mapped and zita stays on. An invalid one maps no role and gives one warning at session start.

### Previewing check statuses: `zita statuses`

`node <zita>/dist/cli.js statuses <file>`, run anywhere inside the repo, reads `<file>` as the repo's manifest, through the same schema as `.zita/checks.json`. `<file>` can be a proposal anywhere on the machine, or `.zita/checks.json` itself. It prints every check ID zita defines, grouped by the skill it belongs to: its name, what it protects, its status (`UNDECIDED` when it has none, `pending, not decided yet`) and reason, and the evidence: what would enforce it here (zita's turn-end, commit or push check, code scan or type check; the repo's reviewers, rules and lint rules) and whether each can run or why it is off (a role not mapped, a tool that cannot run here, a setting not written in `.zita/stack.json`, named by its key). A line marked `!` sets the status against the evidence: `applied` with nothing to enforce it, `applied` with every enforcer off, or `applied` with no reason. Then the undecided IDs, the IDs not decided yet, what `/zita status` would flag, and the counts. A missing file shows every ID undecided, with its evidence. It reads the role map, the stack, reviewers, rules and lint from `.zita/`, writes nothing, and works while `zita.json` is invalid. It exits 1 when there is no `.zita/` up to the git root, the file is missing or invalid, or `/zita status` would flag it; 0 otherwise. `/zita align-harness` gives the skill the command with full paths.

pigen's statuses, written by hand from its harness's checks list (`docs/harness/checks.md`) against what zita runs with pigen's role map, rules and lint, are in `test/fixtures/pigen-checks.json`: 98 applied, and 13 pending that pigen ran through reviewers or LLM judges zita does not carry for it yet.

### Previewing a skill's applied part: `zita applied`

`node <zita>/dist/cli.js applied <skill> [dir]`, run anywhere inside the repo, reads one skill's applied part from `dir`, a folder shaped like `.zita/` (a copy holding a proposal; the repo's `.zita/` when left out), and the role map from the repo's `.zita/`. It prints the paradigm's path; whether the applied text is missing, valid (its length and trigger words) or invalid and why; each of the skill's check IDs with its status, reason and evidence (read with the folder's reviewers, rules and lint), where the repo's code goes against it today, for an ID `applied` while its rules or lint rules flag the repo's code, a line that says how many places go into the [baseline](#the-baseline-zita-baseline) (for information: it is not a `!` and does not change the exit code; it counts what the ID's rules and lint rules flag, not what zita's own checks record under the same ID, and says `at least` when lint could not run), and a `!` line where the status and the evidence disagree (as `zita statuses` does); the reviewers on those IDs with their roles, model and note; each rule on those IDs with its fixtures run (`ok` or `FAIL`, with each example that does not behave) and the refused rules; each lint rule on those IDs; then, per rule and lint rule, how many places it flags in the repo's code today, in which files, with the first three. Rules and lint rules run on every file that plays their roles, whatever the ID's status, as they would once applied. It writes nothing. It exits 1 when the skill is unknown, there is no `.zita/` up to the git root, `dir` is not a folder, or something in it would be refused, fail or be flagged (an invalid applied text, `reviewers.json` or `lint.json`, a refused rule or lint rule, a rule that fails its fixtures, a missing role map, or a manifest `/zita status` would flag); 0 otherwise. `/zita align-harness` gives the skill the command with full paths, and the `zita test-rules` command.

### Previewing a role map: `zita roles`

`node <zita>/dist/cli.js roles <file>`, run anywhere inside the repo, reads `<file>` as the repo's role map, through the same schema as `.zita/roles.json`, and against the repo's files (`git ls-files`, untracked files included, `.zita/` left out). `<file>` can be a proposed map anywhere on the machine, or `.zita/roles.json` itself. It prints, per project, how many files it holds and how many play no role; per role, its patterns, how many files play it, the features its `<feature>` pattern found and up to three examples (one per feature when it captures features), or `matches no file`; the files of each project that play no role; the paths no check reads and the files they match; the files in no project, by folder; and the roles no project maps, with every check that is off while they stay unmapped (zita's turn-end checks and code scans, and the repo's reviewers, rules and lint rules). It writes nothing. It works while `zita.json` is invalid. It exits 1 when there is no `.zita/` up to the git root or the map is missing or invalid (and says why), 0 otherwise. `/zita align-harness` gives the skill the command with full paths.

## The stack

zita knows no stack. What it must know about a repo's projects, and would otherwise have to guess from the files it finds, is written in `.zita/stack.json` by the stack stage of `/zita align-harness`, keyed by the role map's project names:

```json
{
  "version": 1,
  "projects": {
    "web": {
      "language": "typescript",
      "typeConfig": ["tsconfig.json", "tsconfig.test.json"],
      "types": { "compiler": "node_modules/typescript" },
      "tests": { "command": ["node_modules/.bin/vitest", "run", "--reporter=junit", "--outputFile.junit={junit}"] },
      "manifests": [{ "path": "package.json", "format": "npm" }],
      "installed": ["node_modules"]
    },
    "api": {
      "language": "python",
      "types": { "checker": "mypy", "command": [".venv/bin/mypy", "-O", "json", "."] },
      "tests": { "command": [".venv/bin/python", "-m", "pytest", "--junitxml={junit}"] },
      "manifests": [{ "path": "pyproject.toml", "format": "pep621" }],
      "installed": [".venv"]
    }
  },
  "code": { "testCalls": ["test"] },
  "files": { "lockfiles": ["package-lock.json", "api/uv.lock"] }
}
```

- **`projects.<p>.language`** is `typescript` or `python`: the language the project's code is read in. A project with none is read by no check that parses code: the type check, the [code scans](#code-scans), the [judged checks](#judged-checks), the import graph and ruff's [lint rules](#lint) skip it. A project in a language zita does not read gets an empty entry, `"infra": {}`, which says a person has looked at it.
- **`projects.<p>.typeConfig`**, for a TypeScript project: the compiler config its files are read with (a `tsconfig.json`, wherever it sits and whatever its name), or a list of them, tried in the order written. A file is read with the first one that includes it, directly or through the projects that config references. A project whose tests have a config of their own names both. Without it, a TypeScript project is skipped by the type check and the code scans.
- **`projects.<p>.types.compiler`**, optional, for a TypeScript project: the folder of the compiler package the project installs (`node_modules/typescript`). The [type check](#type-errors-on-each-edit) and FEA-4 then use that TypeScript. Left out, or when the package does not load, they use zita's own.
- **`projects.<p>.types.checker`** and **`projects.<p>.types.command`**, for a Python project: the type checker `BLD-1` runs there, and the command that runs it. `checker` picks the reader of the command's output: `mypy`, the first besides TypeScript. `command` is the program and its arguments, run with no shell from the project's root, like a test command: a program with a `/` is a path from that root, any other is looked for on `PATH`. See [a project a command checks](#a-project-a-command-checks). A TypeScript project needs neither: it is checked in zita's process, and `"checker": "typescript"` there says the same and sets nothing.
- **`projects.<p>.tests`**: the project's [test commands](#the-repos-test-commands).
- **`projects.<p>.manifests`**, **`projects.<p>.installed`** and **`files.lockfiles`**: the files of the repo's package managers. See [Manifests, installed folders and lockfiles](#manifests-installed-folders-and-lockfiles).
- **`code`**: the names the repo's [Python test idioms](#python) use.

Every path under a project is written from that project's root, the role map's `root`, like its test commands; an absolute path is refused. For a project rooted at `apps/web/src`, the config in `apps/web/` is `"../tsconfig.json"`.

**Nothing is guessed.** zita never looks for a `tsconfig.json`, a `package.json` or an installed `typescript` to decide what a project is or which compiler checks it, nor for a Python type checker or a file that would configure one, and knows no manifest, lockfile or installed folder by its name. A repo with no `stack.json`, or a project with no `language`, has its TypeScript checks off (the type check, the code scans, the judged checks, the import graph and FEA-4), and `/zita status` names the setting to write: `not set in .zita/stack.json: projects.<p>.language (run the stack stage of /zita align-harness)`. A repo set up before `stack.json` held these settings keeps those checks off until the stack stage is run. A Python project with no `types` has `BLD-1` off there: `not set in .zita/stack.json: projects.<p>.types`.

**What is refused.** A project name the role map does not have, a key zita does not know, a value of the wrong kind, and a `typeConfig` or `types.compiler` set on a project whose language is not `typescript` are each flagged and ignored, and the rest of the file holds. So are a `types.checker` zita does not read or set on a project in another language (`mypy` goes with `python`), `mypy` with no `types.command`, a `types.command` with no checker that runs one, and a command that is not a list, whose program holds a placeholder, or where `{files}` is not a whole argument. An invalid file (not JSON, a `version` other than 1) sets nothing. zita warns once at session start, and `/zita status` lists each project's settings and the entries ignored.

pigen's stack, in `test/fixtures/pigen/.zita/stack.json`, names each project's `tsconfig.json` one folder above its root, the three packages' configs as a list, and the workspace's own TypeScript. It lists the workspace's six npm manifests, the `node_modules` folder beside each, and `bun.lock`; its role map puts `**/dist/**` on `unread`, which zita's import graph used to leave out by name.

### Manifests, installed folders and lockfiles

zita knows no file or folder of a package manager by its name. The repo lists them:

- **`projects.<p>.manifests`**: the project's dependency manifests, each with its `path` from the project's root and its `format`:

  | Format | Read as | Packages read |
  |---|---|---|
  | `npm` | JSON | `dependencies` and `devDependencies`; a workspace, file, link or portal version is not a new dependency |
  | `pep621` | TOML | `[project]` dependencies and optional dependencies, and `[dependency-groups]`; local paths and the project itself left out |
  | `poetry` | TOML | the same, and Poetry's dependency tables (`python` and `path` entries left out) |
  | `requirements` | lines | one requirement per line; options, paths and URLs left out |

  The format says how the file is read, whatever its name: a `deps/prod.in` can be `requirements`. A manifest two projects list (a workspace's, at the top) is read once. Python names compare as pip does, so `Foo_Bar` is `foo-bar`.
- **`projects.<p>.installed`**: the folders the project's packages and tools are installed in, from its root: a `node_modules`, a virtual environment such as `.venv`. git usually ignores them, so no copy of the tree has them unless they are listed.
- **`files.lockfiles`**: the files a package manager writes to pin versions, as globs from the folder holding `.zita/` (`package-lock.json`, `**/uv.lock`).

An empty list is an answer: `"manifests": []` says the project has no manifest, `"installed": []` that it installs nothing, `"lockfiles": []` that the repo has no lockfile. A setting left out is not: the checks that read it are off, and `/zita status`, `zita stack` and the gates name it, `not set in .zita/stack.json: files.lockfiles (run the stack stage of /zita align-harness)`. A repo set up before `stack.json` held these settings keeps those checks off until the stack stage is run again.

`manifests` and `installed` are asked of the projects the stack reads: those it gives a `language` or `tests`. Each one that leaves the list out is named, `projects.<p>.installed`. A project with neither, such as one in a language zita does not read, is not asked. While no project is read, the checks are off until some project sets the list.

| Setting | Read by | Left out |
|---|---|---|
| `manifests` | PRD-18: a package added to a listed manifest is a new dependency. SIM-1: knip runs from the folder of each listed `npm` manifest. BLD-1 at the gates: a package another listed `npm` manifest depends on is shared | PRD-18 is off while a project the stack reads does not list its manifests, `projects.<p>.manifests`: a package added there would go unseen. SIM-1 runs as soon as one `npm` manifest is listed; with none it is off, with the same setting named, or with `no npm manifest listed` when every project lists its manifests. No package is shared |
| `installed` | The [push gates](#push-gates)' copy of the tree and the [run on the base commit](#at-the-gates-old-new-and-drift) link these folders. The import graph and the [code scans](#code-scans) follow no import into them | FEA-4, TST-1, TST-7, DES-1 and TST-21 are off while a project the stack reads does not list its folders, and FEA-1, FEA-6, FEA-7 and ARC-1 while a TypeScript project they read does not: `projects.<p>.installed`. The copy of the base commit links only what is listed. While no project lists its folders, the code scans cannot tell a package of the repo linked into such a folder from an outside one, and follow no import the compiler finds through a package folder: a type that comes from another package of the repo is not known to them |
| `files.lockfiles` | CTX-1 leaves them out of the size of a change. BLD-1 at the gates reads every project when a change touches one | CTX-1 is off: `files.lockfiles`. BLD-1 still runs, and no file is a lockfile to it |

**How an installed folder is linked.** A copy holds a listed folder without copying a file, by what the folder holds, not by its name. A link is copied as written, so a link to a package of the repo (a workspace) lands on the copy of that package, which a gate may have changed. A folder that holds links is made again entry by entry, the same way. Anything else is linked to the original. At the top of the folder, an entry whose name starts with a dot is left out, because tools keep their caches there, unless it holds links or programs, or a link of any listed folder points into it (a store the packages are linked from). A listed folder that is itself a link is copied as the link, and the import graph follows no import into where it points; one that is not on the machine, or leaves the repo, is skipped. A known limit: a Python package installed in editable mode points at the working tree by its path, so a test in a copy imports that package from the working tree.

### Previewing a stack: `zita stack`

`node <zita>/dist/cli.js stack <file>`, run anywhere inside the repo, reads `<file>` as the repo's stack, through the same schema as `.zita/stack.json`, and against the projects of `.zita/roles.json`. `<file>` can be a proposal anywhere on the machine, or `.zita/stack.json` itself. It prints, per project of the role map: its language; for a TypeScript project, each compiler config with the number of files it includes, the TypeScript files that play a role and that no config includes (the type check and the code scans skip them), and the compiler that checks it; for a Python project, its type checker and command with where the program is, or that the program is not found or `types` is not set (the command is not run); each test command, with where its program is or that it is not found; each manifest with its format; each installed folder, with whether it is on the machine. Then the Python idiom names, each lockfile glob with the number of files it matches, the entries zita would ignore, and every setting left out, with what that turns off. A line marked `!` must be fixed: an entry zita would ignore, a config it cannot read, a compiler package that does not load, or a listed manifest that is not a file of the repo. It writes nothing. It exits 1 when there is no `.zita/` up to the git root, the file is missing or invalid, or a line is marked `!`; 0 otherwise, also when settings are left out. `/zita align-harness` gives the skill the command with full paths.

## Reviewers

When zita is active, LLM reviewers run in the background after each successful `write` or `edit`. Their findings are injected into the agent's context, and the agent's next tool call is refused until it decides on each finding with `zita_decide(findingId, decision, reason)`: accept or reject, or, for a finding from a blocking check, accept or dispute (see [Blocking checks](#blocking-checks-fix-or-dispute)). Once the agent has been given the findings, a tool that only reads or searches (`read`, `grep`, `find`, `ls`, `ffgrep`, `fffind`, the `lsp_*` tools) still runs, so it can look at the code before it decides; every other tool waits, a shell command included. The first refusal gives each finding in full, the next ones only which findings wait. Every finding shows in the transcript as a card from the moment it reaches the agent: its mark, its title, the file and line and the reviewer (or rule, lint rule, `type check`), and where it stands. It starts **open**, `waiting for the agent` (`blocking · waiting for the agent` for a finding from a blocking check), and the same card changes to the decision once the agent takes it: `accepted`, `rejected` or `disputed`. A card opens on a click or with ctrl+o to show the evidence (the flagged code and the explanation) and, once decided, the agent's reason. A finding sent to the agent again keeps its one card; one removed by `/zita clear` before it was decided reads `cleared`. The full findings and the instructions on `zita_decide` are for the agent only: a tool call refused while findings wait shows the developer one line, `zita is waiting for 2 findings to be decided.`, and the whole text the agent got when expanded. The decision is also a message in the session; it is not shown again, since the finding's card shows it, and it is kept out of the agent's context, which already holds the call that made it. A findings message is given to the agent as it was when first sent, and never rewritten after: a finding already given by an earlier message is left out of a later one. A card reads where its finding stands from what the session stores, so after a reload or a resume it shows the decision, never `waiting` by mistake. A turn-end finding has no card of its own: its decision shows as a card, as do the judge's verdicts and the decisions in sessions from before. The feed lists them too. On OMP, which has no entry or tool renderers, a decision shows as its own card and a refusal shows whole, its first line the short one.

zita ships its reviewers (`src/reviewer-cores.ts`). A repo cannot add one. Each reviewer has:

- **a core**, owned by zita: the check IDs it covers and what it judges, with no language, library or repo in it;
- **a default model** (Sonnet for most, Opus for `module-design`, `built-for-today`, `state-ownership` and `code-entropy`) and **default roles**.

| Reviewer | Check IDs |
|---|---|
| `ui-text-in-core` | ARC-17 |
| `state-home` | DAT-7, DAT-10, DAT-13 |
| `server-owns-rules` | DAT-8 |
| `animation-data` | DAT-14 |
| `module-design` | DES-8, DES-9, DES-10, SIM-11 |
| `type-switch` | DES-16 |
| `names` | DES-20 |
| `comments` | DES-21 |
| `built-for-today` | SIM-2 |
| `test-intent` | TST-15, TST-18 |
| `retry-recover` | PRD-2 |
| `log-level` | PRD-15 |
| `cardinality` | DAT-1 |
| `illegal-states` | DAT-2, ARC-9 |
| `state-ownership` | DAT-9, DAT-10, DAT-15 |
| `state-entropy` | DAT-11 |
| `code-entropy` | FEA-11, SIM-4 |
| `declarative` | SIM-15 |

A reviewer runs when one of its IDs is `applied` in `checks.json` and one of its roles is mapped. It reads the files that play one of its roles and none of its `exceptRoles`; a reviewer none of whose roles is mapped is off, "role not mapped", and `/zita status` says so.

The repo tailors a reviewer in `.zita/reviewers.json`, keyed by the reviewer's name. The file is optional, and so is every key in it:

```json
{
  "reviewers": {
    "state-home": {
      "note": "Shared state is a Jotai atom; the address is the router's search params.",
      "model": "current",
      "roles": ["feature", "core"],
      "exceptRoles": ["test", "domain"]
    }
  }
}
```

- `note` is the applied part: how the reviewer's principle shows up in this codebase (its libraries, constructs and examples), and what it should leave to rules of other IDs.
- `model` is `current` (the session's model) or a `provider/model` id, in place of zita's default.
- `roles` and `exceptRoles` replace zita's, each on its own. Only roles, never paths.

A name zita does not ship, or any other key, makes the file invalid. A `pair-programmer.reviewers.json` at the repo root is ignored.

The prompt the reviewer's model receives is, in this order:

1. the core, which ends by asking each finding to start its title with its check ID and end its evidence with `→ <ID> · <skill> › <section>`, the skill section that teaches the fix;
2. `## In this codebase` and the repo's note, when there is one; if the two disagree, the core wins;
3. `## Already reported`: generated at session start from the repo's rules whose ID is applied and its mapped lint rules, those that name one of the reviewer's IDs, with each rule's message. The reviewer is told not to flag what they report. Nothing in it is written by hand.

An invalid `reviewers.json` gives one warning at session start naming the file and the problem; zita stays on with no reviewers.

pigen's notes are in `test/fixtures/pigen/.zita/reviewers.json`, until pigen carries its own `.zita/`. They hold what the split took out of pigen's eighteen prompts (`test/fixtures/pigen-reviewers.before.json`): library names and constructs, pigen's folders and product terms, and the exclusions that point at rules of other IDs. pigen narrows two reviewers with roles: `state-home` skips actions, adapters, domain code, edges and wire types, and `animation-data` skips server-side roles. Where roles cannot say pigen's old folder scope, the reviewer now reads more: `ui-text-in-core` reads every project's domain code, actions, adapters, edges and wire types (pigen read the whole server, the web app's domain code and the protocol package); `server-owns-rules` and `log-level` read every app's code (pigen read the web app and the catalog, and the server, each), and their core says to return nothing outside their side.

Findings the change did not cause are filtered by an outside model service (TypeSafe's Jev). Set `TYPESAFE_API_KEY` before starting pi. Without it, reviews still run, but only exact duplicate findings are filtered.

## Rules

A rule is a code pattern that enforces one check ID in this repo. zita brings the engine ([ast-grep](https://ast-grep.github.io/)): the repo writes its rules as YAML files under `.zita/rules/` (any depth, `.yml` or `.yaml`, several rules per file separated by `---`). One reader loads them, for the per-edit run and for `zita test-rules`.

```yaml
id: no-blind-casts
check: DAT-6
roles: [domain, feature]
exceptRoles: [test]
language: TypeScript
message: A cast tells the compiler to stop checking. Parse or narrow the value instead.
rule:
  kind: as_expression
  not:
    pattern: $VALUE as const
fixtures:
  invalid:
    - const user = input as User;
  valid:
    - const sizes = [1, 2] as const;
```

- `id` (required) names the rule: lowercase words joined by hyphens, unique in the repo.
- `check` (required) is the zita check ID the rule enforces. A repo can write as many rules for one ID as its stack needs, but no rule without one.
- `roles` (required, at least one) and `exceptRoles` (optional) scope the rule like a reviewer: it reads the files that play one of its roles and none of its `exceptRoles`.
- `exceptPaths` (optional) lists paths the rule skips although its roles include them, as globs relative to the folder holding `.zita/` (`apps/server/**`). It narrows the roles for this repo and never widens them: a path the roles leave out stays out.
- `language` is `TypeScript`, `Tsx`, `JavaScript`, `Html`, `Css` or `Python`. A `TypeScript` rule also reads `.tsx` files, with the TSX grammar. A `Python` rule reads `.py` and `.pyi` files, with ast-grep's Python grammar (`@ast-grep/lang-python`, which zita brings), per edit, at the gates and in `zita test-rules`. On a machine the grammar ships no parser for, a `Python` rule is refused with that reason; the other rules still load.
- `rule`, and the optional `constraints` and `utils`, are ast-grep's own rule syntax.
- `fixtures` (required) holds examples of code the rule must flag (`invalid`) and code it must accept (`valid`), at least one of each.

Unknown keys are refused. A rule that names no check ID, an ID zita does not define, a role zita does not define, or a pattern the engine cannot compile is refused, and so is a second rule with a name already taken. The other rules still load. zita warns once at session start, naming each refused rule and why, and `/zita status` lists them.

After each successful `write` or `edit`, the rules whose ID is `applied` and whose roles the file plays run on it. Each match is a finding that goes through the same mechanism as a reviewer's: dropped when the change did not cause it, injected, held until `zita_decide`, and shown as the same card, with the rule's `id` where a reviewer's name goes. A rule's or a lint rule's finding on a line the task did not change is dropped without asking anything: the code was there when the task started. Only one on a changed line is put to the outside service. What the task started from is kept for the session, so a session resumed after pi restarts or reloads still knows it. A finding's title is its check ID and name; its text is the rule's message and the skill that teaches the fix. At most ten findings per rule and file revision are kept, matches on changed lines first. A rule whose ID is not `applied`, or none of whose roles is mapped, does not run.

### pigen's rules

pigen's sixty-seven ast-grep rules are copied, in zita's form, into `test/fixtures/pigen/.zita/rules/`, until pigen carries its own `.zita/`. pigen keeps its own copy until it switches. Each rule keeps its id and its message, and its id starts with the zita check ID it names. Its `files` and `ignores` became roles, and pigen's rule tests became its `fixtures`.

Where roles alone cannot say a folder scope (no role is one app, one package or one file), the rule lists the paths it skips in `exceptPaths`: the web-only rules skip `apps/server/**`, the rule that keeps the agent SDKs in adapters skips only the server's adapters, and so on for twenty-one rules. The generated route tree and the vendored UI folder, which pigen's harness skips for every rule, are on the role map's `unread` list. `test/pigen-rules.test.ts` holds every rule to pigen's own scope expectations (`test/fixtures/pigen-rule-scopes.json`). With `PIGEN_DIR` set to a pigen checkout with its dependencies installed, it also runs pigen's harness and zita on pigen's tree, and fails on any difference but one: zita is silent in a file that plays no role (pigen's `scripts/`, the apps' config files), which pigen's folder scopes read. It also fails on any finding in a generated or vendored file.

### `zita test-rules`

`zita test-rules`, run anywhere inside the repo, runs every rule on its own fixtures, whatever its ID's status. It prints `ok` or `FAIL` per rule, with each example that no longer behaves, and `REFUSED` for each refused rule. It exits 1 when any rule fails or is refused, and 0 otherwise (also when zita is off there, after saying why). The command is the package's `bin`: `dist/cli.js` in zita's folder; `pi install` puts nothing on the shell's path, so call it by its full path (`node <zita>/dist/cli.js test-rules`).

## Type errors on each edit

`BLD-1` (No type errors) is the type check. While it is `applied`, each successful `write` or `edit` of a TypeScript file (`.ts`, `.tsx`, `.mts`, `.cts`; not `.d.ts`) under the folder holding `.zita/` is type-checked, whatever role the file plays, unless the role map says no check reads it. Its type errors are findings that go through the same mechanism as a rule's: filtered by the same outside service when the change did not cause them, injected, held until `zita_decide`, and shown as the same card, labelled `type check`. Like any finding, they block only when `.zita/checks.json` marks `BLD-1` blocking (see [Blocking checks](#blocking-checks-fix-or-dispute)). In the middle of the agent's turn a type error waits: a change made over several edits does not type-check between two of them, and the next edit of the file checks it again. It is put to the agent when it stops with the error still there. A finding's title is `BLD-1 No type errors`; its text is the compiler's code and message, the TypeScript version and project, and `quality-check › Fixing, not passing`. At most ten per file revision, those on changed lines first.

- **The project** is one of the compiler configs [the stack](#the-stack) names for the file's role-map project (`projects.<p>.typeConfig`): the first that includes the file, directly or through its project references. A file in no role-map project, such as a config file beside a project's root, is read with the first config of any project that includes it. zita does not look for a `tsconfig.json`: a file no named config includes is skipped, and with no project the stack says is TypeScript the type check is off, `(off: not set in .zita/stack.json: projects.<p>.language)` in `/zita status`.
- **Its own settings and compiler.** The project is checked with its own compiler options, and with the compiler package the stack names for it (`projects.<p>.types.compiler`), so zita agrees with the build. zita's own TypeScript is used when the stack names none, or when the package named does not load. `/zita status` says which, and why; before any edit, it lists a named compiler that does not load and a named config that is not there, and flags them.
- **Loaded once.** A project's typed program is loaded on the first edit in it and kept for the session; each later check rereads only the files that changed. A new file the config includes joins it. The programs are released when the session ends.
- **Only the edited file.** Errors an edit causes in other files are not reported here; the gates catch them (see [Rules, lint and types at the gates](#rules-lint-and-types-at-the-gates)).

The check runs in pi's process. Measured on pigen (TypeScript 6.0.3, its own): the web app (38 files, 1,360 with libraries) loads in 1.5 to 1.8 s, the first check takes 0.3 to 0.4 s and each later edit 0.2 to 0.4 s; the server (52 files) loads in 3.3 s, then 0.8 s for the first check and 0.35 to 0.55 s per edit. Measure a large repo before applying `BLD-1` there: `npm run build && node scripts/time-type-check.mjs <repo> <typeConfig> <file>` times the load, the first check and a few in-memory edits, and writes nothing.

**Python is not type-checked on each edit.** A Python project's checker is the repo's own program (see [a project a command checks](#a-project-a-command-checks)): it runs at the gates only. Each run starts mypy again, and the start is most of the time. Measured on Belidor's backend (mypy 2.3.1 with its Django plugin, 5,118 Python files, on a laptop): with mypy's cache warm, 4.0 s to check one file and 4.4 s to check the whole project; 25 to 30 s when the cache is stale, as after a change of branch. Four seconds after every edit is too slow for a check that holds the agent, so `BLD-1` waits for the turn end there. `npm run build && node scripts/time-type-command.mjs <project root> <file> -- <program> [args...]` times a type command on a repo, as zita runs it, and writes nothing itself.

## Lint

Two linters read the code: [Biome](https://biomejs.dev/) on TypeScript, which zita brings (its WebAssembly build, pinned to one version), and [ruff](https://docs.astral.sh/ruff/) on Python, which is the repo's own. The repo says which lint rules enforce which check ID in `.zita/lint.json`:

```json
{
  "rules": {
    "noConsole": { "check": "PRD-14" },
    "noMagicNumbers": { "check": "ARC-10", "exceptRoles": ["test"] },
    "noExcessiveCognitiveComplexity": { "check": "DES-11", "options": { "maxAllowedComplexity": 12 } },
    "noExcessiveLinesPerFunction": { "check": "ARC-6", "roles": ["registry"], "options": { "maxLines": 30 } },
    "S113": { "linter": "ruff", "check": "PRD-1" },
    "C901": { "linter": "ruff", "check": "DES-11", "options": { "mccabe": { "max-complexity": 12 } } }
  },
  "ruff": { "command": ".venv/bin/ruff" }
}
```

- Each key is the rule's own name: a Biome lint rule's name, without its group, or one ruff rule's code (`S113`, not a prefix such as `S`).
- `linter` (optional) is `biome` (the default) or `ruff`.
- `ruff.command` (top level, needed for ruff rules) is where the repo's ruff is: a path from the folder holding `.zita/` (`.venv/bin/ruff`), an absolute path, or a program's name looked up on `PATH` (`ruff`). `/zita align-harness` writes it.
- `check` (required) is the zita check ID the rule enforces. Several lint rules can enforce one ID. Lint has no check ID of its own: a lint rule that maps to no ID does not run.
- `roles` (optional, at least one when given) and `exceptRoles` (optional) scope the rule like a zita rule. With no `roles`, it reads every file that plays a role. A file that plays no role is not linted.
- `options` (optional) are the rule's own Biome options. For a ruff rule, they are ruff's own `[lint]` settings, written as in its TOML, sections as objects: `{ "mccabe": { "max-complexity": 12 } }` is `lint.mccabe.max-complexity = 12`. ruff takes its settings per section, not per rule, and all the ruff rules run in one ruff, so two ruff rules may not give one setting different values. Settings that pick rules or files (`select`, `ignore`, `per-file-ignores`, `preview`, `exclude` and the like) are not taken: zita picks the rules.

zita runs Biome with exactly the mapped rules whose ID is `applied`, each at `error`, and nothing else. It reads nothing from the repo's own lint setup: Biome reads files only from a copy in memory that zita fills with the repo's source files (`.ts`, `.tsx`, `.js` and the like, `package.json` and `tsconfig*.json`), so a `biome.json`, an ESLint config or an ignore file in the repo changes nothing, and zita's run touches nothing in the repo. Formatting is not a zita check: the formatter and the assists (such as import sorting) never run, so no finding is about formatting. A `// biome-ignore` comment in the code is still honoured; the turn-end SIM-4 check reports suppressions added.

zita runs ruff with exactly the mapped ruff rules whose ID is `applied`, and their settings: `ruff check --isolated --select <codes> --config <setting> ... --output-format sarif`, the file passed on stdin, and reads its SARIF report. `--isolated` means the repo's own ruff configuration (`ruff.toml`, `pyproject.toml`) changes nothing, as for Biome. A `# noqa` comment is still honoured; SIM-4 reports it when added. Formatting is not a zita check here either: `ruff format` never runs. At turn end, commit, push and in `zita baseline`, one run of ruff may take a minute (the `lint-command-seconds-max` [threshold](#thresholds)); one still running then is stopped, and the ruff rules did not run. Only stable ruff rules are mapped: a preview rule needs ruff's preview mode, which zita does not turn on.

ruff reads `.py` files in the projects whose `language` is `python` in `.zita/stack.json` (`{ "version": 1, "projects": { "api": { "language": "python" } } }`, keyed by the role map's project names). A project name the role map does not have, or a language zita does not read, is flagged and ignored. Nothing is guessed: without `stack.json`, or with one that names no Python project, the ruff rules are off, "not set in .zita/stack.json: projects.<p>.language (run the stack stage of /zita align-harness)", in `/zita status`, at the start of a session and at the gates; with an invalid one, they are off and say why.

zita does not bring ruff, and does not guess where it is: it runs the command `ruff.command` names, only when a mapping names ruff, and checks that it says it is ruff (`ruff --version`). When `ruff.command` is not set, ruff's rules still load but are off, "not set in .zita/: ruff.command in lint.json"; when it is set but invalid, or names nothing that runs as ruff (`ruff not found at .venv/bin/ruff`), they are off with that reason. zita warns once at session start with the reason and which rules are off, `/zita status` shows it on each (`lint S113 (off: not set in .zita/: ruff.command in lint.json)`), and Biome's rules still run. At turn end, commit and push, a change that touches a file such a rule would read says it did not run (`zita: 1 check did not run at this commit: - PRD-1: lint S113: ruff not found at .venv/bin/ruff`) and goes on; it is never a silent pass. Their codes and options cannot be checked without ruff, so a bad one is refused once ruff is found.

After each successful `write` or `edit` of a TypeScript file (`.ts`, `.tsx`, `.mts`, `.cts`), the mapped Biome rules that apply to it run on it; after one of a Python file (`.py`), the mapped ruff rules. Each diagnostic is a finding that goes through the same mechanism as a rule's and the type check's: filtered when the change did not cause it, injected, held until `zita_decide`, and shown as the same card, with the lint rule's name (or ruff code) where a reviewer's name goes. A finding's title is its check ID and name; its text is the linter's message and the skill that teaches the fix. At most ten findings per lint rule and file revision are kept, those on changed lines first.

Rules that follow imports and types (`noImportCycles`, `noFloatingPromises`, ...) see the whole repo: Biome runs in a worker thread, which reads the repo's source files at the first edit of a session and, before each lint, takes in the files changed on disk since. At a gate, where the change does not move while lint runs, and in `zita applied`, the worker reads the repo's files once for the whole run.

A mapping that is not a Biome lint rule name, names no check ID or one zita does not define, names a role zita does not define, has an unknown key or linter, or gives options Biome does not take is refused; the others still load. A ruff mapping is refused the same way when its code is not one rule of the ruff found (`ruff 0.17.6 has no rule ZZZ999`, a prefix, a preview or removed rule), when ruff does not take its options (with ruff's own reason), or when it gives a setting another ruff rule already gives a different value. zita warns once at session start, naming each refused lint rule and why, and `/zita status` lists them. An invalid `lint.json` runs no lint and gives one warning. Without `lint.json`, no lint runs.

Only TypeScript (Biome) and Python (ruff) are linted. Lint runs again at turn end, commit and push: see [Rules, lint and types at the gates](#rules-lint-and-types-at-the-gates).

pigen's mapping, the one its lint scan uses today, is in `test/fixtures/pigen/.zita/lint.json`, with its Biome options. Two folder scopes become roles: `noMagicNumbers` skips tests (`exceptRoles: ["test"]`; pigen also skipped `*.config.ts`, which play no role), and `noExcessiveLinesPerFunction`, which pigen ran on the web app's routes only, reads every registry file. pigen also ran Biome on files that play no role (its `scripts/`); zita does not lint them.

## Checks when a turn ends

When the agent stops, before pi settles the run, zita checks the change itself. No hook file and no other extension is needed.

The change is the working tree (committed, staged, unstaged and untracked files) against the base commit: where the branch left its parent branch. The parent is the nearest local branch the branch was made from: of every other local branch and the default branch, the one whose merge base with `HEAD` is closest to `HEAD` (fewest commits between them), on a tie the default branch, then the first name. A branch at `HEAD` or ahead of it is never the parent. So on a stack `main → A → B`, B is checked on its own commits, and breakage B causes in A's tests is left to CI; a stray local branch can be taken as the parent. With no such branch, when `HEAD` is detached, or when `HEAD` is already on the default branch, the base is where `HEAD` left the default branch. The default branch is the one a remote's `HEAD` names (`origin` first), else `init.defaultBranch` when that branch exists; with neither and no parent, the change is the working tree against `HEAD`. Everything that reads the base commit uses this one: the history gates, the run on the base commit, and the findings log's `base`. Only files under the folder holding `.zita/` count, `.zita/` itself and the [paths no check reads](#roles) left out. A turn with no change runs nothing.

### The run queue

One check run can take 6 to 10 GB of memory, so the machine runs only a few at once, whichever repo, worktree or session starts them: by default 2. Every check run zita starts takes a run slot first: the turn-end run, the [run on the base commit](#at-the-gates-old-new-and-drift) and [`zita baseline`](#the-baseline-zita-baseline). The commit and push checks take none for themselves; a run on the base commit they start takes one.

- **When every slot is held,** the run waits its turn, first come first served. It waits before it loads any code or starts any tool. Only reading `.zita/` and the change (with git) comes first, to know whether there is anything to run: a turn end with no change, or the same change as the last run, does not wait. A turn end whose session ends while it waits leaves the queue and runs nothing.
- **Time limits** (`test-command-seconds-max`, `type-command-seconds-max`, `lint-command-seconds-max`) start when each command starts, so the wait never counts.
- **What the developer sees.** A turn end that waits says so on pi's status line, with its place in the queue: `zita: turn-end checks waiting for a free run slot on this machine, position 1 in the queue`. The run on the base commit says it the same way on its own line, with the time it has waited: `zita: base run of base abc1234 waiting for a free run slot on this machine, position 1 in the queue · 12 s`. `zita baseline` says it as a step on stderr, one per place in the queue: `started waiting for a free run slot on this machine, position 1 in the queue`, then `finished … in 12 s` when it moves up or gets its slot.
- **The turn end and the base run.** A turn end gives its slot back once its own checks are done, before it asks the base commit. The run on the base commit then takes a slot of its own before its process starts, at the back of the queue. So one slot is enough: nothing waits for a slot while it holds one. A run on the base commit holds that commit's lock while it waits for its slot, so another session that needs the same run says it waits for that run.
- **How many slots.** `runSlots` in `<zitaHome>/host.json`, such as `{ "runSlots": 1 }`, set per machine. With no file, or no `runSlots` in it, or a value that is not a whole number above 0, it is 2. It is read each time a run looks at the queue, so a change applies to the next look.
- **Where it lives.** `<zitaHome>/slots/`: a slot is `slot.<n>`, and each waiting run holds a ticket, `ticket.<number>`, numbered by the clock and after every ticket there, so the lowest goes first. Each file names its process and that process's start time, as the base run's lock does. A slot or a ticket whose process is gone, or is another process with the same ID, is removed by the next run that looks, so a killed run never holds the queue.

These checks need only git and the role map. Each runs only when its ID is `applied`, and is off when it needs a role no project maps (`/zita status` shows `turn-end check (off: role not mapped)`):

| ID | What it reports | Needs |
|---|---|---|
| CTX-1 | lines and files changed, the lockfiles `.zita/stack.json` lists left out (`files.lockfiles`); off while it is not set | |
| DES-20 | a file that plays a role and is named `utils`, `helpers`, `misc`, `shared`, `stuff` or `common` | |
| FEA-10 | how much a touched feature grew, tests left out | feature |
| FEA-2 | the share of changed lines inside each touched feature (its `<feature>` wire types count, registries do not) | feature |
| FEA-3 | core and platform lines changed along with a feature | feature |
| FEA-8 | a file inside a project's root that plays no role | |
| FEA-9 | files a new feature changed outside itself and the registries | feature |
| PRD-18 | a dependency added to a manifest `.zita/stack.json` lists (`projects.<p>.manifests`), read in the [format](#manifests-installed-folders-and-lockfiles) it gives: `npm`, `pep621`, `poetry` or `requirements`. A manifest it does not list is not read, whatever its name, and lockfiles are not read. Off while a project the stack gives a language or tests does not list its manifests | |
| SIM-4 | a suppression comment added to a file that plays a role | |
| TST-10 | a feature, per project, with no test outside its domain, actions and adapters | feature, test |
| TST-6 | a test deleted while its code stays (the file beside it, or one folder up from a tests folder such as `__tests__/`), assertions removed while the code the test covers lost no line, a test switched off or focused; an edit to a test runner's config (minor) | test |
| TST-9 | an exported domain function no test in its folder names; in Python, a top-level `def` or `async def` whose name does not start with `_` | domain, test |

### The checks that run a tool

These run a tool on the code. Each runs only when its ID is `applied`, and is off, with the reason, when its tool is missing or cannot run here: `/zita status` shows `(off: tool missing)` and lists each one with the reason and how to install it, the findings log records it, and `zita check` prints it. `/zita align-harness`'s tool check lists every tool, present or missing.

| ID | What it reports | Tool | Stages |
|---|---|---|---|
| BLD-2 | a test the run reaches that fails, or a test file that does not load | the repo's [test commands](#the-repos-test-commands) | turn end (projects with `related`), push |
| TST-8 | new lines no test runs, or a changed file no test loads | the same, with an LCOV report | as BLD-2 |
| TST-19 | how many tests ran, how long, and the slowest | the same | as BLD-2 |
| SIM-1 | files, exports and dependencies nothing uses | knip, with the repo's knip config, from the folder of each `npm` manifest the stack lists | all |
| FEA-1 | a feature that imports another feature; a file other than a registry that imports a feature | dependency-cruiser | all |
| FEA-6 | platform code that imports code playing another role | dependency-cruiser | all |
| ARC-1 | an import of a registry from below it; domain code reaching an action, adapter, entry point or registry, an adapter reaching an action, entry point or registry, an action reaching an entry point or registry, directly or through other modules | dependency-cruiser | all |
| FEA-7 | a platform module only one feature uses | dependency-cruiser | all |
| SIM-5 | copied code (60 tokens or more) among the JavaScript, TypeScript and Python files that play a role, tests, type declarations and stubs left out; two features may each keep a copy, a third is flagged | jscpd | all |
| PRD-13 | a secret in the changed files as they are now, staged or not (turn end), or in the staged changes (commit). At turn end it reads each changed file whole, so a secret already in a file the change touched is reported too; a deleted file, a link or a folder is not read. Both stages read the repo's `.gitleaks.toml` and `.gitleaksignore` at the git root | gitleaks, on the machine | turn end, commit |
| PRD-17 | what the security rules match in each project's root; a rule below error level is minor | opengrep and a rule pack, on the machine | all |

- **Tests.** The tests run with each project's [test commands](#the-repos-test-commands), from its root: the related tests at turn end and push, or the full suite at push only. One run serves BLD-2, TST-8 and TST-19. It is shuffled when TST-20 is applied, with the project's shuffle arguments. The results are read from JUnit XML and the coverage from LCOV, whatever runs the tests. The commit runs no tests.
- **Coverage.** Which files must be covered comes from roles, under the root of a project whose tests wrote LCOV: code that plays a role, except tests, registries, adapters (the seam tests replace with a fake) and files with only types. No config file is known by its name: one that plays no role is not asked, and one that plays a role is asked like any code. A file the LCOV report measures counts as code, whatever its language. Lines that cannot run by design are not asked: an `assertNever` function and each statement that only calls it.
- **The import graph.** dependency-cruiser only reads the graph; the walls come from the role map, not from a config in the repo. It reads the projects [the stack](#the-stack) says are TypeScript, each on its own, with the first compiler config the stack names for it (`typeConfig`), so its import aliases resolve. A project the stack does not say is TypeScript is not read, and with none FEA-1, FEA-6, FEA-7 and ARC-1 are off, tagged with the setting to write. It follows no import into the folders the stack lists as installed (`projects.<p>.installed`), and the four checks are off while a TypeScript project they read lists none. No file is left out by its name: the files on the role map's `unread` list are taken out of the graph. Type-only imports count.
- **The analysers** (knip, dependency-cruiser, jscpd) come with zita. knip runs once from the folder of each `npm` manifest the stack lists, and reads the repo's own knip config there. A listed manifest that sits under another's folder belongs to that one's run, as a workspace of it: a workspace with a manifest at the top and one per package gets one run, from the top, which can be above the folder holding `.zita/`. Each file is reported from the folder holding `.zita/`. With no `npm` manifest listed, SIM-1 is off.
- **Security.** zita ships neither opengrep nor a rule pack: the registry pack is under the Semgrep Rules License, which does not allow zita to hand it on. zita looks for `opengrep` on `PATH` only, and for the pack in `$ZITA_OPENGREP_RULES`, else in `rules/opengrep.yaml` in zita's folder. A file `ZITA_OPENGREP_RULES` names that is not there turns the check off; zita does not fall back to its folder. See [Install](#install) for how to get both.
- **Scope.** Dead code, the import graph, copy-paste and security report over the whole tree, not only on the files the change touched: a change can break a wall, or leave code unused, in a file it did not touch. Coverage asks only the lines the change adds. Which one applies to the scans is set in one place (`SCAN_SCOPE` in `src/turn-end/toolbox.ts`). The scope says what a check reads, not what blocks: with a [baseline](#at-the-gates-old-new-and-drift), what it finds in old code stays quiet.
- Each tool's report is read through a schema. A report that is missing, is not JSON or has another shape is a blocking finding that says the check did not run.
- Tool reports are written in a temporary folder in zita's folder for the checkout, removed after the run; nothing is written in the repo. The checks of one run go side by side, and a tool run that several checks read runs once.

A check that crashes is a blocking finding that says it did not run.

### A finding's identity

Every single-run finding names its **subject**, which never names its line. A finding's identity is its check ID, its file and a hash of its subject. Disputes match by it, and so does [`.zita/baseline.json`](#the-baseline-zita-baseline). Its short hash is the finding's **ID**: `zita check` and the turn end show it in brackets after each finding (`→ skill › Section [1a2b3c4d]`); a dispute of the finding has the same ID, and `zita baseline --add` takes it. Lines inserted above a finding keep its identity; a change to what it is about gives it a new one. A subject is one of three kinds:

- **Flagged code**: the whole line the finding is reported on, with its whitespace stripped, so a reindent keeps it. Rules, lint and the type check (their match's first line), the code scans that flag a class, function or parameter (`DES-3` to `DES-7`, `DES-12`, `DES-14`, `DES-18`, `SIM-2`, `SIM-3`, `SIM-8`, `SIM-12`), `SIM-4` (the added suppression) and `TST-6`'s switched-off test. The line, not the whole node: an edit inside a flagged class or function keeps the finding, and the same parameter in two functions is two findings.
- **A measure**: a named thing and its value. `DES-2` and `TST-14` (the file: interface cost, assertions on calls), `DES-1` (the file: depth), `FEA-10` (the feature: its lines), `DAT-1` (the type, or the function a state call sits in: its combinations), `TST-11` (the function: complexity), `TST-13` (the test's title: its lines). Also `CTX-1` (lines changed), `FEA-2` (lines inside the feature), `FEA-3` (core and platform lines changed), `TST-8` (new statements no test runs), `TST-7`, `DES-15`, `DES-22` and `TST-6`'s removed assertions, each on its file. A different value is a different finding.
- **Named**: what a tool or check names. knip (kind and name), dependency-cruiser (from and to; `FEA-7` the module and its one feature), jscpd (both files and the copied code, its whitespace stripped and hashed), opengrep (rule and matched code; the matched line read from the file when the report leaves the code out), gitleaks (rule and redacted match, or the rule alone when it gives no match), `DES-20` and `FEA-8` (the file's name), `TST-9` (the function's name), `TST-10` (project and feature), `BLD-2`, `TST-1` and `TST-21` (the test's name; a test file that failed to load, by that), `PRD-18` (the dependency), `FEA-4` and `FEA-9` (the feature), `FEA-5` (the file and its partner), `DES-23` (the file alone: how many of its lines count as young changes as days pass), `TST-8`'s file no test runs, `TST-19` (one timings line), `TST-6`'s deleted test file and changed test configuration, and the judged checks (`SIM-6` the two functions, `DES-13` the module it calls into, `DES-19` the feature, `FEA-11` the part the file plays). A finding that says its check did not run is named by that alone.

The rules, lint and type check run here too, on the same change: see [Rules, lint and types at the gates](#rules-lint-and-types-at-the-gates).

With a [baseline](#at-the-gates-old-new-and-drift), only the findings the change made are flagged. An old finding is never put to the agent and needs no `zita_decide`. Drift and the findings of a stale or unrecorded check are shown to the developer at turn end, never to the agent, and never send it back.

A turn that changed no file since the last run runs no check again: the findings of that run are taken over, and only the disputes made since are read. When a run has a blocking finding, or a non-blocking finding the agent has not decided yet in this session, the agent is sent back once with every finding of the run it has not decided yet, blocking or not. A non-blocking finding counts as decided when the agent accepted, rejected or disputed the same problem (same source, check, file and flagged code) per edit or at an earlier turn end in this session, a reload or a resume included: it is recorded, and not put to the agent again. A new session, or `/zita clear`, asks once more. The change's size (`CTX-1`) never sends the agent back on its own: it is found on every change, so it is only put to the agent beside a finding that does. They go through the reviewers' decision step: the agent's other tool calls are refused until it decides each one with `zita_decide`, and each decision shows as the same card, labelled `turn-end check`. A blocking finding is fixed (accept) or disputed, a non-blocking one accepted or rejected (see [Blocking checks](#blocking-checks-fix-or-dispute)). A finding blocks when the repo marks its ID blocking; one that says its check did not run always blocks.

Before that, [the judge](#the-judge) settles each open dispute it may. A finding whose [dispute](#disputes) is open or waived is not put to the agent again: it neither sends it back nor joins the findings it is sent back with. The developer is shown each one at turn end with its dispute: an open one as waiting for a person, a waived one as a note. A finding whose dispute was upheld blocks and sends the agent back once more, with the reason it was upheld, even when nothing changed since it disputed it; `dispute` is refused on it.

When the agent stops again having changed nothing, and nothing that sends it back is new, the turn ends and zita shows the developer what is left standing. An edit makes it a new change: it is checked again and can be sent back again, but only with what it has not decided yet. A run whose findings were all decided sends nothing back and is only recorded; a [judged check](#judged-checks)'s verdict is put to the agent once, by its own rule. Each decision goes to the findings log as a `decision` line, as a per-edit one does, so `zita report` counts it. With the reviews toggled off (`/zita toggle`), the agent is not sent back and the developer is shown the findings that would have sent it back.

### The repo's test commands

zita names no test runner. Each project of the role map gives its test commands in `.zita/stack.json`, and the stack stage of `/zita align-harness` writes them. pigen's, in `test/fixtures/pigen/.zita/stack.json`, run vitest; a Python project with pytest and coverage.py gives:

```json
{
  "version": 1,
  "projects": {
    "api": {
      "language": "python",
      "tests": {
        "command": [".venv/bin/python", "-m", "pytest", "--junitxml={junit}", "--cov=app", "--cov-report=lcov:{lcov}"],
        "shuffle": ["-p", "randomly"]
      }
    }
  }
}
```

- Each command is the program and its arguments, run with no shell from the project's root. A program with a `/` is a path from that root; any other is looked for on `PATH`.
- `{junit}` is where it writes JUnit XML results (each command needs it, or `{reports}`). `{lcov}` is where it writes LCOV coverage. `{reports}` is the fresh folder both live in, for a runner that takes a folder: it writes `junit.xml` and `lcov.info` there. A command that names `{lcov}` must write it; one that names only `{reports}` may. With no project whose command can write LCOV, TST-8 is off.
- `command` is the full suite. `related` (optional) takes `{changed}`, a whole argument: the changed files under the project's root that play a role, relative to it, one argument each. Or it takes `{changedAbsolute}` (not both), the same files as absolute paths, for a command that moves the runner's root away from the project's root (a `--root` or `--config` that points elsewhere): the runner resolves them wherever it is rooted. With `related`, the project's tests run at turn end and push (`related` both times); a project whose changed files are none of its own runs nothing. Without it (pytest cannot pick the tests a change affects), the project runs no tests at turn end, and its full suite at push. When no project gives `related`, `/zita status` shows BLD-2, TST-8 and TST-19 as `push check (...; the full suite, at push only: no project in .zita/stack.json names its related tests)`.
- TST-21 reruns only `related`, never `command`, so a push runs a project's full suite at most once. It gives `related` the test files where a test failed in the push's run, in place of the changed files: a test file is related to itself. A project without `related` is not covered by TST-21; with none, TST-21 is off, `not set in .zita/stack.json: projects.<project>.tests.related`.
- `shuffle` (optional): the arguments that run the tests in a random order, added when TST-20 is applied and on each of TST-21's reruns. Without them the reruns keep the runner's order, and still catch a test that depends on time.
- **A time limit.** One run of a test command may take 30 minutes (the `test-command-seconds-max` [threshold](#thresholds)); one still running then is stopped, with every process it started, and BLD-2, TST-8 and TST-19 did not run.
- **No command.** With no project's tests set, BLD-2, TST-8, TST-19 and TST-21 are off, tagged `not set in .zita/stack.json: projects.<project>.tests` in `/zita status` (not `tool missing`). A command whose program is not found is `tool missing`.
- An entry that is not valid is flagged and ignored, as for the rest of `stack.json`; the other projects still run. `/zita status` lists each project's commands and the flags.
- A test is placed in its file from the report: its `file` attribute, its class name as a path, or as a dotted module name (`tests.test_clock` is `tests/test_clock.py`). A whole file that fails to load (a collection error) is one finding: "this test file failed to run".

## Rules, lint and types at the gates

The per-edit checks only see pi's `write` and `edit`. A formatter, a script, a file move or a commit by hand never goes through them. So at each gate (turn end, commit, push) the rules, lint and type check run again on the change, through the same engine as the turn-end checks, after the code scans, and their findings join the run's:

- **Rules and lint** run on the files the change touched (added or modified), with the same rule reader and lint mapping as per edit: the same `applied` IDs, roles and `exceptRoles`. At most ten findings per rule and file, those on lines the change added first. With a [baseline](#at-the-gates-old-new-and-drift) every finding is read, and the limit applies to what the baseline leaves, so old findings never hide a new one; the same goes for the type check's limit.
- **The type check** (`BLD-1`) reads the whole project of each changed file, not only the file: the config that includes it among those [the stack](#the-stack) names, as per edit (for a deleted file, every config named for its role-map project). It reads every project (each config the stack names and the projects they reference) when the change touches a lockfile the stack lists (`files.lockfiles`), a compiler config (one the stack names or one of those references, whatever its name, or a `tsconfig*.json` or `jsconfig.json`), a file in a shared package (the folder of an `npm` manifest the stack lists, whose name another listed `npm` manifest depends on), or a file of a project another project references. Every type error in a project it reads is a finding, at most ten per file. At turn end it reuses the programs the session already loaded. With no project the stack says is TypeScript, it does not run: a gate whose change touches a TypeScript file says so (`BLD-1: type check: not set in .zita/stack.json: projects.<p>.language`) and goes on. A config the stack names that cannot be read is not skipped: `BLD-1` is a blocking finding that says it did not run and names the config. At turn end the session's programs are reused only while the stack and the role map are the ones the session started with; after an edit to either, the gate reads them fresh.
- **Reviewers never run at a gate.** Their findings are per edit only.

They block as per edit: only on an ID the repo marks blocking. Each one reads `<ID> · <name>: <message> (<rule, lint rule, TypeScript and project, or checker and project>) (<file>:<line>) → <skill>`. A rule, lint or type check that crashes is a blocking finding that says it did not run. They run at all three stages.

### A project a command checks

zita reads TypeScript in its own process. Any other type checker is the repo's own program, and `BLD-1` runs it at the gates through the command [the stack](#the-stack) names for the project, then reads its output with that checker's reader. mypy is the first:

```json
"api": { "language": "python", "types": { "checker": "mypy", "command": [".venv/bin/mypy", "-O", "json", "."] } }
```

- **Nothing is guessed.** zita does not look for mypy on `PATH`, in a virtual environment or in a manifest, and does not read a config file to decide that a project uses it. Which projects are Python is `projects.<p>.language`; which checker checks one, and how it is run, is `projects.<p>.types`. A Python project with no `types` has `BLD-1` off there: `/zita status` shows `off in api: not set in .zita/stack.json: projects.api.types`, and a gate whose change touches a Python file of the project (`.py`, or a `.pyi` stub) says the type check did not run there, and goes on.
- **The command** runs with no shell, from the project's root, with the repo's own settings: zita adds no option. For mypy it must pass `-O json`, and whatever the repo's own run passes (its config file, when mypy does not find it from the project's root).
- **What it checks.** Written without `{files}`, the command runs as it is, on what it names (the whole project, for `.`), whenever the change touches a file under the project's root, a deleted file included. That also finds an error the change causes in a file that imports the changed one, as the TypeScript check does. With `{files}`, a whole argument, the command gets the changed files of the project its checker reads (for Python, `.py` and `.pyi`) that still exist, as paths from its root, and a change with none runs nothing; `zita baseline` passes every such file of the project.
- **Each error is a finding**, in any file under the folder holding `.zita/`, with the same card as a TypeScript error: `BLD-1 · No type errors: <message> [<the checker's code>] (mypy, <project>) (<file>:<line>) → quality-check › Fixing, not passing`. At most ten per file, those on lines the change added first; with a [baseline](#at-the-gates-old-new-and-drift), every one is read first. A note mypy prints under an error is not a finding. A finding's subject is the flagged line with its whitespace stripped, as for TypeScript, so the baseline and the disputes follow it when it moves. An error about a whole file has no line: its finding names the file alone, and its subject is its message.
- **The lines say what the errors are, not the exit status.** With `-O json`, mypy exits 1 when it found errors and also when it printed only notes, and 2 on an error that stops it: a syntax error, which it reports like any other, or a wrong option, which it does not. So a run that exits 0 is read as it is; one that exits 1 must have printed a line of mypy's report; any other failure must have reported an error. A command that cannot start, that was killed, or that fails otherwise (an unknown option, a crash, errors printed as text because `-O json` is missing) did not run: `BLD-1` is a blocking finding that says so, with what the command printed.
- **A time limit.** One run of a type command may take 10 minutes (the `type-command-seconds-max` [threshold](#thresholds)); one still running then is stopped, with every process it started, and `BLD-1` did not run there.
- **A program that is not on this machine** (no virtual environment yet) turns `BLD-1` off in that project, as for a test command: a gate whose change would have run the command says so and goes on, `/zita status` lists it and flags it, `/zita align-harness`'s tool check lists it as missing, and `zita baseline` does not record `BLD-1` rather than record it clean.
- **The run on the base commit** runs the command on the copy of that commit, which links the folders the project lists in [`installed`](#manifests-installed-folders-and-lockfiles). So list the folder that holds the program, a virtual environment such as `.venv`: the program is then found in the copy, `BLD-1` runs there, and a teammate's error is told from a new one. A program on `PATH` needs no folder. When the program sits in a folder git ignores and `installed` does not list it, the copy does not hold it: the gate says `1 check could not run on the base commit`, with the program it did not find, and a `BLD-1` finding the baseline does not hold counts as new. That holds for the whole check: in a repo that also has a TypeScript project, a TypeScript error that is drift counts as new too.
- **`/zita status`** shows each such project with its checker and the version its command says, `api: mypy 2.3.1; types.command .venv/bin/mypy -O json . (program at …)`. For that it runs the command once with `--version` in place of `{files}`, or after the command's own arguments when it takes none, and stops it after ten seconds. A command that does not print its version is listed without one. `zita stack` does not run the command: it previews a proposal the developer has not agreed to yet.

### Disputes at the gates

When the agent disputes a finding from a rule, lint, the type check or a turn-end check, zita also writes it to `disputes.jsonl` in its folder for the checkout, so a gate outside pi can read it. At each gate, a finding with the same [identity](#a-findings-identity) (check ID, file and subject; not the line, which moves) shows its dispute under it, with the dispute's ID, the agent's reason and its state. A dispute whose check ran at a gate and found nothing like it is dropped from the file; one whose check did not run (its zone off, or not applied) stays, whatever its state, and is not shown. A finding in a zone that is off is not raised, so it shows no dispute; it comes back with its dispute when the zone is on again.

## Disputes

A dispute is in one of three states. The rules are the same in every session, watched or not:

| State | After an edit | Turn end | Commit | Push |
|---|---|---|---|---|
| open | put to the agent as before; disputing it again replaces the reason | put to [the judge](#the-judge) when it may settle it; otherwise not put to the agent again, and shown to the developer | a note | blocks (when the finding blocks) |
| upheld | put to the agent; `dispute` and `reject` are refused: it is fixed | sends the agent back; `dispute` is refused | blocks | blocks |
| waived | not put to the agent | not put to the agent; shown to the developer as a note | a note | a note |

Each problem has one dispute; its ID is a short hash of the finding's identity (check ID, file and subject), the same in every run. A rule and a lint rule that flag the same code under the same check ID are one problem. A line of `disputes.jsonl` holds the subject's hash (`subjectHash`) and, for a person, the flagged code or the finding's message (`text`). A line written before disputes had a state reads as open; one written before findings had a subject is read with its `text` as the flagged code, so a dispute of a rule, lint or the type check still matches, and an older dispute of a turn-end check matches nothing and is dropped when its check runs. A settled line adds `state`, `settledBy` (`person` or `judge`), `settledAt` and `settledReason`.

**A person settles a dispute** with `zita disputes`, in a terminal or as `/zita disputes` in pi:

```bash
node <zita>/dist/cli.js disputes [--json]                 # the disputes standing in this checkout
node <zita>/dist/cli.js disputes waive <id> <reason>      # the finding is wrong here: a note everywhere
node <zita>/dist/cli.js disputes uphold <id> <reason>     # the finding is right: it blocks everywhere until fixed
```

- The list shows each dispute's ID, state, check, file, the finding, the agent's reason, and who settled it, when and why. Open ones come first. `--json` gives the same as a list of objects (`id`, `state`, `check`, `source`, `title`, `file`, `text`, `disputedAt`, `reason`, `settledBy`, `settledAt`, `settledReason`), for an orchestrator to show with the work.
- Settling needs a reason. Any dispute can be settled again, so a person can reverse a judge's verdict, or their own.
- Only a person settles: in a shell pi started (the agent's included, where `PI_CODING_AGENT` is set) `zita disputes waive|uphold` is refused, and says to use `/zita disputes` in pi or a terminal outside pi. Listing works anywhere.
- Each settlement adds a `settlement` line to the findings log, and the [summary](#the-findings-summary) counts waived and upheld per check.
- It works whether or not zita is on, anywhere inside a git repo. It exits 1 when the folder is in no git repo, the ID is unknown, or a settlement is refused; 2 when the arguments are not the command's (a settlement with no reason, for one); 0 otherwise.

### The judge

At turn end, before anything is put to the agent, each open dispute the judge may settle is put to it: a model that is not the agent, called through pi's CLI as the reviewers are, with no tools, no session, no extensions, skills or context files. It runs in every session, watched or not.

- **What it never settles.** A type error (`BLD-1`), a failing test (`BLD-2`), a secret (`PRD-13`), and a finding that says its check did not run. Those wait for a person. The list is zita's; a repo cannot change it.
- **What it reads.** The check's ID, name and what it protects; the finding as the gate shows it, and the rule, lint rule or check that raised it; the flagged code, numbered, 15 lines on each side of the flagged line (the first 60 lines of a file flagged as a whole; nothing for a finding on the whole change); the section of zita's paradigm the finding's fix names (the whole paradigm when it names only the skill); and the agent's reason. The code and the reason are given as untrusted data.
- **What it is asked.** One yes-or-no question: is the finding wrong for this code? It answers yes only when the code shown proves it. In doubt, the finding is right: the check blocks.
- **Its verdict** settles the dispute as `zita disputes` would, with `settledBy: judge` and the judge's reason, and adds a `settlement` line to the findings log. **Waived**: it blocks nowhere, and the developer is shown it as a note. **Upheld**: the agent is sent back once more, with the judge's reason; it blocks everywhere until it is fixed. Each verdict shows in the transcript as a card, `waived by the judge` or `upheld by the judge`, with the finding, the agent's reason and the judge's. A person can reverse it with `zita disputes`.
- **Asked once.** A verdict is kept with the judged checks' verdicts (`judgements.json` in zita's folder), by question and model: the same dispute on the same code is not asked again, in any session or checkout of the machine. Another model, or a new version of the judge's instructions, asks again.
- **A person wins.** The judge settles a dispute only if it is still open as it read it. If a person settles it, or the agent disputes it again, while the model answers, the verdict is dropped and the developer is told.
- **A judge that cannot answer** (no model, an error, an answer that is not a verdict), or a verdict that cannot be written, leaves the dispute open: the developer is told at turn end which disputes stay open and why, and the next turn end asks again.
- **Its model** is zita's strong default (Opus). A repo overrides it in `.zita/zita.json`, with the same values as a [reviewer's](#reviewers) `model`: `current` (the session's model) or a `provider/model` id.

```json
{ "version": 1, "judge": { "model": "current" } }
```

## The baseline: `zita baseline`

A repo far from the target records what is already wrong in `.zita/baseline.json` (ADR decision 19). A person writes it, and commits it; nothing writes it during normal work. From then on turn end, commit and push block only what a change makes worse: see [At the gates: old, new and drift](#at-the-gates-old-new-and-drift).

```bash
node <zita>/dist/cli.js baseline                           # records every applied check
node <zita>/dist/cli.js baseline --check <ID>              # records one check again, such as a stale one
node <zita>/dist/cli.js baseline --shrink                  # removes the entries that no longer hold; never adds
node <zita>/dist/cli.js baseline --add <id> --reason <text>   # adds one finding, by its ID, with a reason
node <zita>/dist/cli.js baseline --quiet                   # any of the above, saying nothing while it runs
```

- **Only a person writes it.** In a shell pi started (the agent's included, where `PI_CODING_AGENT` is set) the command is refused for every form, and says to use `/zita baseline` in pi or a terminal outside pi. `/zita baseline` takes the same arguments; it is a slash command, so only the developer can type it. The agent cannot reach `.zita/` with its tools either (see [`.zita/` is closed to the agent](#zita-is-closed-to-the-agent)).
- **What it says while it runs.** A baseline on a large repo can take many minutes, so each form says what it is doing on stderr, one line when a step starts and one when it ends, with the time it took and, for a check, how many findings: `zita baseline: started BLD-2 Tests pass`, `zita baseline: finished BLD-2 Tests pass in 4 min 12 s: 3 findings`. A step is a unit the run already has: each check, each of the repo's commands (`the test command of api`, `the type command of api`), the code scans, the rules, lint, and the type check of each compiler config. A step that fails says so, with why: `zita baseline: the test command of api did not run, after 30 min: …`. Once a minute, the latest step still running is said again: `zita baseline: still running the test command of api, 5 min`. The summary on stdout is the same with or without these lines, so a script that reads it is not affected; `--quiet` (before `--reason`, whose text is the rest) prints none of them. `/zita baseline` shows the developer the same lines as notices, and the one a minute in the status line, cleared when the step ends; the agent is given none of them. Steps that run side by side (the checks that run a tool) can start before others end. A step that runs in zita's own process without waiting on a program (the code scans, the rules, the TypeScript type check) holds the clock: it gets no line a minute, only its start and its end.
- **What it runs.** Every check whose ID is `applied`, whatever the [zones](#zones), over the whole repo as if every file were new: the working tree against the empty tree, the [paths no check reads](#roles) left out. Every finding is kept, with no cap per file. It prints, per check, how many findings in how many files and the three worst files, and the applied checks it did not record, and why.
- **What it leaves out:** the reviewers and the [judged checks](#judged-checks) (they judge only what a change touched), the [push gates](#push-gates) (they test the change), the checks that only look at the change itself (`CTX-1`, `FEA-2`, `FEA-3`, `FEA-9`, `FEA-10`, `PRD-18`, `TST-6`, `TST-19`) and the secrets scan (`PRD-13`, which reads only the change: the changed files, or what is staged). It leaves out zita's check, not the ID: a rule or lint rule mapped to one of those IDs reads whole files, so its findings are recorded under that ID.
- **Committed code only.** A check is recorded at a commit, so `zita baseline` and `--check` refuse while any file outside `.zita/` differs from the last commit (untracked files included), and say to commit or stash first. `--shrink` and `--add` work on an uncommitted tree: `--shrink` never adds, and must run in the middle of a merge, and `--add` takes a finding the gate just showed, usually on uncommitted work.
- **A check that cannot be recorded** (its tool is missing, a role it needs is not mapped, no project the stack gives a language a code scan or the type check reads, or it fails) is listed with the reason, and its earlier entries are kept as they were. `--check <ID>` on such a check changes nothing and exits 1.
- **`--shrink`** runs the recorded checks again and keeps each entry at most at the count found today: a fixed finding leaves, a count goes down, and nothing is added or raised. A check that cannot run, is no longer applied, or is stale is kept as it was, and listed with the reason: a stale check's findings come from another definition, so they cannot say which entries still hold.
- **`--add <id> --reason <text>`** takes one finding's ID, as `zita check` and the turn end show it, adds that finding to its check's entries with the reason, and refuses a check ID (it says to use `--check`), an ID no finding has today, a finding already held, a check with no baseline yet (record it with `--check`), and an `--add` with no reason. `/zita status` shows each added entry with its reason. Recording a check again keeps the reason of an entry still there.

The file is strict JSON, sorted (checks by prefix then number, entries by file then hash, by code point so every machine writes the same order), grouped by check, one entry per line:

```json
{
  "version": 1,
  "checks": {
    "DAT-6": {
      "commit": "8c6537c…",
      "fingerprint": "3f1a9c0d2b7e4f65",
      "entries": [
        {"file":"src/orders.ts","subjectHash":"777e01206cfd701d","count":2,"text":"input as Order"},
        {"file":"src/vendor.ts","subjectHash":"52a64e2190b1c3d4","count":1,"reason":"the vendor types it as any","text":"fresh as New"}
      ]
    }
  }
}
```

- An **entry** is a finding's [identity](#a-findings-identity) (check, file and subject hash) with how many findings share it; never a line number. `text` is the flagged code or the finding's message, cut to 160 characters, for a person reading the file; it is not matched on. `reason` is there only on an entry a person added.
- Each check records the **commit** it was recorded at (HEAD) and a **fingerprint** of its definition: zita's version of the check, the repo's rules and lint rules on its ID with their options, the version of Biome, the linter zita brings, when Biome rules are among them, the [thresholds](#thresholds) it reads (not the time limits, which say whether a command ran, not what it finds), the role map, and the library names in `zita.json` that the [code scans](#code-scans) read. A check whose fingerprint changed is **stale**: its findings never block until it is recorded again (`zita baseline`, or `--check <ID>` for one). So that a stale baseline is not missed, zita says how many applied checks are stale at session start, in a warning and on pi's status line (``zita: 3 checks are stale in the baseline: run `zita baseline` ``), which follows the session's repo and clears once `/zita baseline` records them (after `zita baseline` in a terminal, at the next session start); `/zita status` lists them. With none stale, nothing is shown.
- **Invalid** (not JSON, another `version`, an unknown key or check ID, a line number, a count under 1, an empty reason, two entries for one finding): it counts as no baseline, zita stays on, and it gives one warning at session start, like the other `.zita/` files. `zita baseline` writes it again; `--shrink` and `--add` refuse it.
- **A merge conflict.** A file with git's conflict markers, each side a valid baseline, also counts as no baseline and warns at session start. `zita baseline --shrink` settles it without asking: it keeps the entries both sides have, each at the lower count, with the reason either side gave, then shrinks as usual. A check one side recorded and the other did not is dropped; record it again with `--check`.

It exits 1 when it is refused in the agent's shell, zita is off there, the tree has uncommitted changes for a recording, `--check` cannot record its check, or `--shrink` or `--add` has nothing to work on or refuses; 2 when the arguments are not the command's; 0 otherwise.

### At the gates: old, new and drift

At turn end, commit and push, zita sorts each finding with the baseline, after the checks ran and the repo's `blocking` overrides applied, and before [disputes](#disputes). Only what the change made can block.

- **Old**: the finding matches an entry (same check, file and subject) that still holds at the base commit, the commit where the branch left its [parent branch](#checks-when-a-turn-ends) (the default branch unless the branch is stacked on another). It stays quiet: counted in the [findings log](#the-findings-log), never listed, never put to the agent, and it needs no `zita_decide`. An entry covers as many findings as its count.
- **New**: the change made it. It is flagged as before, and blocks when its check blocks.
- **Drift**: in neither. It reached the default branch after the baseline was recorded, such as code a teammate merged without zita, or, on a stacked branch, the parent branch brought it. It is shown to the developer at turn end and printed by `zita check`. It never blocks and is never put to the agent. `zita baseline --add <id> --reason <text>` records one; recording its check again takes them all.

Matching is exact. Flagged code that moved to another file, or was rewritten, is new: whoever refactors brings it up to the checks. A reindent, lines inserted above it, or a move inside its file keep it old.

**Whether an entry holds at the base commit** is read from the base files first:

- **Flagged code**: the code is still in that file there, whitespace aside. A finding on a line the change added is new, unless the change also removed a line with that code from the file (a move).
- **A whole-repo finding**: its file, and each file or folder it names, still exist there, and each name the file's text holds now is in its text there too.
- **A measure**: its value there is still as bad, and every measure a baseline records is worse when higher. Worse than at the base commit, or not flagged there: new. Not worse: never new. It is then old when an entry holds the value it has now or the value it has at the base commit, and drift otherwise. So a file the default branch made worse than the baseline is drift, and it still may not get worse than the base commit.
- **An entry a person added**, with its reason, holds whatever the base commit has: `--add` takes a finding on work that is not on the default branch yet.

So flagged code fixed on the default branch and brought back is new, though the baseline lists it until `--shrink` runs. The base files say less of a whole-repo finding and of a type error: one fixed on the default branch and brought back in a file that still has the same names, or the same line, stays old until `--shrink` removes its entry.

**The run on the base commit.** What the base files cannot tell is asked of the check itself, run on the base commit: whether a finding the baseline does not hold was already there (drift) or not (new), and a measure's value there. zita makes a copy of the base commit in its folder for the checkout, a git repo of its own that reads the checkout's objects, so the working tree and its git folder are not touched. It puts the working tree's `.zita/` in the copy (today's definitions on the code of then), links the folders that `.zita/stack.json` lists as installed (`projects.<p>.installed`), a `node_modules` or a virtual environment alike, as the [push gates](#push-gates)' copy does, copies the working tree's files that a tool made and no commit holds (those git ignores among the files `unread` names in `.zita/roles.json`, generated types for one), so that a type which comes from one resolves there as it does here, runs the checks concerned as `zita baseline` would, and removes the copy. Each check runs there once per base commit and definition, whichever checkout of the repo asks: what it found is kept in `base-run.<commit>.json`, by the check's fingerprint, in `base-runs/<repo>/` in `zitaHome`, a folder every worktree of the repo shares (one per `.zita/` of the repo). A new worktree, or a rebase onto a base commit another checkout already ran on, reads it there, when that checkout's `.zita/stack.json` and the lockfiles it lists read the same: the copy links the asking checkout's installed folders, which those say what they hold. The ten most recently used base commits are kept. The checks run in a process of their own, not in pi's: pi keeps redrawing and taking input while they run. A run that stops or crashes before it answers counts as not run on the base commit, as any check that could not run there. One gate at a time runs on a repo's base commit: it holds a lock, `base-run.<commit>.lock` in that shared folder, naming its process and that process's start time. Another gate that needs the same run, in another pi session or a git hook, waits for it to end, then reads what it kept and runs only what is still missing. A lock whose process is gone, or is another process with the same ID, is taken over. A lock whose process still runs is waited for as long as it runs: a run that hangs holds the next gate until it is stopped. A copy a killed gate left behind is removed by the next run on the base commit, once it is a day old. Most changes need no such run: code that is not in the file at the base commit cannot be drift. At turn end and commit it starts only when the sort asks it, after the checks. At push it starts with the checks, beside them, on every check the baseline holds as defined today, before the sort knows what it will ask: the sort then reads its answers, and the push waits for it to end even when the sort asked nothing. What it found is kept, so the next push on the same base commit answers from the file. The checks that read the tests (BLD-2, TST-8, TST-19) are left out of that early run: on the base commit they run only the tests of the files the sort asks about, a failed test's file or a changed file, by each project's `related` command, once the change's own run of the tests has said which. A project without `related` runs its full suite there, as does every project when one such finding is on no file. Their answer is kept for those files only: a push that asks about other files runs them again. `zita baseline` still runs every test.

While it runs, the developer is told. In pi, the status line says which base commit zita checks, why (no run is kept for that commit, or the checks' definitions changed since), that it may take minutes, the step it is on out of how many, and how long that step has run, moving on once a second: `zita: first check of base abc1234, may take minutes · step 3/5: the code scans · 1 min 12 s`, or `zita: checks changed, rechecking base abc1234, may take minutes · …`. A gate that waits for another one's run says so: `zita: waiting for another session's base run of base abc1234 · 12 s`. A run that waits for a run slot (see [the run queue](#the-run-queue)) says that: `zita: base run of base abc1234 waiting for a free run slot on this machine, position 1 in the queue · 12 s`. The steps are the copy of the base commit, then those of the git and tool checks, the code scans, the rules, lint and the type check that apply; within one, the line names the check or command running. A long name is cut, never the step's number or the time. The line is cleared when the run, or the wait, ends, fails or throws. A turn end answered from what was kept shows nothing. `zita check` outside pi prints the same on stderr, as `zita baseline` does: `zita check: first check of base abc1234, may take minutes`, then each step as it starts and ends, and once a minute the step still running; or `zita check: waiting for another session's base run of base abc1234`.

A known limit: the copy runs with the installed packages of the working tree, not those the base commit had. On a branch that changes a dependency, what the new packages break in a file the branch did not touch shows on the copy too, so it is sorted as drift: shown, with its check and file, and not blocking. What the branch breaks in a line or a file it touched is new as usual.

`zita check` and the turn end say which case applies, to the developer and never to the agent; `/zita status` says the first three:

| Case | What happens | What a person does |
|---|---|---|
| **No baseline**: the file is missing, invalid or has conflict markers | nothing is sorted: every finding counts as new, as on a repo that never recorded one. Said beside the findings that block. Deleting or breaking the file never loosens a gate | `zita baseline` (`--shrink` for a conflict) |
| **Stale**: the check's definition changed since it was recorded | its findings never block. They are told as one line per run, with the IDs of the stale checks that found something and their findings' count, not listed | `zita baseline`, or `zita baseline --check <ID>` |
| **Not recorded**: an applied check a baseline records has no section in it, because it was applied, or could first run, after the recording | its findings are shown and never block. A check recorded with no entry is sorted as usual | `zita baseline --check <ID>` |
| **Drift** | shown, never blocks | fix it, or `zita baseline --add <id> --reason <text>` |
| **The check could not run on the base commit**: a tool that is not in the copy, because it is installed in a folder git ignores and the stack does not list as installed, or a crash | drift cannot be told from new, so what the baseline does not hold counts as new, and the reason is shown. It is not kept: the next gate tries again | list the folder in `projects.<p>.installed`, fix what else stops it, or `zita baseline --add <id> --reason <text>` |

Each list shows ten findings, then how many more. Stale findings are not listed: a baseline gone stale holds thousands, and the one line says the checks stopped blocking.

- **Never sorted**, so they block as without a baseline: what a baseline [leaves out](#the-baseline-zita-baseline) (the judged checks, the push gates, the checks of the change alone, the secrets scan), `TST-8`'s count of new statements no test runs (it is about the change; its "no test runs this file" is sorted), and a finding that says its check did not run.
- **A dispute** of a finding that is now old, drift, or of a stale or unrecorded check is dropped at the next gate, as for any finding a check no longer raises.
- **The limit per file.** With a baseline, the rules, lint and type check read every finding of the files they read, and their [limit of ten](#rules-lint-and-types-at-the-gates) applies to what the baseline leaves.

## The findings log

Every run goes to the findings log, `findings.jsonl` in zita's folder for the checkout: a `run` line (size, outcome, which checks ran and which were off) and a `finding` line per finding. The `run` line also says what the [baseline](#at-the-gates-old-new-and-drift) did, in `baseline`: `{"state":"missing"}` (or `invalid`, `conflicted`) when nothing was sorted, else `{"state":"used","counts":[{"check":"DAT-6","old":12,"new":1,"drift":0}],"stale":[],"notRecorded":[],"baseRunFailed":[]}`: per check with a sorted finding, how many are old, new and drift, then the stale and unrecorded check IDs with a finding, and the checks that could not run on the base commit, with why. Only the findings left in the run get a `finding` line: an old one, drift, and a finding of a stale or unrecorded check get none. Each line names its stage (`turn-end`, `commit` or `push`). The outcome is `clean`, `recorded`, `sent-back` or `left-standing`, and `blocked` for a commit or push that was stopped.

Every decision the agent takes with `zita_decide`, after an edit or at turn end, adds a `decision` line: its stage (`edit` or `turn-end`), the check ID, what produced the finding (`reviewer`, `rule`, `lint`, `types` or `turn-end`) and by name, whether it blocks, the decision (`accept`, `reject` or `dispute`), the agent's reason, the finding's title, file and line. A refused decision is not logged. Every settlement of a dispute adds a `settlement` line: the dispute's ID, the check ID, the state (`waived` or `upheld`), who settled it (`person` or `judge`), the reason, the finding's title and file. A reviewer's finding counts under the check ID its title starts with only when the reviewer covers that ID; any other title gives `null`, so a model that names the wrong ID does not count against another check.

Every line, of every type, also says where it comes from, so a log can be read per branch or pull request, and logs from several developers or repos can be told apart:

- `branch`: the branch HEAD is on; `null` when HEAD is detached.
- `commit`: the commit HEAD names; `null` in a repo with no commit.
- `base`: the base commit used, where the branch left its parent branch (see [Checks when a turn ends](#checks-when-a-turn-ends)), as the gates compute it; `null` in a repo with no commit.
- `repo`: `{"name": ..., "url": ...}`, the name of the main checkout's folder (the one holding the `.git` folder every worktree shares, so all worktrees of a repo give the same name) and the URL of its `origin` remote, with any credentials removed (the user name and password of a `scheme://` URL; a `user@host:path` URL has no password and is kept as it is); `url` is `null` with no `origin` remote.
- `developer`: `{"name": ..., "email": ...}`, git's `user.name` and `user.email` as they apply in the checkout; either is `null` when git has none. zita asks for nothing and keeps no other identity.

They are read through git once per run, decision or settlement, never per line: a run's `finding` lines and the judge's settlements in that run carry the run's values. Lines written before these fields existed have none of them, and every reader takes them as unknown. The log stays on the machine; nothing is sent anywhere.

Since zita's folder for a repo is named by a hash of its path, it also holds `repo.json`, which names the repo: the same `name` and `url`, and the `path` of this checkout's git root (a worktree's own). zita writes it when a session starts in the repo and each time it reads where log lines come from, and rewrites it when what it says changed, such as a new `origin` URL.

### The findings summary

`/zita findings [YYYY-MM-DD]`, or `node <zita>/dist/cli.js findings [--since=YYYY-MM-DD]`, prints what the findings log of the current checkout says, for improving the skills. It reads the log on the machine and never changes it. It works whether or not zita is on, anywhere inside a git repo.

```text
Findings since 2026-01-06: 1 run (1 push) and 4 decisions, 2026-01-06 to 2026-01-06.
...
     fired    runs   files decided    rejected      disputed  waived  upheld  skill / check
         4       1       1       3      1  33%        1  33%       1       0  choose-the-right-state
         3       1       1       2      0   0%        1  50%       1       0    DAT-6 No blind casts
                                                                                  disputed 2026-01-06: “the library types it as any”
```

- Rows are grouped by the skill that teaches the fix (from the check's definition), then by check, most fired first. A decision with no check ID sits under `(no check)`; an ID zita no longer defines, under `(unknown skill)`.
- `fired` is the runs (turn end, commit, push) that logged a finding of the check, plus the findings the agent decided after an edit. A finding left unfixed is logged again by every run, so it counts by runs and `files`, not by lines. Decisions at turn end are on findings a run already counted.
- `rejected` and `disputed` are counts and shares of the findings the agent decided (`-` when none was).
- `waived` and `upheld` count the disputes settled that way, by a person or the judge, from the log's `settlement` lines. A check that was only settled still gets its row.
- Under each check, its three latest rejection and dispute reasons, newest first.
- The start date keeps the lines from that day on (UTC). A line of the log that cannot be read is left out, and counted at the end.

### The report: `zita report`

`node <zita>/dist/cli.js report [--since=YYYY-MM-DD] [--out <file>] [--no-open] [--json]`, or `/zita report [--since=YYYY-MM-DD] [--out <file>] [--no-open]` in pi, writes one HTML page and opens it with the system's default handler. The page shows the findings logs of every repo zita was used on from this machine, side by side, and the history of `.zita/baseline.json` in the repo it is run in. It needs no server and no network.

- **Where it goes.** By default `report.html` in zita's folder on the machine (`<zitaHome>/report.html`, written again by each report), never inside a repo. `--out <file>` writes it there instead. It prints the page's path; `/zita report` shows it as a notice to the developer, and the agent is given nothing. `--no-open` writes it without opening it. When it cannot be opened, it says so and gives the path.
- **`--json`** prints the page's data (below) and writes no page. `/zita report` does not take it.
- **`--since`** leaves out the log lines and the baseline's commits before that day (UTC).
- It reads the logs and the baseline's history, and changes neither, nor anything in a repo. It runs anywhere, in or outside a git repo (outside one, there is no baseline trend), and in the agent's shell too, as `zita findings` does. It exits 2 when the arguments are not its own, 0 otherwise.

**What the page shows.** Four views, switched by tabs or the keys `1` to `4`. The filters at the top (repo, period, zone, stage, branch, developer) narrow every view; the repo filter starts on the repo the report is made in, and "all repos" is one pick away. The view, the filters and every pick live in the page's address, so a refresh, the back button or a shared link keeps them. Each chart says its one message in a caption, shows exact values on hover and on keyboard focus, and has a text alternative.

Each view is a grid that fills the screen under the header: every panel fills its cell, and the panels of a row are equally tall. A chart grows with its panel, with its text at the page's size; a list longer than its panel scrolls inside it, its header row in view. Any panel, a check's detail and a branch's timeline too, can be shown **full screen**, alone under the header, by the `f full` control beside its title or the key `f`; the same control, `f` or `esc` puts it back. Full screen lives in the address too (`full=<panel>`); changing view, or a pick that opens a detail beside its list, leaves it. Print lays every view out whole and leaves full screen out.

- **Overview**, its first two answers above the fold on a laptop:
  - **Distance to the target**: is the repo getting closer? The entries left in `.zita/baseline.json` (its latest commit, in the period and zone), what was **fixed** (entries removed) and **added by hand** (entries recorded later, the only way the distance grows) since the period's start, and how many checks are measured, **of those a baseline can measure here**: zita's own recordable checks and the IDs the repo has a rule, lint rule or type check for. The line steps at each commit that changed the baseline. A check **measured for the first time**, or **recorded again** after its definition changed, raises the line as a neutral, blue jump, never as getting worse. Under it, one row per zone (or, with a zone picked, per check of it): entries left on one scale, what was fixed, a small trend, measured of measurable. A line says what is not counted: the checks judged on each change only (reviewers, judged checks, push gates, change-only checks: a baseline never holds them), those measurable once a rule is written, and the pending ones; each opens its list.
  - **Calibration**: which checks are noisy or wrong? Each check with a decided finding, placed by how many times its findings were shown (across, on a log scale) and the share of its decisions **overruled** (rejected, or disputed and then waived; up). Its size is its decisions. Under 5 decisions it is hollow and never called out. The corner to calibrate holds the checks shown at least as often as the middle one and overruled 3 times in 10 or more, listed worst first beside the chart.
  - **Where the debt is**: the latest baseline's entries, grouped by path segments only, as a treemap two levels deep with a ranked list; a folder opens on a click or `⏎`, `esc` goes back up. It follows the zone and a check picked.
  - **Getting past the ratchet**: per day (or per week past six weeks), the latest run of each branch, its **new** findings (flagged by the gates) and its **drift** (reached the default branch without zita stopping it), side by side; old findings are counted in the hover. The runs one by one are folded under it.
- **Checks**: one row per check, sortable: its zone, its **state** (fired, ran and never fired, never ran, reviewers only, pending, not applicable, or no status when the repo's `.zita/` gives none), entries left in the baseline with a small trend, times shown with a small trend per day or week, its decisions as one split bar (accepted, upheld, rejected, waived, disputed and still open), and the share overruled. It opens on the checks with something to show, with a switch for all of them. A check picked opens its detail: three bands on one time axis (its entries in the baseline, findings shown, decisions by kind), its latest findings with the flagged code and the finding's ID, the decisions with the agent's reasons, and the disputes settled.
- **Branches**: one row per branch, most recent first, with its main developer, days, runs, the latest run's outcome, new and drift, and its decisions. Lines that name no branch are grouped last as "(no branch)". A branch picked opens its timeline: a strip of its runs by outcome, then each run, with the findings that appeared, went away or stayed since the run before, the decisions with their reasons, and the disputes settled. No view ranks developers.
- **Repos**: per repo, its name, remote URL, checkouts, runs, findings shown, decided, share overruled, first and last day, and the log lines that could not be read; the data's facts; and the words the page uses.

**States.** Each part says what it lacks and what makes it appear: no data yet, a baseline and no log, a log and no baseline, a report made outside a repo or about another repo, one baseline commit, one run, a filter that matches nothing, a commit whose file was not a valid baseline (a gap in the line), and data of another version. Past 30 MB of data, the page says it holds more than it is tested at and suggests `--since`; it is tested at 3 months of a team of 6.

**One repo, several checkouts.** zita keeps a folder per checkout, so a repo used from several worktrees has several folders. The report puts them together: folders are one repo when their `repo.json` gives the same remote URL, or, with no URL, the same name. A folder with no `repo.json` is named by the latest line of its log that gives its repo; one with neither is a repo of its own, by the folder's name. The repo filter lists repos, not folders.

A settlement has no stage, so waived and upheld are counted only with all stages. A dispute settled again (a person reversing the judge) counts once, at its latest state, in the period it was settled in; so a period can hold a waiver whose dispute it does not, which is why the share overruled stops at 100%. A line with no branch or no developer (written before a log line said them, or with HEAD detached) is listed as "(no branch)" or "(unknown developer)".

**What it loads.** Nothing from outside: no script, style, font or image by URL. Its two fonts (JetBrains Mono, and IBM Plex Mono's digits) are carried inside it; the only URLs in it are those `data:` ones. Its charts are drawn by its own code. Flagged code, reasons, titles and file names are put on the page as text, never as markup. Its look follows [zita's page design](page-design.md).

**The data.** The page is a fixed template that reads only one block of data, embedded in it as `<script type="application/json" id="zita-report-data">`, so the same page can be fed by something else. It counts under its filters, and works out its charts' shapes, with the same functions as `zita report` (`src/findings-counts.ts`), carried in its script. The block is what `--json` prints:

```text
{
  version: 2,                       the page reads only this version
  generatedAt: ISO time,
  since: "YYYY-MM-DD" | null,
  here: repo key | null,            the repo it was made in; null outside a git repo or with no folder for its checkout
  zones:  [{ id, name }],           zita's zones
  checks: [{ id, name, protects, zone, skill, reviewed,     every check zita defines; reviewed: one of zita's reviewers judges it
             status,                its status in the repo's .zita/checks.json: "applied", "not-applicable", "pending", or null
             measure }],            for an applied check: "measurable", "judged-only" or "needs-rule"; else null
  setup: { state: "read" } | { state: "unread", reason },   whether the repo's .zita/ gave the statuses and measures
  repos: [{                         one per repo, from the folders under <zitaHome>/repos/ with a findings log (and the one it was made in)
    key,                            "url:<url>", "name:<name>" or "folder:<folder>": what makes its folders one repo
    name, url,                      from repo.json (else the latest line naming it); else the folder's name, and null
    folders: [folder names],        zita's folders it was read from, one per checkout
    unreadable,                     log lines that could not be read
    runs:        [{ time, stage, outcome, files, lines, findings, ran, commit, branch, developer,
                    baseline: { state, counts: [{ check, old, new, drift }] } | null }],
    findings:    [{ time, stage, check, file, line, message, code, source, by, blocking, id, branch, developer }],
    decisions:   [{ time, stage, check, decision, reason, title, file, line, source, by, blocking, branch, developer }],
    settlements: [{ time, check, state, settledBy, reason, title, file, id, branch, developer }]
  }],
  baseline: { state: "none", reason }
          | { state: "history", file,          the baseline's path from the git root
              points: [{ commit, date, message,  oldest first, one per commit that changed the file
                         state: "valid",
                         checks: { <ID>: { entries, findings, recordedAt, fingerprint,
                                           change: { kind: "first" } | { kind: "re-recorded" }
                                                 | { kind: "same", removed, added, withReason } } },
                         dropped: [IDs]
                       | state: "invalid", problem
                       | state: "missing" }],
              latest: { commit, files: [paths], counts: [[file index, ID, entries]] } | null },
  totals: { checks: [ per-check row, with no filter ],
            ranNeverFired: [{ check, runs }], neverRan: [IDs], reviewedOnly: [IDs] }   as the page sorts them with no filter
}
```

Each line keeps what the findings log has. A field an older line lacks is `null`: such a line still counts. `developer` is `name <email>` (or whichever the line has); `code` is the flagged code, or what the finding is about (a measure, the names it gives); `id` is the finding's ID as the gates show it, from its check, file and subject, `null` on a line with no subject. A point's `entries` are its entry lines per check, `findings` the sum of their counts, `recordedAt` and `fingerprint` the commit and the definition the check was recorded with; `change` says what happened to the check's section against the commit before it (even one before `--since`): recorded for the first time, recorded again (at another commit, or with another definition), or the same recording with entries removed and added (`withReason` of them with a reason); `dropped` are the checks the commit before held and this one does not. `latest` holds the last valid commit's entries per file and check, whatever `--since`; a finding with no file has the file `""`.

## Checks at commit and push

A commit or a push made outside pi is checked too, by git hooks a developer installs for their own checkout. Run it anywhere inside the repo:

```bash
node <zita>/dist/cli.js hooks install     # <zita> is zita's folder; pi install puts nothing on the shell's path
node <zita>/dist/cli.js hooks uninstall
```

- The hooks go in the checkout's git folder (`.git/hooks/pre-commit` and `pre-push`). No tracked file changes, and a teammate gets no hook. When `core.hooksPath` points outside the git folder, zita installs nothing and says why.
- Each hook calls node and zita's command by their full paths: pre-commit runs `zita check commit`, pre-push runs `zita check push`. When zita's command is gone, the hook says so and lets git go on.
- A hook that was already there is kept as `<hook>.before-zita` and runs first, with the same arguments and input. If it fails, git stops there. Uninstalling removes zita's hook and puts the kept one back as it was. Installing again updates zita's hook and keeps the same kept one.
- In a checkout with no `.zita/`, the hook does nothing.
- Where zita is active, each session start checks that both hooks are installed and are zita's. If one is missing, is another tool's hook (or only a `.before-zita` one is left), or git reads the hooks from outside the git folder, zita tells the developer once, with the state of each hook and the command that installs them. The agent is not told. zita only reads the hooks folder: it never installs, changes or blocks anything. `/zita status` ends with the same state.

The agent cannot skip these hooks. Where zita is active, a tool call that skips or moves them is refused, whether or not the hooks are installed:

- in a command or a script (`bash`, `codemode`, and any quoted string in them, such as a `bash -c '...'`): `git commit --no-verify` or `-n` (also inside a group such as `-anm`, and `--no-verify` shortened as git allows), `git push --no-verify`, `git -c core.hooksPath=...` (or the same key through `--config-env`, `GIT_CONFIG_KEY_<n>` or `GIT_CONFIG_PARAMETERS`), and `git config` naming `core.hooksPath`, to set, read or unset it;
- any path a tool call names, read as for `.zita/` (a glob by the part before its first wildcard, without regard to case), that is the folder git reads the hooks from (the checkout's, the main checkout's for a linked worktree, or `core.hooksPath`'s) or a `pre-commit` or `pre-push` file in it, the kept `.before-zita` ones included. So `rm .git/hooks/pre-*`, a write or an edit to a hook, and also a read of one are refused: a command cannot be told apart from one that reads.

The refusal tells the agent to fix the finding, or to dispute it and say why. `/zita unlock` opens `.zita/` only; the hooks stay closed. A plain `git commit` or `git push`, `git push -n` (a dry run), `git commit -m -n` and a quoted `-m` message that names these options pass.

Known limits, as for `.zita/`: a git alias, a shell variable, a direct edit of `.git/config`, or removing a whole `core.hooksPath` folder with no `hook` in its name gets around the guard. It stops an agent that goes looking; it is not a sandbox. The other way, a quoted string or a heredoc line that only names a refused form, such as `grep "git commit -n"`, is refused too. Commits made outside pi are not its concern; the hooks check those.

`zita check commit|push` runs the same engine as the turn end, on the same change: the working tree, unstaged files included, against where the branch left the default branch. Commit runs the checks that need no tests, and scans the staged secrets (PRD-13, which reads the changed files at turn end instead); push runs every other check but PRD-13, the tests included, and is the only stage that runs every [push gate](#push-gates): TST-1 and the history gates also run at turn end. Both run the [code scans](#code-scans), then the [rules, lint and type check](#rules-lint-and-types-at-the-gates) again. With a [baseline](#at-the-gates-old-new-and-drift), only what the change made can stop the commit or the push: old findings stay quiet, and drift and the findings of a stale or unrecorded check are printed and never block. Only `applied` IDs whose [zone](#zones) is on run, with the repo's `blocking` overrides; the zones follow the repo default and the override of each live pi session in the checkout, and the command prints the zones that are off and why. A check that is off here, such as for a missing tool, is printed with the reason and how to install it, and git goes on.

A blocking finding stops the commit or the push. zita prints every finding, blocking or not, with the skill section that teaches the fix, and how to go on. A finding the agent disputed in a pi session shows its dispute under it, and blocks as its [state](#disputes) says: an open dispute is a note at commit and stops the push, an upheld one stops both, a waived one is a note. Non-blocking findings are printed as notes and let git go on. Every run goes to the findings log.

`zita check commit|push --timings` also says on stderr where a slow run's time goes: a line when each step starts and ends, after how far into the run (`zita timings +83.4 s: finished BLD-2 Tests pass in 1 min 12 s: 0 findings`), and at the end the whole run's time and its 25 longest steps, each with when it started. A step is each check, each test command (TST-21's reruns by number), each copy of the tree and the gate it is for, each push gate's turn in the gate queue (it starts when the gates before it have ended, and says how long it waited), vitest, tsc and Stryker in the gates, the code scans, the rules, lint and each type check, and the sort by the baseline with the run on the base commit, whose own steps and phases (the copy of the base commit first) are stamped the same way. Steps nest, so their times overlap: a check holds its test commands. The code scans hold zita's thread: a step that ends while they run is stamped when they end. The findings and the exit code are the same; the hooks never pass it.

### A push reuses its checks for the same change

`zita check push` keeps its run in `push-run.json` in zita's folder for the checkout. The next push takes it over, and runs no check, while these are all the same:

- the branch's own change: each changed file and what it holds now, unstaged files included;
- the check IDs that run (statuses and zones);
- every file of the repo's `.zita/`: the role map, the stack, the statuses and `blocking` overrides, the thresholds, the baseline, the rules and lint rules;
- zita's version: the one its package names, and its installed code.

The base commit is not part of it. A rebase onto a default branch that moved without touching the branch's files reuses the run in seconds, and runs nothing on the new base commit. A change upstream that breaks the branch's tests is left to CI. A rebase that changed one of the branch's files, or `.zita/`, runs the checks again.

A reused run prints one line on stderr, `zita: push checks reused from 2026-12-08 14:48 (same change, checks unchanged)`, then what the run printed. The [disputes](#disputes) are read anew: a finding a person waived since is a note, and one the agent disputed since stops the push as an open dispute does. A run with a check that failed, or that could not run on the base commit, is not kept: the next push runs every check again. Only the last push run is kept.

### In pi, the push checks run before `git push` starts

git opens its connection to the remote before it runs the pre-push hook, and holds it open while the hook runs: a remote can drop it during a long hook, so a push whose checks passed still fails, and the agent's command can run out of its own time. So in pi, where zita is active and its pre-push hook is installed, a bash command that runs `git push` (read as the guard reads commands, a `bash -c '...'` included) first runs `zita check push`, as the hook would: the same `.zita/`, the same live sessions' zones. It runs in a process of its own, outside the command's time limit, so pi keeps redrawing and taking input. The status line says it runs and for how long (`zita: push checks before git push · 12 s`), and shows the [run on the base commit](#at-the-gates-old-new-and-drift) as the turn end does.

The hook stays the gate; the pre-check only runs it early. A blocking finding refuses a command that runs git alone (`git add`, `git commit`, `git push`, and the like), with what the hook would print. A command that runs anything else before its push (`./fix.sh && git push`) may change the files first, so it runs, the developer is told, and the hook decides. Otherwise the command runs, and the hook reuses the run in seconds, unless it was not kept (a check failed, or could not run on the base commit): then the hook runs the checks again. A check that cannot run in pi (its process crashed) lets the command run, tells the developer, and leaves the checks to the hook. A push that may go from another checkout (after a `cd`, or with `git -C`) runs no pre-check: that checkout's hook checks it. Stopping the agent stops the checks, and the command does not run; a tool command they had started runs on to its end. Without zita's pre-push hook in the checkout nothing runs: zita adds no check the developer did not install. Outside pi, `zita check push` then `git push` does the same.

### Push gates

The slow checks run at push and nowhere else. TST-1 and the ones that read git history (FEA-5, DES-15, DES-22, DES-23) also run at turn end, on the same change, and report there what they report at push. TST-1 starts its test runs only when the change touches TypeScript that plays a role and is not a test; a change to tests or to files that play no role runs nothing. Each runs only when its ID is `applied`; the repo's `blocking` override applies as for any ID.

| ID | What it reports | Needs |
|---|---|---|
| FEA-4 | for each feature the change touched: delete its files and its registry lines, then type-check every compiler config the stack names (`typeConfig`) and the projects they reference, each with its project's compiler (`types.compiler`, else zita's), and run every test the role map names; what breaks | feature, registry; a project the stack says is TypeScript; the repo's `node_modules/.bin/vitest` |
| TST-1 | a test of the changed code that passes, and fails once the changed files' private names are renamed | the repo's `node_modules/.bin/vitest` |
| TST-21 | a test that fails in the push's run of the tests (the one BLD-2 reads) and passes in some of three reruns (by default), or fails in some and passes in others. Only the test files where a test failed are rerun, each by its own project's `related` command given those files (a test of those files that passed first and fails in a rerun is flaky too); a run where every test passed reruns nothing, and a failed test whose report names no file of the repo (from the folder the runner ran in or one above it) cannot be rerun: a finding names it. Each rerun is shuffled with the project's shuffle arguments. It never reruns a full suite: a project with no `related` is not rerun, and the push (`ran in part`) and `/zita status` say `off in <project>: not set in .zita/stack.json: projects.<project>.tests.related`; that never blocks | the repo's test commands; `related` in at least one project |
| TST-7 | bugs planted in the lines the change added that no test notices; minor at 80% caught or more (by default) | the repo's `node_modules/.bin/vitest` |
| DES-1 | per changed shared file, the planted bugs tests catch for each unit of interface cost | the repo's `node_modules/.bin/vitest` |
| FEA-5 | a changed file whose usual partner in past commits (4 or more, 70% of its commits) is left alone, with no import between them | |
| DES-15 | changed core or platform code (JavaScript, TypeScript or Python, tests left out) that past commits changed alongside three or more features | feature |
| DES-22 | a change that makes one of the ten most complex, most changed files longer (TypeScript and [Python](#python)) | |
| DES-23 | a change that rewrites five or more lines of core or platform code (JavaScript, TypeScript or Python, tests left out) written less than 14 days ago | |

- **On a copy.** FEA-4, TST-1, TST-21 and the mutation run work on a throwaway copy of the working tree, in the run's folder in zita's folder for the checkout. The copy holds every file git does not ignore; the folders the stack lists as installed (`projects.<p>.installed`) are linked, not copied (see [how an installed folder is linked](#manifests-installed-folders-and-lockfiles)). zita looks for none by its name: these gates are off, `not set in .zita/stack.json: projects.<p>.installed`, while a project the stack gives a language or tests does not list its folders, or no project lists any, since the copy would hold none of its packages. The copy is removed after the gate, and the working tree is never written. These four run one after the other, so they do not slow each other down.
- **Roles, not folders.** A feature is the files that play the `feature` role under its `<feature>` name; its registry lines are the imports of those files in the files that play `registry`, and each line that uses them (a list entry, a JSX child, an object property, a chained call or a statement). A use that is not one removable line stays, so the type check says where. Bugs are planted in changed TypeScript that plays `core` or `platform`, not `adapter` or `test`. TST-1 renames in changed TypeScript that plays a role and is not a test, with the tests left out of the program so the rename does not fix them up.
- **Mutation.** zita brings [Stryker](https://stryker-mutator.io/) and its vitest runner, which runs the repo's own vitest. Each push starts fresh (no incremental run), with zita's settings; a Stryker config in the repo is not read. Bugs planted on lines that cannot run by design (an `assertNever` function and each statement that only calls it) are not counted, nor bugs planted in styling: a `className` or `style` attribute, code typed `CSSProperties`, or a call the repo names in `code.classNameCalls` in `zita.json`. One run serves TST-7 and DES-1.
- **The type check** of FEA-4 uses the repo's `tsc` when it has one, else zita's, with unused locals and parameters allowed: the gate asks what breaks, not what is left over.
- **vitest only, for now.** FEA-4, TST-1, TST-7 and DES-1 run the repo's `node_modules/.bin/vitest`; they do not read `.zita/stack.json` yet. Without one they are off, tagged `vitest only for now` in `/zita status`, not `tool missing`.
- **History** is read from git: up to 500 commits before the base commit, where the branch left its parent branch, and blame at that commit.
- The 80% of TST-7, the three reruns of TST-21 and the history gates' numbers are [thresholds](#thresholds) a repo can override.

On pigen, with every check ID applied, a push of a 390-line change in 15 files (pigen's commit `8c6537c`) took 105 s on an Apple Silicon laptop, about as long as pigen's own pre-push (103 s). Mutation is most of it (75 s alone), then FEA-4 (29 s), TST-1 and TST-21 (8 s each); the history gates take about a second. The gates gave the findings pigen's own gates gave on that change (DES-1 on `packages/protocol/src/session.ts`, DES-22 on `apps/server/src/app/main.ts`). The number of bugs caught varies by a few from run to run, in pigen's harness and in zita alike: a planted bug that makes a test hang ends as a timeout or not.

## Code scans

Seventeen checks parse the code. They run at turn end, commit and push, through the same engine and the same decision step as the git checks and the tool checks, after them. Each runs only when its ID is `applied`. TST-11, TST-13 and TST-14 read Python as well as TypeScript (see [Python](#python)); the others read TypeScript only.

| ID | What it reports | Reports on |
|---|---|---|
| DAT-1 | a state type (an interface, a type alias, or a state call's state) with more than 4 combinations of flags and modes | changed files |
| DES-2 | core or platform code whose interface cost (exports, parameters, boolean flags) grew against the base | changed files |
| DES-3 | a class where half the methods or more only forward to a field | all code |
| DES-4 | a value handed on unchanged through 3 or more functions or components | all code |
| DES-5 | a function that takes nearly the parameters of one it calls in another folder | all code |
| DES-6 | a required parameter that 90% of 5 or more callers set to the same literal | all code |
| DES-7 | the same try/catch or `??` fallback around one function at 3 or more call sites | all code |
| DES-12 | a key, path or format written out as a string in two zones (a feature, or a project's registry, core or platform code) | added lines |
| DES-14 | a class whose methods fall into groups that share no field and never call each other | all code |
| DES-18 | a function that takes one of the repo's types with 4 or more members and reads a third of them or fewer | all code |
| SIM-2 | an interface with behaviour and one implementation; an optional parameter no caller passes | all code |
| SIM-3 | a function added to core or platform code (adapters left out) that one other file calls | added lines |
| SIM-8 | the same 3 or more parameter names in 3 or more signatures | all code |
| SIM-12 | a class method that reads one parameter more than its own object | all code |
| TST-11 | a function with complexity 5 or more that also uses 3 or more imports | changed files |
| TST-13 | a test over 30 lines, or with more than 8 statements before its first assertion | changed files |
| TST-14 | per test file, how many assertions check outputs, values read back, and calls | changed files |

"Reports on" is the part of the code a scan reports findings in, kept as the harness zita came from had it, in one table (`src/code-scans/scope.ts`). Every scan reads the whole code to follow calls and types.

Which code they read:

- The TypeScript files (`.ts`, `.tsx`, `.mts`, `.cts`; no `.d.ts`) that play a role in the role map. The test files are those that play `test`; every other file is production code. A file on the role map's `unread` list plays no role, so the scans neither judge it nor report on it; the code that imports it still types.
- A role-map project is TypeScript when [the stack](#the-stack) says so (`projects.<p>.language`) and names the compiler config to read it with (`projects.<p>.typeConfig`). Nothing is guessed from the files: a `tsconfig.json` the stack does not name is not read. A project that is neither TypeScript nor [Python](#python) is skipped. `/zita status` says which setting is missing: per code-scan ID, `off in <project>: not set in .zita/stack.json: projects.<project>.language` (or `.typeConfig`), then a line listing those projects, the settings to write and the applied IDs that are off there. With no project read at all, each code scan is `off: not set in .zita/stack.json: <keys>`. The findings log records the skipped projects.
- Each file is typed with the settings of its own TypeScript project: the first config the stack names for its role-map project that includes it, or a project that config references. A file no named config includes is not read. Projects whose settings type code the same way (they differ only in paths, output or ambient types) share one program, so a scan follows a call or a type from one to the other; others get a program each, and a name is still matched across them by where it is declared.
- Imports are followed to the repo's own files and to the outside packages named in `code.typedPackages`, nowhere else, and no ambient `@types` package is loaded. The repo's own files are those under the folder holding `.zita/` and outside the folders the stack lists as installed (`projects.<p>.installed`). While no project lists its folders, no import the compiler finds through a package folder is followed, so a package of the repo linked into one is not read from the code that imports it. When a typed package the code imports is not installed, every code scan reports that it did not run.

The code is parsed once per run and shared by every scan. A scan that crashes, or code that cannot be read, is a blocking finding that says the scan did not run.

zita names no library. The repo names the ones its code uses, in `.zita/zita.json`; a list left out turns off the part of a scan that reads it:

```json
{
  "version": 1,
  "code": {
    "typedPackages": ["zod", "ts-pattern"],
    "stateCalls": ["useState", "atom"],
    "classNameCalls": ["cn", "cva", "clsx"],
    "matchCalls": ["match"]
  }
}
```

- `typedPackages`: the outside packages whose types the scans read, because the repo's own types flow through them.
- `stateCalls` (DAT-1): functions whose call holds a piece of state, typed by its type argument or its first argument.
- `classNameCalls` (DES-12): functions that only build a class name; a string inside their call is not data.
- `matchCalls` (DES-12, TST-11): functions that start a pattern-matching chain, `m(value).with(pattern, handler)`. Each `.with` or `.when` counts as a branch, and a literal in a `.with` pattern is checked by the compiler.

### Python

Five checks read Python: the code scans TST-11, TST-13 and TST-14, the judged check SIM-6 and the push gate DES-22. They read a small model of the code (files, functions with their branches and the names they use, imports, test cases and assertions) that holds syntax only: no name is resolved. A TypeScript reader fills it from the parsed TypeScript, and a Python reader fills it with ast-grep's Python grammar, in zita's process. Each of these checks is written once against the model, so its thresholds and its scope are the same in both languages.

zita guesses nothing about a Python project: the repo says which projects are Python and how its tests are written, in `.zita/stack.json`, written by the stack stage of `/zita align-harness`:

```json
{
  "version": 1,
  "projects": { "api": { "language": "python" } },
  "code": {
    "testCalls": ["test"],
    "assertCalls": ["assert"],
    "callAssertions": ["assert_called", "assert_any_call", "assert_has_calls", "assert_not_called", "assert_awaited"],
    "callRecords": ["called", "call_count", "call_args", "call_args_list", "mock_calls"],
    "raisesCalls": ["pytest.raises", "self.assertRaises"]
  }
}
```

- **Which code is Python.** A role-map project is Python when `projects.<project>.language` is `python`; the name must be a project of `roles.json`. A `.py` file that plays a role in such a project is read. A file on the role map's `unread` list is not read. Without `stack.json`, or with a project's language left out, no project is read as Python, and `/zita status` says `not set in .zita/stack.json: projects.<project>.language (run the stack stage of /zita align-harness)`, naming the projects.
- **The stack file.** A bad entry (an unknown key, a project not in `roles.json`, a value of the wrong kind) is flagged in `/zita status` and ignored, and the rest is read; zita stays on. A file that is not JSON, or has no `"version": 1`, is flagged and ignored whole.
- **The other checks are off there.** In a Python project that is not TypeScript, every other code scan and judged check is off: `/zita status` says `off in <project>: not read in Python yet` on its row, and, with only such projects, `off: not read in Python yet`. It lists the Python projects and the applied checks that do not read their Python files yet. The findings log records them (`notReadInPython` on the run line).
- **Branches** (TST-11, DES-22), from the grammar: `if`, `elif`, `for`, `while`, `except`, each `case` but `case _` (its guard is part of it), `x if c else y`, each `and` and `or`, and each `for` and `if` of a comprehension. A function counts the branches of the functions nested in it, as in TypeScript.
- **Imports** (TST-11): the names a function uses that the file imports with `from m import x` (or `x as y`), as TypeScript's named imports. A whole module imported with `import m` is not counted, nor is a name imported under `if TYPE_CHECKING:`, which is there for the type checker only.
- **Tests** (TST-13): a function whose name starts with one of `code.testCalls`, at the top level or in a class, in a file that plays `test`. Its length runs from its decorators to its last line; its setup is the statements of its body before the first one that makes an assertion.
- **Assertions** (TST-13, TST-14): an `assert` statement; a method call whose name starts with one of `code.assertCalls` (`self.assertEqual(…)`) or `code.callAssertions` (`mock.assert_called_once()`); and a `with` over one of `code.raisesCalls`, with or without `as`. TST-14 counts as on calls a `code.callAssertions` call and an assertion that reads one of `code.callRecords` (`mock.call_count`); as on outputs one whose checked value is a call or an `await` (the left side of a comparison, or the first argument of an assertion call); and every other one as on values read back, a `code.raisesCalls` included, as TypeScript's `expect(() => …).toThrow()` is.
- **A list left out** of `code` finds nothing it would name, and `/zita status` says which, with `not set in .zita/stack.json: <keys>`.
- **New functions** (SIM-6): a top-level `def`, with its decorators, or a lambda assigned at the top level.
- TypeScript's test idioms (`it` and `test` calls, `expect`, the `toHaveBeenCalled`, `toBeCalled` and `toHaveReturned` matchers) are still zita's own; they move to the stack later.

## Judged checks

Four checks need a model's judgement after a script has narrowed the cases. They run at turn end only, after the code scans, on the same parsed code (TypeScript projects only, and Python ones for SIM-6: see [Python](#python)). Each runs only when its ID is `applied`. A script finds the candidates; a model answers one yes-or-no question about each.

| ID | The script finds | The model is asked | Needs |
|---|---|---|---|
| SIM-6 | a function the change adds, and the existing function whose name is closest, a third of their words in common or more | does the new one do the same job? | |
| DES-13 | a file the change adds half or more of whose exported functions call into a module other files still import | is it a second path to the same job? | |
| FEA-11 | a changed feature file (not domain code), and up to two files that play the same roles in other features, of the same kind and project, those with the same shape of name first | does it do a recurring job a different way? | feature |
| DES-19 | a core or platform file the change touched (not a feature, registry or wire types) whose own names or texts contain a feature's name | does it know that feature? | feature |

- **Non-blocking.** A judged finding blocks only when the repo marks its ID blocking, like any finding. The agent accepts it (and fixes it) or rejects it with its reason, through `zita_decide`, and the decision shows as the same card, labelled `turn-end check`. A rejection stands.
- **Asked once.** A verdict is kept on the machine, in `judgements.json` in zita's folder, by question: the check, the criterion and the code shown. The same question is never asked twice, in any session or checkout of the machine; it is asked again only when that code changes.
- **Decided once.** A violation the model found in this run sends the agent back, even with no blocking finding, to decide on it. A verdict given before was already put to the agent: later runs only record it in the findings log and never send it back again, even with other findings.
- **A limit.** A run asks at most 6 new questions, side by side (the `judged-questions-max` [threshold](#thresholds)). The rest wait for the next run.
- **The fix.** Each finding names the skill section that fixes it. For FEA-11, whose findings vary, the model picks it from the sections of zita's code paradigms; when it names none of them, the check's own section is used.
- **The model** is the session's, called through pi's CLI as the reviewers call theirs: no tools, no session, no extensions, skills or context files.
- **A judge that cannot answer** (no model, an error, an answer that is not a verdict) never blocks: its questions wait for the next run, the developer is told at turn end, and the findings log records them (`unjudged` on the run line). A script that crashes, or code that cannot be read, is a blocking finding that says the check did not run, as for the code scans.

## Commands

- `/zita`: says whether zita is active here, which `.zita/` it found, and for each skill whether it carries the repo's applied part or is hidden by another skill.
- `/zita status`: the role map and the count of files with no role, then every check ID with its name, status, whether it blocks (overrides marked), reason and what enforces it (reviewers, rules, lint rules, the type check, the turn-end checks, the code scans and the judged checks), the projects the type check and the code scans skip because the stack does not say they are TypeScript, with the settings to write, what `.zita/stack.json` flags, the Python projects and the applied checks not read in Python yet (or what is not set), then the zones that are off and why, the flags, the applied checks that are off here (a missing tool) and why, the refused rules and lint rules, the projects the type check loaded in this session, each with its config and its TypeScript (files, load and check times), each project a command type-checks with its checker's version, the threshold overrides beside zita's defaults and the flagged ones, the open disputes and the counts by status, the baseline per recorded check with the entries a person added and their reasons and the applied checks it has not recorded, then the state of each of zita's [git hooks](#checks-at-commit-and-push) in this checkout and, when one is not zita's, the command that installs them.
- `/zita zones`: each [zone](#zones), on or off, and why.
- `/zita zone off <ZONE>`, `/zita zone on <ZONE>`, `/zita zone reset`: overrides a zone for this session, or goes back to the repo default.
- `/zita unlock`: opens `.zita/` to the agent for this session.
- `/zita lock`: closes it again.
- `/zita align-harness [args]`: creates `.zita/` if needed, opens it for this session and starts the `align-harness` skill.
- `/zita onboarding`: rewrites the counts in `.zita/onboarding.md`, keeping the notes.
- `/zita findings [YYYY-MM-DD]`: the [findings summary](#the-findings-summary) of this checkout, by skill and check, from that day on.
- `/zita report [--since=YYYY-MM-DD] [--out <file>] [--no-open]`: writes [the report](#the-report-zita-report), one page of every repo's findings log and this repo's baseline trend, and opens it.
- `/zita disputes [--json]`: the [disputes](#disputes) standing in this checkout, with their state, finding and reasons.
- `/zita disputes waive <id> <reason>`, `/zita disputes uphold <id> <reason>`: settles one, as a person.
- `/zita baseline [--check <ID> | --shrink | --add <id> --reason <text>] [--quiet]`: records what is already wrong in [`.zita/baseline.json`](#the-baseline-zita-baseline), as a person, showing each step as it starts and ends.
- `/zita toggle`: turns the reviewers off or on for this session.
- `/zita clear`: cancels running reviews and clears all findings.
- `/zita feed` or `alt+r`: toggles the live review sidebar.
- `/zita stats`: opens the session overview of review activity, findings and estimated cost.

When zita is off, the reviewer subcommands (`toggle`, `clear`, `feed`, `stats`) say why instead of running.

## Files on the machine

zita keeps its own files in `zitaHome`: `$ZITA_HOME`, else `$PI_CODING_AGENT_DIR/zita`, else `~/.pi/agent/zita`. Machine-wide files sit directly inside it, such as the judged checks' verdicts (`judgements.json`), the last [report](#the-report-zita-report) (`report.html`), the machine's settings (`host.json`, its number of run slots) and the [run queue](#the-run-queue) (`slots/`). Each repo gets `<zitaHome>/repos/<name>-<hash>/`, keyed by its git root, with a `repo.json` that names the repo and its path (see [the findings log](#the-findings-log)). The reviewers keep their logs (`logs/`) and the copies of files taken at task start (`baselines/`) there, and the turn-end, commit and push checks their findings log (`findings.jsonl`), the agent's disputes (`disputes.jsonl`); what the checks found on base commits is kept in `base-runs/` in `zitaHome`, not here, for every checkout of a repo (see [the baseline at the gates](#at-the-gates-old-new-and-drift)); the copy of the base commit they run on (`base-tree-*/`) is there only while a gate runs. A session that overrides a zone keeps its override record there (`zone-overrides/<pid>.json`) while it lasts. The key is the checkout's path, so each worktree has its own.

## Credits

The reviewers in `src/reviews/` are copied from [pi-pair-programmer](https://github.com/T-moz/pi-pair-programmer) by Matthieu Pernelle, under the MIT licence. See [NOTICE.md](../NOTICE.md) for the copied commit and the licence text.

## Develop

```bash
npm install
npm test          # builds dist/, then runs the vitest suite
npm run typecheck
```

`test/turn-end/` runs each turn-end check on a fake repo read through pigen's role map, and reads a change from a real git repo; the checks that run a tool get a canned tool report from a fake toolbox (`test/turn-end/fake-tools.ts`). `test/turn-end/unread-filter.test.ts` drops the role map's unread paths from a change as big as a whole repo read against the empty tree, as the run on the base commit reads it (about 600k lines over 7k files), with minimatch wrapped to count: each path is asked once, each glob is compiled once, and the filter stays well under a second. `test/turn-end/code-checks.test.ts` runs the rules at a gate on a fake repo (the matches per rule and file, those on added lines first, at most the limit), with ast-grep's parser wrapped to count: each file is parsed once, however many rules read it, and a change of about 600k lines over 7k files takes seconds; it runs the type check at a gate on a temporary project whose code and tests have a config each, and checks that zita reads each file's version and each config a bounded number of times, however many files the change holds. `test/code-scans/scope.test.ts` checks what each scan's scope reports on, and that every scope on a change of that size is ready well under a second. `test/code-scans/` runs each code scan on fake code parsed in memory and placed through pigen's role map and library names (`test/fixtures/pigen/.zita/`), and reads real TypeScript projects from temporary repos. `test/judged/` runs each judged check's script on the same fake code (pigen's judged-check tests), and puts candidates to a fake judge with an in-memory verdict store; `test/turn-end-session.test.ts` drives them through the session seam with a fake pi CLI as the model. `test/tool-checks-command.test.ts` runs the built `zita check` on temporary repos with real tools: zita's own vitest stands in for the repo's, given in `.zita/stack.json` as pigen's, a tiny pytest suite runs with the machine's `python3` (skipped when it has no pytest and pytest-cov), and a real `git commit` meets the machine's gitleaks (skipped when gitleaks is not installed). The tests never use the developer's opengrep or rule pack: `vitest.config.ts` points `ZITA_OPENGREP_RULES` at a file that does not exist, so the security check stays off unless a test brings a fake opengrep and pack; `test/turn-end/tool-checks.test.ts` finds them on `PATH` and in a temporary zita folder, and checks that a change to the repo's own `.semgrepignore` scans the whole tree again and that a `.zita/` below the git root always does; `test/turn-end/prd-17-memory.test.ts` drives PRD-17's memory of opengrep's matches with a fake scan: what it rescans, when it scans the whole tree, a failed scan, and how many trees it keeps. `test/extension.test.ts`, `test/closed.test.ts`, `test/hook-guard.test.ts`, `test/reviews-session.test.ts` and `test/turn-end-session.test.ts` drive the extension through a fake pi API against temporary repos; for the reviewers, the model is a fake pi CLI and the outside model service is a fake. `test/closed-paths.test.ts` drives the repo's `closed` list through the same seam: a read, an edit, a grep and a bash `cat` of a closed file refused and a file outside the list passing, globs, links and wildcards that reach a closed file, the skill each refusal names, the paths opening with `/zita unlock` and `/zita align-harness` and closing again, the line in the agent's system prompt (none with no list), invalid entries flagged and ignored, `/zita status`, and the repo's files unchanged. The type-check tests in `test/reviews-session.test.ts` drive edits to small TypeScript projects through the same seam. `test/role-preview.test.ts` checks the role-map preview on pigen's map and file list and on a project with features at its top, and runs the built `zita roles` on temporary repos. `test/stack-preview.test.ts` runs the built `zita stack` on temporary repos, on a valid proposal and on ones with ignored entries, an unreadable config, a compiler that does not load and a listed manifest that is not there, and checks what the stack reader accepts for `typeConfig`, `types.compiler`, `manifests`, `installed` and `files.lockfiles` and that pigen's stack reads clean; `test/push-gates/scratch-tree.test.ts` makes the gates' copy of temporary repos and checks how each kind of installed folder is linked; `test/code-scans/load.test.ts` reads projects whose config sits in a subfolder or that name several, and `test/reviews-session.test.ts` drives `BLD-1` per edit with a named config and a named compiler. `test/type-command.test.ts` covers `BLD-1` in a project a command checks: what the stack reader accepts for `types.checker` and `types.command`; one project's command on a fake repo with canned mypy output, with each way a run can end; the built `zita check`, `zita baseline` and `zita stack` on temporary repos with a script that writes what `mypy -O json` writes (an error, a note and a plugin's warning), at turn end, commit and push, with a missing setting, a missing program (and a mypy on `PATH` that must not be run in its place), a command that fails, a baseline whose old error stays quiet while a teammate's is drift, and a program in a virtual environment that the copy of the base commit holds once `installed` lists the folder and does not when it is left out; `/zita status` through the session seam; and the machine's own mypy on a small Python project, skipped when it has none. `test/rules.test.ts` runs the built `zita test-rules` on temporary repos and checks its exit code and output, and checks what the rule reader refuses. `test/lint.test.ts` checks the lint reader, pigen's mapping and the lint worker on a real git repo, and, with a `git` on `PATH` that counts, that a gate's lint run lists the repo's files once and finds what per-edit lint finds; `test/reviews-session.test.ts` drives lint through the session seam. `test/pigen-rules.test.ts` checks pigen's rules in `test/fixtures/pigen/.zita/rules/` (see "pigen's rules"). `test/hooks-notice.test.ts` drives the session seam in temporary repos with and without zita's hooks, another tool's hook, a left-over kept hook and an outside `core.hooksPath`, and checks the notice at session start, `/zita status`, and that the hooks folder is unchanged; the other session tests put stand-ins for zita's hooks in their repos (`writeZitaHooks`), so that notice stays out of them. `test/hooks.test.ts` installs the built zita's hooks in temporary repos, with no user git config, and runs real `git commit` and `git push` through them, with and without a hook that was there before. `test/gates.test.ts` commits code written outside pi through the built zita's hooks and `zita check`: a broken rule, a lint finding, a type error in a second project caused by a shared change, and a disputed finding. `test/reviews/` holds pi-pair-programmer's own tests. `test/pi-smoke.test.ts` installs the built package into a throwaway pi agent dir (`PI_CODING_AGENT_DIR`) with `pi install`, then runs a real pi in RPC mode with a throwaway `HOME`, sends `/zita` and checks the served skill. Two tests also load `test/fixtures/scripted-model.ts`, a scripted model that makes tool calls: one checks the refusal and the unlock of `.zita/`, the other that a turn ending with a blocking finding is sent back once and ends on the unchanged second stop. Your own pi settings are not touched. `test/push-gates/` runs each push gate's own logic (pigen's gate tests) on fake code, fake history and a fake repo; `test/push-gates-command.test.ts` runs the built `zita check push` on temporary repos with zita's own vitest, TypeScript and Stryker, checks that FEA-4 and TST-7 stop the push, that the working tree is the same, byte for byte, after the run, and that TST-21's reruns find a program installed in a `.venv` the stack lists in the copy. `test/turn-end/disputes.test.ts` reads, records and settles disputes, checks whether a finding with each state blocks at each stage, and matches a moved or reindented finding to its dispute. `test/baseline-command.test.ts` runs the built `zita baseline` on temporary repos: the entries it writes, line by line, the progress lines on stderr in order with the same summary on stdout and none with `--quiet`, a test command that runs past a small time limit (stopped with the process it started, not recorded, and stopping the push), its refusal in the agent's shell, `--check`, `--shrink` (it never adds), a merge conflict settled by `--shrink`, and `--add` by the ID `zita check` shows; `test/progress.test.ts` checks the lines a step gives and the one a minute, on a fake clock; `test/exec-tool.test.ts` stops a command past its limit, and ends a run whose command exited while what it started still holds its output; `test/type-command.test.ts` and `test/ruff.test.ts` stop a type command and a ruff that pass their limits; `test/baseline.test.ts` checks the file's strict reader and its conflict reader, and drives `/zita baseline`, the warnings at session start (an invalid file, and the count of stale checks with its status line, cleared by `/zita baseline`) and `/zita status` through the session seam. `test/turn-end/ratchet.test.ts` sorts findings into old, new and drift on a fake repo with a fake baseline and a fake run on the base commit: flagged code, measures and whole-repo findings, a stale check, a check with no section, and no baseline; `test/turn-end/base-run.test.ts` runs the real run on the base commit on temporary git repos, with a test runner in an installed folder that is not `node_modules`, checks what it keeps, and the status lines it gives: each step with its number, why it runs, a long name cut, the time moving on once a second on a fake clock, and a clear line after a run that ends or fails, none when every check is answered from the file; `test/ratchet-command.test.ts` runs the built `zita check` on temporary repos with a recorded baseline: a second cast in a file with a baselined one blocks on the new one only, a violation fixed on the default branch and brought back is new, a teammate's cast is drift, found by a real run on a copy of the base commit that prints its steps on stderr, a command that waits, and says so on stderr, while a live process holds the lock of that run, and a stale check, an unrecorded one and a missing or invalid baseline; `test/turn-end-session.test.ts` checks that an old finding is not sent back, that a turn end that misses the base-run cache shows its steps on the status line and clears it, and one answered from the file shows nothing, that while the run on the base commit is inside a step the status line's time moves on and a command still answers, that two sessions that need the same run run it once (the second shows that it waits and uses what the first kept), that a lock left by a process that is gone or by another process with the same ID does not hold the next turn end, that a session that waited runs what is still missing itself when the run it waited for did not answer, and that a run whose process is killed counts as not run on the base commit, and that `/zita baseline` shows each step to the developer and gives the agent nothing. `test/turn-end/identity.test.ts` runs a check of each kind (code scans, git checks, tool checks, a judged check, and a Python finding) on code with lines inserted above it and on changed code: the first keeps the finding's identity, the second does not. `test/gates.test.ts` also runs the built `zita check` and `zita disputes` on disputed findings: an open one is a note at commit and stops the push, a waiver from a person (refused in the agent's shell) makes it a note, an upheld one stops the commit; `test/reviews-session.test.ts` drives an open dispute, an upheld one and a waived one through the session seam with `/zita disputes`. `test/judged/dispute-judge.test.ts` checks what the judge may settle, the question it is asked, how its answer is read and how its verdicts settle disputes, with a fake judge; `test/turn-end-session.test.ts` drives it through the session seam with a fake pi CLI as the model: a waived rule dispute blocks neither the turn end, the commit nor the push, an upheld one sends the agent back with the judge's reason, a disputed type error is never put to it, and a judge that fails leaves the dispute open and is reported. `test/report.test.ts` checks the report's counts per check (the share overruled, the checks that ran and never fired, those that never ran, and those only a reviewer judges) and its filters on small logs, runs the built `zita report` on a temporary zita home with two repos' logs (old lines among them) and a temporary repo with three commits of `baseline.json`, checks `--json`, `--since`, `--out` and that the page holds the data block, points nothing outside itself and puts a finding's markup in as text, and drives `/zita report` through the session seam. `test/findings-summary.test.ts` summarises a fixture log (`test/fixtures/findings.jsonl`), reads back what the log writer writes, and runs the built `zita findings` on temporary repos, checking the log is unchanged; `test/reviews-session.test.ts` checks that each decision, per edit and at turn end, goes to the log, and that `/zita findings` reads it. `test/reviewer-cores.test.ts` holds zita's reviewer cores to the stack-word list the paradigms use, checks that each fix pointer names a real skill section, and checks pigen's notes; `test/reviews-session.test.ts` asserts, on pigen's `.zita/`, the order of what the fake model receives. `test/zones.test.ts` reads the `zones` section of a manifest and combines session overrides with it; the zone tests in `test/reviews-session.test.ts` turn zones off and on through `/zita zone` and check each kind of per-edit check, open findings, the turn end, `/zita zones`, `/zita status` and `/reload`; `test/zones-command.test.ts` runs the built `zita check commit` beside a session that holds an override, after it ends, and with records left by a killed or another process. `test/status-preview.test.ts` checks the evidence for each check ID, the check-status preview (on pigen's hand-written statuses, after stopping halfway, and with an ID a zita update added) and runs the built `zita statuses` on temporary repos. `test/applied-preview.test.ts` runs the built `zita applied` on temporary repos, on a proposal in a copy of `.zita/` and on `.zita/` itself, with a rule and a lint rule that flag the repo's code, failing fixtures, refused rules and invalid files, and checks the preview of every skill on pigen's hand-written applied parts and statuses.
