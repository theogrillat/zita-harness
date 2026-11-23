---
triggers: a Vitest test of a route, a component, a hook or a domain rule; vi.mock, vi.spyOn, toHaveBeenCalled, toMatchSnapshot, a module-level let, or an import of an action or a route file in a test
---
Tests run on Vitest. Components and hooks are tested with React Testing Library.

## Which test, in pigen

| Code                                       | Test                                                             |
| ------------------------------------------ | ---------------------------------------------------------------- |
| Pure rules (any `domain/` folder)          | Unit test beside the file: inputs in, compare the returned value |
| A feature's routes and actions             | One test through the route, with the app built from fakes        |
| A feature's components and hooks           | Render the component, act as the user does                       |
| Complex code with many collaborators       | Split it first (`functional-core`), then test both halves        |

- **Server features:** build the app with `createApp` and its dependencies, and send it a request with `app.request`. Assert the status and the body.
- **Web features:** render the component with React Testing Library inside a Jotai store, then click, type and read the screen.
- A feature test that imports an action or a route file, reads a private field through brackets (`counter["count"]`), or needs a test-only branch in production code tests past the interface. Go through the app, or move the logic into `domain/` and test it there.

```ts
// Illustrative. One scenario, through the route, with fakes passed in.
it("reports the version the runtime gives", async () => {
  const app = createApp({
    runtime: { version: () => "9.9.9" },
    now: () => NOON,
  });

  const response = await app.request("/api/status");

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ version: "9.9.9" });
});
```

## Fakes in pigen

Everything pigen owns runs for real in a test: routes, actions, domain rules, atoms, components.

| Dependency                          | In tests                                                        |
| ----------------------------------- | --------------------------------------------------------------- |
| The agent runtime and any other SDK | A fake of its adapter, passed in through the app's dependencies |
| The server API, from the web        | The fake API client, set on the client's atom                   |
| The event stream, from the web      | A fake stream adapter, set on its atom                          |

- `vi.mock` and `vi.spyOn` replace code we own and hide real breakage. If something isn't behind an `adapters/` module, it isn't fakeable.
- `toHaveBeenCalled` and `toHaveBeenCalledWith` check the route, not the result. Assert on what a recording fake kept.
- A fake parses its fixture with the real Zod schema from `packages/protocol`.

```tsx
// Illustrative. The real component and atoms, a fake at the outside edge.
const store = createStore();
store.set(
  apiClientAtom,
  fakeApiClient({ "/api/status": { version: "9.9.9" } }),
);
render(
  <Provider store={store}>
    <Status />
  </Provider>,
);

expect(await screen.findByText("pi 9.9.9")).toBeDefined();
```

## Writing them

- Expected values are literals: `expect(seconds).toBe(90)`.
- An import error is not red.
- Pin the error status first, then the absence.
- No `if`, loop or `try` in a test; use `it.each` for a table of cases.
- No snapshots (`toMatchSnapshot`), no `.className`, no `toHaveClass`. Find elements by role or text.
- Names: `it("is zero when the clock reads earlier than the start")`.
- No module-level `let`. Tests run in shuffled order.
- Run the tests of what you changed while you work, and `bun run test` for all of them before you say the work is done.
- `it.skip`, `it.only` or a deleted assertion: fix the code, or ask.

## Gotchas

- **A path filter does not select tests across the workspace projects.** Vitest matches it inside each project. Select by project, or by `related` files.
- **A query that fails retries by default.** A test of the error state builds its query client with retries off, or it times out.
- **A component that reads a query atom renders its loading state first.** Use `findBy…`, which waits, not `getBy…`.
- **A type checker runs on test files too,** but a fixture shaped with `as` skips it. Let the fake parse the fixture instead.

## Quick reference, in pigen

| Situation                       | Do                                                     |
| ------------------------------- | ------------------------------------------------------ |
| New route                       | A test through the app with `app.request`              |
| Web server data                 | The fake API client on its atom, a store per test      |
| Which seam to fake              | The `adapters/` module in front of the outside service |

Related skills: `functional-core` (what is pure), `outside-services` (the adapters you fake), `choose-the-right-state` (web data).
