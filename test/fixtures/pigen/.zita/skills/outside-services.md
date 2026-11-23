---
triggers: the pi SDK, the A2UI SDKs, a model provider, the server API from the browser, the event stream, a provider token or key; an SDK import outside adapters/, fetch or an EventSource outside adapters/, a retry loop, an outside call with no AbortSignal
---
## pigen's outside services

- **The server:** the pi SDK (and, through it, the model providers and the tools an agent runs) and the A2UI agent SDK.
- **The browser:** the server's HTTP API, its event stream and the A2UI renderer.

Adapters live in an `adapters/` folder. The SDK import, the SDK's errors and the mapping into pigen's types stay there.

```ts
// Illustrative: the SDK stops at the adapter.
export interface Runtime {
  version(): string;
  send(prompt: Prompt, signal: AbortSignal): Promise<Turn>;
}
```

- An adapter with no fake is a plain module (`design-doctrine` › _Build for today_).
- **The browser has one API client and one stream client,** both in `common/adapters/`. `fetch` and `EventSource` appear nowhere else.
- A response is parsed with its schema from `packages/protocol`.
- **The A2UI renderer is imported only in `packages/catalog` and in web adapters** (`session-catalog`). The A2UI agent SDK is imported only in server adapters.

## Bounding calls

```ts
// Illustrative: the caller's signal travels all the way down.
const response = await fetchFrom(path, { signal });
```

- Every call takes an `AbortSignal`: the caller's, or `AbortSignal.timeout(ms)`.
- A long agent turn is bounded by cancellation, not by a short timeout. The user can stop it, and stopping reaches the pi SDK.
- **`AbortSignal.timeout` rejects with a timeout error (`TimeoutError`), a user abort with an abort error (`AbortError`).**

## Retries

- Transient means timeouts, dropped connections, 5xx and rate limits (429). Permanent means 4xx, validation, "this is gone".
- **pigen has no retry library.** The first adapter that needs one writes the policy once, and later adapters reuse it.
- **A query that fails retries by the query library's own rule** (TanStack Query, through Jotai query atoms). Don't wrap it in a second loop.
- A prompt sent again after a timeout is a second agent turn unless the request carries a key the server recognises.

```ts
// Illustrative: applying an event twice is harmless.
function apply(
  events: readonly SessionEvent[],
  next: SessionEvent,
): readonly SessionEvent[] {
  return events.some((event) => event.id === next.id)
    ? events
    : [...events, next];
}
```

## Secrets

- **pi owns the provider credentials.** pigen never reads them into its own types, never copies them into a response, and never sends them to the browser bundle.
- Log `hasToken`, not the token.

```ts
// Illustrative
logger.info("turn_failed", { sessionId, reason: failure.kind }); // not the SDK error
```

## Dependencies

- Check the workspace manifests, and what `common/` and the packages already provide.
- A package belongs to the one workspace that imports it.
