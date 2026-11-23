---
triggers: useState, useReducer, an atom or a Context, a useEffect that sets state or fetches, isLoading, isPending or error, rendering by a query's status, a route param or a search param copied into state, Jotai, TanStack Query, TanStack Router, ts-pattern
---
pigen's browser state runs on React, Jotai, TanStack Query through atoms, and TanStack Router.

### Where state lives here

| Where                                                    | Defined with                                      | Lifecycle                   | Owns the truth?         |
| -------------------------------------------------------- | ------------------------------------------------- | --------------------------- | ----------------------- |
| **Server** (what the API returns)                        | a query atom: `atomWithQuery`, `atomWithMutation` | query cache + server        | **No: the server does** |
| **Session stream** (messages, tool events, generated UI) | the stream client's atoms                         | the stream                  | No: the server does     |
| **URL** (tab, selection, filters, open panel)            | the route's validated search params               | the address bar, deep links | yes                     |
| Component-local (hover, an open popover, a draft input)  | `useState` / `useReducer`                         | the component               | yes                     |
| Shared UI state (sidebar open, theme)                    | a Jotai atom                                      | the store                   | yes                     |
| Derived value                                            | computed during render, or a derived atom         | the render                  | no, it's a function     |
| Timer / subscription handle                              | `useRef`                                          | the component               | —                       |

The decision, in pigen's words:

1. Already owned by the server, the session stream or the URL? Read the owner. No copy.
2. Computable from what you already have? Compute it during render.
3. Needed by more than one component? One Jotai atom.
4. Otherwise, `useState` in the component.

### One owner per fact

```tsx
// Illustrative. The URL owns the selection: no useState copy to drift on back or forward.
const { sessionId } = Route.useSearch();
```

- Server data lives in the query cache, read through atoms. Components read a query atom with `useAtomValue`. They never call the query hooks directly and never fetch in an effect.
- A tab, a selection, a filter, a sort or an open panel is a search param the route validates. A `useState` seeded from one desyncs on back, forward and deep links.
- Shared client state is an atom, never a React Context. A Context re-renders every consumer and hides who owns the value.
- `useState(props.value)` or `useState(query.data)` is a copy; read the owner, or compute from it.
- Track rows by their server ID across refetches and reorders.
- The browser previews; the server decides: `design-doctrine` › _The server owns the truth_.
- Two setters in a row are one fact split in two: hold the values in one object or one union and write it once.

### Only legal states

```ts
// One union: 3 legal states, not 2 booleans with an impossible 4th.
type Player = { kind: "hidden" } | { kind: "paused" } | { kind: "playing"; since: Date };

return match(player)
  .with({ kind: "hidden" }, () => null)
  .with({ kind: "paused" }, () => <Paused />)
  .with({ kind: "playing" }, ({ since }) => <Playing since={since} />)
  .exhaustive();
```

- Match a union with `match(…).exhaustive()` from `ts-pattern`. The build fails when a member has no branch, and a pattern with a typo does not compile. An `if` chain or a `switch` is not checked for the member you forget.
- `.otherwise()` hides the member you forget, like a plain `default`. End with `.exhaustive()`.
- Absence is `null` or `undefined`. Not `""`, not a placeholder ID, not `!`. Narrow it, or branch on it where it is shown.
- `as` is not used outside tests (except `as const`). Parse the value with its schema, narrow it with a check, or use `satisfies`.

### Derive, don't sync

Compute during render; reach for `useMemo` or a derived atom only when it's costly or shared.

```tsx
// Derived, always right.
const selectedCount = rows.filter((row) => selectedIds.has(row.id)).length;
```

- An effect that only calls setters is a copy. Delete it and compute the value instead.
- A flag set in the handler for an effect to notice and reset adds a state and a render.
- A count fetched apart from its list drifts from it.

### One async union

