/**
 * Fills the code model from a TypeScript file parsed by ts-morph. It reads
 * syntax only: the typed program is there for the scans that need it.
 */
import { type CallExpression, Node, type SourceFile, SyntaxKind } from "ts-morph";
import { complexity, type FunctionLike, functionsIn, nameOf } from "./functions.ts";
import type { Assertion, Import, ModelFile, ModelFunction, TestCase } from "./model.ts";

const TEST_CALL = /^(it|test)\b/;
const CALL_MATCHER = /^(toHaveBeenCalled|toBeCalled|toHaveReturned)/;

function importsOf(file: SourceFile): Import[] {
  return file.getImportDeclarations().flatMap((declaration) => {
    const typeOnly = declaration.isTypeOnly();
    const named = declaration.getNamedImports().map(
      (specifier): Import => ({ name: specifier.getAliasNode()?.getText() ?? specifier.getName(), kind: "name", typeOnly: typeOnly || specifier.isTypeOnly() }),
    );
    const byDefault = declaration.getDefaultImport();
    const namespace = declaration.getNamespaceImport();
    return [
      ...(byDefault === undefined ? [] : [{ name: byDefault.getText(), kind: "default" as const, typeOnly }]),
      ...(namespace === undefined ? [] : [{ name: namespace.getText(), kind: "module" as const, typeOnly }]),
      ...named,
    ];
  });
}

/** The functions a file declares at its top level, by declaration or by assignment, keyed by the function itself. */
function topLevelOf(file: SourceFile): Map<Node, { line: number; text: string }> {
  const found = new Map<Node, { line: number; text: string }>();
  for (const fn of file.getFunctions()) {
    if (fn.getName() !== undefined) found.set(fn, { line: fn.getStartLineNumber(), text: fn.getText() });
  }
  for (const variable of file.getVariableDeclarations()) {
    const value = variable.getInitializer();
    if (Node.isArrowFunction(value) || Node.isFunctionExpression(value)) found.set(value, { line: variable.getStartLineNumber(), text: variable.getText() });
  }
  return found;
}

function functionOf(fn: FunctionLike, matchCalls: ReadonlySet<string>, topLevel: ReadonlyMap<Node, { line: number; text: string }>): ModelFunction {
  return {
    name: nameOf(fn),
    line: fn.getStartLineNumber(),
    complexity: complexity(fn, matchCalls),
    names: fn
      .getDescendantsOfKind(SyntaxKind.Identifier)
      .filter((identifier) => !Node.isImportSpecifier(identifier.getParent()))
      .map((identifier) => identifier.getText()),
    topLevel: topLevel.get(fn) ?? null,
  };
}

/** Each it(...) or test(...) whose last argument is a function with a body. */
function testsOf(calls: readonly CallExpression[]): TestCase[] {
  return calls
    .filter((call) => TEST_CALL.test(call.getExpression().getText()))
    .flatMap((call) => {
      const callback = call.getArguments().at(-1);
      const body = Node.isArrowFunction(callback) || Node.isFunctionExpression(callback) ? callback.getBody() : undefined;
      if (!Node.isBlock(body)) return [];
      const statements = body.getStatements();
      const first = statements.findIndex((statement) => statement.getText().includes("expect("));
      return [{ line: call.getStartLineNumber(), endLine: call.getEndLineNumber(), statements: statements.length, firstAssertion: first === -1 ? null : first }];
    });
}

/** What an expect(...) checks: the calls a fake recorded, the result of a call, or a value. */
function assertionOf(expectCall: CallExpression): Assertion {
  const matcher = expectCall
    .getFirstAncestorByKind(SyntaxKind.ExpressionStatement)
    ?.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
    .map((access) => access.getName())
    .find((name) => name.startsWith("to"));
  const line = expectCall.getStartLineNumber();
  if (matcher !== undefined && CALL_MATCHER.test(matcher)) return { line, on: "calls made" };
  const [subject] = expectCall.getArguments();
  return { line, on: Node.isCallExpression(subject) || Node.isAwaitExpression(subject) ? "result of a call" : "value" };
}

/**
 * The models read in this process, by path and call names. The model reads
 * syntax only, so a file whose text did not change since the last turn end
 * gives the same model, though it was parsed again into a new program. An
 * entry is kept with its text and replaced when the text changes, so it never
 * answers for another text; it lasts for the process, one per path the repo
 * has held, as a session reads the same files turn after turn.
 */
const models = new Map<string, { text: string; model: ModelFile }>();

/** The model of one TypeScript file. `path` is relative to the role map's base. */
export function readTypeScript(file: SourceFile, path: string, matchCalls: ReadonlySet<string>): ModelFile {
  const key = JSON.stringify([path, [...matchCalls].toSorted()]);
  const text = file.getFullText();
  const known = models.get(key);
  if (known?.text === text) return known.model;
  const model = parseModel(file, path, matchCalls);
  models.set(key, { text, model });
  return model;
}

function parseModel(file: SourceFile, path: string, matchCalls: ReadonlySet<string>): ModelFile {
  const calls = file.getDescendantsOfKind(SyntaxKind.CallExpression);
  const topLevel = topLevelOf(file);
  return {
    path,
    language: "typescript",
    line: file.getStartLineNumber(),
    lines: file.getFullText().split("\n"),
    complexity: complexity(file, matchCalls),
    imports: importsOf(file),
    functions: functionsIn(file).map((fn) => functionOf(fn, matchCalls, topLevel)),
    tests: testsOf(calls),
    assertions: calls.filter((call) => call.getExpression().getText() === "expect").map(assertionOf),
  };
}
