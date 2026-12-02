/**
 * zita's reviewers: the core of each, what it judges and the check IDs it
 * covers, with no language, library or repo in it.
 *
 * A repo cannot add a reviewer. It adds a short applied note per reviewer,
 * may pick its model and replace its roles, in `.zita/reviewers.json`. The
 * prompt a reviewer's model receives is the core, then the note, then the
 * generated list of what the repo's rules and lint already report for its IDs.
 */
import { findCheck } from "./checks.ts";
import type { Role } from "./roles.ts";

/** One check ID a reviewer covers, and the section of its skill that teaches the fix. */
export interface CoveredCheck {
  id: string;
  /** A `## ` heading of the check's skill paradigm. */
  section: string;
}

export interface ReviewerCore {
  /** The reviewer's name: the key a repo's overrides use, and its label in the feed and cards. */
  name: string;
  /** What it guards, in a few words. */
  title: string;
  checks: readonly CoveredCheck[];
  /** What it judges: what to flag and what not to. Names no language, library or repo. */
  judges: string;
  /** zita's default model; a repo overrides it. */
  model: string;
  /** zita's default roles; a repo replaces them. */
  roles: readonly Role[];
  exceptRoles: readonly Role[];
}

const SONNET = "anthropic/claude-sonnet-5-5:medium";
/** zita's strong model: the deepest reviewers, and the judge of disputes. */
export const OPUS = "anthropic/claude-opus-5-5:medium";

/** Every role that holds product code, the UI kit and tests left out. */
const CODE: readonly Role[] = ["feature", "registry", "core", "platform", "action", "adapter", "domain", "edge", "wire-types"];
/** The code shared by features and apps: where modules must be deep. */
const SHARED: readonly Role[] = ["registry", "core", "platform"];
const NOT_TESTS_OR_KIT: readonly Role[] = ["test", "ui-kit"];

