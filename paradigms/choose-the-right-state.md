# Choose the Right State

```text
bugs       = f(complexity)
complexity = f(state)
```

**A state is a thing that changes.** The fewer things change, the fewer bugs. Hold each fact **once**, in the place that already owns it. Every extra copy is a sync problem you created.

## Where state lives

Every piece of state has an owner: the one place whose value is the truth. Some owners are outside the code you are writing, and you only read from them:

- **The server or the database.** What the system stored. Your code holds a cache of it, never the truth.
- **The address.** What is selected, which tab or panel is open, which filters apply: anything a link, a refresh or the back button should bring back.
- **The platform.** Storage, the clock, the document, a third-party service. Each keeps its own state.

The others belong to your code:

- **Local state.** Used by one unit, and gone with it.
- **Shared state.** Used by several distant units, held by one owner they all read.
- **A handle.** A timer, a subscription, a connection: not a fact to show, but something to tear down.
- **A derived value.** Not state at all: a function of the state you already have.

## The decision

Name the owner before you add state. Ask in this order, and stop at the first yes:

1. **Is it already owned** by the server, the address, the platform or another unit? Read it from there. Do not copy it.
2. **Is it async**, fetched or saved? Give its whole lifecycle to one async owner, and read its states from there.
3. **Can it be computed** from what you already have? Compute it where it is used. Do not store it.
4. **Do several distant units need it?** One shared owner, read through the narrowest view each reader needs.
5. **Otherwise,** local state in the one unit that uses it, as low as it can sit.

## One owner per fact

Two holders of one value drift apart, and the drift is the bug.

- **Read the owner; do not seed a copy from it.** Local state that starts from a server value, an address value or an input is a copy that goes stale on the next change.
- **Navigation lives in the address.** A copy of it drifts on back, forward, refresh and shared links.
- **The server owns the rules.** The client may preview a result; the server decides it.
- **Identity is the owner's stable ID,** not a position in a list, a name or a label. Names are for display.
- **A draft may copy the owner's value** if it says when it resets: on open, on save, on a change of key.
- **Two writes in a row are one fact split in two.** A reader can see the state between them. Hold the values together and write them once.
- **Wrapping an owner in another holder adds a second owner.** Keep one.

## Only legal states

Loose flags and optional fields encode states that cannot happen. The code still has to handle them, so they ship as bugs. Model what can happen, and nothing else.

- **A second flag doubles the states.** Two flags are four combinations. Count the legal ones and name exactly those, as one value with one variant per state, each variant carrying only the data it has.
- **Handle every variant, and let the tools prove it.** Branch so that a forgotten variant fails the build, not the user. A catch-all branch hides the variant you forgot.
- **Absence is an explicit "nothing".** Not an empty string, not zero, not a placeholder ID. Check for it where it matters.
- **A cast or a forced non-null is a claim nothing checks.** Parse the value, or narrow it with a check.
- **A free string where a closed set belongs only looks simpler.** The set of states is still there, just unchecked.

## Derive, don't sync

A value you can compute is not state. Compute it where it is used. Cache it only when it is costly, and cache it as a function of its inputs, never as a copy someone has to update.

- **Code that only copies one value into another is a sync job.** Delete it and compute the value.
- **An event is a command, not a flag.** The handler does the work. A flag set for something else to notice and reset adds a state and a delay.
- **A count kept apart from its list drifts from it.** Derive it from the list.
- **Presentation is not data.** An animation plays on the gesture; the data changes when the owner confirms.
- **Mechanics are not state.** Cursors, retry counters and debounce timers are handles, kept out of what is shown.

## One async state

Waiting, refreshing, failed and done are one state with several variants, held by one owner.

- **Never three separate fields** for loading, error and data. One async value, and its data exists only in the "done" variant.
- **Show each variant.** Choosing what to show is a branch over all of them, not a chain of checks on flags.
- **One owner per async action.** The error lives where the action lives, not again in the caller. An action that reports its own failure is the only one that reports it.
- **Errors are typed values,** branched on like any other state.
- **An optimistic change undoes only itself.** On failure, invert exactly that change. Restoring a snapshot taken before the request also reverts every change that landed in between. When inverting is hard, refetch from the owner.
- **A late answer is ignored** when a newer request owns the state. Cancel the stale request.
- **Each cached resource has one source for its keys.** Invalidate with those keys, never a hand-written copy.

## Everything you start ends with its owner

A listener, timer, subscription or connection that outlives its owner keeps firing and writing after its reason to exist is gone.

- **Tear down everything you start,** in the same place you start it.
- **Hold a handle where you can reach it to stop it.** Clear the previous one before starting the next, or rapid input stacks them.
- **A long-lived callback reads the latest value from its owner,** not the value it captured when it was created.
- **Start a shared stream once, in the code that owns it,** not in every reader.

## Where state sits decides what changes with it

- **Keep state as low as it can sit:** in the unit that uses it, not at the top "in case".
- **A shared value that changes often** is read through a narrow view, so each reader updates only when its own part changes.
- **Piling up caching to stop updates** is a sign the state sits too high. Move the state instead.

## Red flags: stop and rethink

- Loading, error and data held as three fields → one async state with variants.
- A chain of checks on status flags, or a catch-all branch over a set of states → handle every variant, checked by the tools.
- Fetching or saving inline in a unit that displays the result → one async owner, read from there.
- Code whose only job is to copy one value into another → compute the value.
- Local state seeded from the server, the address or an input → read the owner where you need it.
- A tab, a selection or a filter kept outside the address → move it into the address.
- Two flags with an impossible combination → one value with one variant per legal state.
- An empty string, zero, a forced non-null or a cast to silence a missing value → model absence and check for it.
- Several writes in a row to keep values matching → find the single owner.
- A flag set by an event for something else to act on → do the work in the handler.
- A count or total stored next to the list it counts → derive it.
- An optimistic failure path that restores a saved snapshot → invert only this change.
- A listener, timer or subscription with no teardown → end it with its owner.
- A shared value that changes on every interaction, read whole by every reader → a narrow view, or lower the state.
- A second holder wrapped around an owner → keep one.
