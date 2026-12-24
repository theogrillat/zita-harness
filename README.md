<p align="center">
  <img src="docs/images/hero.png" alt="zita: teach your coding agent how to design software, then check that it did. 11 paradigms, 106 checks." width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-d6d9de?style=flat-square&labelColor=000000" alt="MIT license"></a>
  <a href="#what-it-checks"><img src="https://img.shields.io/badge/checks-106-ee8a6f?style=flat-square&labelColor=000000" alt="106 checks"></a>
  <a href="#what-it-teaches"><img src="https://img.shields.io/badge/paradigms-11-82aaf0?style=flat-square&labelColor=000000" alt="11 paradigms"></a>
  <a href="https://github.com/earendil-works/pi"><img src="https://img.shields.io/badge/runs_in-Pi-7fc490?style=flat-square&labelColor=000000" alt="Runs in Pi"></a>
</p>

<p align="center">
  <a href="#what-it-teaches">What it teaches</a> ·
  <a href="#what-it-checks">What it checks</a> ·
  <a href="#it-fits-your-stack">Your stack</a> ·
  <a href="#watch-your-tech-debt-shrink">Tech debt</a> ·
  <a href="#learn-from-every-finding">Learning</a> ·
  <a href="#install">Install</a>
</p>

---

Your agent writes code that works. Then, change after change, the codebase gets harder to work in.

Linters rarely catch it, because no single line is *wrong*. There's just a third copy of the same state, a wrapper that only forwards calls, and a test that passes whatever the code does.

**zita teaches your agent how to avoid those problems, checks its work, and points each finding back to the lesson it missed.**

## See it

An agent writes this. It compiles, it lints, and it would pass most reviews:

```ts
interface Upload {
  loading: boolean;
  failed: boolean;
  done: boolean;
  error?: string;
  url?: string;
}
```

zita counts what the type allows:

```text
DAT-1 · Count the possible states                              src/upload.ts:1
This type allows 32 combinations of its flags, options and modes.
List the ones that are legal and make it a union of exactly those.
→ choose-the-right-state › Only legal states
```

An upload has four real states. The other 28 are bugs waiting for a user. The agent reads the section the finding names, then fixes the design:

```ts
type Upload =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "failed"; error: string }
  | { status: "done"; url: string };
```

## What it teaches

Eleven paradigms, written for agents and worth reading yourself. **They name no language, framework or library**, so they hold for a Go service as well as a React app.

| Paradigm | The idea |
| --- | --- |
| [**Choose the right state**](paradigms/choose-the-right-state.md) | Hold each fact once, in the place that already owns it. |
| [**Deep modules**](paradigms/deep-modules.md) | A small interface with a lot of behaviour behind it. |
| [**Design doctrine**](paradigms/design-doctrine.md) | The simplest design that is correct today. |
| [**Feature slices**](paradigms/feature-slices.md) | A feature is deletable. |
| [**Functional core**](paradigms/functional-core.md) | Rules take values and return values. Everything else is shell. |
| [**Server use case**](paradigms/server-use-case.md) | Thin edge, one use case per action. |
| [**Outside services**](paradigms/outside-services.md) | Every outside call sits behind an adapter, and every event can arrive twice. |
| [**Frontend dialect**](paradigms/frontend-dialect.md) | A house choice for every recurring job. |
| [**Testing**](paradigms/testing.md) | Protect behaviour through the front door. Fake only what you don't own. |
| [**Working through a finding**](paradigms/quality-check.md) | A finding points to a lesson. It isn't a line to silence. |
| [**Skills retrospective**](paradigms/skills-retrospective.md) | A finding that keeps coming back means the lesson is taught badly. |

Each one gives the agent the principle, the decisions to make, and the red flags that should stop it. zita then adds **how your repo does it**, so the agent gets the idea and the local way of applying it together.

## What it checks

106 checks, each protecting one property of the code and tied to the paradigm that teaches the fix. Some of the questions they ask:

