/**
 * Fills the code model from a Python file, parsed with ast-grep's Python
 * grammar in zita's process. It reads syntax only: no name is resolved.
 *
 * - A test is a function whose name starts with `test`, at the top level or in a class.
 * - An assertion is an `assert` statement, a `self.assert…(…)` call, a mock's
 *   `assert_called…`-like call, or a `with pytest.raises(…)`.
 * - A branch is an `if`, `elif`, `for`, `while`, `except`, a `case` other than
 *   `case _`, `x if c else y`, each `and` and `or`, and each `for` and `if` of
 *   a comprehension.
 */
import { parse, registerDynamicLanguage, type SgNode } from "@ast-grep/napi";
import python from "@ast-grep/lang-python";
import type { Assertion, Import, ModelFile, ModelFunction, TestCase } from "./model.ts";

let registered = false;

/** The grammar, registered with ast-grep the first time a file is read. */
function parsePython(source: string): SgNode {
  if (!registered) {
    registerDynamicLanguage({ python });
    registered = true;
  }
  return parse("python", source).root();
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

/** A mock's assertion on how it was called. */
const MOCK_ASSERTION = /^assert_(called|any_call|has_calls|not_called|awaited|any_await|has_awaits|not_awaited)/;
/** unittest's assertions: `self.assertEqual(…)` and the like. */
const UNITTEST_ASSERTION = /^assert[A-Z]/;
/** What a mock records about the calls made to it. */
const CALL_RECORDS = new Set(["called", "call_count", "call_args", "call_args_list", "await_count", "await_args", "await_args_list", "mock_calls", "method_calls"]);
/** Assertions that the code under them raises: they check what a call gave. */
const RAISES = /^(pytest\.raises|raises|self\.assertRaises\w*)$/;

const lineOf = (node: SgNode): number => node.range().start.line + 1;
const endLineOf = (node: SgNode): number => node.range().end.line + 1;
const named = (node: SgNode): SgNode[] => node.children().filter((child) => child.isNamed() && child.kind() !== "comment");

/** A `case _:` with no guard: the default, not counted, like TypeScript's `default`. */
function isWildcardCase(node: SgNode): boolean {
  const patterns = node.children().filter((child) => child.kind() === "case_pattern");
  return patterns.length === 1 && patterns[0]!.text() === "_" && !node.children().some((child) => child.kind() === "if_clause");
}

function complexityOf(node: SgNode): number {
  const branches = node
    .findAll({ rule: { any: [...BRANCHES, "case_clause"].map((kind) => ({ kind })) } })
    .filter((found) => found.kind() !== "case_clause" || !isWildcardCase(found));
  return 1 + branches.length;
}

/** Whether `node` sits under `if TYPE_CHECKING:`, so it is there for the type checker only. */
function isTypeOnly(node: SgNode): boolean {
  return node.ancestors().some((ancestor) => ancestor.kind() === "if_statement" && /^(typing\.)?TYPE_CHECKING$/.test(ancestor.field("condition")?.text() ?? ""));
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

function onOf(checked: SgNode | null, whole: SgNode): Assertion["on"] {
  const readsRecord = whole.findAll({ rule: { kind: "attribute" } }).some((access) => CALL_RECORDS.has(access.field("attribute")?.text() ?? ""));
  if (readsRecord) return "calls made";
  const subject = subjectOf(checked);
  return subject !== null && (subject.kind() === "call" || subject.kind() === "await") ? "result of a call" : "value";
}

/** The assertions in a file, each with the node that makes it. */
function assertionsOf(root: SgNode): { node: SgNode; assertion: Assertion }[] {
  const statements = root.findAll({ rule: { kind: "assert_statement" } }).map((node) => ({ node, assertion: { line: lineOf(node), on: onOf(named(node)[0] ?? null, node) } }));
  const calls = root.findAll({ rule: { kind: "call" } }).flatMap((call) => {
    const callee = call.field("function");
    const name = calleeName(call);
    if (callee?.kind() === "attribute" && MOCK_ASSERTION.test(name)) return [{ node: call, assertion: { line: lineOf(call), on: "calls made" as const } }];
    if (RAISES.test(callee?.text() ?? "") && call.parent()?.kind() === "with_item") {
      return [{ node: call, assertion: { line: lineOf(call), on: "result of a call" as const } }];
    }
    if (callee?.kind() === "attribute" && UNITTEST_ASSERTION.test(name)) {
      const args = call.field("arguments");
      return [{ node: call, assertion: { line: lineOf(call), on: onOf(args === null ? null : (named(args)[0] ?? null), args ?? call) } }];
    }
    return [];
  });
  return [...statements, ...calls].toSorted((first, second) => first.node.range().start.index - second.node.range().start.index);
}

const contains = (outer: SgNode, inner: SgNode): boolean =>
  outer.range().start.index <= inner.range().start.index && inner.range().end.index <= outer.range().end.index;

function testsOf(root: SgNode, asserting: readonly SgNode[]): TestCase[] {
  return root
    .findAll({ rule: { kind: "function_definition" } })
    .filter((fn) => (fn.field("name")?.text() ?? "").startsWith("test"))
    .map((fn) => {
      const body = fn.field("body");
      const statements = body === null ? [] : named(body);
      const first = statements.findIndex((statement) => asserting.some((node) => contains(statement, node)));
      return { line: lineOf(written(fn)), endLine: endLineOf(fn), statements: statements.length, firstAssertion: first === -1 ? null : first };
    });
}

/** The model of one Python file. `path` is relative to the role map's base. */
export function readPython(path: string, source: string): ModelFile {
  const root = parsePython(source);
  const assertions = assertionsOf(root);
  return {
    path,
    language: "python",
    complexity: complexityOf(root),
    imports: importsOf(root),
    functions: root.findAll({ rule: { any: [{ kind: "function_definition" }, { kind: "lambda" }] } }).map(functionOf),
    tests: testsOf(
      root,
      assertions.map(({ node }) => node),
    ),
    assertions: assertions.map(({ assertion }) => assertion),
  };
}