/** The eighteen reviewers, split from pigen's. */
export const REVIEWER_CORES: readonly ReviewerCore[] = [
  {
    name: "ui-text-in-core",
    title: "No user-facing text below the screen",
    checks: [{ id: "ARC-17", section: "Domain types" }],
    judges:
      "Server code, domain code and wire types return facts; the screens choose the words, so a copy change never touches them. Flag code that builds a sentence, label or message meant for the person using the app: a string assembled from counts or names, a pluralised phrase, a human-readable status name, an error sentence that ends up on screen. It should return structured facts instead: a kind, a code, counts, identifiers. Do not flag log event names, messages of thrown errors meant for developers, text sent to another program rather than shown to a person, or the kind values of a result union.",
    model: SONNET,
    roles: ["domain", "action", "adapter", "edge", "wire-types"],
    exceptRoles: ["test"],
  },
  {
    name: "state-home",
    title: "State lives in one place, in the right home",
    checks: [
      { id: "DAT-7", section: "One owner per fact" },
      { id: "DAT-10", section: "Where state lives" },
      { id: "DAT-13", section: "Derive, don't sync" },
    ],
    judges:
      "Flag: (a) DAT-7: a second copy of a fact kept in sync, such as local or shared state that mirrors an input, data fetched from the server or a value in the address, and is updated whenever its source changes, unless it is an explicit draft that resets on a key or on submit. (b) DAT-10: server data copied out of its cache into local or plain shared state; or fast-changing state (input text, hover, open or closed, selection) held far above the parts of the screen that use it, so unrelated parts redraw, or passed down through several layers that only forward it. (c) DAT-13: an event modelled as state, where a handler sets a flag, a counter or a timestamp and something else watches it to do the work, instead of the handler doing the work.",
    model: SONNET,
    roles: CODE,
    exceptRoles: NOT_TESTS_OR_KIT,
  },
  {
    name: "server-owns-rules",
    title: "The server owns the rules",
    checks: [{ id: "DAT-8", section: "The server owns the truth" }],
    judges:
      "If the server decides it, the client may preview it but never decides it: two copies of a rule end up disagreeing. Flag client code that decides something about the product's records and sends or acts on the result instead of letting the server decide: assigning identifiers, numbers or order, computing a status or a title that is then submitted or trusted, deciding what is allowed beyond hiding a control, validating data beyond its declared shape, or picking a default the server should own. Do not flag display formatting, sorting and filtering for display, optimistic previews that the server's answer replaces, or input-shape checks for a better form. Return no findings when the file is server code.",
    model: SONNET,
    roles: CODE,
    exceptRoles: NOT_TESTS_OR_KIT,
  },
  {
    name: "animation-data",
    title: "Animations don't touch data",
    checks: [{ id: "DAT-14", section: "Derive, don't sync" }],
    judges:
      "Animation is decoration: it plays on the click, and data changes when the server confirms, never when an animation ends. Flag a write of server data (a mutation, a cache write) or a navigation started when an animation or a transition ends, or by a timer sized to an animation, and data held back or hidden until an animation finishes. Return no findings when the file has no animation or transition.",
    model: SONNET,
    roles: ["feature", "registry", "core", "platform", "ui-kit"],
    exceptRoles: ["test"],
  },
  {
    name: "module-design",
    title: "Deep, readable modules",
    checks: [
      { id: "DES-8", section: "One job" },
      { id: "DES-9", section: "Honest functions" },
      { id: "DES-10", section: "Pull complexity down" },
      { id: "SIM-11", section: "Honest functions" },
    ],
    judges:
      "Flag: (a) DES-8: code split by time step rather than by knowledge, such as separate read, parse, write or validate functions or files that each encode the same format, layout or rule, so a change to that knowledge must touch all of them. (b) DES-9: conjoined functions, two you cannot understand alone because they share hidden state (one sets a module variable or a field, the other consumes it) or must always change together. (c) DES-10: error handling pushed onto callers, such as a function returning or throwing a failure every caller handles the same way, several failure kinds that lead to the same outcome, or a handler that catches an error only to throw it again; define the error away when the outcome is the same. (d) SIM-11: hidden call order, where the code breaks unless A is called before B and nothing in the signatures enforces it (a load, init or prepare step that must run before the real work), when returning a value the next step requires would make the order impossible to get wrong.",
    model: OPUS,
    roles: SHARED,
    exceptRoles: NOT_TESTS_OR_KIT,
  },
  {
    name: "type-switch",
    title: "Open types, no type switch",
    checks: [{ id: "DES-16", section: "One job" }],
    judges:
      "A chain of checks over a family of things anyone can extend means editing the chain for every new member. Flag a chain of type tests, tests for the presence of a method or a property, or string comparisons over an open family where a lookup table or a function carried by each member would let a new one be added without editing this code. Do not flag an exhaustive branch over a closed set of cases that the compiler keeps complete, or narrowing on built-in types such as strings, numbers or lists.",
    model: SONNET,
    roles: SHARED,
    exceptRoles: NOT_TESTS_OR_KIT,
  },
  {
    name: "names",
    title: "Names that say what it does",
    checks: [{ id: "DES-20", section: "Names that explain" }],
    judges:
      "Flag names that are abbreviated (apart from the product's own terms), inconsistent with the name used for the same concept elsewhere in the file, or wrong: the name promises something the code does not do, or hides an important consequence (a getter that writes, a predicate name that does not hold a yes-or-no value, a name that follows a framework's naming convention without being that kind of thing). Also flag a name that only makes sense with its file open, such as a generic word for a specific thing, or a generic result held across many lines. Do not flag short callback parameters, conventional names, test names, or names imposed by a framework.",
    model: SONNET,
    roles: [...CODE, "test"],
    exceptRoles: ["ui-kit"],
  },
  {
    name: "comments",
    title: "Comments that add something",
    checks: [{ id: "DES-21", section: "Names that explain" }],
    judges:
      "By default, write no comment; write one when a reader would otherwise guess wrong. Flag comments that repeat what the code says, narrate the change or its history (now we, changed to, new approach, fixed), describe internals in the doc comment of an interface, have gone stale and contradict the code, or are commented-out code. Also flag a missing comment where the code follows a rule nobody could guess from the code (an ordering requirement, an outside system's quirk, a constant whose reason is invisible) and getting it wrong would break something. Do not flag suppression directives that carry a reason, or doc comments that state a contract.",
    model: SONNET,
    roles: [...CODE, "test"],
    exceptRoles: ["ui-kit"],
  },
  {
    name: "built-for-today",
    title: "Built for today",
    checks: [{ id: "SIM-2", section: "Build for today" }],
    judges:
      "Code serves the callers that exist now; a layer added for later costs every reader. Flag an interface or abstract class with only one implementation in sight (a test fake counts as a second, and an interface in front of an outside service in an adapter is expected), a factory or registry with a single entry, a parameter or option that no caller in the file passes or that is always given the same value, a configuration point or extension point nothing uses, a generic type parameter used with one type, or a wrapper that only forwards to one implementation. Only flag when the file itself shows the single use; do not guess about callers in other files.",
    model: OPUS,
    roles: CODE,
    exceptRoles: NOT_TESTS_OR_KIT,
  },
  {
    name: "test-intent",
    title: "Tests state intent",
    checks: [
      { id: "TST-15", section: "A test must be able to fail" },
      { id: "TST-18", section: "Readable tests" },
    ],
    judges:
      "Flag: (a) TST-15: an expected value computed the way the code under test computes it (a formula over the inputs, a call to a production function to build the expectation, a value re-derived from the fixture) instead of a literal written down: if the formula is wrong both are wrong and the test passes. Do not flag fixture values passed through unchanged. (b) TST-18: a test name that does not read as a sentence about behaviour someone who does not program would understand (works, handles the case, returns a value, happy path, a name that only repeats the function under test); prefer a name such as \"is zero when the clock reads earlier than the start\".",
    model: SONNET,
    roles: ["test"],
    exceptRoles: [],
  },
  {
    name: "retry-recover",
    title: "Retry only what can recover, and twice means once",
    checks: [{ id: "PRD-2", section: "Retry what can recover" }],
    judges:
      "Outside calls fail, streams reconnect and events arrive more than once. Flag: (a) a retry (a loop, a recursive call on failure, a retry option) that retries every error, or errors that cannot recover (a request the other side refused for a reason other than a timeout or a rate limit, a validation or parse failure, an aborted request), instead of only timeouts, dropped connections, rate limits and server errors; (b) a retry with no cap or no delay between attempts; (c) a retry around a call that is not safe to repeat (one that creates or sends something, or starts work on the other side) with nothing that lets the other side recognise the repeat; (d) a handler of stream events or messages whose outcome would happen again if the same event arrived twice, with no check on the event's identifier. Return no findings when the file makes no outside call and handles no event.",
    model: SONNET,
    roles: ["adapter"],
    exceptRoles: ["test"],
  },
  {
    name: "log-level",
    title: "Error means act now",
    checks: [{ id: "PRD-15", section: "Logs at the boundaries" }],
    judges:
      "Log at the error level only when someone has to do something: a bug, a broken dependency, a record left in a bad state. Flag an error-level log for an outcome the system already handles: invalid input, something not found, a request the user cancelled, a retry that will run again, an event received twice. Those are warnings or information. Also flag the reverse: a real failure nobody would notice (lost output, a skipped write, work given up on) logged at the debug or information level, or not logged at all at the boundary where it is caught. Return no findings when the file does not log.",
    model: SONNET,
    roles: CODE,
    exceptRoles: NOT_TESTS_OR_KIT,
  },
  {
    name: "cardinality",
    title: "Count the possible states",
    checks: [{ id: "DAT-1", section: "Only legal states" }],
    judges:
      "A type's cardinality is the product of its fields' possibilities: two booleans make 4 states, two booleans and an optional field make 8. Every state the type allows is a case some code must handle or silently get wrong. For each type, piece of state or function signature in the change, count the states it allows and compare them with the states the product really has. Flag a shape whose count is larger than the legal count, and say both numbers: optional fields that together describe one status (an optional error beside optional data), parallel optional fields that are only ever set together, a free string that only ever holds a few known values, or a boolean added beside a status. Do not flag independent options that really can combine freely, such as display preferences.",
    model: SONNET,
    roles: CODE,
    exceptRoles: NOT_TESTS_OR_KIT,
  },
  {
    name: "illegal-states",
    title: "Only legal states can be built, and outside values are parsed once",
    checks: [
      { id: "DAT-2", section: "Only legal states" },
      { id: "ARC-9", section: "Parse at the edge" },
    ],
    judges:
      "Flag: (a) DAT-2: a combination of fields the product forbids but the type allows, so code must remember not to create it (an end time on something still running, an error and a result both present, a selected item in an empty list), or a sentinel standing for absence (0, -1, an empty list, a magic string) instead of an explicit empty value. Name the illegal state and the shape that would make it impossible. (b) ARC-9: a value that comes from outside (a request, a library's result, model output, a value in the address, storage, an event) used without being parsed into its type by a schema, or converted by hand on the way instead of at the edge.",
    model: SONNET,
    roles: CODE,
    exceptRoles: NOT_TESTS_OR_KIT,
  },
  {
    name: "state-ownership",
    title: "Every fact has one named owner, and the owner controls its lifetime",
    checks: [
      { id: "DAT-9", section: "Where state lives" },
      { id: "DAT-15", section: "Everything you start ends with its owner" },
      { id: "DAT-10", section: "One owner per fact" },
    ],
    judges:
      "Complements the state-home reviewer; do not repeat its findings (copies kept in sync, state lifted too high, events modelled as state). Flag: (a) DAT-9: navigation state (the selected record, tab, filter, sort, page, or a panel someone could link to) held in local or shared state instead of the address. (b) DAT-15: a listener, interval, timeout, observer, subscription or cancellation handle whose cleanup misses one of the things its setup started, or a stream or a child process on the server that nothing closes when its owner ends. (c) DAT-10: mutable state with no owner, such as a module-level variable, a mutable module object, a cache or a map written from several places, or in-memory server state that outlives the record it belongs to. Name the owner the fact should have.",
    model: OPUS,
    roles: CODE,
    exceptRoles: NOT_TESTS_OR_KIT,
  },
  {
    name: "state-entropy",
    title: "Keep state from spreading",
    checks: [{ id: "DAT-11", section: "One owner per fact" }],
    judges:
      "State entropy is how many places can change a fact and how freely it can change. Flag code that raises it: (a) a new writer for an existing fact, such as another call site of the same setter, another write to the same shared state, or another assignment of the same field, when one function could own the change; (b) a status or lifecycle value assigned directly to any value instead of through a named transition that checks the current state (a record's status set to closed anywhere, versus a close function that refuses a record already closed); (c) state widened in scope or lifetime without need: a local turned into a module variable or shared state, a screen's own state turned into shared state, a short-lived value written to storage. Say how many places can now change the fact and which single place should own it.",
    model: SONNET,
    roles: CODE,
    exceptRoles: NOT_TESTS_OR_KIT,
  },
  {
    name: "code-entropy",
    title: "One way to do each job",
    checks: [
      { id: "FEA-11", section: "Reuse before you write" },
      { id: "SIM-4", section: "Fixing, not passing" },
    ],
    judges:
      "Each concern has an established way to do it; a second way makes the next reader guess and the next agent copy the wrong one. Flag: (a) FEA-11: code that adds a parallel way to do something the surrounding code or the file's imports already do one way, such as a second client for the server or wrapper around requests, date or duration function, logger, error type, notification, confirm dialog, retry policy or test fake beside the existing one; a local copy of a function that already exists; or a pattern that contradicts its siblings in the same folder (an action shaped differently from the actions next to it, a screen that reads server data differently from its neighbours). Name the existing way when the file shows it. (b) SIM-4: shortcuts piling up, such as a to-do note, a temporary flag, a commented-out block, or a workaround with no reason given. Only flag what the file's own code, imports and neighbours show; do not guess about the rest of the repository.",
    model: OPUS,
    roles: CODE,
    exceptRoles: NOT_TESTS_OR_KIT,
  },
  {
    name: "declarative",
    title: "Declarative over imperative",
    checks: [{ id: "SIM-15", section: "Values in, values out" }],
    judges:
      "Say what the result is, not the steps to build it. Flag code that spells out how when the language or an existing library already expresses what: (a) a loop that sums into a counter, fills an object or a map, or searches for one item, where a fold, a grouping, a search or a set operation states the result; (b) screen code that drives the screen by hand instead of describing it from state: changing the page directly, references kept to toggle classes, visibility or text, timers to sequence drawing; (c) a chain of conditions or a multi-way branch that maps keys to values where a lookup table states the mapping; (d) validation written as nested conditions where a schema would declare the shape; (e) an object built up step by step by assignment where one expression would build it. Only flag when the declarative version is shorter or clearer. Do not flag loops with early exits, work per item that must happen in order, or imperative code a platform or library interface requires.",
    model: SONNET,
    roles: CODE,
    exceptRoles: NOT_TESTS_OR_KIT,
  },
];

/** Where a finding of `check` points: its ID, then its skill and section. */
export function fixPointer(check: CoveredCheck): string {
  const skill = findCheck(check.id)?.skill ?? "quality-check";
  return `→ ${check.id} · ${skill} › ${check.section}`;
}

/** The core as the model reads it: what it guards, what it judges, and how a finding names its ID and fix. */
export function coreText(core: ReviewerCore): string {
  const ids = core.checks.map((check) => check.id).join(", ");
  const endings = core.checks.map((check) => `\`${fixPointer(check)}\``);
  const ending =
    core.checks.length === 1
      ? `End its evidence with ${endings[0]!}.`
      : `End its evidence with the line for its check ID: ${endings.join(", ")}.`;
  return `${ids} · ${core.title}. ${core.judges}\n\nStart each finding title with its check ID. ${ending}`;
}
