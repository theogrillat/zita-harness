---
triggers: deciding what lives in the browser or on the server, a helper that may already exist in common/ or a package
---
### Why pigen builds for today

pigen is a young, local, single-user tool. Features are tried, reworked and deleted fast, so every layer is a cost paid on every future change.

### Roles and names here

- The server is `apps/server`; the client is the browser, `apps/web`.
- Shared code is each app's `common/` and the packages under `packages/*`.
- A service is a plain module object by default, called directly. The services that reach outside have an interface, because the test fake is their second implementation.

```ts
// Illustrative. One implementation: a plain object, called directly.
export const titles = {
  forSession(session: Session): string { … },
};

// An interface appears with its second implementation, for example the fake
// a test needs in front of an outside SDK.
```

### The server owns the session

`browser state = f(server)`. The server holds the session: its messages, its tool events, its generated UI. The browser renders what the server sends.

- The server decides what a session contains, what a tool did, and which generated component is valid.
- The browser may preview a message shown as sent, or a button shown as pressed. The server's answer replaces the preview.
- Join data to rendered rows by server ID, never by a display label.
- The animation plays on the click; the data changes when the server confirms.

### Reuse here

- Search `common/`, the packages and the installed dependencies before writing a helper.
- Code moves to `common/` or a package when a third feature needs it.
- The one way to do each job: one API client, one event stream, one notifications service, one logger. A second API client, toast call or logger is the red flag.

```ts
// Illustrative. One caller: the function stays private in its caller's file.
function formatElapsed(seconds: number): string { … }

// Second caller: extract it. A third feature needs it: move it to common/.
```

### Replace, don't layer

There are no users to migrate and no data to keep. Nothing in pigen justifies two paths.

### Cross-references

- A fake of code pigen owns means the test is cut in the wrong place: `testing` › _Fake only what you don't own_.
