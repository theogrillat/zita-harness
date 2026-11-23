# Functional core

**Functional core, imperative shell.** The rules that _are_ the product live in a **core** that takes values and returns values. Everything that touches the world (outside services and runtimes, the network, the clock, the filesystem, logs, the UI framework) lives in the **shell** around it: edges, actions, adapters, client state and views.

Each call is a **sandwich**: the shell reads (impure), the core decides (pure), the shell writes (impure).

```text
shell: read ──► core: decide(values, now) ──► shell: act
       (adapter,      (no I/O, no clock,            (adapter, response,
        request)       same input → same output)     client state, screen)
```

Why: a pure rule is tested with plain values in milliseconds, reused unchanged by both sides, and gives the same answer on every run. A rule tangled with an outside service, the clock or a view is slow to test, hard to reuse, and changes behaviour between runs.

## What is core

Core is the logic that would stay the same if the frameworks, the outside services or the UI library changed.

| Area       | Examples of rules                                              |
| ---------- | -------------------------------------------------------------- |
| Folding    | Turning a list of events into the state a screen shows         |
| Ordering   | Which item comes first, how items group under a parent         |
| Naming     | A record's title, a label, a fallback                          |
| Limits     | What counts as too long, too many, too old                     |
| Validation | Whether a piece of input or output is acceptable, beyond its schema |
| Arithmetic | Durations, counts, sizes                                       |

Core rules play the **domain** role, in a feature or in shared code. Playing that role is what makes the purity rules apply. Every exported function there has a unit test beside it.

## Values in, values out

A core function takes plain values (immutable records, sets of variants, lists) and returns plain values. It imports no framework, no outside-service client, no runtime API, no schema library and no logger: only other domain code and plain types.

Anything that changes between runs comes in as an argument:

- **Time:** the caller passes `now`.
- **IDs:** the core returns keyed values; the shell assigns IDs when it acts.
- **Randomness:** the core returns the candidates; the shell picks one.
- **Diagnostics:** the core returns them as values; the shell logs them.

The bug this prevents: a rule that reads the clock or generates IDs gives a different answer each run, so a test of it either patches time or tests nothing.

When you touch a rule that mixes pure logic with an adapter, the clock or a view, split it: the pure part moves to the domain, the shell part stays.

## Humble shell

The shell is humble: it reads, calls the core, and acts. It holds no decision worth testing on its own.

- **An action coordinates.** Branches that decide something are a rule: move them to the domain.
- **An adapter translates.** It turns an outside service's shapes into the repo's own types and back, and nothing more.
- **A view shows.** A calculation over data is a domain function, called while the view is drawn.
- **Client state holds or fetches.** A derived value calls a pure function; it does not contain one.

The tell: a function with many branches that also calls several imports. It decides and coordinates at once, and it needs many fakes to test. Split it.

## Domain types

Closed vocabularies and domain quantities get a real type, next to the rules that use them.

- A closed vocabulary is a closed set of named values, or a set of variants, each carrying only its own data, when the members carry different data.
- A record is immutable. Value types are immutable and have no identity.
- A type that can only be built one way gets a function that builds it and checks it. Callers never assemble it by hand.
- Wire types are not domain types. A wire schema lives with the wire types; the domain takes the parsed value.
- User-facing text is built at the edge, in the views, never in the core.

The bug this prevents: a loose string or a bag of optional fields lets any caller build a contradiction that the core then has to defend against. Making illegal states impossible to build: `choose-the-right-state` › _Only legal states_.

## One rule, both sides

When both sides of a wire can share code, a rule the server and the client both need is written **once** and imported, never mirrored.

- The server owns the rule. The client calls the same function when it previews an outcome (`design-doctrine` › _The server owns the truth_).
- A rule moves to a place both sides can import when the second side needs it, not before.
- A constant both sides spell (a path, an event name) is exported from the wire types.

## Gotchas

- **A type's checks live with the type,** even when the schema in front of it already checks them. A direct caller bypasses the schema.
- **Asking for "now", even implicitly, reads the clock.** So do high-resolution timers and random ID generators.
- **Sorting in place changes the caller's list.** Return a new one.

## Red flags: stop and rethink

- Reading the clock, a random source or an ID generator inside a rule → take it as an argument; let the shell supply it.
- An import of a framework, an outside-service client, a schema library, the UI library or the logger in domain code → do the I/O in the shell and pass the values in.
- An action that grows its own sorting, grouping or classifying → move that logic to the domain, keep the action humble.
- A status or kind typed as a free string → a closed set.
- The same rule written on both sides → one function, imported by both.
- An exported domain function with no test beside it → write the test first.

## Quick reference

| Situation                                 | Where it goes                                                    |
| ----------------------------------------- | ---------------------------------------------------------------- |
| A rule that decides something             | The domain: values in, values out                                |
| The current time, a new ID, a random pick | Passed in by the shell                                           |
| A call to an outside service              | An adapter (`outside-services`), called by an action             |
| Reading a request, writing a response     | The edge (`server-use-case`)                                     |
| A closed vocabulary                       | A closed set, next to its rules                                  |
| A rule both sides need                    | One function both import                                         |
| Where pure rules go                       | The domain role, in the feature that owns them or in shared code |

## Provenance

Gary Bernhardt, _Functional Core, Imperative Shell_; Mark Seemann, the impure/pure/impure sandwich; Khorikov, the domain-and-algorithms quadrant and Humble Object.