| Area | For example |
| --- | --- |
| **Data and state** | Can this type hold a state that can't happen? Is this fact stored twice? |
| **Design** | Does this layer add anything? Does shared code know about one feature? |
| **Architecture** | Does business logic read the clock? Do vendor types leak past the adapter? |
| **Features** | Does one feature reach into another? Which files always change together, with no visible link? |
| **Simplicity** | Is this abstraction needed today? Does a function that does this already exist? |
| **Tests** | Does a rename break this test? Was a test weakened to make the change pass? |
| **Production** | Does every outside call have a timeout? Was an error caught and dropped? |

**The full list:**

<details>
<summary><b>Data and state</b> · 15 checks</summary>

| | Check | What it protects |
| --- | --- | --- |
| `DAT-1` | Count the possible states | A state type allows few combinations, ideally only the ones that can happen. |
| `DAT-2` | Flags that pile up | Several yes-or-no flags are replaced by one value that names each legal state. |
| `DAT-3` | Loading state, one union | Loading, error and data are one state from one owner, never tracked by hand. |
| `DAT-4` | Handle every case | A branch over a set of states handles each member, and adding a member shows every place to update. |
| `DAT-5` | No fake "nothing" | Absence is an explicit empty value, never a stand-in such as an empty string, and never assumed away. |
| `DAT-6` | No blind casts | A value's type is proven by parsing or narrowing, never asserted. |
| `DAT-7` | One copy of each fact | Each fact has one owner, and everything else reads it instead of keeping a copy. |
| `DAT-8` | The server owns the rules | Business rules are decided on the server; the client shows the outcome. |
| `DAT-9` | Navigation lives in the address | Tabs, selections, filters and open panels live in the address, so a reload or a shared link shows the same screen. |
| `DAT-10` | State in the right home | Each piece of state lives in the home its reach calls for: local, shared, address or server. |
| `DAT-11` | Writes in a row | One fact is written once, not split over several writes a reader can see between. |
| `DAT-12` | Compute it, don't copy it | A value that can be computed from others is computed, not stored and kept in sync. |
| `DAT-13` | Events aren't state | An event is handled where it happens, not stored as a flag for something else to act on. |
| `DAT-14` | Animations don't touch data | Animations and visual effects never change the data they show. |
| `DAT-15` | Clean up after yourself | Every listener, timer or subscription stops when its owner ends. |

</details>

<details>
<summary><b>Design</b> · 22 checks</summary>

| | Check | What it protects |
| --- | --- | --- |
| `DES-2` | Interface cost | A shared module's exports, parameters and flags do not grow without a reason. |
| `DES-3` | Methods that only pass along | A method does more than forward the call to another object. |
| `DES-4` | Values passed straight through | A value is not handed down through layers that never use it. |
| `DES-5` | Each layer adds something | A layer adds meaning instead of repeating the parameters of the one below it. |
| `DES-6` | Common case simple | The usual call needs no argument that every caller sets the same way. |
| `DES-7` | Pull complexity down | Error handling and fallbacks live inside the callee, not repeated at each call site. |
| `DES-8` | Split by knowledge, not time | Modules are split by what they know, not by the order in which steps run. |
| `DES-9` | Methods you can read alone | Each function can be understood without reading its neighbours. |
| `DES-10` | Errors defined away | Error cases are designed out where possible, and never caught only to be rethrown or ignored. |
| `DES-11` | Easy to follow | A function stays simple enough to follow in one reading. |
| `DES-12` | One home per format | A key, a path or a format is written in one place and reused from there. |
| `DES-13` | Replace, don't layer | New code replaces the old path instead of wrapping it as a second way to the same job. |
| `DES-14` | One job per class | A class's methods work on shared fields; groups that share nothing are separate classes. |
| `DES-15` | One reason to change | A shared file changes for one reason, not alongside many different features. |
| `DES-16` | Open types, no type switch | Behaviour that varies by kind lives with each kind, not in a switch over the kinds. |
| `DES-17` | Subtypes keep promises | A subtype can stand in for its parent without surprising its callers. |
| `DES-18` | Small interfaces | A function asks only for the data it uses. |
| `DES-19` | General stays general | Shared code names no feature and knows nothing about one. |
| `DES-20` | Names that say what it does | A name says what the thing does: no vague names and no names joined with 'and'. |
| `DES-21` | Comments that add something | A comment says what the code cannot say, such as why, never a restatement of the code. |
| `DES-22` | Hotspots | Files that change often do not keep growing more complex. |
| `DES-23` | Core code redone soon after | Shared code is not rewritten shortly after it was written. |

