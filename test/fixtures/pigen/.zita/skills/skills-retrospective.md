## Where the signals are in pigen

1. **Check findings:** run `bun run findings`, with `--since=<date of the last retrospective>`. It reads `.quality/findings.jsonl` and gives errors by skill section and by check, counted by the runs that saw them and the files they were in, and the checks that never came up.
2. **Reviewer findings:** what pi-pair-programmer flagged (`/pair-feed`, `/pair-stats`), when it is in use.
3. **Learnings:** every entry under `docs/harness/learnings/`.

## Where the changes go in pigen

- The repo's own guidance is the dialect table in `AGENTS.md` (✅ reach for / ❌ not).
- Rule and scan messages point at sections by name.
- After applying, run `bun run test:rules`: it fails when a rule or a scan points at a skill section that no longer exists.
