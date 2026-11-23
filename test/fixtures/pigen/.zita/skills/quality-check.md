---
triggers: a message that ends with "→ skill › Section", biome-ignore, @ts-expect-error
---
- pigen's checks print a finding as `<ID> · <what is wrong> (<file>:<line>) → <skill> › <section>`, and the per-edit blockers end with `→ skill › Section`.
- Reviewer findings come from pi-pair-programmer.
- The suppressions here are `biome-ignore` (lint) and `@ts-expect-error` (types). With the user's approval, the reason goes on the same line.
