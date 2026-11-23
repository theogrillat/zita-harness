# zita

One pi extension that brings a codebase to a fixed architecture and quality target.

Work is tracked in Linear, in the "Engineering harness" project.

## Install

zita is a pi package. It runs on Node 24 or later and needs no Bun.

```bash
git clone git@github.com:theogrillat/zita-harness.git
cd zita-harness && npm install    # `prepare` builds dist/
pi install "$PWD"
```

To try it for one run without installing: `pi -e /path/to/zita-harness`.

## When zita is on

zita looks for a `.zita/` directory from the session's working directory up to the git root. The nearest one wins.

| Situation | zita |
|---|---|
| Not inside a git repo | off |
| No `.zita/` up to the git root | off |
| `.zita/zita.json` missing or invalid | off, and `/zita` names the file and the problem |
| `.zita/zita.json` valid | active |

When zita is off it does nothing and says nothing, unless you run `/zita`. A teammate without zita installed sees no change from a committed `.zita/`.

`.zita/zita.json` is strict JSON. Unknown keys are rejected:

```json
{ "version": 1 }
```

zita writes nothing inside the repo.

## `.zita/` is closed to the agent

An agent that can read the rules and thresholds writes code for the detector. So any tool call that names a path under an existing `.zita/` is refused:

- a path argument of any tool (`path`, `paths`, `file`, `cwd`, ...), including tools other extensions add; a glob is judged by the part before its first wildcard;
- a word in a command or a script (`bash`, `codemode`), read from the working directory and from every folder the text moves into with `cd`.

The refusal tells the agent to load the skill the finding names, and to dispute a finding that looks wrong.

`.zita/` opens only through a command the developer runs. zita gives the agent no tool, and the open state lives in memory for that session only. A session that had `.zita/` open should not go on to product work.

Known limits: a search over the whole repo still shows matching lines, and a command can be written to get around the guard (a wildcard inside the folder name, for example). It stops an agent that goes looking; it is not a sandbox. A command with `.zita/` in it is refused even when the path only appears in a message.

## Commands

- `/zita`: says whether zita is active here and which `.zita/` it found.
- `/zita unlock`: opens `.zita/` to the agent for this session.
- `/zita lock`: closes it again.
- `/zita align-harness [args]`: opens `.zita/` for this session and starts the `align-harness` skill.

## Develop

```bash
npm install
npm test          # builds dist/, then runs the vitest suite
npm run typecheck
```

`test/extension.test.ts` and `test/closed.test.ts` drive the extension through a fake pi API against temporary repos. `test/pi-smoke.test.ts` installs the built package into a throwaway pi agent dir (`PI_CODING_AGENT_DIR`) with `pi install`, then runs a real pi in RPC mode and sends `/zita`. One test also loads `test/fixtures/scripted-model.ts`, a scripted model that makes tool calls on `.zita/`, to check the refusal and the unlock in a real session. Your own pi settings are not touched.
