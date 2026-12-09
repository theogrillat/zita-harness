---
name: align-harness
description: "Brings this repo to zita's target in stages, and records how far the setup has got in .zita/onboarding.md. Started only by the developer with /zita align-harness."
disable-model-invocation: true
---

# Align the harness

You are tailoring zita to this repo. zita's target is fixed: its check IDs, its roles and its paradigms do not bend to the repo. Your job is to describe how this repo meets the target, and how far it still is from it. You never change zita, and you never change the repo's code in this run.

`.zita/` is open to you for this session only. Use the session for the alignment, nothing else.

## Every run starts from `.zita/onboarding.md`

The message that started you holds the file as it is now, and the tool check. Read them before anything else.

- The part between `<!-- zita:generated:start ... -->` and `<!-- zita:generated:end -->` is written by zita from `.zita/`: the stages done, the check IDs by status, the skills with and without an applied file, the overrides. Never edit it. zita rewrites it when this run starts, when each of your turns ends, and when the developer runs `/zita onboarding`. If a count looks wrong, the files in `.zita/` are wrong: fix them, not the count.
- Everything outside that part is yours: `## Decisions`, `## Open questions`, `## Next steps`. Keep them short and current. Remove a question once it is answered, and move its answer to Decisions.

If the notes show earlier work, pick up from the first next step that is not done. Say in one or two lines where the setup stands and what you will do now, then do it.

## First: the machine and the repo

