---
triggers: a web page, route file, component, hook, dialog, toast or style in apps/web or packages/ui; a hand-written response type, a direct call to the toast library, window.confirm, a hex colour or a palette class, a hook or logic in a route file, an edit to a file under components/ui, a "helper" module
---
The web app is React, routed by TanStack Router, styled with Tailwind on shadcn primitives. State, effects and data fetching live in `choose-the-right-state`.

## Two kinds of UI

The web has two kinds of UI, and they never import each other:

| Layer       | What it is                                                           | Lives in                             |
| ----------- | -------------------------------------------------------------------- | ------------------------------------ |
| **Shell**   | The app around a session: navigation, lists, settings                | `apps/web`, built from `packages/ui` |
| **Session** | What a session generates: answers, tool events, generated components | `packages/catalog`                   |

## Wire types

The contract is `packages/protocol`: a Zod schema per request and response, and the type inferred from it.

```ts
// Illustrative. Wrong: a second copy of the schema's shape.
interface SessionResponse {
  id: string;
  title: string;
}

// Right: import the type that is inferred from the schema.
import type { Session } from "@pigen/protocol";
```

## The house services

| Job                                 | House service                                                                          |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| Call the server                     | the API client, read from its atom                                                     |
| Read session events                 | the stream client's atoms                                                              |
| Server data in a component          | a query atom in the feature's atoms file                                               |
| Toast                               | the notifications service in `common/`, the only module that imports the toast library |
| A primitive (button, dialog, badge) | `packages/ui`                                                                          |

- A service that reaches outside has an interface and an atom, so a test can swap it.
- Never `window.confirm` or `alert`.

## Tokens

Tokens are CSS variables in `packages/ui`, read through semantic Tailwind classes.

```tsx
<div className="rounded-md border border-border bg-muted text-muted-foreground" />  // semantic tokens
<Button variant="destructive">Delete</Button>                                       // not bg-red-600
```

- Text `text-foreground` / `text-muted-foreground`; surfaces `bg-background` / `bg-muted` / `bg-accent`; borders `border-border` / `border-input`; actions `bg-primary` / `bg-destructive`; focus `ring-ring`.
- No hex, no `rgb()`, no palette class such as `bg-red-600`.
- The files under `packages/ui/src/components/ui/` belong to the shadcn tool. Add one with the tool.
- `packages/ui` knows no pigen words.

## Component shape

```tsx
// Illustrative. A route file: the whole file.
export const Route = createFileRoute("/sessions")({
  validateSearch: SessionsSearchSchema,
  component: SessionsPage,
});
```

- A route file maps a URL to a feature component and validates its search params. No hooks, no logic.
- A feature keeps its components, its atoms file and its hooks together.
- Every component has an explicit props type and an explicit return type.
- Logic leaves the component as a named hook (`use-<aspect>.ts`) or a pure function in `domain/`.

## Accessibility

```tsx
<Button
  aria-disabled={!canResume}
  className={cn(!canResume && "pointer-events-none")}
>
  {sessionTitle}, resume {/* value first, then purpose; no static aria-label */}
</Button>
```

- An unavailable control uses `aria-disabled` (with a keyboard guard), not `disabled`.

## Gotchas

- **Two toasts on one failure.** A mutation whose caller reports its own error must handle that error itself, or a default handler shows a second message.
- **A query atom renders its pending state first.**
- **Tailwind only sees classes written out in full.** A class built by string concatenation is never generated.

## Red flags, in pigen's terms

| You are about to…                                   | Do this instead                                                 |
| --------------------------------------------------- | --------------------------------------------------------------- |
| declare `interface SessionResponse { … }`           | import the type from `@pigen/protocol`, or add its schema there |
| call `fetch` in a component or an atom              | a method on the API client                                      |
| import the toast library                            | the notifications service                                       |
| `window.confirm(...)` or `alert(...)`               | an undo, or a dialog from `packages/ui`                         |
| write `#2563eb` or `bg-red-600`                     | a semantic token or `variant="destructive"`                     |
| edit a file under `components/ui/`                  | a token, a variant, or a wrapper beside it                      |
| add a hook to a route file                          | move it into the feature component                              |
| put a pigen word in `packages/ui`                   | keep it generic; the feature or the catalog owns the word       |
| `aria-label="Resume"` on a button that shows a name | let the visible text be the name                                |
| `console.log(...)`                                  | show it, throw it, or delete it                                 |

A tab, filter or selection: the route's search params. A new primitive: the shadcn tool, into `packages/ui`. Something a session generates: `packages/catalog`.
