---
triggers: a registry line, creating a file or folder under features/, common/, app/ or a package, deciding whether code moves into common/ or a package
---
### The zones

| Zone           | Role                                | Lives in                                                             | May import       |
| -------------- | ----------------------------------- | -------------------------------------------------------------------- | ---------------- |
| **Registries** | registry                            | `apps/server/src/app/` · `apps/web/src/app/`                         | everything       |
| **Features**   | feature                             | `apps/server/src/features/<name>/` · `apps/web/src/features/<name>/` | core, platform   |
| **Core**       | shared code that speaks the product | any other folder under an app's `src/`                               | platform         |
| **Platform**   | generic building blocks             | each app's `common/` · `packages/*`                                  | nothing above it |

The three packages are platform, each with one job:

- `packages/protocol`: the wire schemas both sides share, one file per feature.
- `packages/ui`: generic UI primitives and the design tokens.
- `packages/catalog`: the components a session can generate (`session-catalog`).

Inside any zone, two folder names carry rules: `domain/` is pure (`functional-core`), and `adapters/` is the only place an outside SDK is imported (`outside-services`).

### The feature template

One server folder and one web folder per feature.

```text
apps/server/src/features/<name>/
  routes.ts                 the feature's routes: parse, call one action, map the result
  errors.ts                 the failures its actions can return
  actions/<use-case>.ts     one use case per file
  adapters/<service>.ts     outside services only this feature uses
  domain/<rule>.ts          its pure rules, each with a test beside it
  <name>.test.ts            the test through its routes

apps/web/src/features/<name>/
  <Component>.tsx           components, each with its test beside it
  <name>-atoms.ts           its server data and shared state
  use-<aspect>.ts           its hooks
  domain/<rule>.ts          its pure rules, each with a test beside it

packages/protocol/src/<name>.ts     its wire schemas
```

- File names are kebab-case. Components are PascalCase `.tsx`. Hooks are `use-<aspect>.ts`.
- Nothing sits loose at the top of an app's `src/`.
- The web half is `frontend-dialect` and `choose-the-right-state`.

### Registry lines

- The server: the feature's routes mounted in the route table.
- The web: the route file that renders its component.
- A removable line is a chained call, a list entry, a JSX child, an object property or a statement.
- A feature never imports `app/`.
- Imagine the feature gone: everything else must still typecheck and pass its tests.

```ts
// Illustrative. The route table: one removable line per feature.
export function createApp(deps: AppDeps): Hono {
  return new Hono()
    .route(SESSIONS_PATH, sessionRoutes(deps))
    .route(FILES_PATH, fileRoutes(deps));
}
```

### Reaching in, sharing

- A feature reaches everything outside it through the app alias.
- Shared code is `common/` or a package. A wrapper around an outside SDK or the server API lives in `adapters/`.
- Killing a feature: delete its two folders, its protocol file and its registry lines.

### Gotchas here

- The protocol file is part of the feature even though it sits in a package.
- A route file is a registry line, not a component: `frontend-dialect` › _Component shape_.
