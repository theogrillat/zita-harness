---
triggers: an endpoint in apps/server, a Hono route handler, its request and response schemas, an action, a failure and its HTTP status, a log line; an adapter or domain code in a handler, a throw in an action, a catch-all, an action calling another action, console.log, a log message built with a template string
---
The server is `apps/server`, on Hono. Wire schemas are Zod, in `packages/protocol`. Exhaustive branches use ts-pattern.

## Where each role lives

| Role     | File                    |
| -------- | ----------------------- |
| registry | `app/`                  |
| handler  | `routes.ts`             |
| action   | `actions/<use-case>.ts` |
| adapter  | `adapters/`             |
| domain   | `domain/`               |

Imports point `app → routes → actions → (adapters | domain)`. Nothing below `app/` imports `app/`.

## Parse at the edge

```ts
// Illustrative
const command = StartSessionRequestSchema.parse(await context.req.json());
const result = await startSession(command, deps);
```

- A wire schema is `z.object({...}).strict()`.
- No `unknown`, no `any`, no open `Record<string, …>` crossing a layer.

## One action per use case

```ts
// Illustrative
export interface StartSessionDeps {
  runtime: Runtime;
  now: () => Date;
}

export type StartSessionResult =
  | { kind: "started"; session: Session }
  | { kind: "folder_not_found"; path: string };

export async function startSession(
  command: StartSessionCommand,
  deps: StartSessionDeps,
): Promise<StartSessionResult> { … }
```

- The file declares what the action returns as `<Action>Result`, and its dependencies as `<Action>Deps`.
- A branch that decides something moves to `domain/` (`functional-core` › _Humble shell_).

## Errors mapped once

```ts
// Illustrative
return match(result)
  .with({ kind: "started" }, ({ session }) =>
    context.json(SessionSchema.parse(session), 201),
  )
  .with({ kind: "folder_not_found" }, () =>
    context.json(ErrorSchema.parse({ error: "folder_not_found" }), 404),
  )
  .exhaustive();
```

- The failures a feature's actions share are declared once, in the feature's `errors.ts`.
- A thrown error escapes as a 500.
- A failure kind's name lives in `packages/protocol`.

## Who can reach the server

- State-changing requests are accepted only as JSON.
- Request text never reaches a shell, an `eval` or a dynamic `import()`.

## Logs

- The logger from `common/` is the only logging interface. `console.*` stays out of the code.
- `logger.info("session_started", { sessionId })`, never `` logger.info(`started ${id}`) ``.

## Red flags, in pigen's terms

| You are about to…                                  | Instead                                                         |
| -------------------------------------------------- | --------------------------------------------------------------- |
| import an adapter or `domain/` in `routes.ts`      | call the action; the action reaches them                        |
| write `catch (error) { … }` around a whole handler | map each failure kind in the `match`; let the unexpected escape |
| build an adapter or a client inside an action      | take it in `deps`                                               |
| read `context.req` inside an action                | parse in the handler, pass a command                            |
| pass `Record<string, unknown>` to an action        | a named type from a protocol schema                             |
| log `` `started ${id}` ``                          | `logger.info("session_started", { sessionId: id })`             |
| `console.log(...)`                                 | the logger, or nothing                                          |

New endpoint: a schema in `packages/protocol`, a handler in `routes.ts`, an action file. Failure → status: one `.with` per member, in the handler only. A dependency the action needs: `deps`, built once in the registry.
