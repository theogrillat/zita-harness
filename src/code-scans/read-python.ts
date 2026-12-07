/**
 * Fills the code model from a Python file, parsed with ast-grep's Python
 * grammar in zita's process. It reads syntax only: no name is resolved.
 *
 * How the repo writes its tests is its own (`code` in `.zita/stack.json`):
 * - A test is a function whose name starts with one of `testCalls`, at the
 *   top level or in a class.
 * - An assertion is an `assert` statement (grammar), a method call whose name
 *   starts with one of `assertCalls` or `callAssertions`, or a
 *   `with` over one of `raisesCalls`, as in TypeScript's
 *   `expect(() => …).toThrow()` a check on a value.
 * - A branch is an `if`, `elif`, `for`, `while`, `except`, a `case` other than
 *   `case _` (its guard is part of it), `x if c else y`, each `and` and `or`,
 *   and each `for` and `if` of a comprehension.
 */
import { parse, type SgNode } from "@ast-grep/napi";
import type { PythonIdioms } from "../config.ts";
import { PYTHON, pythonProblem } from "../python-grammar.ts";
import type { Assertion, Import, ModelFile, ModelFunction, TestCase } from "./model.ts";

/** A Python file's syntax tree. Throws when the grammar cannot load here: the code cannot be read. */
function parsePython(source: string): SgNode {
  if (pythonProblem !== null) throw new Error(pythonProblem);
  return parse(PYTHON, source).root();
}

const BRANCHES = new Set([
  "if_statement",
  "elif_clause",
  "for_statement",
  "while_statement",
  "except_clause",
  "conditional_expression",
  "boolean_operator",
  "for_in_clause",
  "if_clause",
]);

const startsWithAny = (name: string, prefixes: readonly string[]): boolean => prefixes.some((prefix) => name.startsWith(prefix));

const lineOf = (node: SgNode): number => node.range().start.line + 1;
const endLineOf = (node: SgNode): number => node.range().end.line + 1;
const named = (node: SgNode): SgNode[] => node.children().filter((child) => child.isNamed() && child.kind() !== "comment");

/** A `case _:` with no guard: the default, not counted, like TypeScript's `default`. */
function isWildcardCase(node: SgNode): boolean {
  const patterns = node.children().filter((child) => child.kind() === "case_pattern");
  return patterns.length === 1 && patterns[0]?.text() === "_" && node.field("guard") === null;
}

/** Whether a node adds a branch. A `case` guard is part of its `case`; the default `case _` adds none. */
function isBranch(node: SgNode): boolean {
  if (node.kind() === "case_clause") return !isWildcardCase(node);
  return node.kind() !== "if_clause" || node.parent()?.kind() !== "case_clause";
}

function complexityOf(node: SgNode): number {
  return 1 + node.findAll({ rule: { any: [...BRANCHES, "case_clause"].map((kind) => ({ kind })) } }).filter(isBranch).length;
}

const contains = (outer: SgNode, inner: SgNode): boolean =>
  outer.range().start.index <= inner.range().start.index && inner.range().end.index <= outer.range().end.index;

/** Whether `node` sits in the body of `if TYPE_CHECKING:`, so it is there for the type checker only. */
function isTypeOnly(node: SgNode): boolean {
  return node.ancestors().some((ancestor) => {
    const body = ancestor.kind() === "if_statement" && /^(typing\.)?TYPE_CHECKING$/.test(ancestor.field("condition")?.text() ?? "") ? ancestor.field("consequence") : null;
    return body !== null && contains(body, node);
  });
}

