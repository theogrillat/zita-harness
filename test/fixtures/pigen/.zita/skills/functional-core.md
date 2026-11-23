---
triggers: how session events become what a screen shows, validation of generated output, any file under a domain/ folder, reading the clock, creating an ID or calling random inside a rule, importing a framework or an SDK into domain/, an action or a React component that both decides and coordinates
---
### The shell here

The shell is the agent runtime, the network, the clock, the filesystem, logs and React: route handlers, actions, adapters, atoms and components. Core is the logic that would stay the same if the web framework, the agent runtime or the UI library changed.

### pigen's core rules

| Area       | Examples of rules                                                    |
| ---------- | -------------------------------------------------------------------- |
| Folding    | Turning a list of session events into the state a screen shows       |
| Ordering   | Which message comes first, how tool events group under a turn        |
| Naming     | A session's title, a label, a fallback                               |
| Validation | Whether a piece of generated output is acceptable, beyond its schema |

Core rules go in a `domain/` folder, in a feature or in shared code. The folder name is what makes the purity rules apply.

```ts
// Illustrative: a pure rule. No framework, no I/O, no clock.
export function elapsedSeconds(startedAt: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - startedAt.getTime()) / 1000));
}
```

A core function takes readonly objects, unions and arrays. It imports no SDK, no `zod`, no `react` and no logger.

```ts
// core
export function planRetry(attempts: number, now: Date): RetryPlan { … }

// shell (action)
const plan = planRetry(session.attempts, deps.now());
```

### Humble shell here

```ts
// Illustrative. The action coordinates; the rule decides.
export function startSession(
  command: StartSession,
  deps: StartSessionDeps,
): StartSessionResult {
  const existing = deps.sessions.list(); // shell: read
  const decision = decideStart(command, existing, deps.now()); // core: decide
  return decision.kind === "refused"
    ? decision
    : { kind: "started", session: deps.sessions.create(decision.plan) }; // shell: act
}
```

- An adapter turns an SDK's shapes into pigen's types and back.
- A component shows. A calculation over data is a function in `domain/`, called during render.
- An atom holds or fetches. A derived atom calls a pure function; it does not contain one.

### Domain types here

- A closed vocabulary is a union of string literals, or a discriminated union with a `kind` when the members carry different data.
- A record is a `readonly` object type.
- A Zod schema lives in `packages/protocol`; the domain takes the parsed value.
- User-facing text is built in components.

```ts
// Illustrative
export type TurnState =
  | { kind: "waiting" }
  | { kind: "streaming"; receivedAt: Date }
  | { kind: "failed"; reason: FailureReason };
```

### One rule, both sides

Both sides are TypeScript, so a rule the server and the browser both need is written once and imported. It moves to a place both apps can import when the second side needs it. A constant both sides spell is exported from `packages/protocol`.

### Gotchas here

- `new Date()` with no argument reads the clock. So do `Date.now()`, `performance.now()` and `crypto.randomUUID()`. `Math.random()` is the random source.
- Sorting in place changes the caller's array. Return a new one with `toSorted`.
- A status or kind typed as `string` is the red flag for a missing union.
