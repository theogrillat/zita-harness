/**
 * zita's check IDs: the definitions of the target.
 *
 * Each ID says what the check protects and which skill teaches the fix. A
 * repo cannot add IDs; it gives each one a status in `.zita/checks.json`. The
 * IDs follow the original quality plan, so the numbering has gaps where a
 * check was left out.
 */

/** One check zita defines. */
export interface CheckDefinition {
  id: string;
  /** A short name, a few words. */
  name: string;
  /** What the check protects, in one sentence. Names no language, library or repo. */
  protects: string;
  /** The zita skill that teaches how to fix a finding of this check. */
  skill: string;
}

const check = (id: string, name: string, skill: string, protects: string): CheckDefinition => ({ id, name, protects, skill });

/** Every check zita defines, in the order `/zita status` lists them. */
export const CHECKS: readonly CheckDefinition[] = [
  // Features
  check("FEA-1", "Nothing reaches into a feature", "feature-slices", "Code outside a feature reaches it only through the registries, never through its internals."),
  check("FEA-2", "Changes stay in the feature", "feature-slices", "A change to a feature stays mostly inside that feature's folders."),
  check("FEA-3", "Features rarely touch core", "feature-slices", "Work on a feature seldom needs changes to core or platform code."),
  check("FEA-4", "Delete it, build stays green", "feature-slices", "Removing a feature and its registry entries leaves the build and every other test passing."),
  check("FEA-5", "Hidden coupling", "feature-slices", "Files that keep changing together depend on each other openly, so the link can be seen."),
  check("FEA-6", "Platform never imports up", "feature-slices", "Platform and shared code never depend on a feature or an app."),
  check("FEA-7", "Shared too early", "feature-slices", "A shared module has more than one consumer; code used by one feature stays in it."),
  check("FEA-8", "Every file has a known role", "feature-slices", "Every file plays a role the architecture names."),
  check("FEA-9", "New features plug in cheaply", "feature-slices", "Adding a feature touches only its own folders and the registries."),
  check("FEA-10", "Features that keep growing", "feature-slices", "A feature that keeps growing is noticed before it turns into a second app."),
  check("FEA-11", "One way to do each job", "design-doctrine", "A recurring job, such as calling the server, notifying the user or styling, is done the same way everywhere."),

  // Architecture
  check("ARC-1", "Layer order", "server-use-case", "Each layer depends only on the layers below it."),
  check("ARC-2", "No dependency cycles", "server-use-case", "No modules depend on each other in a cycle."),
  check("ARC-3", "One use case per action", "server-use-case", "Each action carries out one use case and never calls another action."),
  check("ARC-4", "Services build no dependencies", "server-use-case", "A use case receives its dependencies; it never builds them."),
  check("ARC-5", "No private access", "deep-modules", "Code uses a module through its public interface, never its private members or files."),
  check("ARC-6", "Thin edge", "server-use-case", "Entry points only parse the input, call one use case and map its result."),
  check("ARC-7", "No untyped values in contracts", "server-use-case", "Public signatures and wire types say exactly what they carry, with no escape-hatch type."),
  check("ARC-8", "No raw data across layers", "outside-services", "Outside clients and raw records stay in adapters; the layers exchange the app's own types."),
  check("ARC-9", "Parse once at the edge", "server-use-case", "Outside data is parsed into typed values once, where it enters, and trusted after that."),
  check("ARC-10", "No magic values", "server-use-case", "A literal number or string with a meaning has a name."),
  check("ARC-11", "Wire types have one home", "frontend-dialect", "The types that cross the network are defined once, in one shared place."),
  check("ARC-12", "Complete error contract", "server-use-case", "A use case declares every failure in its result, and its caller handles each one."),
  check("ARC-16", "Pure domain", "functional-core", "Domain code does no input or output and reads no clock, randomness or environment."),
  check("ARC-17", "No UI text in core", "functional-core", "Core and server code return facts, never text meant for the screen."),

  // Data and state
  check("DAT-1", "Count the possible states", "choose-the-right-state", "A state type allows few combinations, ideally only the ones that can happen."),
  check("DAT-2", "Flags that pile up", "choose-the-right-state", "Several yes-or-no flags are replaced by one value that names each legal state."),
  check("DAT-3", "Loading state, one union", "choose-the-right-state", "Loading, error and data are one state from one owner, never tracked by hand."),
  check("DAT-4", "Handle every case", "choose-the-right-state", "A branch over a set of states handles each member, and adding a member shows every place to update."),
  check("DAT-5", 'No fake "nothing"', "choose-the-right-state", "Absence is an explicit empty value, never a stand-in such as an empty string, and never assumed away."),
  check("DAT-6", "No blind casts", "choose-the-right-state", "A value's type is proven by parsing or narrowing, never asserted."),
  check("DAT-7", "One copy of each fact", "choose-the-right-state", "Each fact has one owner, and everything else reads it instead of keeping a copy."),
  check("DAT-8", "The server owns the rules", "design-doctrine", "Business rules are decided on the server; the client shows the outcome."),
  check("DAT-9", "Navigation lives in the address", "choose-the-right-state", "Tabs, selections, filters and open panels live in the address, so a reload or a shared link shows the same screen."),
  check("DAT-10", "State in the right home", "choose-the-right-state", "Each piece of state lives in the home its reach calls for: local, shared, address or server."),
  check("DAT-11", "Writes in a row", "choose-the-right-state", "One fact is written once, not split over several writes a reader can see between."),
  check("DAT-12", "Compute it, don't copy it", "choose-the-right-state", "A value that can be computed from others is computed, not stored and kept in sync."),
  check("DAT-13", "Events aren't state", "choose-the-right-state", "An event is handled where it happens, not stored as a flag for something else to act on."),
  check("DAT-14", "Animations don't touch data", "choose-the-right-state", "Animations and visual effects never change the data they show."),
  check("DAT-15", "Clean up after yourself", "choose-the-right-state", "Every listener, timer or subscription stops when its owner ends."),

  // Code design
  check("DES-1", "Lots of work, small interface", "deep-modules", "A shared module does a lot behind a small interface, and its tests prove the work."),
  check("DES-2", "Interface cost", "deep-modules", "A shared module's exports, parameters and flags do not grow without a reason."),
  check("DES-3", "Methods that only pass along", "deep-modules", "A method does more than forward the call to another object."),
  check("DES-4", "Values passed straight through", "deep-modules", "A value is not handed down through layers that never use it."),
  check("DES-5", "Each layer adds something", "deep-modules", "A layer adds meaning instead of repeating the parameters of the one below it."),
  check("DES-6", "Common case simple", "deep-modules", "The usual call needs no argument that every caller sets the same way."),
  check("DES-7", "Pull complexity down", "deep-modules", "Error handling and fallbacks live inside the callee, not repeated at each call site."),
  check("DES-8", "Split by knowledge, not time", "deep-modules", "Modules are split by what they know, not by the order in which steps run."),
  check("DES-9", "Methods you can read alone", "deep-modules", "Each function can be understood without reading its neighbours."),
  check("DES-10", "Errors defined away", "deep-modules", "Error cases are designed out where possible, and never caught only to be rethrown or ignored."),
  check("DES-11", "Easy to follow", "deep-modules", "A function stays simple enough to follow in one reading."),
  check("DES-12", "One home per format", "deep-modules", "A key, a path or a format is written in one place and reused from there."),
  check("DES-13", "Replace, don't layer", "design-doctrine", "New code replaces the old path instead of wrapping it as a second way to the same job."),
  check("DES-14", "One job per class", "deep-modules", "A class's methods work on shared fields; groups that share nothing are separate classes."),
  check("DES-15", "One reason to change", "deep-modules", "A shared file changes for one reason, not alongside many different features."),
  check("DES-16", "Open types, no type switch", "deep-modules", "Behaviour that varies by kind lives with each kind, not in a switch over the kinds."),
  check("DES-17", "Subtypes keep promises", "deep-modules", "A subtype can stand in for its parent without surprising its callers."),
  check("DES-18", "Small interfaces", "deep-modules", "A function asks only for the data it uses."),
  check("DES-19", "General stays general", "deep-modules", "Shared code names no feature and knows nothing about one."),
  check("DES-20", "Names that say what it does", "deep-modules", "A name says what the thing does: no vague names and no names joined with 'and'."),
  check("DES-21", "Comments that add something", "deep-modules", "A comment says what the code cannot say, such as why, never a restatement of the code."),
  check("DES-22", "Hotspots", "deep-modules", "Files that change often do not keep growing more complex."),
  check("DES-23", "Core code redone soon after", "design-doctrine", "Shared code is not rewritten shortly after it was written."),

  // Simplicity
  check("SIM-1", "No dead code", "design-doctrine", "Unused code, exports, files and dependencies are removed."),
  check("SIM-2", "Built for today", "design-doctrine", "No abstraction, option or extension point exists without a present need."),
  check("SIM-3", "Extract on the second caller", "design-doctrine", "Code moves into shared code only when a second caller needs it."),
  check("SIM-4", "Shortcuts piling up", "quality-check", "Suppressions, temporary flags, to-do notes and commented-out code carry a reason and do not pile up."),
  check("SIM-5", "No copy-paste", "design-doctrine", "Code is not copied from one place to another."),
  check("SIM-6", "Reuse what exists", "design-doctrine", "New code reuses an existing function that already does the job."),
  check("SIM-7", "Few inputs, named", "deep-modules", "A function takes few parameters, and none is a bare positional flag."),
  check("SIM-8", "Data clumps", "deep-modules", "Values that always travel together form one type."),
  check("SIM-9", "Ask or tell, not both", "deep-modules", "A function either changes something or answers a question, never both."),
  check("SIM-10", "Don't mutate what you're given", "deep-modules", "A function never changes the values its caller passed in."),
  check("SIM-11", "No hidden call order", "deep-modules", "A module's functions do not depend on being called in an order nothing enforces."),
  check("SIM-12", "Logic lives with its data", "deep-modules", "Logic sits with the data it reads most."),
  check("SIM-13", "No part-time fields", "deep-modules", "Every field holds a value for the whole life of its object."),
  check("SIM-14", "Talk to neighbours only", "deep-modules", "Code talks to the objects it holds, not to objects reached through them."),
  check("SIM-15", "Transform, don't loop", "functional-core", "A new list is built by transforming the old one, not by a loop that pushes into it."),

  // Tests
  check("TST-1", "A refactor breaks no test", "testing", "Renaming or reshaping internals leaves every test passing."),
  check("TST-2", "Test through the front door", "testing", "Tests use the code's public interface."),
  check("TST-3", "Fake only outside services", "testing", "Tests fake only what the code does not own."),
  check("TST-4", "Don't check calls on stubs", "testing", "Tests assert on results, not on whether a stub was called."),
  check("TST-5", "No test-only code paths", "testing", "Production code has no branch that exists only for tests."),
  check("TST-6", "Don't weaken the suite", "testing", "Tests are not skipped, focused, deleted or loosened to make a change pass."),
  check("TST-7", "Would a bug make it fail?", "testing", "A bug planted in new code makes a test fail."),
  check("TST-8", "New lines are covered", "testing", "Every line a change adds is run by a test."),
  check("TST-9", "Core rules have unit tests", "functional-core", "Every domain rule has a unit test next to it."),
  check("TST-10", "Every feature has a front-door test", "testing", "Each feature is tested through its entry point."),
  check("TST-11", "Too complex to test", "functional-core", "A function that is both complex and wired to many modules is split until it can be tested."),
  check("TST-13", "Small tests", "testing", "A test is short, with little setup before its first assertion."),
  check("TST-14", "Check outputs, not calls", "testing", "Assertions check outputs and state read back, not the calls the code made."),
  check("TST-15", "Expected values are written down", "testing", "A test's expected value is written out, not computed the way the code computes it."),
  check("TST-16", "One action per test", "testing", "A test performs one action and holds no logic of its own."),
  check("TST-17", "No snapshots or style checks", "testing", "Tests assert behaviour, not snapshots or styling."),
  check("TST-18", "Names say the behaviour", "testing", "A test's name says the behaviour it proves."),
  check("TST-19", "Fast feedback", "testing", "The tests a change affects run quickly."),
  check("TST-20", "Tests don't share state", "testing", "Tests pass in any order."),
  check("TST-21", "No flaky tests", "testing", "A test gives the same result on every run."),

  // Production
  check("PRD-1", "Every call has a timeout", "outside-services", "Every call to an outside service has a time limit."),
  check("PRD-2", "Retry only what can recover", "outside-services", "Only failures that can recover are retried, and with a limit."),
  check("PRD-4", "No fire-and-forget", "outside-services", "Every asynchronous operation is awaited or has its failure handled."),
  check("PRD-8", "No stale or clobbered updates", "choose-the-right-state", "An update never overwrites newer data with an older answer."),
  check("PRD-13", "No secrets leaked", "outside-services", "Secrets never reach logs, messages or the repository."),
  check("PRD-14", "Structured logs", "server-use-case", "Logs are structured records written through the logger, not free text."),
  check("PRD-15", "Right log level", "server-use-case", "Each log entry has the level its event deserves."),
  check("PRD-16", "No swallowed errors", "deep-modules", "An error is never caught and dropped."),
  check("PRD-17", "Security findings", "server-use-case", "The code has no known security weakness, and a server listens only where it should."),
  check("PRD-18", "New dependencies", "outside-services", "Adding a dependency is a visible decision."),

  // Context
  check("CTX-1", "Size of the change", "quality-check", "A change stays small enough to review."),

  // Build
  check("BLD-1", "No type errors", "quality-check", "The code compiles with each project's own compiler settings."),
  check("BLD-2", "Tests pass", "quality-check", "Every test the change affects passes."),
];

const BY_ID = new Map(CHECKS.map((definition) => [definition.id, definition]));

/** The definition of a check ID, or undefined when zita does not define it. */
export function findCheck(id: string): CheckDefinition | undefined {
  return BY_ID.get(id);
}

/** Whether zita defines this check ID. */
export function isCheckId(id: string): boolean {
  return BY_ID.has(id);
}
