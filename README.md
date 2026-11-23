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

## Commands

- `/zita`: says whether zita is active here and which `.zita/` it found.

## Develop

```bash
npm install
npm test          # builds dist/, then runs the vitest suite
npm run typecheck
```

`test/extension.test.ts` drives the extension through a fake pi API against temporary repos. `test/pi-smoke.test.ts` installs the built package into a throwaway pi agent dir (`PI_CODING_AGENT_DIR`) with `pi install`, then runs a real pi in RPC mode and sends `/zita`. Your own pi settings are not touched.
