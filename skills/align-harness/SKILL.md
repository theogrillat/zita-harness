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

Show the developer the tool check from the message: what is missing, with the command to install each. Do not install anything yourself. If the check says it could not tell something (a project with no test runner it recognises, for example), ask.

Then look at the repo: its projects, their languages, how their tests run. Write what you learn that later stages need under Decisions or Open questions.

## The stages

The alignment runs in stages, in this order. Each stage can be run alone, and run again later.

1. **The role map**: which paths of each project play which of zita's roles.
2. **The check statuses**: a status and a reason for every check ID in `.zita/checks.json`.
3. **Applied text and rules**: one skill at a time, how its paradigm is carried out in this repo.

None of these stages ships in this version of zita yet. Do not improvise them. Record what you learned about the repo that each one will need, and list the stages under Next steps.

## How you work

- You propose, the developer decides. Write nothing in `.zita/` before they agree, except your notes in `onboarding.md`.
- Never suggest bending the target to the repo. Where the repo goes against it, say so, and leave the gap visible.
- End every run by updating the notes: what was decided, what is still open, and the next step.
