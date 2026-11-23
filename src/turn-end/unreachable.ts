import { Lang, parse, type NapiConfig } from "@ast-grep/napi";

/**
 * The function that ends an exhaustive `switch`. Its parameter is `never`, so
 * the compiler proves no call to it is reached, and no test can run one.
 */
const ASSERT_NEVER = "^assertNever$";

/** `assertNever` itself, or a statement that does nothing but call it. */
const UNREACHABLE_BY_DESIGN: NapiConfig = {
  rule: {
    any: [
      { kind: "function_declaration", has: { field: "name", regex: ASSERT_NEVER } },
      {
        any: [{ kind: "return_statement" }, { kind: "throw_statement" }, { kind: "expression_statement" }],
        has: { kind: "call_expression", has: { field: "function", kind: "identifier", regex: ASSERT_NEVER } },
      },
    ],
  },
};

function grammarOf(path: string): Lang | null {
  if (/\.[cm]?ts$/.test(path)) return Lang.TypeScript;
  if (/\.tsx$/.test(path)) return Lang.Tsx;
  if (/\.[cm]?jsx?$/.test(path)) return Lang.JavaScript;
  return null;
}

/**
 * The lines of a file that cannot run, by design: the body of `assertNever`
 * and each statement that only calls it. Line numbers start at 1. A file in a
 * language zita does not parse has none.
 */
export function linesUnreachableByDesign(path: string, content: string): Set<number> {
  const lines = new Set<number>();
  const grammar = grammarOf(path);
  if (grammar === null) return lines;
  for (const node of parse(grammar, content).root().findAll(UNREACHABLE_BY_DESIGN)) {
    const { start, end } = node.range();
    for (let line = start.line + 1; line <= end.line + 1; line += 1) lines.add(line);
  }
  return lines;
}
