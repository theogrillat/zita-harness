import { type ArrowFunction, type CallExpression, type FunctionDeclaration, type FunctionExpression, type MethodDeclaration, Node, type SourceFile, SyntaxKind } from "ts-morph";
import type { Code } from "./code.ts";

export type FunctionLike = FunctionDeclaration | MethodDeclaration | ArrowFunction | FunctionExpression;

export function isFunctionLike(node: Node): node is FunctionLike {
  return Node.isFunctionDeclaration(node) || Node.isMethodDeclaration(node) || Node.isArrowFunction(node) || Node.isFunctionExpression(node);
}

/** The functions of each file asked about: most scans ask for every file's. Keyed by the file, so it goes with its program, and each turn end loads a new one. */
const functionsOf = new WeakMap<SourceFile, FunctionLike[]>();

/** Every function, method and arrow function in a file, nested ones included. */
export function functionsIn(file: SourceFile): FunctionLike[] {
  let found = functionsOf.get(file);
  if (found === undefined) {
    found = file.getDescendants().filter(isFunctionLike);
    functionsOf.set(file, found);
  }
  return [...found];
}

/** The name a function is known by: its own, or the variable it is assigned to. */
export function nameOf(fn: FunctionLike): string | null {
  if (Node.isFunctionDeclaration(fn) || Node.isMethodDeclaration(fn)) return fn.getName() ?? null;
  const parent = fn.getParent();
  return Node.isVariableDeclaration(parent) ? parent.getName() : null;
}

/** The parameters that are plain names, leaving out destructured ones. */
export function namedParameters(fn: FunctionLike): string[] {
  return fn
    .getParameters()
    .filter((parameter) => Node.isIdentifier(parameter.getNameNode()))
    .map((parameter) => parameter.getName());
}

function asFunction(node: Node | undefined): FunctionLike | null {
  if (node === undefined) return null;
  if (Node.isFunctionDeclaration(node) || Node.isMethodDeclaration(node)) return node;
  const initializer = Node.isVariableDeclaration(node) ? node.getInitializer() : undefined;
  return Node.isArrowFunction(initializer) || Node.isFunctionExpression(initializer) ? initializer : null;
}

/** The function a name refers to, followed through an import, or null when it is not ours to read. */
export function functionNamed(name: Node): FunctionLike | null {
  const symbol = name.getSymbol();
  const target = symbol?.getAliasedSymbol() ?? symbol;
  return asFunction(target?.getDeclarations()[0]);
}

/** The function a call runs, when it is declared in the code we parse. */
export function calledFunction(call: CallExpression): FunctionLike | null {
  return functionNamed(call.getExpression());
}

/** Every place that calls a function by its name. Null when it is also passed around as a value. */
export function callSites(code: Code, fn: FunctionLike): CallExpression[] | null {
  const declaration = Node.isArrowFunction(fn) || Node.isFunctionExpression(fn) ? fn.getParent() : fn;
  const name =
    Node.isVariableDeclaration(declaration) || Node.isFunctionDeclaration(declaration) || Node.isMethodDeclaration(declaration)
      ? declaration.getNameNode()
      : undefined;
  if (!Node.isIdentifier(name)) return null;
  const uses = code.usesOf(name);
  const calls = uses.flatMap((use) => {
    const parent = use.getParent();
    return Node.isCallExpression(parent) && parent.getExpression() === use ? [parent] : [];
  });
  return calls.length === uses.length ? calls : null;
}

/**
 * The calls that add a branch to a pattern-matching chain, as `case` does to a
 * `switch`. `.otherwise()` is the `default` and is not counted, like `default`.
 */
const BRANCH_METHODS = new Set(["with", "when"]);

/** Whether a chain of calls starts with one of the repo's match calls. */
function startsWithMatch(call: CallExpression, matchCalls: ReadonlySet<string>): boolean {
  const callee = call.getExpression();
  if (Node.isIdentifier(callee)) return matchCalls.has(callee.getText());
  if (!Node.isPropertyAccessExpression(callee)) return false;
  const receiver = callee.getExpression();
  return Node.isCallExpression(receiver) && startsWithMatch(receiver, matchCalls);
}

/** A `.with(…)` or `.when(…)` call on a match chain: one branch. */
export function isMatchBranch(node: Node, matchCalls: ReadonlySet<string>): node is CallExpression {
  if (matchCalls.size === 0 || !Node.isCallExpression(node)) return false;
  const callee = node.getExpression();
  return (
    Node.isPropertyAccessExpression(callee) &&
    BRANCH_METHODS.has(callee.getName()) &&
    Node.isCallExpression(callee.getExpression()) &&
    startsWithMatch(node, matchCalls)
  );
}

/**
 * Whether a node sits in the pattern of a `.with(…)` branch: every argument
 * but the last, which is the handler. The matcher checks a pattern against the
 * matched type, so a literal there is checked by the compiler.
 */
export function isInMatchPattern(node: Node, matchCalls: ReadonlySet<string>): boolean {
  return [node, ...node.getAncestors()].some((ancestor) => {
    const argument = ancestor.getParent();
    if (argument === undefined || !isMatchBranch(argument, matchCalls)) return false;
    const callee = argument.getExpression();
    const args = argument.getArguments();
    return Node.isPropertyAccessExpression(callee) && callee.getName() === "with" && args.includes(ancestor) && ancestor !== args.at(-1);
  });
}

const BRANCHES = new Set([
  SyntaxKind.IfStatement,
  SyntaxKind.ForStatement,
  SyntaxKind.ForOfStatement,
  SyntaxKind.ForInStatement,
  SyntaxKind.WhileStatement,
  SyntaxKind.CaseClause,
  SyntaxKind.CatchClause,
  SyntaxKind.ConditionalExpression,
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.QuestionQuestionToken,
]);

/**
 * One path through a function or a file, plus one for each place it can
 * branch. A `.with(…)` in a match chain counts as a `case` does.
 */
export function complexity(code: Node, matchCalls: ReadonlySet<string>): number {
  return 1 + code.getDescendants().filter((node) => BRANCHES.has(node.getKind()) || isMatchBranch(node, matchCalls)).length;
}