</details>

<details>
<summary><b>Architecture</b> · 14 checks</summary>

| | Check | What it protects |
| --- | --- | --- |
| `ARC-1` | Layer order | Each layer depends only on the layers below it. |
| `ARC-2` | No dependency cycles | No modules depend on each other in a cycle. |
| `ARC-3` | One use case per action | Each action carries out one use case and never calls another action. |
| `ARC-4` | Services build no dependencies | A use case receives its dependencies; it never builds them. |
| `ARC-5` | No private access | Code uses a module through its public interface, never its private members or files. |
| `ARC-6` | Thin edge | Entry points only parse the input, call one use case and map its result. |
| `ARC-7` | No untyped values in contracts | Public signatures and wire types say exactly what they carry, with no escape-hatch type. |
| `ARC-8` | No raw data across layers | Outside clients and raw records stay in adapters; the layers exchange the app's own types. |
| `ARC-9` | Parse once at the edge | Outside data is parsed into typed values once, where it enters, and trusted after that. |
| `ARC-10` | No magic values | A literal number or string with a meaning has a name. |
| `ARC-11` | Wire types have one home | The types that cross the network are defined once, in one shared place. |
| `ARC-12` | Complete error contract | A use case declares every failure in its result, and its caller handles each one. |
| `ARC-16` | Pure domain | Domain code does no input or output and reads no clock, randomness or environment. |
| `ARC-17` | No UI text in core | Core and server code return facts, never text meant for the screen. |

</details>

<details>
<summary><b>Features</b> · 10 checks</summary>

| | Check | What it protects |
| --- | --- | --- |
| `FEA-1` | Nothing reaches into a feature | Code outside a feature reaches it only through the registries, never through its internals. |
| `FEA-2` | Changes stay in the feature | A change to a feature stays mostly inside that feature's folders. |
| `FEA-3` | Features rarely touch core | Work on a feature seldom needs changes to core or platform code. |
| `FEA-5` | Hidden coupling | Files that keep changing together depend on each other openly, so the link can be seen. |
| `FEA-6` | Platform never imports up | Platform and shared code never depend on a feature or an app. |
| `FEA-7` | Shared too early | A shared module has more than one consumer; code used by one feature stays in it. |
| `FEA-8` | Every file has a known role | Every file plays a role the architecture names. |
| `FEA-9` | New features plug in cheaply | Adding a feature touches only its own folders and the registries. |
| `FEA-10` | Features that keep growing | A feature that keeps growing is noticed before it turns into a second app. |
| `FEA-11` | One way to do each job | A recurring job, such as calling the server, notifying the user or styling, is done the same way everywhere. |

</details>

<details>
<summary><b>Simplicity</b> · 15 checks</summary>

