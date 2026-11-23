# Design doctrine

How designs are judged: **the simplest design that is correct today.**

Every layer is a cost paid on every future change. Judge a design by what it does for the code that exists today, and by how cheaply it can be changed or deleted tomorrow.

Five approaches, one per section below:

| Approach                          | One line                                                             |
| --------------------------------- | -------------------------------------------------------------------- |
| **Build for today**               | Add something only when something breaks without it.                 |
| **Best design over blast radius** | Pick the right design; diff size is not a cost.                      |
| **The server owns the truth**     | The side that stores the data decides; the side that shows it previews. |
| **Reuse before you write**        | Find it first, extract on the second caller, share on the third use. |
| **Replace, don't layer**          | The new path replaces the old one in the same change.                |

## Build for today

A layer, helper, interface, option or parameter earns its place by fixing something that breaks **today**. "Future flexibility" and "we might need it later" are not reasons.

- Before adding a layer, ask what breaks without it. No answer means no layer.
- A layer can pay for itself today: a security check at the edge, the one place a request is parsed, the seam in front of an outside service. That is the bar.
- A service is used directly by default. Add an interface above it only when a second implementation exists. A test fake counts as the second one, which is why the adapters in front of outside services have an interface and nothing else does.
- Unused code is deleted, not kept for later: unused exports, parameters, options and state go entirely, and every caller is updated when a parameter goes.
- An optional parameter no caller passes is an option nobody asked for. Remove it.

The tell: catching yourself listing "speculative reuse" as a pro. Flip the recommendation toward simpler.

## Best design over blast radius

Recommend the correct, idiomatic design outright.

- Diff size, test churn and the number of files touched are never reasons to pick a worse design. Tests and handlers follow the design, not the reverse.
- Don't offer a smaller "safer" variant whose only argument is that it touches less code.
- Real trade-offs still count: correctness, feasibility, maintainability, over-engineering.
- A design that is right but large ships in small, green steps. Size changes the plan, not the destination.
- Shared code that is rewritten days after it was written was settled too early. Before changing it again, decide what it should hide.

## The server owns the truth

`client state = f(server)`. The server, or whatever stores the data, holds the truth. The client shows what the server sends.

- The server **decides**: what a record contains, what an action did, which input is valid.
- The client holds a cache of server data and may **preview** an outcome (an item shown as saved, a button shown as pressed) so the screen feels instant. The server's answer replaces the preview.
- A client copy of a rule is a preview, never a second decision. When the two disagree, the server wins and the client copy is the bug.
- Identify things by the ID the server gave them, never by a label or a position that can change.
- Animations are presentation only: the animation plays on the gesture, the data changes when the server confirms.

Where state lives on the client is in `choose-the-right-state`.

## Reuse before you write

Before writing a helper, look for it.

1. **Search** shared code and the installed dependencies for something that already does the job.
2. **Extract on the second caller.** A function with one caller stays in its caller's file.
3. **Share on the third use.** Code moves to shared code when a third feature needs it; two copies across features are cheaper than the wrong abstraction. See `feature-slices` › _Shared on the third use_.
4. **Copy nothing from shared code into a feature.** Import it.

There is one way to do each job: one client per outside service, one way to notify the user, one logger. Reaching for a second way is the signal to reuse the first.

## Replace, don't layer

When a design changes, the new path **replaces** the old one in the same change.

- Callers move to the new path; the old one is deleted.
- Tests move to the new interface, and tests of the old pieces are deleted with them.
- A wrapper or shim that keeps the old path alive "for compatibility" is a second path to maintain, and it keeps the old behaviour reachable.
- Callers you own are never a reason for two paths. Only users or stored data you cannot move in one change are, and then the old path has a planned end: it goes when the last of them has moved.

## Gotchas

- **Copied code is new code.** Lines lifted from another file or an example bring their violations with them. Read every carried-over line as if you had just written it.
- **A display label is not an identity.** Names collide; join data to what is shown by the server's ID.
- **A fake is a reason for an interface only in front of an outside service.** A fake of code the repo owns means the test is cut in the wrong place. See `testing`.

## Red flags: stop and rethink

- Listing "future reuse" or "flexibility" as a pro → remove the layer; add it when the second use arrives.
- An interface with a single implementation and no fake → use the implementation directly.
- An optional parameter no caller passes → delete it.
- Proposing a smaller variant "to limit the diff" → recommend the right design and plan it in small steps.
- The client deciding something the server also decides → keep it as a preview only, with the server's answer winning.
- Writing a helper without searching for one → search shared code and the dependencies first.
- A second client for one service, a second way to notify the user, a second logger → find the existing one and use it.
- A wrapper next to a path that stays live → move the callers and delete the old path.

## Quick reference

| Situation                                       | Do this                                                             |
| ----------------------------------------------- | ------------------------------------------------------------------- |
| "We might need it later"                        | Don't build it.                                                     |
| A second implementation now exists              | Introduce the interface now.                                        |
| The right design touches many files             | Do it, in small green steps.                                        |
| The screen must change before the server answers | Preview on the client; the server's answer replaces it.             |
| Need a helper                                   | Search first; extract on the second caller; share on the third use. |
| A better path exists                            | Replace the old one and delete it in the same change.               |
