# Outside services

**Every outside call sits behind an adapter, and every event can arrive twice.**

An outside service is anything the codebase doesn't own: someone else's code, latency, outages and breaking changes. A vendor's library, a model provider, a remote API, and, seen from a client, the codebase's own server and its event stream. Three things go wrong at that boundary, and each section below guards one of them:

- **The service's shapes leak into the codebase.** The fix is the _seam_: one adapter per service.
- **A call hangs, or is repeated into a duplicate.** The fix is _bounded_ calls, retrying only what can recover, and handlers that are _safe to run twice_.
- **A secret escapes.** The fix is keeping it out of logs, responses and the client.

Who calls the adapter and where its result goes belongs to `server-use-case`. Faking adapters in tests belongs to `testing`.

## Adapters are the seam

Each outside service gets one thin, typed module in the adapter role.

- **Inside the adapter:** the vendor's import, the vendor's errors, and turning the vendor's values into the codebase's own types.
- **Outside it:** actions, handlers, state and screens never import the vendor and never see one of its objects.

The adapter is the only place to fake in a test, and the only file to change when the vendor changes its API. That makes it the one place an upgrade can break unnoticed, so it stays thin enough to read in one screen.

- **An adapter that tests fake has an interface;** the fake is its second implementation. Everything else is a plain module.
- **A client has one API client and one stream client.** The low-level network calls appear nowhere else. A feature adds a method or a schema, not a second client.
- **An adapter returns checked data.** A response is parsed with its schema from the shared wire contract before anything else sees it.
- **A library that draws what a service sends is imported only where that drawing is owned,** and in adapters.
- **A module you touch that imports a vendor directly moves that use into an adapter.**

## Bound every call

Every outside call has a way to end. A hung call without one holds a request, a stream and the user's attention until the process is killed.

- **Every call takes a cancellation signal:** the caller's, or a timeout when there is no caller to cancel it.
- **A signal travels down unchanged.** A function that receives one passes it to the calls it makes.
- **Long work is bounded by cancellation, not by a short timeout.** The user can stop it, and stopping reaches the vendor.
- **Closing the screen ends the work it started,** or the work is explicitly detached and says so.

## Retry what can recover

Classify a failure before retrying it:

- **Transient** (timeouts, dropped connections, server errors, rate limits): retry with backoff, under a cap.
- **Permanent** (a refused or malformed request, a validation error, "this is gone"): never retry. Return a typed outcome.

The split belongs **in the adapter**, because its callers decide what to show.

- **One retry policy, in one place.** The first adapter that needs one writes the policy once, and later adapters reuse it.
- **A cached query that already retries by its own rule** is not wrapped in a second loop.
- **A stream reconnects on its own, so an event can arrive twice.** Every event carries an ID, and applying one twice changes nothing.
- **A retried command must not act twice.** A request sent again after a timeout is a second action unless it carries a key the receiver recognises.

```text
Illustrative. Applying an event twice is harmless.

apply(events, next) =
  events                 if some event in events has next's ID
  events followed by next  otherwise
```

## Secrets stay secret

Keys and tokens never reach a log line, an error message, a response or the code shipped to a client.

- **A credential stays with whoever owns it.** If a platform or a vendor holds it, the code never reads it into its own types, never copies it into a response, and never sends it to a client.
- **Log identifiers, never values:** a session ID, not a prompt; "has a token", not the token.
- **An error from a vendor is not safe to forward.** Its message can carry a key or a path. Map it to the codebase's own failure at the adapter.
- **Secrets come from the environment,** never from code or test fixtures.

## New dependencies are a decision

A new package is code the team maintains, upgrades and audits. Before adding one:

1. **Check what's already installed,** and what the shared code already provides.
2. **Prefer the platform** (the runtime, the standard library) or the package already doing the same job.
3. **If it's still needed, say why:** what it replaces, whether it is maintained, its licence.

A vendor's library is a dependency and an adapter at once. It enters through its adapter, never through a call site. A package belongs to the one part of the codebase that imports it.

## Gotchas

- **A stream that reconnects replays from where the server says, not from where the client stopped.** Deduplicate by event ID.
- **A timeout and a user's cancel are different outcomes.** One is a failure to show; the other is what the user asked for.
- **A vendor upgrade changes shapes without changing types** when its types are loose. The adapter parses what it receives.

## Red flags: stop

- **A vendor import in an action, a handler, a state holder or a screen.** Add or extend the adapter, and call that instead.
- **A raw network call or stream outside an adapter.** Use the API client or the stream client.
- **An outside call with no cancellation signal.** Pass the caller's, or a timeout.
- **A loop that retries any error.** Classify first, and retry only transient failures.
- **A second retry loop around a query that already retries.**
- **A token, a key, a prompt or a raw vendor error in a log call or a response.** Log the identifier and the codebase's own failure kind.
- **A new package added at a call site.** Check what's installed, then add it behind an adapter.

## Quick reference

| Situation                            | Do this                                                     |
| ------------------------------------ | ----------------------------------------------------------- |
| Calling a vendor                     | One method on its adapter, returning the codebase's types   |
| Calling the server from a client     | A method on the API client, parsed with a contract schema   |
| Reading a stream of events           | The stream client                                           |
| Any outside call                     | A cancellation signal, passed down from the caller          |
| A vendor error                       | Transient → retry under the cap; permanent → typed outcome  |
| An event that may repeat             | Key it on its ID; applying it twice changes nothing         |
| A credential                         | Leave it with its owner; never log it or send it on         |
| New package                          | Check what's installed; say why; one part of the code owns it |
| Which services count as outside      | Any code you don't own or any process you don't run         |