function importsOf(root: SgNode): Import[] {
  const modules = root.findAll({ rule: { kind: "import_statement" } }).flatMap((statement) => {
    const typeOnly = isTypeOnly(statement);
    return named(statement).map((imported): Import => {
      // `import a.b` binds `a`; `import a.b as c` binds `c`.
      const name = imported.kind() === "aliased_import" ? (imported.field("alias")?.text() ?? "") : (imported.text().split(".")[0] ?? "");
      return { name, kind: "module", typeOnly };
    });
  });
  const names = root.findAll({ rule: { kind: "import_from_statement" } }).flatMap((statement) => {
    const typeOnly = isTypeOnly(statement);
    const source = statement.field("module_name");
    return named(statement)
      .filter((child) => child.id() !== source?.id() && (child.kind() === "dotted_name" || child.kind() === "aliased_import"))
      .map((imported): Import => ({ name: imported.kind() === "aliased_import" ? (imported.field("alias")?.text() ?? "") : imported.text(), kind: "name", typeOnly }));
  });
  return [...modules, ...names].filter((found) => found.name !== "");
}

/** The statement a definition is written as: with its decorators, when it has some. */
function written(definition: SgNode): SgNode {
  const parent = definition.parent();
  return parent?.kind() === "decorated_definition" ? parent : definition;
}

/** The name a lambda is assigned to, as in `name = lambda x: x`. */
function assignedName(lambda: SgNode): string | null {
  const parent = lambda.parent();
  const target = parent?.kind() === "assignment" ? parent.field("left") : null;
  return target?.kind() === "identifier" ? target.text() : null;
}

function functionOf(fn: SgNode): ModelFunction {
  const isLambda = fn.kind() === "lambda";
  const name = isLambda ? assignedName(fn) : (fn.field("name")?.text() ?? null);
  // A top-level `def`, or a lambda assigned in a top-level statement.
  const statement = isLambda ? fn.parent()?.parent() : written(fn);
  const declared = isLambda ? fn.parent() : statement;
  const topLevel = name !== null && statement?.parent()?.kind() === "module" && declared !== null && declared !== undefined;
  return {
    name,
    line: lineOf(fn),
    complexity: complexityOf(fn),
    names: fn.findAll({ rule: { kind: "identifier" } }).map((identifier) => identifier.text()),
    topLevel: topLevel ? { line: lineOf(declared), text: declared.text() } : null,
  };
}

/** The method called, as `name` in `a.b.name(…)`, or the function in `name(…)`. */
function calleeName(call: SgNode): string {
  const callee = call.field("function");
  return (callee?.kind() === "attribute" ? callee.field("attribute")?.text() : callee?.text()) ?? "";
}

/** The value an assertion checks, unwrapped from `not`, a comparison and brackets. */
function subjectOf(expression: SgNode | null): SgNode | null {
  if (expression === null) return null;
  if (expression.kind() === "not_operator") return subjectOf(expression.field("argument"));
  if (expression.kind() === "parenthesized_expression") return subjectOf(named(expression)[0] ?? null);
  if (expression.kind() === "comparison_operator") return subjectOf(named(expression)[0] ?? null);
  return expression;
}

function onOf(checked: SgNode | null, whole: SgNode, idioms: PythonIdioms): Assertion["on"] {
  const readsRecord = whole.findAll({ rule: { kind: "attribute" } }).some((access) => idioms.callRecords.includes(access.field("attribute")?.text() ?? ""));
  if (readsRecord) return "calls made";
  const subject = subjectOf(checked);
  return subject !== null && (subject.kind() === "call" || subject.kind() === "await") ? "result of a call" : "value";
}

