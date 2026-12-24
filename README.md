# zita

**Give your coding agent a standard to work toward, not a backlog to fix.**

zita is an extension for [Pi](https://github.com/earendil-works/pi). It teaches the agent how your repo is built, checks its changes while it works, and records existing problems so you can start using it on a codebase that isn't clean yet.

[Quick start](#quick-start) · [How it works](#how-it-works) · [Commands](#commands) · [Full reference](docs/reference.md)

![zita report showing a falling baseline and the checks that are most often overruled, using synthetic data](docs/report-preview.png)

*`/zita report` shows whether the repo is getting closer to its target and which checks get overruled most often. This preview uses synthetic data.*

## Quick start

**1. Install the extension.** You need Git, Node.js 24+, and [Pi](https://github.com/earendil-works/pi).

```sh
git clone https://github.com/theogrillat/zita-harness.git
cd zita-harness
npm install
pi install "$PWD"
```

`npm install` builds the extension. To try it without installing, run `pi -e /absolute/path/to/zita-harness`. If you already use `pi-pair-programmer`, remove it to avoid reviewing each edit twice.

**2. Set up a repo.** Open Pi at the root of the repo you want zita to check and run:

```text
/zita align-harness
```

The guided setup maps your folders, reads your stack, and helps you choose which checks apply. It also writes repo-specific examples for zita's skills. You can stop and resume the setup later.

**3. Record what you already know about.** With your code committed, run:

```text
/zita baseline
```

Review and commit `.zita/` so the team shares the setup and baseline. Start with checks that report findings, then make the ones you trust blocking. Teammates without zita installed can keep working as before.

## How it works

| | What zita does |
| --- | --- |
| **Before the edit** | Gives Pi skills on topics like state ownership, feature boundaries, and testing. Each skill pairs a principle shipped with zita with your repo's own examples in `.zita/skills/`. |
| **After the edit** | Runs the enabled model reviewers, rules, lint, and TypeScript type checks. |
| **At the end of a turn** | Checks the branch's changes, runs configured related tests, and applies broader code, history, and tool checks. That's also when configured Python type checks run. |

**Existing debt isn't a to-do list for the agent.** zita compares findings against both the baseline and the branch's starting point. For example, an oversized interface already in the baseline can stay as it is. Add another method and zita can flag the increase. If that check is blocking, the agent has to fix the finding or dispute it with a reason. A person or, for eligible findings, a separate judge model can settle the dispute.

**The repo decides what applies.** `.zita/stack.json` declares the projects and their tools; `.zita/checks.json` says which checks run and which can block. Without a valid `.zita/zita.json`, zita stays off. It installs no Git hooks and doesn't run full test suites. Keep CI as the merge gate.

## Commands

| In Pi | Use it to |
| --- | --- |
| `/zita status` | See which checks run, what enforces them, and what's missing. |
| `/zita align-harness` | Start or resume repo setup. |
| `/zita baseline` | Record existing findings for measurable checks. |
| `/zita feed` or `Alt+R` | Open the live review feed. |
| `/zita disputes` | List disputes and see how to uphold or waive one. |
| `/zita findings` | Read a summary for this checkout. |
| `/zita report` | Open an HTML report of findings across local repos. |

The [reference](docs/reference.md) covers the full check catalog, `.zita/` files, CLI commands, and optional tools such as gitleaks and OpenGrep. Reports and logs stay on your machine, in `~/.pi/agent/zita/` by default. Model-based reviews use configured Pi model providers; the optional `TYPESAFE_API_KEY` enables a separate service to filter out findings the change didn't cause.

## Develop

```sh
npm install
npm run typecheck
npm test
```

## License

zita is licensed under the [MIT License](LICENSE).

The per-edit reviewers are adapted from [pi-pair-programmer](https://github.com/T-moz/pi-pair-programmer) by Matthieu Pernelle. See [NOTICE.md](NOTICE.md) for third-party code and font licenses.
