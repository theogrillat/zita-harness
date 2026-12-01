/**
 * The rule reader on a machine where ast-grep's Python grammar cannot load
 * (no prebuilt parser for it): zita still loads, the other rules still run,
 * and a Python rule is refused with the reason.
 */
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { loadRules } from "../src/rules.ts";
import { makeRepo, write } from "./helpers.ts";

vi.mock("@ast-grep/lang-python", () => ({
  default: {
    get libraryPath(): string {
      throw new Error("No parser found. Please ensure the parser is built or a prebuild is available.");
    },
    extensions: ["py"],
    languageSymbol: "tree_sitter_python",
    expandoChar: "µ",
  },
}));

const pythonRule = `id: no-typing-cast
check: DAT-6
roles: [domain]
language: Python
message: A cast tells the type checker to stop checking.
rule:
  pattern: cast($TYPE, $VALUE)
fixtures:
  invalid:
    - user = cast(User, data)
  valid:
    - user = User.model_validate(data)
`;

const typeScriptRule = `id: no-blind-casts
check: DAT-6
roles: [domain]
language: TypeScript
message: A cast tells the compiler to stop checking.
rule:
  kind: as_expression
fixtures:
  invalid:
    - const user = input as User;
  valid:
    - const user = parse(input);
`;

describe("a machine where the Python grammar cannot load", () => {
  test("refuses a Python rule with the reason, and still loads the others", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, ".zita/rules/casts.yml", [pythonRule, typeScriptRule].join("---\n"));
    const set = await loadRules(join(root, ".zita"));
    expect(set.rules.map((rule) => rule.id)).toEqual(["no-blind-casts"]);
    expect(set.refused).toEqual([
      {
        file: join(root, ".zita/rules/casts.yml"),
        rule: "no-typing-cast",
        problem: "the Python grammar cannot load on this machine: No parser found. Please ensure the parser is built or a prebuild is available.",
      },
    ]);
  });
});