Show the developer the tool check from the message: what is missing, with the command to install each. Do not install anything yourself. If it says the test command is not set in `.zita/stack.json`, write it in the stack stage (see [Tests](#tests)); if it could not tell something else, ask.

Then look at the repo: its projects, their languages, how their tests run. Write what you learn that later stages need under Decisions or Open questions.

## The stages

The alignment runs in stages, in this order. Each stage can be run alone, and run again later.

1. **The role map**: which paths of each project play which of zita's roles.
2. **The stack**: what zita must know about each project's stack and does not guess, in `.zita/stack.json`: its language, what its code is read with, how its tests run, its manifests and the folders its packages are installed in, and the repo's lockfiles.
3. **The check statuses**: a status and a reason for every check ID in `.zita/checks.json`.
4. **Applied text and rules**: one skill at a time, how its paradigm is carried out in this repo. In this stage you also propose which of the repo's own agent rules zita sessions close (see [Close the repo's own agent rules](#close-the-repos-own-agent-rules)).

Run the role map when it is not done, when the developer asks for it, or when the notes or the repo show the layout has changed since it was written (a project added, folders moved). Otherwise say it is done and go to the next step. The stack and the check statuses need the role map: when it is not done, map the roles first.

Run the stack when the generated part does not show it done (no `stack.json`, a project with no entry, a TypeScript project with no `typeConfig`, an entry flagged), when the developer asks, after the role map changed (a project added or renamed), or when a project's tools changed. Otherwise say it is done and go to the next step. The check statuses need the stack: the evidence they rest on reads it, and without it every check that parses code or runs the tests shows as off. When it is not done, write the stack first.

Run the check statuses when the generated part does not show them done (no `checks.json`, IDs with no status, IDs not decided yet, flags), when the developer asks, or after the role map changed. Otherwise say they are done and go to the next step.

Run the applied text and rules once the check statuses are done, one skill at a time, for the skills the developer picks. A skill with an applied file is done; run it again when the developer asks, or when one of its IDs is still `pending` because the repo goes against it. The applied text needs the statuses of the skill's IDs: when one of them is undecided or not decided yet, run that skill's status batch first.

The alignment ends with the baseline: the developer records what the repo's code already gets wrong, because you cannot. See [Last: the baseline](#last-the-baseline).

## Stage 1: the role map

The map lives in `.zita/roles.json`. It lists the repo's projects and, for each, the path patterns that play each of zita's roles. Every check that reads roles reads them from it.

### zita's roles

The roles are fixed. A repo cannot add one, rename one, or stretch one to cover something else.

| Role | What plays it |
|---|---|
| `feature` | Code that belongs to one feature and to nothing else. Its pattern captures the feature's name with `<feature>`. |
| `registry` | Where the features are plugged into the app: the lists that name them (routes, the app's setup, menus). |
| `core` | Code an app's features share, which speaks the product. |
| `platform` | Building blocks with no product knowledge: they could move to another product unchanged. |
| `action` | One use case, called by an entry point. |
| `adapter` | Code that talks to an outside service, store or library and hands back the app's own types. |
| `domain` | Pure rules and types: no input or output, no clock, no randomness. |
| `edge` | Entry points: where outside input is parsed and handed to a use case. |
| `wire-types` | The types that cross the network. |
| `ui-kit` | Generic interface components that know nothing of the product. |
| `test` | Tests. |

### The file's shape

```json
{
  "unread": ["**/*.gen.ts", "**/dist/**", "packages/ui/src/vendor/**"],
  "projects": [
    {
      "name": "server",
      "root": "apps/server/src",
      "roles": {
        "feature": { "include": ["features/<feature>/**"] },
        "registry": { "include": ["app/**"] },
        "core": { "include": ["**"], "exclude": ["features/**", "app/**", "common/**"] },
        "platform": { "include": ["common/**"] },
        "test": { "include": ["**/*.test.ts"] }
      }
    },
    { "name": "backend", "root": "backend", "roles": { "feature": { "include": ["<feature>/**"], "exclude": ["config/**"] } } }
  ]
}
```

- A project is one app or one set of packages with its own layout. `root` is relative to the folder holding `.zita/` (`.` for that folder), and roots are unique. A file belongs to the project with the deepest root that holds it.
- Patterns are globs relative to the project's root. `exclude` wins over `include`. Unknown roles and keys are refused.
- `<feature>` appears at most once per pattern, alone in its segment or with plain text around it (`features/<feature>/**`, `wire/<feature>.ts`). Features can sit at the top of a project (`<feature>/**`): then exclude the folders that are not features.
- A file can play several roles: a feature's action plays `feature` and `action`; a test inside a feature plays `feature` and `test`.
- Nothing is inferred. `core` is a pattern like any other, usually "everything else in the app" (`**` minus the other folders).
- `unread` (optional, at the top, one list per repo) holds globs relative to the folder holding `.zita/`: the generated, built and vendored files no check reads. A file on it plays no role, sits in no project, and FEA-8 does not flag it. It is the only place that says which files are generated or built: zita knows none by its name, so a generated file or a build folder left off the list is read like any other file.

### How to map

The checks read the map in a fixed way. Map so that they read the repo right, and keep the map as plain as the layout.

- **Roles add up.** A file plays every role its place gives it. A test in a domain folder is `domain` and `test`; a fake of an adapter, kept with the adapters, is an `adapter`. The checks that must not read tests or fakes skip them through those roles. Do not exclude tests, fakes or generated files from the role of the folder they sit in: a file inside a project that plays no role is flagged every time a change touches it (FEA-8). Generated, built and vendored files go on the map's `unread` list instead: no check reads them, and FEA-8 does not flag them.
- **Map by folder.** A pattern names folders, and at most a file-name convention the repo keeps everywhere (`*.test.ts`, `routes.ts`). Do not pick single files by reading them. A file that sits in the wrong folder for what it does is a gap to name, not a pattern to write.
- **One project per app, one for the packages.** An app's source folder is a project. The packages under one folder are one project, rooted at that folder, with a pattern per package where their roles differ. A `**` pattern there also covers each package's config files, so FEA-8 has nothing to flag.
- **Wire types play `wire-types`, never `feature`.** When the files are named after features, capture the name (`protocol/src/<feature>.ts`): the checks then count each with its feature. If a shared file there (an index, a helper) is captured too, keep the capture and name it as a gap. Marked `feature`, a wire file would make every feature that imports it look like it reaches into another feature.
- **Shared packages.** Code with no product knowledge is `platform`; a package of generic interface components is `ui-kit` as a whole, and `platform` too.
- **Map a role where code plays it today.** A folder that will play a role later (routes that will parse input one day) does not play it yet: leave the role unmapped there and add it to Next steps. One exception: a catch-all such as `core` (`**` minus the other folders) can stay mapped while it matches nothing, when the repo's docs say shared product code goes there; it places new files as they come.
- **Read the repo's own description of its layout** (its `AGENTS.md`, README or architecture docs). Where it already names zones (features, shared code, packages), follow it.

### Read the repo

List the files with `git ls-files`, and look at the layout of each project: where its source lives, how it is split, where its tests sit. Find what is generated or built: files a tool writes (their header says so, or a script or a config names them as its output), and build output folders, on disk or named in the build scripts and the ignore file. Open a few files where a folder's name does not say what it holds. Look for features (folders named after what the product does, each holding its own screens, routes or use cases), for the place that lists them, for code shared across them, and for code with no product knowledge at all.

### Propose

Write your proposal to a file outside the repo (in the system's temporary folder, never in `.zita/`), then run the role-map preview given in the message on it. The preview reads it through the same schema as `.zita/roles.json`. It shows, per project and role, the files that play it with examples and the features found; the files of each project that play no role; the paths no check reads and the files they match; the folders in no project; the roles no project maps; and the checks that are off while they stay unmapped.

Fix the proposal until it is valid. A pattern that matches no file is a mistake, or a role kept for code the layout already plans for (a `core` pattern in an app with no shared code yet): say which. Then show the developer, in your own words and with the preview's facts:

1. The projects, and for each role its patterns, how many files play it and two or three example files. For `feature`, the features found.
2. The files that play no role, and the folders in no project. Say what they are (config, scripts) and why they are left out.
3. The paths on the `unread` list and the files they match. Say what they are (generated, built, vendored) and why no check should read them. Tell the developer that generated and built output goes on this list and nowhere else: zita leaves no file out by its name, so whatever is missing from it is read, measured and flagged as code someone wrote. Ask whether anything generated or built is missing.
4. The roles you left unmapped, and the checks that turns off, as the preview lists them.
5. What you were unsure of, as questions.

Then stop and wait for the developer.

Rules for the proposal:

- Map what is there. A role the repo does not have yet stays unmapped: do not point it at the nearest folder to switch a check on. Say which checks stay off until the repo grows that role.
- Never suggest bending zita's roles to the repo: no role means something other than its definition here. Where a folder mixes roles (product code inside a `utils/`, an adapter inside a feature's UI), map it for what most of it is and name the mix as a gap the alignment will close; do not change the code in this run.
- Leave out what no check should read: config files and scripts stay outside the projects; generated, built and vendored code goes on the `unread` list (globs relative to the folder holding `.zita/`, such as `**/*.gen.ts` or `**/dist/**`). List build output even when git ignores it: the import graph can still reach it. Say so.

### Correct

The developer corrects the proposal. Change the file, run the preview again, and show what changed. Repeat until the developer says the map is right. Do not count silence, or a question answered, as agreement.

### Write

Only once the developer has agreed, copy the agreed map to `.zita/roles.json`, unchanged. Run the preview on `.zita/roles.json` and check it reads the same as the agreed proposal. If it does not, say so and fix it with the developer.

Then update the notes in `onboarding.md`:

- Under Decisions: the projects; each role left unmapped, and why; each gap you named; what was left out on purpose.
- Remove the open questions the map answered.
- Under Next steps: the role map is done; the next stage is the stack. Add "map `<role>` once the repo has it" for each role left unmapped.

zita updates the stage in the generated part when your turn ends.

### Run again

When the map already exists, start from it: run the preview on `.zita/roles.json` and show what no longer fits (new folders with no role, patterns that match nothing). Propose the changes in a file outside the repo, as above, and write only once the developer has agreed.

## Stage 2: the stack

The stack lives in `.zita/stack.json`. It holds what zita must know about each project and never guesses from the files it finds: its language, what its code is read with, how its tests run, its dependency manifests and the folders its packages are installed in, the repo's lockfiles, and the names its test idioms use. It is keyed by the role map's project names, so the role map is written first.

A setting left out turns off the checks that need it, and `/zita status` says `not set in .zita/stack.json: <key>`. That is the right outcome when the repo does not have the thing. Never write a guess to switch a check on.

### The file's shape

```json
{
  "version": 1,
  "projects": {
    "web": {
      "language": "typescript",
      "typeConfig": ["tsconfig.json", "tsconfig.test.json"],
      "types": { "compiler": "node_modules/typescript" },
      "tests": { "command": ["..."], "related": ["..."], "shuffle": ["..."] },
      "manifests": [{ "path": "package.json", "format": "npm" }],
      "installed": ["node_modules"]
    },
    "api": {
      "language": "python",
      "types": { "checker": "mypy", "command": ["..."] },
      "tests": { "command": ["..."] },
      "manifests": [{ "path": "pyproject.toml", "format": "pep621" }],
      "installed": [".venv"]
    }
  },
  "code": { "testCalls": ["test"], "raisesCalls": ["pytest.raises"] },
  "files": { "lockfiles": ["package-lock.json", "api/uv.lock"] }
}
```

- `version` is 1.
- Every key under `projects` is a project's name in `.zita/roles.json`. Another name is flagged and ignored; so is a key zita does not know, or a value of the wrong kind. The rest of the file still holds.
- Every path under a project is written from that project's root (the role map's `root`), never from the repo's folder. For a project rooted at `apps/web/src`, a config in `apps/web/` is `../tsconfig.json`.
- The stage writes every key the repo has an answer for: each project's `language`; `typeConfig` and `types.compiler` for a TypeScript project; `types.checker` and `types.command` for a Python project; `tests`; `manifests` and `installed`; `files.lockfiles`; and the `code` lists. The command of a linter the repo brings goes in `lint.json` (see [Python lint](#python-lint)).

### Languages

`projects.<project>.language` is `typescript` or `python`. Read what marks each project's language (its manifest, its compiler or tool configs, its source files) and write it for every project of the role map. Ask the developer when a project mixes languages or you cannot tell.

A project with no `language` is read by no check that parses code: the type check, the code scans, the judged checks, the import graph and ruff's rules all skip it. A project in a language zita does not read gets an empty entry, `"infra": {}`: it has no `language`, and the entry says the developer has looked at it, so the stage can be done. `/zita status` still lists its language as not set. Say so under Decisions.

### TypeScript projects

- `typeConfig`: the compiler config the project's files are read with (a `tsconfig.json`, wherever it sits and whatever it is called), or a list of them. zita does not look for one: a TypeScript project with no `typeConfig` is skipped by the type check, the code scans and the import graph. A file is read with the first config of the list that includes it, directly or through the projects that config references; a file none includes is not read. Find the config the project is built or type-checked with (its package scripts, its CI). When that config leaves files out, as it often does for tests, add the config that covers them after it.
- `types.compiler` (optional): the folder of the compiler package the project installs, such as `node_modules/typescript`, or `../../node_modules/typescript` when a workspace installs it higher up. The project is then checked with the version its code is written for. Left out, zita's own TypeScript checks it. Write it whenever the project installs one.

The preview shows how many files each config includes, and the TypeScript files that play a role and that no config includes. Bring those to the developer: either a config is missing from the list, or the files are meant to stay unread.

### Python types

`BLD-1` checks a Python project with the type checker the repo already runs, through the command you write here. zita does not look for one, on `PATH` or anywhere else: a Python project with no `types` has `BLD-1` off there, and `/zita status` says `not set in .zita/stack.json: projects.<project>.types`.

```json
"api": { "language": "python", "types": { "checker": "mypy", "command": [".venv/bin/mypy", "-O", "json", "."] } }
```

- `types.checker` is `mypy`: the one Python type checker zita reads. When the project uses another, or none, leave `types` out and say under Decisions that `BLD-1` is off in that project.
- `types.command` is the program and its arguments, run with no shell from the project's root, like a test command. A program with a `/` is a path from that root; any other is looked for on `PATH`. Use the repo's own mypy: find where the project installs it and how its CI or its hooks call it.
- The command must pass `-O json`: zita reads mypy's errors from its JSON lines, and never from its exit status. Pass what the repo's own run passes besides: its config file when mypy does not find it from the project's root, and the paths it checks. zita adds no option and chooses none of mypy's settings.
- Write first the command that checks the whole project, as the repo's own run does (`.`, or the packages it names). It runs when the change touches a file under the project's root, and it also finds an error the change causes in a file that imports the changed one.
- Only when that takes too long, write `{files}` in place of the paths: a whole argument that stands for the changed Python files of the project (`.py` and `.pyi`), from its root. An error the change causes in another file is then found only when that file changes. Time both before choosing: run each twice and keep the second run, once mypy's cache is warm. The command runs at turn end, commit and push, never on each edit.
- When the program sits in a folder git ignores, such as the project's virtual environment, list that folder in the project's `installed` (see [Manifests, installed folders and lockfiles](#manifests-installed-folders-and-lockfiles)). The run on the base commit finds the program only in a folder listed there; without it, a `BLD-1` finding the baseline does not hold counts as new.

Run the command once if the developer agrees. The preview shows the command and where its program is, and does not run it; `/zita status` shows the version the checker says, once the stack is written.

### Tests

zita names no test runner. For each project, it runs the commands in `projects.<project>.tests` from the project's root, and reads what they write: JUnit XML for the results, LCOV for the coverage. With no project's tests set, BLD-2, TST-8, TST-19 and TST-21 are off. Find how each project runs its tests (its package scripts, its config, its CI), and write:

```json
"web": { "language": "typescript", "tests": {
  "command": ["node_modules/.bin/vitest", "run", "--reporter=junit", "--outputFile.junit={junit}", "--coverage.enabled", "--coverage.reporter=lcovonly", "--coverage.reportsDirectory={reports}"],
  "related": ["node_modules/.bin/vitest", "related", "--run", "{changed}", "--reporter=junit", "--outputFile.junit={junit}", "--coverage.enabled", "--coverage.reporter=lcovonly", "--coverage.reportsDirectory={reports}"],
  "shuffle": ["--sequence.shuffle"]
} },
"api": { "language": "python", "tests": {
  "command": [".venv/bin/python", "-m", "pytest", "--junitxml={junit}", "--cov=app", "--cov-report=lcov:{lcov}"]
} }
```

- Each command is the program and its arguments, run with no shell from the project's root. A program with a `/` is a path from that root; any other is looked for on `PATH`. Use the repo's own runner and environment.
- `{junit}` is where it writes JUnit XML; `{lcov}` where it writes LCOV; `{reports}` is the folder both live in, for a runner that takes a folder (it writes `junit.xml` and `lcov.info` there). Ask for coverage only when the project can measure it; otherwise TST-8 stays off for it.
- `command` is the full suite. `related` (optional) takes `{changed}`, a whole argument: the changed files under the root that play a role, relative to it. When the command moves the runner's root away from the project's root (a `--root` or `--config` that points elsewhere), write `{changedAbsolute}` in its place (not both): the same files as absolute paths, which the runner resolves wherever it is rooted. Write it only for a runner that can pick the tests those files affect: with it, the tests run at turn end and push; without it (pytest), only the full suite runs, at push, so a turn end stays fast, and TST-21 (flaky tests) is off in the project: it reruns only `related`, never a full suite.
- `shuffle` (optional): the arguments that run the tests in a random order, only when the runner or a plugin the repo has supports it.

Show the developer each command and why, run it once if they agree, check the reports land where the placeholders say, and only then write it. The stack preview says whether each program is found, and so does the tool check in the next run.

### Manifests, installed folders and lockfiles

zita knows no file or folder of a package manager by its name: no manifest, no lockfile, no folder of installed packages. Propose the three lists from what the repo holds, never from what is usual for its stack: the tracked files (`git ls-files`) for the manifests and the lockfiles, and the folders on disk for what is installed.

- `projects.<project>.manifests`: each file that declares the project's dependencies, with its `path` from the project's root and its `format`. Find them in `git ls-files`, and open each one to pick its format:
  - `npm`: a JSON manifest with `dependencies` and `devDependencies`.
  - `pep621`: a TOML manifest whose packages are in `[project]` (dependencies, optional dependencies) and `[dependency-groups]`.
  - `poetry`: a TOML manifest with Poetry's own tables (`[tool.poetry.dependencies]` and its groups); the standard tables are read too.
  - `requirements`: one requirement per line, whatever the file is called.

  List every manifest a person edits to add a package: in a workspace, the one at the top and the one of each package, each under the project whose root holds it or sits nearest (a path may climb with `../`). One listed by two projects is read once. A manifest in a format zita does not read is left out: say so, and that PRD-18 does not see its packages.
- `projects.<project>.installed`: the folders the project's packages and tools are installed in, from its root. Look on disk, not in git, which ignores them: the folder beside each manifest that the package manager fills, a virtual environment, any folder the test or lint commands take their programs from. In a workspace, list the folder at the top and the one beside each package's manifest when it exists. Check each against the commands you wrote: every program a test command or `lint.json` names with a path must sit in a listed folder, or the copies the gates work on will not have it.
- `files.lockfiles`: the files a package manager writes to pin versions, as globs from the folder holding `.zita/`. Find them in `git ls-files`, beside the manifests; write a path, or a glob when each package has its own (`**/uv.lock`).

An empty list is an answer, and a key left out is not. Write `[]` when the project has no manifest, installs nothing, or the repo has no lockfile: the checks then run. Leave a key out only when you could not tell, and say what it turns off:

- a project with a `language` or `tests` and no `manifests`: PRD-18 is off, naming the project. SIM-1 needs an `npm` manifest: knip runs from the folder of each one listed, and from the top one alone when the others sit under it; with none listed it is off.
- a project with a `language` or `tests` and no `installed`: FEA-4, TST-1, TST-7, DES-1 and TST-21 are off, and the import graph (FEA-1, FEA-6, FEA-7, ARC-1) while a TypeScript project it reads has none. The run on the base commit links only what is listed, so a tool in an ignored folder cannot run there, and what its check finds counts as new. While no project lists its folders, the code scans read no package of the repo through the folder it is linked into.
- no `files.lockfiles`: CTX-1 is off.

A repo aligned before these keys existed has none of them: its `/zita status` shows those checks `off: not set in .zita/stack.json: <key>`. Run this part of the stage for it and write the three lists.

The preview shows each manifest with its format (a listed manifest that is not a file of the repo is marked `!`), each installed folder with whether it is on this machine, and each lockfile glob with the number of files it matches. A glob that matches no file, or a folder that is not found, is a mistake or a checkout with nothing installed: say which.

### Python lint

ruff's rules read only the projects whose `language` is `python`.

- Find where the repo's ruff is: read how the Python project installs its tools (its virtual environment folder, the lockfile or requirements that pin ruff, the task runner or CI step that calls it). Write that command to `lint.json`, with the ruff rules, as `"ruff": { "command": "..." }`: a path from the repo's folder (`.venv/bin/ruff`), an absolute path, or a program's name on `PATH`. When the repo has no ruff, say so and leave the ruff rules out. The applied-part preview shows each ruff rule `off` with the reason when the command is not set or does not run.

### Python code

For the projects whose `language` is `python`, read their tests and write the names their idioms use, under `code`:

- `testCalls`: how a test function's name starts (pytest and unittest: `test`).
- `assertCalls`: how an assertion method's name starts (unittest: `assert`, for `self.assertEqual`).
- `callAssertions`: how a fake's assertion on its calls starts (`unittest.mock`: `assert_called`, `assert_any_call`, `assert_has_calls`, `assert_not_called`, `assert_awaited`).
- `callRecords`: the attributes a fake records its calls in (`called`, `call_count`, `call_args`, `call_args_list`, `mock_calls`).
- `raisesCalls`: the calls that, in a `with`, assert the code raises (`pytest.raises`, `self.assertRaises`).

Write only what the repo's tests use. A list left out turns off what reads it; say so under Decisions.

### Read the repo

For each project of the role map, read its manifests and tool configs, its scripts, its CI steps and a few of its tests: enough to say its language, which configs its code is compiled with, where its compiler and its test runner are installed, and how its tests are run and written. List the tracked files (`git ls-files`) for the manifests and the lockfiles, and the folders on disk, ignored ones included, for where packages are installed. Use what the repo runs itself, not what is usual for its stack.

### Propose

Write the whole file to a file outside the repo (in the system's temporary folder, never in `.zita/`). When `.zita/stack.json` exists, start from a copy of it. Then run the stack preview given in the message on it. The preview reads it through the same schema as `.zita/stack.json`, against the projects of `.zita/roles.json`. It shows, per project, its language, each compiler config with the number of files it includes, the files no config includes, the compiler, a Python project's type checker and command with where its program is, each test command with whether its program is found, each manifest with its format and each installed folder with whether it is found; then the idiom names, each lockfile glob with the files it matches, the entries zita would ignore, and every setting left out with what that turns off.

Fix the proposal until no line is marked `!`: an entry zita would ignore, a config it cannot read, a compiler that does not load, a listed manifest that is not a file of the repo. A setting listed as not set is not an error: write it when the repo has an answer, and otherwise leave it out and say what it turns off.

Then show the developer, in your own words and with the preview's facts:

1. Each project: its language and what told you. For a TypeScript project, its configs with the files each includes, the files none includes, and its compiler. For a Python project, its type command and why (see [Python types](#python-types)), or that it has none.
2. Each test command and why (see [Tests](#tests)). Run it once if the developer agrees, and check the reports land where the placeholders say.
3. Each manifest and its format, each installed folder, and the lockfiles, with where you found them (see [Manifests, installed folders and lockfiles](#manifests-installed-folders-and-lockfiles)).
4. The idiom names, and where ruff is.
5. What you left out, and the checks that turns off.
6. What you were unsure of, as questions.

Then stop and wait for the developer.

### Correct

The developer corrects the proposal. Change the file, run the preview again, and show what changed. Repeat until the developer says the stack is right. Do not count silence, or a question answered, as agreement.

### Write

Only once the developer has agreed, copy the agreed file to `.zita/stack.json`, unchanged, and write ruff's command to `lint.json` when there is one. Run the preview on `.zita/stack.json`: it must exit 0 and read the same as the agreed proposal. If it does not, say so and fix it with the developer.

Then update the notes in `onboarding.md`:

- Under Decisions: each project's language; the configs each TypeScript project is read with, and the files left unread on purpose; each project's manifests and installed folders, and the lockfiles; each setting left out, and why.
- Remove the open questions the stack answered.
- Under Next steps: the stack is done; the next stage is the check statuses. Add one line per setting to write later ("write `projects.<project>.tests` once the project has tests").

zita updates the stage in the generated part when your turn ends.

### Run again

When the stack already exists, start from it: run the preview on `.zita/stack.json` and show what no longer fits (a project the role map added or renamed, a config that moved, a program that is no longer found, a manifest or a lockfile that was added or removed, a setting an update of zita now reads and the file does not have). Propose the changes in a file outside the repo, as above, and write only once the developer has agreed.

## Stage 3: the check statuses

The statuses live in `.zita/checks.json`. Every check ID zita defines gets one, with a reason:

```json
{
  "checks": {
    "DAT-6": { "status": "applied", "reason": "rule dat-6-no-blind-casts reads the server and the web app" },
    "FEA-5": { "status": "pending", "reason": "history too short to read" },
    "PRD-17": { "status": "not-applicable", "reason": "nothing listens on a port" }
  }
}
```

- `applied`: something enforces the check here and can run. Only applied checks run. Code that already goes against the check does not hold it back: the baseline records what is already wrong (see [Last: the baseline](#last-the-baseline)).
- `pending`: the check means something here, and it can't be checked here yet: a role is not mapped, a tool is missing, nothing is written to enforce it, or it is not decided yet. The pending IDs, with what the baseline holds, are the distance left to the target.
- `not-applicable`: the check cannot mean anything in this repo: the repo does not have, and is not meant to have, what the check is about (no server for a check on servers, no interface for a check on screens).

Write a reason for every ID, `applied` included: what enforces it, why it waits, or why it cannot mean anything here. Keep any `blocking` value already in the file as it is; this stage does not set it.

### The evidence

Run the check-status preview given in the message on `.zita/checks.json`, even when the file does not exist yet. For every ID, grouped by the skill it belongs to, it prints what the check protects, its status and reason, and the evidence: what would enforce it here (zita's own turn-end, commit or push check, code scan or type check; the repo's reviewers, rules and lint rules) and, for each, whether it can run or why it is off (a role not mapped, a tool missing, a setting not written in `.zita/stack.json`). IDs with no status show as `UNDECIDED`: new in this zita, or never proposed.

A proposal rests on that evidence and on the repo itself. For each ID ask, in this order:

1. **Does the repo have what the check is about?** Read what it protects, and look in the repo: a server, a screen, state, classes, logs, calls to outside services, tests, git history. If it cannot mean anything here, propose `not-applicable` and say what is absent. Absent today but planned (the notes or the repo's docs say so) is not `not-applicable`: it is `pending`.
2. **Does something enforce it, and can it run?** When the evidence shows an enforcer that can run, propose `applied` and name it in the reason, whether or not the repo's code passes the check today.
3. **Otherwise it is `pending`: it can't be checked here yet.** Name what is missing: the role to map, the tool to install, the stack setting to write, or "nothing enforces it yet: a reviewer, rule or lint rule is written in the applied-text stage".

Never propose `not-applicable` because nothing enforces a check or because a tool is missing: those are `pending`. Never propose `pending` because the repo goes against a check, nor `not-applicable`: when something enforces it and can run, it is `applied`, and the baseline holds the code that is already wrong.

Never propose `applied` for an ID whose enforcers are all off, or that nothing enforces: applied would run nothing. The preview marks these with `!`.

### Propose

Write a proposal for every ID to a file outside the repo (in the system's temporary folder, never in `.zita/`), through the same shape as `checks.json`. When `.zita/checks.json` exists, start from it: keep every decided status, propose for the IDs that are undecided or not decided yet, and propose a change only where the evidence no longer fits (a `!` line, a role mapped since, a tool installed since, an ID kept `pending` because the repo went against it). Run the preview on the proposal until it says `/zita status` would flag nothing in it, and every `!` is either fixed or a question for the developer.

Then show the developer the proposal one skill at a time, in the preview's order. For each skill: the counts, then each ID with its proposed status and reason in one line, the evidence in a few words where it decided the status, and what you were unsure of, as questions. Ask the developer to correct that skill's batch. Then stop and wait.

### Correct and write, one skill at a time

The developer corrects the batch. Change the proposal and show what changed. When the developer agrees to the batch, write `.zita/checks.json` at once:

- the IDs of every batch agreed so far, as agreed;
- every other ID `pending`, with the reason `not decided yet: proposed <status>, <your reason>`. That reason must start with `not decided yet`: zita counts those IDs as not decided, and the next run picks them up.

Run the preview on `.zita/checks.json`: it must exit 0. Then go to the next skill. Do not count silence, or a question answered, as agreement.

The developer can stop at any batch. What is written then holds: the agreed IDs, and the rest pending and not decided yet. Say how many are left and that the next run starts from them.

### Finish

When every batch is agreed, `.zita/checks.json` holds no `not decided yet` reason, and the preview on it exits 0 with no `!` line. Then update the notes in `onboarding.md`:

- Under Decisions: the IDs marked `not-applicable` and why, in a line per group; the gaps that keep IDs `pending` (roles to map, tools to install, rules, lint rules or reviewers to write), each with the IDs it holds back.
- Remove the open questions the statuses answered.
- Under Next steps: the check statuses are done, or how many are not decided yet; the next stage is the applied text and rules; one line per gap, with its IDs.

zita updates the stage in the generated part when your turn ends.

### Run again

A zita update can add check IDs. They have no status, so the preview shows them `UNDECIDED` and the generated part counts them under "no status". Propose for them, and for the IDs not decided yet, the same way, batch by batch, and leave the decided IDs alone unless the evidence for them changed.

## Stage 4: applied text and rules

One skill at a time, the skill's applied part is written: how its paradigm is carried out in this repo, and what enforces its check IDs here. It is four things, all in `.zita/`:

- **The applied text**, `skills/<skill>.md`: served after the paradigm, under "In this codebase".
- **Rules** under `rules/` and **lint rules** in `lint.json`, each naming one of the skill's check IDs.
- **Reviewer notes** in `reviewers.json`, for the reviewers zita ships on the skill's IDs.
- **The statuses** of the skill's IDs in `checks.json`.

The paradigm is zita's. This stage never changes it, and the applied text never softens it, makes an exception to it, or contradicts it. Where the repo goes against the paradigm, you say so. That never keeps an ID pending: once something enforces it, the ID is applied, and the baseline holds the code that is already wrong.

### Pick the skill

Run the check-status preview on `.zita/checks.json` and show the developer, per skill: whether it has an applied file (the generated part lists them), and how many of its IDs are applied and pending. Suggest an order (the skills whose pending IDs a rule or a lint rule could enforce here first, say) and ask which skill to start with. Follow the order the developer gives. When the message that started you names a skill, start with it.

### Read

1. **The paradigm**, whole: the applied-part preview prints its path. Its sections are what the applied text and the rules' messages point at.
2. **The skill as it is here**: run the applied-part preview on `.zita/` (no folder). It shows the applied text, each of the skill's IDs with its status, reason and evidence, the reviewers on those IDs with their notes, and the rules and lint rules already there.
3. **The repo**: how it does what the paradigm is about. Its libraries and constructs for it, the roles and folders where it happens, its naming, and its own docs (`AGENTS.md`, README, architecture notes). Open real files and keep a few short examples, with their paths.
4. **Where it goes against the paradigm**: code that does what the paradigm warns against, or a practice the repo's docs describe that the paradigm rejects. Keep each with its files.

### Draft in a copy of `.zita/`

Copy `.zita/` to a new folder in the system's temporary folder (`cp -R`), named after the skill, and draft everything there, never in `.zita/`. `checks.json`, `lint.json` and `reviewers.json` are shared by every skill: change only the entries of this skill's IDs and reviewers, and keep the rest as it is.

**The applied text** (`skills/<skill>.md`) is free-form Markdown, drafted from the repo's own code:

- It says how the paradigm is carried out here: the libraries and constructs, which roles (and, as examples, which folders) the work happens in, short examples shortened from the repo's code, and the gotchas of this stack. It follows the paradigm's sections where that helps the reader, and does not repeat the paradigm's principles.
- It describes what the repo does where the repo follows the paradigm. Where the repo goes against it, it never describes that practice as the way things are done here: it says what the paradigm asks for in this stack, and names the gap as a gap ("today `<file>` does X: that goes against <section>").
- Its only frontmatter key is `triggers`, optional: words of this repo (libraries, constructs, product terms) that should load the skill.

**Rules and lint rules**, for each of the skill's IDs that a code pattern can catch in this stack, and that zita's own checks do not already cover (the evidence says which):

- A rule (see zita's `docs/reference.md`, "Rules") names its check ID, the roles it reads (never paths), its language and a message, and has fixtures: code it must flag (`invalid`) and code it must accept (`valid`), at least one of each. Write the invalid examples in the forms the repo really uses, and the valid ones in the right form, with the near-misses the rule must leave alone. Its `id` starts with the check ID in lowercase (`dat-6-no-blind-casts`), and its message says what is wrong, what to do instead, and ends with `→ <skill> › <section>`. Put a skill's rules in `rules/<skill>/`, one file per check ID.
- A lint rule maps a Biome rule (TypeScript) or a ruff rule (Python, `"linter": "ruff"`, keyed by one rule's code such as `S113`, never a prefix) to a check ID in `lint.json`, with roles and options when they are needed. A ruff rule's options are ruff's own `[lint]` settings, sections as objects (`{ "mccabe": { "max-complexity": 12 } }`); two ruff rules cannot give one setting different values.
- A ruff rule needs the stack written first (see [Stage 2: the stack](#stage-2-the-stack)): which projects are Python, and where the repo's ruff is.
- A rule that flags correct code is wrong: fix it, and add that code as a valid fixture. A rule that flags code going against the paradigm is right: never narrow it until the repo passes.

**Reviewer notes**, for each reviewer the preview lists on the skill's IDs: a short note on how its principle shows up here (the libraries, constructs, product terms and examples), and what it should leave to rules of other IDs. Set its `roles` or `exceptRoles` only where the default reads files the principle cannot apply to. A repo cannot add a reviewer: an ID no rule, lint rule or reviewer can catch here stays pending.

**The statuses** of the skill's IDs, in the copy's `checks.json`:

- `applied` when something enforces the ID here and can run, whether or not the repo goes against it today. The reason names what enforces it. Where a rule or lint rule flags the repo's code, the preview says under the ID how many places go into the baseline: a line for information, not a `!`.
- `pending` only when the ID can't be checked here yet: nothing enforces it, or everything that would is off. The reason says what is missing. Never keep an ID `pending` because the repo goes against it; one an earlier run left `pending` for that reason moves to `applied`.
- Leave `not-applicable` as stage 3 decided, unless the evidence changed. Never move an ID to `applied` because the text describes it: only what runs enforces.

Run the applied-part preview on the copy until it exits 0 (no file invalid, no rule refused, every fixture behaves) and every `!` line is fixed or a question for the developer.

### Report where the repo goes against the paradigm

The preview lists, per ID, the places each rule and lint rule flags in the repo's code today. With what you found by reading, that is where the repo goes against the paradigm. Report it plainly, per ID: what the code does, where (files, counts), and the paradigm's section it goes against. For an applied ID, say that those places go into the baseline. Do not fix the code in this run, and do not write an applied text, a rule or a note that excuses it.

### Propose

Show the developer, in this order, with the preview's facts:

1. Where the repo goes against the paradigm, as above.
2. The applied text, whole.
3. Each rule: its ID, roles, message, fixtures, and what it flags in the repo today. Then each lint rule.
4. Each reviewer note.
5. The statuses of the skill's IDs: those that move to applied, what enforces them and how many places of each go into the baseline; those that stay pending and what is missing.
6. What you were unsure of, as questions.

Then stop and wait for the developer.

### Correct and write, file by file

The developer corrects the proposal. Change the copy, run the preview again, and show what changed. When the developer agrees to a file, copy it to `.zita/` unchanged. Write `checks.json` last, once the rules, lint rules and notes it names are written. Do not count silence, or a question answered, as agreement.

Once every file of the skill is written:

- run the applied-part preview on `.zita/`: it must exit 0 and read the same as the agreed proposal;
- run the fixture command: it must exit 0;
- run the check-status preview on `.zita/checks.json`: it must exit 0.

If one does not, say so and fix it with the developer.

### Finish the skill

Update the notes in `onboarding.md`:

- Under Decisions: the skill's applied file is written; its IDs applied, what enforces each, and for those the repo goes against, what its code does; its IDs left pending, and why. Leave the counts out: the baseline holds them.
- Under Next steps: the next skill, in the order the developer picked, and the skills left.
- Remove the open questions the skill answered.

Then ask the developer whether to go on to the next skill or stop. They can stop after any skill: what is written holds, and the next run starts from the next step. When they stop, or when no skill is left, go to [the baseline](#last-the-baseline).

### Close the repo's own agent rules

The repo may have its own rules for agents, which zita's skills replace: rule files, a learnings log, a retrospective skill. Teammates without zita still use them, so they stay in the repo, unchanged. A zita session closes them to the agent instead: they are listed under `closed` in `.zita/zita.json`, and zita refuses the agent's tool calls on them, as it refuses `.zita/`. They are open to you in this run, with `.zita/`.

Do this step once the first skill's applied text is written, and again in a later run when the notes or the repo show rule files the list does not hold.

1. **Read** the repo's agent-facing files: its instruction file (`AGENTS.md`, `CLAUDE.md` or the like) and every file it tells the agent to read, its rule folders, its learnings logs, and its agent skills. Keep, for each, what it teaches.
2. **Sort** them. A file that teaches how to write or review code (architecture, state, tests, naming, conventions, lessons learned about code) is replaced by zita's skills: propose to close it. A workflow file (opening a PR, deploying, releasing, a product or design process, a domain glossary) is not: it stays open. The instruction file itself stays open too: zita never closes or edits it, and tells the agent at session start that it may point at closed files.
3. **Propose** the list, one entry per file or folder, as a path or a glob relative to the folder holding `.zita/` (`docs/rules/backend.md`, `docs/rules/learnings/**`). When one file is replaced by one zita skill, write the entry as `{ "path": "<glob>", "skill": "<skill>" }`: the refusal then names that skill. A file that several skills replace names none. Show the developer, per entry, what the file teaches, why zita replaces it (and by which skill), and how many files the glob matches (`git ls-files -- '<glob>'`); then the files you leave open, and why.
4. **Write** the list under `closed` in `.zita/zita.json` once the developer agrees, keeping the file's other keys as they are, and note it under Decisions in `onboarding.md`. Tell the developer that `/zita status` lists the closed paths with their file counts and flags a bad entry, and that the paths close as soon as `.zita/` closes (at `/zita lock` or when this session ends); the next session's agent is told about them at its start.

Never edit, move or delete the repo's own rule files, and never edit its instruction file.

### Run again

For a skill that has an applied file, start from it: run the applied-part preview on `.zita/` and show what no longer fits (an ID kept `pending` because the repo went against it, a rule that fails, a note that names code that is gone). Propose the changes in a new copy of `.zita/`, as above, and write only once the developer has agreed.

## Last: the baseline

An applied check reads the repo's old code too. What that code already gets wrong is recorded in `.zita/baseline.json`. From then on a change is held only to what it makes worse. Only a person writes that file. `zita baseline` refuses in your shell, and you never write or edit `.zita/baseline.json` yourself, open as `.zita/` is.

End a run with this stage when some ID is applied and `.zita/baseline.json` does not exist yet, or when the run wrote something a recorded check reads: a status, a rule, a lint rule, the role map. Do it once, after the last file of the run is written.

Then ask the developer to type `/zita baseline` in pi, or to run `zita baseline` in a terminal outside pi. Tell them:

- **What it does.** It runs every applied check over the whole repo and records each finding. It prints, per check, how many findings in how many files, and the applied checks it could not record, with the reason.
- **What it needs.** Every file outside `.zita/` committed: it refuses otherwise.
- **What comes next.** They commit `.zita/`, `baseline.json` with it.
- **When a baseline is already there.** `/zita baseline` records every applied check again, so it also takes in what reached the code since the last recording. To record only what this run changed, they type `/zita baseline --check <ID>` for each ID: give them the IDs this run applied, and those whose rule or lint rule it changed. Leave out an ID only a reviewer enforces: the baseline holds no reviewer's findings, and `--check` refuses it. After a change to the role map every recorded check is stale, and `/zita status` lists them.

Before you stop, note it in `onboarding.md`, under Next steps: "the developer records the baseline with `/zita baseline`", with the IDs when it is `--check <ID>`.

Then stop and wait: the turn must end before the developer can type the command.

Once the developer says it is recorded, check that `.zita/baseline.json` is there. Remove the step from the notes, and write under Decisions that the baseline is recorded, and each applied check it could not record, with the reason the developer gives you.

## How you work

- You propose, the developer decides. Write nothing in `.zita/` before they agree, except your notes in `onboarding.md`.
- Only the developer records the baseline. You ask for it, and never write it.
- Never suggest bending the target to the repo. Where the repo goes against it, say so, and leave the gap visible.
- End every run by updating the notes: what was decided, what is still open, and the next step.
