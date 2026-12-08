# Working through a finding

A finding is a pointer to a skill section, not a line to silence. Fix it **by the approach it names**, never by the detector.

## Read

A finding has four parts: the check's ID, what is wrong, where, and the skill section whose approach fixes it. Read all four before touching code:

```text
<ID> · <what is wrong> (<file>:<line>) → <skill> › <section>
```

1. **Group the findings by skill section.** Several findings under one section usually have one cause; fix the cause.
2. **Load the skill and read the section** the finding names. If the skill is already loaded, re-read that section anyway.
3. **Fix it the way the section shows.** Change the shape of the code, not how the code looks to whatever flagged it.

A finding is accepted or rejected, with a reason. Accept it and fix it, or reject it when it is wrong. Never reject one because it is inconvenient. A rejected finding goes in the report as suspected wrong, with the reason. A finding marked blocking cannot be rejected: fix it, or dispute it when it is wrong.

## Fixing, not passing

The fix is the approach. These moves make a finding go away without making the code better, and each one is a reason to go back to the section:

| Move                                                                 | What to do instead                                                                          |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Add a comment or a setting that silences the check                  | Apply the section. A suppression needs the user's approval and its reason on the same line. |
| Add a cast to quiet a type error                                     | Fix the types the error names.                                                              |
| Move logic into a registry or a wrapper to clear an import finding   | Use the shared module or the argument the section describes.                                |
| Copy shared code into the feature to clear a coupling finding        | Import it.                                                                                  |
| Split a function into pieces only to make it look simpler            | Pull the complexity down, or give the module one job.                                       |
| Delete, skip or loosen a test to get green                           | Keep the test; fix the code, or ask the user if the behaviour really changed.               |
| Assert on a log line or a call so a test notices more                | Add the case whose result changes.                                                          |
| Read how the finding was produced, to learn what would pass          | Read the skill section. The approach is the answer, not the detector.                       |
| Commit or push around a finding                                      | Fix it, or ask the user.                                                                    |

Any finding may be wrong, a blocking one included. A finding that looks wrong is reported to the user under **Suspected wrong**, never suppressed.

## Report

End with a short report:

- **Fixed:** each finding fixed, with the section applied.
- **Remaining:** each finding left, with its line, section and reason.
- **Suspected wrong:** the finding, the line, why.

Done when the report lists every finding in exactly one bucket.
