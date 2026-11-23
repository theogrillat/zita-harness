# Frontend dialect

**A house choice for every recurring job.** The agent's first instinct is the tutorial answer: a direct call to a notice library, the browser's own confirm box, a colour written in place, a 400-line page file. The house choice is one import away, and it already handles the edge cases the tutorial answer ships as bugs. Apply this **before** writing, not after review.

The screen is drawn from state. A view draws what it is given; look and feel come from design tokens; every recurring job, like calling the server or telling the user something, goes through the one service that owns it.

## Wire types come from the contract

The shared wire contract is the one owner of every wire shape: a schema per request and response, and the type inferred from it. A hand-written response type is a second copy that compiles today and silently drifts the day the schema changes.

```text
Illustrative.

Wrong: declare a "session response" type with an ID and a title, by hand.
Right: import the session type the contract infers from its schema.
```

- A type named like a wire shape (a response, a request, a payload) is declared only in the contract.
- A wire schema is strict: it rejects keys it does not know, so a typo or a stale field fails at the edge.
- A path or an event name both sides spell is exported from the contract too.
- The API client parses every response with its schema. A view never sees unchecked data, so it never needs a cast.

## The house services

Each recurring job has one service. Reach for it; a second way loses the policy the first one carries. When a job is missing here, find how the app already does it before writing a new one.

| Job                                   | House service                                                        |
| ------------------------------------- | -------------------------------------------------------------------- |
| Call the server                       | the API client                                                       |
| Read a stream of events               | the stream client                                                    |
| Server data in a view                 | one async owner per resource, in the feature (`choose-the-right-state`) |
| A notice to the user                  | the notifications service, the only module that imports a notice library |
| A primitive (button, dialog, badge)   | the shared UI kit                                                    |

- **Services, not helpers.** Code that does a job is a module named after the job. A service that reaches outside (the server, the stream) has an interface and is read from where a test can swap it. Everything else is a plain module.
- **Notify only what the user would not otherwise notice.** A change the screen already shows needs no notice. An error notice says what to do next. Validation errors show inline under the field.
- **Confirm by risk:** nothing for what is trivially reversible; an undo for what can be restored; a dialog for what cannot. Never the browser's own confirm or alert box.
- **Nothing logs to the console.** A user-facing problem is shown; a developer-facing one is thrown.

## Tokens, not literals

Colours, radii and shadows are design tokens, defined once in the UI kit and read through semantic names. A colour written in a view is a fork of the palette that the next token change, and dark mode, will miss.

- Use names that say the role: text and muted text; background, muted and accent surfaces; borders and inputs; primary and destructive actions; the focus ring.
- No colour literal anywhere: no hex value, no colour function, no raw palette name such as "red 600". A missing colour is a new token in the UI kit, with its light and dark values.
- Primitives that a tool generates into the UI kit belong to that tool. Add one with the tool; change its look through tokens and variants, not by editing it.
- The UI kit is generic: it knows no product words (`deep-modules` › _General stays general_).

## The shape of a view

**A page file is an adapter; a view does one job.** Small pieces are what let a feature be read, tested and deleted (`feature-slices`).

- A page file maps an address to a feature's view and validates the address's parameters. No state, no logic.
- A feature keeps its views, its state and its logic together, under the names its template gives (`feature-slices` › _The feature template_).
- Every view declares the inputs it takes and what it returns.
- Logic leaves the view: as a named unit of view logic, one aspect each, or as a pure function in the domain.
- One interaction, one capability check, applied to every way in (pointer, keyboard, menu).
- When you add to an oversized file, the new code goes into a new small view or unit, not into the file.

## Copy and accessibility

**The visible text is the name.** A screen-reader or speech-input user must get what a sighted user reads, in the same order.

```text
Illustrative. A button that shows a session's title and resumes it:

visible text:  "<session title>, resume"   value first, then purpose
its name:      the same text, from the same source; no separate fixed label
unavailable:   marked unavailable, still focusable and readable, guarded from the keyboard
```

- Derive the accessible name from the same source as the visible label, value first.
- A control whose readout is current but whose action is unavailable is marked unavailable, not switched off, so it stays focusable and readable. Guard its action from the keyboard too.
- Every interactive element is reachable and usable from the keyboard.
- Copy: plain words, the product's words, no technical IDs. No em dash in user-facing text; use a comma, colon, period or parentheses.
- Reduced motion still needs a visible loading cue.

## Gotchas

- **Two notices on one failure.** An action whose caller reports its own error must handle that error itself, or a default handler shows a second message.
- **The test environment has no layout.** Truncation, overflow and hit-testing cannot be proven by asserting style names; assert what the user reads.
- **Async data shows its pending state first.** A view must show something sensible before data arrives.

## Red flags: stop

| You are about to…                                       | Do this instead                                                    |
| ------------------------------------------------------- | ------------------------------------------------------------------ |
| declare a response type by hand                         | import the type from the contract, or add its schema there         |
| call the network from a view or a state holder          | a method on the API client                                         |
| import a notice library                                 | the notifications service                                          |
| notify "Saved" after an inline edit                     | nothing: the screen already shows it                               |
| open the browser's confirm or alert box                 | an undo, or a dialog from the UI kit                               |
| write a colour value or a raw palette name              | a semantic token, or the destructive variant                       |
| edit a primitive the kit's tool generated               | a token, a variant, or a wrapper beside it                         |
| add state or logic to a page file                       | move it into the feature's view                                    |
| name a module "helpers" or "utils"                      | a service named after its job                                      |
| put a product word in the UI kit                        | keep it generic; the feature owns the word                         |
| give a button a fixed label different from what it shows | let the visible text be the name                                  |
| log to the console                                      | show it, throw it, or delete it                                    |

## Quick reference

| Need                          | Reach for                                          |
| ----------------------------- | -------------------------------------------------- |
| A wire type                   | the contract                                       |
| Server data                   | an async owner over the API client                 |
| Feedback after an async job   | the notifications service                          |
| A destructive action          | undo if it can be restored, a dialog if it cannot  |
| Colours, radius, shadows      | the tokens, through their semantic names           |
| A new primitive               | the kit's tool, into the UI kit                    |
| A tab, filter or selection    | the address (`choose-the-right-state`)             |
