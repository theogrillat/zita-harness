---
triggers: adding code to common/ or a package, an `instanceof` chain or a `switch` over types, a function with many parameters or a boolean mode flag, a name with "and", "utils", "helper" or "manager" in it
---
### Where shared code lives

Shared code lives in each app's `common/` and in the packages; where code goes is `feature-slices` › _The roles_, and pigen's zones in its part for this codebase.

### Depth

```ts
// Illustrative. Deep: one call hides the request, the status check and the parsing.
const session = await apiClient.get(sessionPath(id), SessionSchema, signal);
```

Every caller gets checked data, because fetch, status and parse are written once, behind `apiClient.get`.

### Pull complexity down

```ts
// Illustrative. The title falls back inside; no caller writes `?? "Untitled"`.
const title = titles.forSession(session);
```

- The same `try/catch`, null check or `??` fallback around one callee in three places moves into the callee.
- Closing a session that is already closed is a no-op, not an error.
- An error a caller can act on is mapped once at the edge: `server-use-case` › _Errors mapped once_.
- A key, path or format both sides of the wire use is exported once, from `packages/protocol`.

### One job

A closed set is a discriminated union with a `kind`, matched with `match(…).exhaustive()` from `ts-pattern`. Never an `instanceof` chain or a `switch` over types.

```ts
// Illustrative. A closed set, matched exhaustively.
return match(event)
  .with({ kind: "message" }, renderMessage)
  .with({ kind: "tool" }, renderTool)
  .exhaustive();
```

- A type keeps its promises: no method that only throws "not implemented".
- A boolean that switches behaviour becomes two functions or a union.
- A new `utils.ts` is the red flag for a file with no job.

### General stays general

Shared code takes data, props and callbacks. `packages/ui` is the strictest case: a generic kit that knows no pigen words.

```tsx
// Illustrative. The badge knows a label and a tone, not what is healthy.
<StatusBadge tone="positive">{label}</StatusBadge>
```

### Honest functions

```ts
// Illustrative. Values in, a value out. No I/O, no hidden state.
function elapsedSeconds(startedAt: Date, now: Date): number { … }
```

Don't change what you were given: build a new array or object and return it.

### Tell, don't ask

```ts
// Illustrative. The session answers; the caller does not inspect it.
if (sessions.canResume(session)) { … }
```

### Names

Code that does a job is a service named after the job: `titles`, `notifications`.

### Re-exports

An `index.ts` that re-exports everything makes the whole package the interface. Export what callers use.

### Provenance

Also the `codebase-design` vocabulary (depth, seam, deletion test).
