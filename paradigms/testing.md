# Testing

**A test protects behaviour through the front door. Fake only what you don't own.**

A test earns its place by failing when behaviour breaks and staying green when only the inside changes. Everything below serves those two properties. Write the test first, watch it go **red** for the reason you named, then make it green.

## What makes a test good

Read this before writing one. A good test scores on four pillars (Khorikov), and the first two trade against each other:

1. **Protection against regressions:** it runs real code and catches real bugs.
2. **Resistance to refactoring:** it survives a rename, an extracted function, a reordered call. It asserts outcomes, never the route the code took.
3. **Fast feedback:** milliseconds for the pure core, and not much more for a feature.
4. **Maintainability:** it reads like a spec of one scenario.

Pick the test by the kind of code:

| Code                                         | Test                                                                |
| -------------------------------------------- | ------------------------------------------------------------------- |
| Pure rules (the domain)                      | A unit test beside the file: inputs in, compare the returned value  |
| A feature's entry points and actions         | One test through the entry point, with the app built from fakes     |
| A feature's screens                          | Show the screen with its real state, then act as the user does      |
| Trivial glue (a constant, a registry line)   | No test                                                             |
| Complex code with many collaborators         | Split it first into a pure core and a thin shell, then test both    |

Name the production change that would make the new test fail before writing it.

## Through the front door

Call the code the way its users do, and assert on what they can observe.

- **A server feature:** build the app with its dependencies and send it a request. Assert the status and the body of the response.
- **A screen:** put it up with its real state, then click, type and read what the user reads.
- **The pure core:** call the function, compare the result. No fakes.

The interface is the test surface. A test that reaches past it, by importing an action or an entry point directly, reading a private field, or needing a test-only branch in production code, tests how the code is written. Go through the front door, or move the logic into the domain and test it there.

The test of a test: rename every private name in the code it covers. A test that then fails depends on how the code is written.

## Fake only what you don't own

Everything the codebase owns runs for real in a test: entry points, actions, domain rules, state, screens.

| Dependency                              | In tests                                                         |
| --------------------------------------- | ---------------------------------------------------------------- |
| An outside service or a vendor library  | A fake of its adapter, passed in through the app's dependencies  |
| The server, seen from the client        | A fake client, set where the client is read from                 |
| An event stream                         | A fake stream adapter, set the same way                          |
| The filesystem                          | A real temporary directory                                       |
| Clock, IDs, randomness                  | Passed in as arguments, never patched                            |

- **A fake is passed in, never patched in.** Replacing a module or spying on a function we own hides real breakage. If something isn't behind an adapter, it isn't fakeable.
- **A read is scripted:** the fake returns what the test says. Never assert how it was called.
- **A command is recorded:** a fake that keeps what it was sent, and the test asserts on that record. Asserting that a function was called checks the route, not the result.
- **A fake parses with the real schema,** so a fixture that drifts from the wire contract fails the test. A fixture forced into shape with a cast skips that check.
- **The adapter itself** is the one place a dependency upgrade can break unnoticed. Keep it thin, and give it its own test when it holds logic.

## A test must be able to fail

A test you cannot make red is not testing the right thing.

- **Prove the red.** A failure to load is not red. Make the test reach its own assertion, then break the production line it guards and watch it fail.
- **Write expected values down.** The literal answer, never an expected value computed with the code under test.
- **Cover the edges of a decision.** A comparison has a boundary; a test on one side only still passes when `>` becomes `>=`.
- **Pin the refusal before the absence.** "Nothing happened" holds for every request that never arrived; assert the refusal first.
- **Coverage is a floor.** Every new statement runs in a test; a line run unasserted proves nothing.
- **Never weaken the suite to go green.** A deleted test, a removed assertion, an added skip or a loosened config needs the same care as a production change.

## Readable tests

- **One scenario per test.** Arrange, act once, assert. No branch, loop or error handling in a test; use a table of cases for many inputs.
- **Assert behaviour, not markup:** no snapshots, no style names, no shape of the screen's tree. Find elements by role or by text.
- **Names say the behaviour** in full words: "is zero when the clock reads earlier than the start".
- **A long setup is a design signal.** A test that needs many lines before its first assertion is testing code with too many collaborators.
- **Shared setup** is a function the test calls, in the test file or beside the fake it builds.

## Isolation and speed

- **No shared mutable state.** Nothing mutable at file level. Each test builds what it needs. Tests run in any order, and must pass in any order.
- **A test owns its inputs.** A test that reads the clock, a temp file another test left, or a random value passes on some runs and fails on others.
- **Run the tests of what you changed while you work,** and the whole suite before you say the work is done.
- **Deterministic fixtures.** Fixed dates and IDs, written in the test.

## Red flags: stop

- Replacing a module or spying on a function you own → pass a fake in through the dependencies.
- Asserting that a fake was called with some arguments → assert the response, the screen, or what the fake recorded.
- A test importing an action or an entry point directly → go through the app, or move the rule into the domain.
- Reading a private field → assert what the public interface returns.
- An expected value computed with the function under test → write the literal.
- A new test that was green before the implementation existed → it can't fail; pin the response first.
- A snapshot, a style name or the shape of the screen's tree in an assertion → assert what the user sees.
- Mutable state at file level in a test file → build it inside the test.
- A skipped test, a focused test, a deleted assertion → fix the code, or ask.

## Quick reference

| Situation                        | Do                                                                    |
| -------------------------------- | --------------------------------------------------------------------- |
| New entry point                  | A test through the app: the golden path, then one per error case      |
| New pure rule                    | A unit test beside it, with written-down cases at each boundary       |
| Outside service in the path      | A fake of its adapter, passed in                                      |
| A command to an outside service  | A recording fake; assert on what it recorded                          |
| Server data on the client        | The fake client, set where the client is read, fresh for each test    |
| A guard that must refuse         | Assert the refusal, then the absence                                  |
| Which seam to fake               | The adapter in front of the outside service                           |
