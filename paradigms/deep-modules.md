# Deep modules

**A small interface with a lot of behaviour behind it.** A caller should learn little and get much. Before adding or keeping a module, apply the **deletion test**: if you deleted it, would complexity vanish (it was a pass-through) or reappear in every caller (it earns its keep)?

Vocabulary: a **module** is anything with an interface and an implementation (a function, a class, a file, a package). Its **interface** is everything a caller must know: signature, invariants, ordering, error cases, configuration. **Depth** is behaviour per unit of interface. Build-for-today and reuse live in `design-doctrine`; state shape lives in `choose-the-right-state`.

Where shared code goes is `feature-slices` › _The roles_. Each job has one established way to do it: use that, don't add a second one.

## Depth

A shallow module makes every caller learn its interface and still do the work. Bugs then live in the gap between callers.

A deep call hides the request, the status check and the parsing behind one line, so every caller gets checked data: the work is written once, behind the call.

- A method whose body forwards its arguments to another object is a pass-through. Delete it and call the target.
- A function that takes nearly the same parameters as the one it calls adds a name and no behaviour. Give it something to hide, or remove it.
- A value handed down through several functions that never use it is a sign the middle layers are in the wrong place. Let the code that needs it receive it directly.
- A wrapper earns its place only at a real **seam**: two implementations exist (production and a test fake). One adapter is a hypothetical seam.
- Every export, every parameter and every boolean flag is something a caller must learn. Shared code earns each one by hiding more than it asks.

## Pull complexity down

When every caller wraps a call in the same error handling, absence check or fallback, the complexity belongs inside the callee, written once.

- **Make the common case simple.** A required parameter that nearly every caller sets to the same value becomes a default.
- **Define errors out of existence** where the meaning allows: closing something that is already closed is a no-op, not an error.
- An error a caller can act on stays an error. Map it once, at the edge.
- **A key, path or format has one home.** A string written out in two places is a rule two places must remember. Export it once; when both sides of a wire use it, from the wire types.

## One job

A class or file with several reasons to change drags unrelated edits together, and nobody can name it.

- Split by **knowledge**, not by execution order: a "read, then parse, then write" split that shares one format leaks that format into three places.
- Branch over a **closed set** of variants so that the tools prove every variant is handled. Behaviour that varies across an open set of types lives on the types, never in a chain of type checks.
- A type keeps its promises: no method that only fails with "not implemented".
- Interfaces stay small. A function that takes a large type and reads two of its fields wants those two fields.
- A class whose methods fall into groups that share no field is two classes.
- Shared code that changes every time a different feature changes has more than one job. Split it by reason to change, or move each feature's part into the feature.
- New code goes into modules named after one job. A file you touch sheds a job rather than gaining one.

## General stays general

Shared code works for any feature. It takes data and callbacks, and owns its own types. It never names a feature or a product concept. The UI kit is the strictest case: a generic kit that knows no word of the product.

A status badge knows a label and a tone, not what "healthy" means.

When shared code names a feature, every change to that feature can break code that seems unrelated. When you find feature knowledge in shared code, move it to the feature that owns it.

## Honest functions

A function's signature tells the whole story.

- **Few inputs, each named for what it is.** Several values that always travel together become one type. A boolean that switches behaviour becomes two functions or a set of variants.
- **Ask or tell, not both:** a function returns a value or changes state, never both.
- **Don't change what you were given.** Build a new collection or record and return it.
- **No hidden call order.** If `b()` only works after `a()`, make `a()` produce what `b()` needs.
- **Values in, values out** where you can (`functional-core`).

## Tell, don't ask

Logic lives with the data it uses. Code that reads three fields of another object to decide something is that object's behaviour, written in the wrong place.

- Talk to your neighbour, not to its internals: `a.b.c.d` reaches through objects you don't own and breaks when any of them changes shape. Ask the first object, or pass the inner value in.
- A method that reads another object's fields more than its own belongs to that object.

## Names that explain

A precise name replaces a comment. If a module is hard to name, it does too much or too little.

- Full words, the product's words, one name per concept.
- A name with "and" is two jobs. A file named `utils`, `helpers`, `misc`, `shared` or `common` has no job; name it after its responsibility.
- Code that does a job is a **service** named after the job, not a "helper".
- Comments carry only what the code cannot say: the reason, an invariant, a hidden constraint. One short line.

## Gotchas

- **Copied code is new code.** Lines carried over from another file bring their violations along. Read them as if you wrote them.
- **A re-export is an export.** A file that re-exports everything makes the whole package the interface. Export what callers use.
- **Splitting a function only to lower a complexity number** moves the branches without removing them. Pull the decision down, or find the two jobs.

## Red flags: stop and rethink

- A method that only forwards its arguments → delete it and call the target.
- The same error handling, absence check or fallback around one callee in three places → move it into the callee.
- A chain of type checks → a closed set of variants handled exhaustively, or behaviour on the types.
- Shared code naming a feature → pass the data in; the feature owns the knowledge.
- A boolean parameter that picks a code path → split the function.
- A name with "and", or a new `utils` file → split the job, name the file after it.
- A comment that restates the next line → delete it and improve the name.

## Quick reference

| Situation                        | Do                                                         |
| -------------------------------- | ---------------------------------------------------------- |
| Wrapper that only forwards       | Delete it, unless two implementations exist                |
| Same handling at every call site | Move it into the callee                                    |
| Error the caller can't act on    | Define it out of existence                                 |
| File with two reasons to change  | Split by knowledge                                         |
| Varying behaviour across types   | A closed set handled exhaustively, or methods on the types |
| Shared code that names a feature | Pass the data in; keep the knowledge in the feature        |
| Decision about one thing's data  | A function on the service that owns that thing             |
| Hard to name                     | Re-cut the module                                          |

## Provenance

John Ousterhout, _A Philosophy of Software Design_; SOLID; the vocabulary of depth, seams and the deletion test.