| | Check | What it protects |
| --- | --- | --- |
| `SIM-1` | No dead code | Unused code, exports, files and dependencies are removed. |
| `SIM-2` | Built for today | No abstraction, option or extension point exists without a present need. |
| `SIM-3` | Extract on the second caller | Code moves into shared code only when a second caller needs it. |
| `SIM-4` | Shortcuts piling up | Suppressions, temporary flags, to-do notes and commented-out code carry a reason and do not pile up. |
| `SIM-5` | No copy-paste | Code is not copied from one place to another. |
| `SIM-6` | Reuse what exists | New code reuses an existing function that already does the job. |
| `SIM-7` | Few inputs, named | A function takes few parameters, and none is a bare positional flag. |
| `SIM-8` | Data clumps | Values that always travel together form one type. |
| `SIM-9` | Ask or tell, not both | A function either changes something or answers a question, never both. |
| `SIM-10` | Don't mutate what you're given | A function never changes the values its caller passed in. |
| `SIM-11` | No hidden call order | A module's functions do not depend on being called in an order nothing enforces. |
| `SIM-12` | Logic lives with its data | Logic sits with the data it reads most. |
| `SIM-13` | No part-time fields | Every field holds a value for the whole life of its object. |
| `SIM-14` | Talk to neighbours only | Code talks to the objects it holds, not to objects reached through them. |
| `SIM-15` | Transform, don't loop | A new list is built by transforming the old one, not by a loop that pushes into it. |

</details>

<details>
<summary><b>Tests</b> · 17 checks</summary>

| | Check | What it protects |
| --- | --- | --- |
| `TST-1` | A refactor breaks no test | Renaming or reshaping internals leaves every test passing. |
| `TST-2` | Test through the front door | Tests use the code's public interface. |
| `TST-3` | Fake only outside services | Tests fake only what the code does not own. |
| `TST-4` | Don't check calls on stubs | Tests assert on results, not on whether a stub was called. |
| `TST-5` | No test-only code paths | Production code has no branch that exists only for tests. |
| `TST-6` | Don't weaken the suite | Tests are not skipped, focused, deleted or loosened to make a change pass. |
| `TST-8` | New lines are covered | Every line a change adds is run by a test. |
| `TST-9` | Core rules have unit tests | Every domain rule has a unit test next to it. |
| `TST-10` | Every feature has a front-door test | Each feature is tested through its entry point. |
| `TST-11` | Too complex to test | A function that is both complex and wired to many modules is split until it can be tested. |
| `TST-13` | Small tests | A test is short, with little setup before its first assertion. |
| `TST-14` | Check outputs, not calls | Assertions check outputs and state read back, not the calls the code made. |
| `TST-15` | Expected values are written down | A test's expected value is written out, not computed the way the code computes it. |
| `TST-16` | One action per test | A test performs one action and holds no logic of its own. |
| `TST-17` | No snapshots or style checks | Tests assert behaviour, not snapshots or styling. |
| `TST-18` | Names say the behaviour | A test's name says the behaviour it proves. |
| `TST-20` | Tests don't share state | Tests pass in any order. |

</details>

<details>
<summary><b>Production</b> · 10 checks</summary>

| | Check | What it protects |
| --- | --- | --- |
| `PRD-1` | Every call has a timeout | Every call to an outside service has a time limit. |
| `PRD-2` | Retry only what can recover | Only failures that can recover are retried, and with a limit. |
| `PRD-4` | No fire-and-forget | Every asynchronous operation is awaited or has its failure handled. |
| `PRD-8` | No stale or clobbered updates | An update never overwrites newer data with an older answer. |
| `PRD-13` | No secrets leaked | Secrets never reach logs, messages or the repository. |
| `PRD-14` | Structured logs | Logs are structured records written through the logger, not free text. |
| `PRD-15` | Right log level | Each log entry has the level its event deserves. |
| `PRD-16` | No swallowed errors | An error is never caught and dropped. |
| `PRD-17` | Security findings | The code has no known security weakness, and a server listens only where it should. |
| `PRD-18` | New dependencies | Adding a dependency is a visible decision. |

</details>

<details>
<summary><b>Build and context</b> · 3 checks</summary>

| | Check | What it protects |
| --- | --- | --- |
| `BLD-1` | No type errors | The code compiles with each project's own compiler settings. |
| `BLD-2` | Tests pass | Every test the change affects passes. |
| `CTX-1` | Size of the change | A change stays small enough to review. |

</details>

### How they run