/** The assertions in a file, each with the node that makes it. */
function assertionsOf(root: SgNode, idioms: PythonIdioms): { node: SgNode; assertion: Assertion }[] {
  const statements = root.findAll({ rule: { kind: "assert_statement" } }).map((node) => ({ node, assertion: { line: lineOf(node), on: onOf(named(node)[0] ?? null, node, idioms) } }));
  const calls = root.findAll({ rule: { kind: "call" } }).flatMap((call) => {
    const callee = call.field("function");
    const name = calleeName(call);
    if (callee?.kind() === "attribute" && startsWithAny(name, idioms.callAssertions)) return [{ node: call, assertion: { line: lineOf(call), on: "calls made" as const } }];
    // `with pytest.raises(E):`, or `with pytest.raises(E) as caught:`.
    const item = call.parent()?.kind() === "as_pattern" ? call.parent()?.parent() : call.parent();
    if (idioms.raisesCalls.includes(callee?.text() ?? "") && item?.kind() === "with_item") return [{ node: call, assertion: { line: lineOf(call), on: "value" as const } }];
    if (callee?.kind() === "attribute" && startsWithAny(name, idioms.assertCalls)) {
      const args = call.field("arguments");
      return [{ node: call, assertion: { line: lineOf(call), on: onOf(args === null ? null : (named(args)[0] ?? null), args ?? call, idioms) } }];
    }
    return [];
  });
  return [...statements, ...calls].toSorted((first, second) => first.node.range().start.index - second.node.range().start.index);
}

/** Whether a definition sits at the top level of the file, or directly in a class. */
function isTopLevelOrMethod(definition: SgNode): boolean {
  const holder = written(definition).parent();
  return holder?.kind() === "module" || (holder?.kind() === "block" && holder.parent()?.kind() === "class_definition");
}

/** The index of the first of `sorted` that is `at` or more, else `sorted.length`. */
function firstAtOrAfter(sorted: readonly number[], at: number): number {
  let [low, high] = [0, sorted.length];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((sorted[middle] ?? Number.POSITIVE_INFINITY) < at) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * The tests of a file. `assertionStarts` are where its assertions start, in
 * order: syntax nodes nest, so an assertion that starts inside a statement
 * ends inside it too, and one binary search tells whether a statement holds
 * one. Comparing every statement with every assertion is quadratic in a
 * large test file.
 */
function testsOf(root: SgNode, assertionStarts: readonly number[], prefixes: readonly string[]): TestCase[] {
  const holdsAssertion = (statement: SgNode): boolean => {
    const { start, end } = statement.range();
    return (assertionStarts[firstAtOrAfter(assertionStarts, start.index)] ?? Number.POSITIVE_INFINITY) < end.index;
  };
  return root
    .findAll({ rule: { kind: "function_definition" } })
    .filter((fn) => startsWithAny(fn.field("name")?.text() ?? "", prefixes) && isTopLevelOrMethod(fn))
    .map((fn) => {
      const body = fn.field("body");
      const statements = body === null ? [] : named(body);
      const first = statements.findIndex(holdsAssertion);
      return { line: lineOf(written(fn)), endLine: endLineOf(fn), statements: statements.length, firstAssertion: first === -1 ? null : first };
    });
}

/**
 * The models read in this process, by path and idioms: one turn end reads
 * every judged Python file, and the next one finds most of them unchanged.
 * One entry per path and idioms, kept with its text and replaced when the
 * text changes, so it never answers for another text; it lasts for the
 * process, one per path the repo has held.
 */
const models = new Map<string, { source: string; model: ModelFile }>();

/** The model of one Python file, read with the repo's idioms. `path` is relative to the role map's base. */
export function readPython(path: string, source: string, idioms: PythonIdioms): ModelFile {
  const key = JSON.stringify([path, idioms]);
  const known = models.get(key);
  if (known?.source === source) return known.model;
  const model = parseModel(path, source, idioms);
  models.set(key, { source, model });
  return model;
}

function parseModel(path: string, source: string, idioms: PythonIdioms): ModelFile {
  const root = parsePython(source);
  const assertions = assertionsOf(root, idioms);
  const first = named(root)[0];
  return {
    path,
    language: "python",
    line: first === undefined ? 1 : lineOf(first),
    lines: source.split("\n"),
    complexity: complexityOf(root),
    imports: importsOf(root),
    functions: root.findAll({ rule: { any: [{ kind: "function_definition" }, { kind: "lambda" }] } }).map(functionOf),
    tests: testsOf(
      root,
      assertions.map(({ node }) => node.range().start.index),
      idioms.testCalls,
    ),
    assertions: assertions.map(({ assertion }) => assertion),
  };
}
