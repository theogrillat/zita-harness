# Server use case

**Thin edge, one use case per action.** A request crosses a thin _edge_ (the handler and its schemas) into exactly one _action_ that owns the use case from start to finish. Nothing below the edge knows the transport exists; nothing above the action knows a vendor exists.

```text
request  ──▶ handler ──▶ request schema  ──▶ command ──▶ action ──▶ adapters · domain
response ◀── handler ◀── response schema ◀── result  ◀──┘   a union: the success and each failure
```

The examples below use an illustrative "start session" use case. The names are made up; the shape is the rule.

## The request path

Each layer is a different abstraction, and imports only point down: registry → handlers → actions → (adapters | domain).

| Role     | Owns                                                           |
| -------- | -------------------------------------------------------------- |
| registry | builds the dependencies once, mounts each feature              |
| handler  | the request in, the response out: parse, call one action, map the result |
| action   | one use case, start to finish                                  |
| adapter  | one outside service, in the codebase's own types               |
| domain   | the pure rules                                                 |

A handler does three things: parse the request with its schema, call one action, map the result to a response. A handler that reaches an adapter or the domain has started doing the action's job, and that logic is then out of reach of every other entry point.

- The domain imports only other domain code. An adapter imports no action, handler or registry. An action imports no handler or registry.
- Nothing below the registry imports the registry. A feature receives what it needs as arguments.
- Outside calls go through adapters (`outside-services`); rules live in the pure core (`functional-core`).
- Logic shared by two actions moves down, never sideways: into the domain or behind an adapter. Logic used by one action stays private in that action's file.

## Parse at the edge

Untyped data stops at the handler. Past it, only typed values cross layers.

- Every request body, query and parameter is parsed with a schema from the shared wire contract before anything reads it. Every response is built through its schema too.
- A wire schema is strict: an unknown key is an error, so a typo or a stale field fails at the edge.
- A wire contract names every shape. No untyped value and no open map of anything crosses a layer.
- An action never validates the shape of its input. It receives a value that is already valid, and decides what the product allows.
- Keys, paths and event names come from a constant or a closed set, never a bare string written twice.

## One action per use case

One exported function, one file, one use case. Its contract is declared in its own file:

```text
Illustrative.

start session (command, deps) → result

deps:   the runtime adapter, the clock
result: started (with the session)
      | folder not found (with the path)
```

- The file declares what the action returns, as a union of its success and each failure.
- **An action receives its dependencies; it does not build them.** Adapters, the clock and the logger arrive as arguments. The registry builds them once. A test passes fakes the same way.
- **An action never calls another action.** Two use cases that need the same step share it one layer down.
- **An action coordinates.** A branch that decides something is a rule: it moves to the domain.

## Errors mapped once

An action **returns** its expected failures as members of its result union, each with a kind. It does not throw them.

The handler is the one place a failure becomes a response status, in one branch over every member that the tools check is complete.

- Adding a failure to the union breaks the build in every handler that forgot it. A thrown error would escape as an internal error instead.
- The failures a feature's actions share are declared once, in the feature.
- **An adapter turns a vendor's exceptions into failure values** the action can return. The vendor's error never travels up.
- **Only the unexpected is thrown:** a broken invariant, a bug. It becomes an internal error, and it is logged once, at the edge.
- No catch-all inside a handler or an action. Catch what the call can raise, around that call only. An empty catch, or one that only rethrows, hides the failure or adds nothing.

## Who can reach the server

A server that runs on the user's machine runs with the user's rights. If it can run an agent that reads files and executes commands, anything that can reach it can do the same.

- **Listen on the loopback address only.** A server bound to every interface is open to the whole network.
- **A browser is not a trusted caller.** Any website the user visits can send requests to a local port. Check the request's origin against the client's own, and accept state-changing requests only in the structured format a plain page cannot send without asking.
- **A path from a request is untrusted.** Resolve it, then check it sits inside the folder it is meant for. Never join it and read.
- **Request text never reaches a shell, an evaluator or a dynamic load** as code.
- **A response carries only what the screen needs.** No environment, no absolute paths it did not ask for, no vendor error text.

## Logs at the boundaries

Logs are structured events at boundaries, not a story told inside functions.

- One logger is the only logging interface. It is built once in the registry and passed down. Nothing prints straight to the console.
- A call is a fixed event name plus fields: `session_started` with `{ sessionId }`. Values go in the fields, never in the event name, so a line can be searched and counted.
- Log where something crosses a boundary: a request served, an outside call that failed, a session that started or ended. Not every step in between.
- Pick the level by meaning: warn for degraded, error when the user is affected and someone must act. An expected outcome is info.
- No secret, token, prompt or file content in a field (`outside-services` › _Secrets stay secret_).
- The domain never logs. It returns what happened as a value, and the shell logs it.

## Gotchas

- **A handler's response type is only as good as its schema.** Building the response by hand skips the check; always go through the response schema.
- **Async work started and not awaited is lost on error.** Await it, or hand it to something that owns its failure.
- **A failure kind is part of the wire contract** once the handler sends it. Its name lives in the contract.
- **A streamed response has two failure moments:** before the first byte (a status) and after (an event on the stream). Model both.

## Red flags: stop

| You are about to…                                       | Instead                                                          |
| ------------------------------------------------------- | ---------------------------------------------------------------- |
| reach an adapter or the domain from a handler           | call the action; the action reaches them                         |
| call one action from another                            | move the shared step down a layer and call it from both          |
| throw an expected failure in an action                  | return it as a member of the result union                        |
| catch everything around a whole handler                 | map each failure kind in the branch; let the unexpected escape   |
| build an adapter or a client inside an action           | take it as a dependency                                          |
| read the raw request inside an action                   | parse in the handler, pass a command                             |
| pass an open map of anything to an action               | a named type from a contract schema                              |
| put a value inside a log message                        | a fixed event name, the value in a field                         |
| print straight to the console                           | the logger, or nothing                                           |
| read a file at a path taken from the request            | resolve it and check it is inside the allowed folder             |

## Quick reference

| Situation                              | Where it goes                                                      |
| -------------------------------------- | ------------------------------------------------------------------ |
| New endpoint                           | a schema in the contract, a handler, an action file                |
| Input rule (type, range, required key) | the request schema                                                 |
| Product rule                           | the action, or the pure rule it calls (`functional-core`)          |
| Calling a vendor                       | an adapter (`outside-services`)                                    |
| Failure → status                       | one branch per member, in the handler only                         |
| A dependency the action needs          | an argument, built once in the registry                            |
| Something worth recording              | one structured log line at the boundary                            |