- Read a query atom and match on its `status`: `pending`, `error`, `success`. `data` is there only in the last one. Never an `isLoading` + `error` + `data` triplet in `useState`, and never an `if` chain on `isPending` and `isError`.
- One flag for one prop is fine: `disabled={send.isPending}`. Choosing what to render is a match.
- Write with a mutation atom. A mutation that shows its own error feedback handles its own error, so a default handler can't add a second toast.
- The API client throws its own error type; a component matches on it.
- An optimistic update uses a functional updater touching just the rows it changed. Its rollback inverts that work. When inverting is hard, invalidate and refetch.
- Pass the query's `signal` to the client so a stale request is cancelled.
- Query keys come from one place per resource. Invalidate with those keys, never a hand-written array.

```ts
// Illustrative. A query atom: the one way server data enters the browser.
export const sessionsAtom = atomWithQuery((get) => {
  const apiClient = get(apiClientAtom);
  return {
    queryKey: sessionKeys.all,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiClient.get(SESSIONS_PATH, SessionsSchema, signal),
  };
});

// Illustrative. The component matches on its status: every state is drawn.
const sessions = useAtomValue(sessionsAtom);

return match(sessions)
  .with({ status: "pending" }, () => <SessionsSkeleton />)
  .with({ status: "error" }, ({ error }) => <LoadError error={error} />)
  .with({ status: "success" }, ({ data }) => <SessionList sessions={data} />)
  .exhaustive();
```

### Effects end with their owner

An effect that outlives its component keeps listening, firing and writing after the screen is gone.

```tsx
useEffect(() => {
  const onKey = (event: KeyboardEvent) => handleShortcut(event);
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}, [handleShortcut]);
```

- Tear down each listener, interval, observer and subscription.
- Keep a timer in a `useRef` and clear it before setting a new one. A plain variable stacks timers on rapid input.
- A value that changes every render stays out of dependency arrays. Read it through a ref.
- The session stream is opened once, by its adapter, not by a component effect.

### Gotchas

- The query library drops `undefined`-valued keys from the cache hash, so a disabled caller and a parameterised caller share one entry. Use `null` for "nothing selected".
- A query atom read outside a store uses the default store. A test gives each render its own store, or one test's data shows up in the next.
- A search param is a string until the route validates it. Validate with a schema in the route, and read the typed result.
- Seeding a cache with a row the server doesn't have yet leaks into every reader of that cache. Seed only what the current screen reads.

### Red flags in pigen's code

- `isLoading` + `error` + `data` as three `useState` calls → a query atom, and match on its status.
- An `if` chain on `isPending` / `isError`, or a `switch` on a union → `match(…).exhaustive()`.
- `useQuery(...)` or `useMutation(...)` in a component → a query atom in the feature's atoms file.
- A `useEffect` that fetches → a method on the API client, read through a query atom.
- A `useEffect` whose body only sets state → compute the value during render.
- `useState(search.tab)` or `useState(props.value)` → read the owner where you need it.
- `createContext` → a Jotai atom.
- Two booleans with an impossible combination → one union, matched exhaustively.
- `?? ""`, `!` or `as T` to silence a type → model absence with `null`, and narrow.
- Several setters in a row in one handler → find the single owner.
- An optimistic `onError` that restores a saved snapshot → invert only this mutation's own change.
- `addEventListener` or `setInterval` in an effect with no `return` → tear it down.

### Quick reference

| Situation                                 | Put the state…                                              |
| ----------------------------------------- | ----------------------------------------------------------- |
| Data from the API                         | a query atom; writes through a mutation atom                |
| Messages, tool events, generated UI       | the stream client's atoms                                   |
| Which tab, item, filter or panel is open  | the route's search params                                   |
| A value computable from others            | computed in render, or a derived atom                       |
| Ephemeral, one component                  | `useState`                                                  |
| UI state shared across distant components | one Jotai atom                                              |
| A value with mutually exclusive modes     | a discriminated union, matched with `match(…).exhaustive()` |
| Async lifecycle                           | the query or mutation atom's status, matched the same way   |
| A timer or subscription handle            | `useRef`, cleared in the cleanup                            |

### Provenance

The Hush `choose-the-right-state` skill and the team's "Où est le state ?" deck, rewritten for Jotai, TanStack Query and TanStack Router.