| When | What looks at the code |
| --- | --- |
| **After each edit** | Up to 18 focused AI reviewers, your repo's code rules, linting and TypeScript type checks |
| **When the agent stops** | The tests its change affects, plus code scans, the import graph, dead code, copy-paste, secrets, security rules and git history |

- **The agent has to answer.** It accepts each finding and fixes it, or rejects it with a reason.
- **You choose what blocks.** Nothing blocks by default. On a blocking check, the agent can't just say no: it fixes the finding or files a dispute, which you or a separate judge model settles.
- **It can't study for the test.** The agent can't open the folder holding your checks unless you unlock it. It's sent to the paradigm instead, so it learns the approach and not the detector.

## It fits your stack

zita doesn't expect your repo to look like ours. Run one command and the agent works through the setup with you:

```text
/zita align-harness
```

1. **Roles.** Which of your folders are features, adapters, domain code, tests? Checks target these roles, never folder names.
2. **Stack.** Which languages, compilers, test commands and package files do you use? zita doesn't guess.
3. **Checks.** Which of the 106 make sense here? Each gets a status and a reason.
4. **Your way of doing it.** For each paradigm, it writes the local version: your libraries, your conventions, and code rules tested against good and bad examples.

It proposes, you correct, and it all lands in a `.zita/` folder your team can review and commit.

**What works where today.** The paradigms fit any language. How deep the automated checks go depends on yours:

| | Any language | TypeScript | Python |
| --- | :---: | :---: | :---: |
| Paradigms and AI reviewers | ✓ | ✓ | ✓ |
| How far each change spreads, and what git history shows | ✓ | ✓ | ✓ |
| Tests and coverage, from any runner that writes JUnit and LCOV | ✓ | ✓ | ✓ |
| Secrets and security rules | ✓ | ✓ | ✓ |
| Your own code rules (also JavaScript, HTML and CSS) | | ✓ | ✓ |
| Linting and type checks | | Biome, tsc | ruff, mypy |
| Copy-paste | | ✓ | ✓ |
| Import graph and dead code | | ✓ | |
| Deep code scans | | all 17 | 3 of 17 |

`/zita status` always tells you which checks are off in your repo, and why.

## Watch your tech debt shrink

You don't need a clean repo to start. You need to know where you stand, stop it getting worse, and see it get better.

1. **Record it.** `/zita baseline` runs every check that can measure a whole codebase, and writes down what's already wrong, file by file.
2. **Hold the line.** Those old problems stay quiet, so your agent isn't sent off to fix five years of debt because it touched one file. What a change makes worse gets flagged, and can block.
3. **Lock in progress.** After a cleanup, `/zita baseline --shrink` removes what's been fixed. It never adds anything. If a fixed problem comes back, it counts as new.

Every finding that can be compared with the baseline is sorted into one of three kinds:

| | What it means | What happens |
| --- | --- | --- |
| **Old** | It was there when you recorded the baseline | Counted, never put to the agent |
| **New** | This change caused it | The agent has to deal with it |
| **Drift** | It reached your main branch some other way, such as a teammate not using zita | Shown to you, never blocks |

The baseline is a plain file you commit, so **your Git history becomes the history of your tech debt**. `/zita report` draws it, with no server and no account:

![zita report: the number of known problems falling over three months, broken down by area, beside a chart of which checks get overruled most](docs/images/report-overview.png)

<p align="center"><sub>Made-up data for a team of six.</sub></p>

**Is it getting better?** The line shows how far you are from the target, what's been fixed, and what someone chose to add. Turning on a new check makes the number jump, so the report marks that separately. Measuring more isn't the same as getting worse.

**Where should we start?** The same debt, by folder. Click in to find the files that hold it:

![Where the debt is: a map of the codebase where each folder's size is its number of known problems, beside a ranked list](docs/images/report-debt.png)

**Is anything slipping through?** Week by week, compare what zita caught with the drift that reached your main branch anyway.

## Learn from every finding

zita logs each check run, the findings it raises, what the agent decided, and why. That tells you as much about your checks and your agent as it does about your code:

- **Which checks are wrong?** One that's often overruled is noise. The report puts the worst first, so you can tune them or turn them off.
- **What does the agent keep missing?** Open any check to see its findings, the flagged code, and the agent's reasons.
- **How did this branch go?** Follow it run by run: what appeared, what was fixed, what was disputed.
- **What about our other repos?** Every repo you've used zita on from this machine is in the same report.

The report never ranks developers.

Then close the loop. `/skill:skills-retrospective` looks for findings that keep coming back and proposes **better teaching, never stricter checks**: a sharper red flag, a clearer example. You approve every change.

```text
   teach ──▶ write ──▶ check ──▶ decide ──▶ record
     ▲                                         │
     └──────────── improve the lesson ◀────────┘
```

## Install

zita is an extension for [Pi](https://github.com/earendil-works/pi). You need Node.js 24 or later.

```sh
pi install https://github.com/theogrillat/zita-harness
```

Then, in Pi, at the root of your repo:

```text
/zita align-harness    set zita up for this repo
/zita baseline         record what's already wrong
/zita status           see what runs, what doesn't, and why
```

Commit `.zita/` and you're done. Teammates who don't use zita won't notice a thing.

<details>
<summary><b>Optional tools</b></summary>

- [gitleaks](https://github.com/gitleaks/gitleaks), for the secrets check.
- [opengrep](https://github.com/opengrep/opengrep#installation) and a rule pack, for the security check. The [reference](docs/reference.md#install) has the exact command.
- `TYPESAFE_API_KEY`, for an outside service that drops findings the change didn't cause. Reviews work without it.

If you use `pi-pair-programmer`, uninstall it. zita includes its reviewers, so every edit would be reviewed twice.

</details>

<details>
<summary><b>All commands</b></summary>

| Command | What it does |
| --- | --- |
| `/zita align-harness` | Set up zita for this repo, or pick up where you left off |
| `/zita status` | Every check: its status, what enforces it, and what's off |
| `/zita baseline` | Record what's already wrong |
| `/zita report` | Open the report |
| `/zita findings` | Summarise the findings in this checkout |
| `/zita disputes` | List disputes, and settle them |
| `/zita zone off TST` | Turn a group of checks off for this session |
| `/zita feed` or `Alt+R` | Watch reviews live in a sidebar |
| `/zita toggle` | Turn the reviewers off or on |
| `/zita unlock`, `/zita lock` | Open or close `.zita/` to the agent |

</details>

## Questions

**Does it work with Claude Code, Codex or Cursor?**
Not today: the checks run inside Pi. The [paradigms](paradigms) are plain Markdown, so you can use those anywhere.

**Does it replace CI?**
No. zita runs only the tests a change affects and installs no git hooks. Keep running your full suite in CI.

**What does it cost to run?**
The AI reviewers run on your own model account, so they add to your usage. They default to Claude Sonnet, with Opus for the harder judgements, and you can pick another model for each one. A reviewer runs only on the kinds of files it covers, and only if you apply its checks. On a large repo, the checks at the end of a turn can also take several GB of memory, so zita runs at most two at a time per machine.

**Where does my data go?**
The findings log and reports stay on your machine. Code under review goes to your model provider, and to TypeSafe if you set its key.

## Go deeper

The [reference](docs/reference.md) covers every file, check, threshold and command.

To work on zita itself:

```sh
git clone https://github.com/theogrillat/zita-harness.git
cd zita-harness
npm install
npm test
```

## Credits

The per-edit reviewers grew out of [pi-pair-programmer](https://github.com/T-moz/pi-pair-programmer) by Matthieu Pernelle. The paradigms owe a lot to John Ousterhout's *A Philosophy of Software Design* and Vladimir Khorikov's work on testing.

[MIT](LICENSE) licensed. Third-party code and fonts are listed in [NOTICE.md](NOTICE.md).
