# Feature slices

**A feature is deletable.** Deleting it means removing its folders, its wire types and its registry lines, and nothing else breaks. Features are tried, reworked and killed fast; a feature that is cheap to delete is also cheap to change.

## The roles

**The path is the declaration.** The repo maps its paths onto roles, so the place of a file in the tree says which role it plays. Putting code where features live makes it a feature, and every rule about features applies at once. There is no list of files to update.

| Role                                 | Holds                                                                                          | May import             |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- | ---------------------- |
| **Registry**                         | wiring only: the route table, the route declarations, the process entry                        | everything             |
| **Feature**                          | one product capability each; every new feature lands here                                      | shared code            |
| **Shared code that speaks the product** | what every feature of a project shares, in the product's words                              | generic building blocks |
| **Generic building blocks**          | shared code with no product knowledge: shared adapters, the logger, the UI kit, the wire types | nothing above it       |

Dependencies point down the table. The registries are the only code that names a feature from outside it.

Each generic building block has one job: the wire types are the schemas both sides of a wire share, one file per feature; the UI kit holds generic interface primitives and the design tokens.

Inside any role, two more roles carry rules: **domain** code is pure (`functional-core`), and an **adapter** is the only place an outside service's client is imported (`outside-services`).

## One shape for every feature

Every feature has the same shape, and every file in it has a known role: its edge, its errors, one action per use case, its adapters, its domain rules each with a test beside it, its views and its client state, its wire types, and its test through its edge. A new feature reads like the last one, and a reviewer knows where to look.

- A feature can span several projects (a backend half and a client half) and the wire types. `<name>` is the feature's one name everywhere: every folder, its wire types file, the import path.
- A file that fits none of the feature's roles has no place yet. Name it and place it by what it is, or it belongs in another role.
- Nothing sits loose at the top of a project.

How a feature's backend is shaped is `server-use-case`. Its client state is `choose-the-right-state`.

## Wired in one place

A feature is plugged in by **registry lines**. Deleting it is then a search for those lines, not an archaeology dig.

- **A backend has one line per feature:** its routes mounted in the route table.
- **A client has one line per place the feature appears:** the route declaration that shows it.
- **Each line is removable on its own:** a chained call, a list entry, a child element, an object property or a statement. A feature built in one step and mounted in another takes two edits to remove.
- **A registry builds things once and passes them down.** A feature receives its adapters and clients as arguments; it never builds them and never imports a registry.

The test of a feature's wiring is to imagine it gone: remove its folders and its registry lines, and everything else must still build and pass its tests.

## Nothing reaches in

From outside a feature, nothing touches its code except the registries. Every reach-in is a line that breaks the day the feature is deleted, and usually a line nobody remembers exists.

- **Features don't import features.** Two features that need the same thing need it from shared code.
- **Shared code never imports a feature.** When shared code must respond to a feature, it takes a callback or data as an argument and the registry passes the feature's part in.
- **A feature reaches its own files with relative paths,** and everything outside it through the project's absolute import path.
- **A test outside a feature that needs the feature is a reach-in too.** A feature's behaviour is tested inside its folder.
- **Files that keep changing together with no import between them share a rule nobody wrote down.** Give the shared rule one home, so the next change is made once.

A reach-in you find while editing is not a pattern to copy. New code goes through shared code, and a reach-in you touch moves down with it.

## Shared on the third use

Code moves to shared code on its **third** use, not its first.

- Two features with a similar function keep two copies. The wrong shared abstraction costs more than the duplicate.
- On the third copy, promote one version and delete the copies in the same change.
- A wrapper around an outside technology (an outside service's client, the server's API) is the one exception: it is general from day one, and is an adapter.
- **Shared code knows no feature.** No feature name in its identifiers or branches, and it never imports a feature or a registry.
- **A change to a feature stays in the feature.** When most of a feature change lands in shared code, the feature is leaking, or the shared code is missing a general capability. Name which.

What a good shared module looks like from the inside is `deep-modules`; when to reuse rather than write is `design-doctrine`.

## Gotchas

- **A feature's wire types are part of the feature,** even when they sit with the shared code. Delete them with the feature.
- **A route declaration is a registry line, not a view.** Logic placed there cannot be deleted with the feature.
- **Deleting a feature can leave shared code with no caller.** That code was the feature's all along. Delete it too.

## Red flags: stop and rethink

- An import from another feature's folder → move the shared part to shared code, or keep two copies until the third use.
- A feature importing a registry → take what it needs as an argument.
- Shared code importing a feature → pass the data or the callback in.
- A function copied a third time → promote it, delete the copies.
- A feature word inside shared code → the code belongs in the feature, or the caller passes it in.
- A new file that matches no role in the feature's shape → place it by what it is.
- Deleting your feature would need edits outside its folders, its wire types and its registry lines → something reaches in; find it.

## Quick reference

| Situation                            | Do                                                                    |
| ------------------------------------ | --------------------------------------------------------------------- |
| New feature                          | Its folders in the feature's shape, its wire types, one registry line each |
| Need another feature's code          | Shared code, on the third use; two copies until then                  |
| Shared code must respond to a feature | It takes a callback; the registry passes the feature's part in        |
| Similar function in a second feature | Keep the copy                                                         |
| …in a third                          | Promote it to shared code, delete the copies                          |
| Killing a feature                    | Delete its folders, its wire types and its registry lines             |
| New generic building block           | Shared code, once it has three users or wraps an outside technology   |
