# Skills retrospective

A finding that keeps coming back means a skill teaches its approach badly. This retrospective finds those sections and sharpens them: a clearer red flag, a gotcha, a clearer example, or a new line in the repo's own guidance. It never makes a check stricter to compensate for a skill that teaches poorly.

Only a person starts it. It is conversational: present what you found and wait for the user at every decision point. Nothing changes without explicit approval.

## Gather

Collect the signals since the last retrospective:

1. **Check findings.** The log of what the checks found, since the date of the last retrospective: errors by skill section and by check, counted by the runs that saw them and the files they were in, and the checks that never came up.
2. **Reviewer findings.** What the reviewers flagged, and what was accepted or rejected.
3. **Per-edit findings.** The log misses what was caught and fixed during a turn. Say that this signal is missing, and ask the user which per-edit blockers they saw most.
4. **Learnings.** Every recorded learning.

Then group every signal by the **skill section it follows from**. A finding names its section; use your judgement for the rest. Keep themes seen in at least two separate changes.

Present a table: **Skill › Section · Theme · Evidence (checks, counts, dates) · Status**, where status is `taught` (the section already shows it clearly), `weak` (it covers it but the agent still misses it) or `missing` (no section teaches it). Say when a recent design change made an old theme obsolete. Then wait for the user.

Also list, separately:

- **Checks that never fire.** Either the skill works, or the check is broken. Say which you think it is and why.
- **Checks that fire and get overruled.** A threshold that is a guess shows up here first.

Done when every signal sits under one section or is marked obsolete, and the user has seen the table.

## Improve the approach

For each `weak` or `missing` theme, propose the smallest change to the skill that would have prevented it, in this order of preference:

1. **A sharper red flag:** the symptom the agent should have recognised, paired with the move.
2. **A gotcha:** the trap, the bug it caused, and the fix, written as it happened.
3. **A clearer example:** a short illustrative snippet that shows the approach. Never a pointer to a real file: skills name no code that can change.
4. **A line in the repo's own guidance** (reach for this, not that), only when the miss is the mainstream default the agent keeps writing.
5. **A new section**, only for a `missing` theme no section can absorb. Findings point at sections by name, so a new or renamed section is also a change to what points at it.

A skill has two parts: the way of thinking, shared by every codebase, and how it is done in this one. A miss that comes from this codebase's constructs is fixed in how it is done here. A miss in the way of thinking is proposed as a change to the shared part, never patched locally.

Write each proposal as the exact text and its target file. A current fact (a threshold, a list of services, a file layout) goes into the code, a tool config or the repo's own guidance, never into a skill. Prefer editing or merging what exists over adding.

Present skill edits and learning promotions separately. Wait for explicit approval of **each** change before editing.

Done when every `weak` and `missing` theme has an approved change, a rejected one, or a reason it needs no change.

## Apply

Apply only the approved changes. Then check that every finding still points at a skill section that exists.

A theme fixed in a skill needs no learning entry; the skill diff is its record. Record only a genuinely situational observation as a learning.

Commit when the user asks.

Done when the approved changes are applied and the section references still resolve.

## Purge learnings

After the user approves a purge review, treat every learning entry:

- **Promoted:** a skill or the repo's own guidance now teaches it. Remove the entry; the skill is the source of truth.
- **Redundant:** a skill section already taught it. Remove it.
- **Obsolete:** its tool, pattern or path no longer exists. Remove it.
- **Situational and still true:** keep it.
- **Undecided:** ask the user to keep it or promote it into an approved skill change.

Before applying, present the removals, the entries kept and the candidate promotions.

Done when every entry is removed, kept, or promoted with approval.

## Finalize

Report what changed: the skill sections edited, the learnings removed, and any decision still open. Note the date, so the next retrospective knows where to start reading the findings log.
