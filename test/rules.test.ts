import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { readRoleMap } from "../src/roles.ts";
import { findMatches, loadRules, matchingRules } from "../src/rules.ts";
import { makeRepo, write } from "./helpers.ts";

const CLI = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "dist/cli.js");

const rule = (id: string, extra = "") => `id: ${id}
check: DES-20
roles: [domain]
language: TypeScript
message: A name with "And" in it admits two jobs.
rule:
  kind: function_declaration
  has:
    field: name
    regex: "[a-z0-9]And[A-Z]"
fixtures:
  invalid:
    - function validateAndSave() {}
  valid:
    - function saveSession() {}
${extra}`;

/** A Python rule: `typing.cast` tells the type checker to stop checking. */
const pythonRule = `id: no-typing-cast
check: DAT-6
roles: [domain]
language: Python
message: A cast tells the type checker to stop checking. Parse or narrow the value instead.
rule:
  pattern: cast($TYPE, $VALUE)
fixtures:
  invalid:
    - user = cast(User, data)
    - |
      def load(data):
          return cast(User, data)
  valid:
    - user = User.model_validate(data)
`;

/** A repo with zita on and `files` under `.zita/rules/`. */
function repoWithRules(files: Record<string, string>): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}');
  for (const [name, text] of Object.entries(files)) write(root, `.zita/rules/${name}`, text);
  return root;
}

/** Command seam: zita's built command run in `cwd`. */
function run(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("zita test-rules", () => {
  test("passes when every rule flags its invalid examples and accepts its valid ones", () => {
    const root = repoWithRules({ "names.yml": rule("name-with-and") });
    const { code, stdout } = run(root, "test-rules");
    expect(stdout).toBe(
      [`Testing the rules in ${join(root, ".zita/rules")}`, "ok      name-with-and (DES-20)", "1 rule: 1 pass, 0 fail, 0 refused.", ""].join("\n"),
    );
    expect(code).toBe(0);
  });

  test("fails on a rule that no longer matches its examples, and names each example", () => {
    // The pattern changed to method names only: the function examples no longer fit.
    const broken = rule("name-with-and").replace("kind: function_declaration", "kind: method_definition").replace(
      "    - function saveSession() {}",
      "    - function saveSession() {}\n    - class A { saveAndQuit() {} }",
    );
    const root = repoWithRules({ "names.yml": broken, "other.yml": rule("other-name") });
    const { code, stdout } = run(root, "test-rules");
    expect(code).toBe(1);
    expect(stdout).toContain("ok      other-name (DES-20)");
    expect(stdout).toContain(
      [
        "FAIL    name-with-and (DES-20): it no longer matches its examples",
        "  invalid example 1 is not flagged:",
        "    function validateAndSave() {}",
        "  valid example 2 is flagged:",
        "    class A { saveAndQuit() {} }",
      ].join("\n"),
    );
    expect(stdout).toContain("2 rules: 1 pass, 1 fail, 0 refused.");
  });

  test("runs a Python rule's fixtures, and names the Python example that no longer behaves", () => {
    const root = repoWithRules({ "casts.yml": pythonRule });
    expect(run(root, "test-rules")).toMatchObject({ code: 0, stdout: expect.stringContaining("ok      no-typing-cast (DAT-6)") });

    write(root, ".zita/rules/casts.yml", pythonRule.replace("    - user = User.model_validate(data)", "    - user = cast(Admin, data)"));
    const { code, stdout } = run(root, "test-rules");
    expect(code).toBe(1);
    expect(stdout).toContain(
      ["FAIL    no-typing-cast (DAT-6): it no longer matches its examples", "  valid example 1 is flagged:", "    user = cast(Admin, data)"].join("\n"),
    );
  });

  test("fails on a refused rule", () => {
    const root = repoWithRules({ "names.yml": rule("name-with-and").replace("check: DES-20\n", "") });
    const { code, stdout } = run(root, "test-rules");
    expect(code).toBe(1);
    expect(stdout).toContain("REFUSED name-with-and (names.yml): check: the rule names no zita check ID");
  });

  test("says why and tests nothing when zita is off", () => {
    const root = makeRepo();
    const { code, stderr } = run(root, "test-rules");
    expect(code).toBe(0);
    expect(stderr).toContain("zita is off: no .zita/ directory");
  });

  test("an unknown command prints the usage", () => {
    const { code, stderr } = run(makeRepo(), "nope");
    expect(code).toBe(2);
    expect(stderr).toBe("Usage: zita test-rules\n       zita hooks install | uninstall\n       zita check commit | push [--timings] [dir]\n       zita roles <file>\n       zita stack <file>\n       zita statuses <file>\n       zita applied <skill> [dir]\n       zita findings [--since=YYYY-MM-DD]\n       zita report [--since=YYYY-MM-DD] [--out <file>] [--no-open] [--json]\n       zita disputes [--json]\n       zita disputes waive | uphold <id> <reason>\n       zita baseline [--check <ID> | --shrink | --add <id> --reason <text>] [--quiet]\n");
  });
});

describe("a rule's skip list", () => {
  /** A repo whose role map gives `src/` the domain role, with `unread` read by no check. */
  async function setUp(extra: string, unread: readonly string[] = []) {
    const root = repoWithRules({ "names.yml": rule("name-with-and", extra) });
    write(root, ".zita/roles.json", JSON.stringify({ unread, projects: [{ name: "app", root: ".", roles: { domain: { include: ["src/**"] } } }] }));
    const [set, roles] = await Promise.all([loadRules(join(root, ".zita")), readRoleMap(join(root, ".zita"))]);
    const runs = (file: string) => matchingRules(file, set.rules, roles, new Set(["DES-20"])).map((loaded) => loaded.id);
    return { set, runs };
  }

  test("a rule does not run on a path it skips that its roles include", async () => {
    const { set, runs } = await setUp("exceptPaths: [src/legacy/**, src/one.ts]\n");
    expect(set.rules[0]!.exceptPaths).toEqual(["src/legacy/**", "src/one.ts"]);
    expect(runs("src/legacy/a.ts")).toEqual([]);
    expect(runs("src/one.ts")).toEqual([]);
    expect(runs("src/two.ts")).toEqual(["name-with-and"]);
  });

  test("never widens the roles: a listed path the roles leave out stays out", async () => {
    const { runs } = await setUp("exceptPaths: [lib/**]\n");
    expect(runs("lib/a.ts")).toEqual([]);
    expect(runs("src/a.ts")).toEqual(["name-with-and"]);
  });

  test("no rule runs on a path the role map says no check reads", async () => {
    const { runs } = await setUp("", ["src/**/*.gen.ts"]);
    expect(runs("src/routes.gen.ts")).toEqual([]);
    expect(runs("src/routes.ts")).toEqual(["name-with-and"]);
  });
});

describe("the rule reader", () => {
  test("refuses a rule with a bad role, a missing example, an unknown key, a duplicate name or a pattern that does not compile", async () => {
    const root = repoWithRules({
      "a.yml": [
        rule("bad-role").replace("roles: [domain]", "roles: [services]"),
        rule("no-valid").replace("  valid:\n    - function saveSession() {}\n", ""),
        rule("extra-key", "severity: error\n"),
        rule("bad-kind").replace("kind: function_declaration", "kind: nope"),
        rule("bad-path", "exceptPaths: [../outside/**]\n"),
        rule("twice"),
        rule("twice"),
      ].join("---\n"),
      "b.yaml": "id: [unclosed\n",
    });
    const set = await loadRules(join(root, ".zita"));
    expect(set.rules.map((loaded) => loaded.id)).toEqual(["twice"]);
    expect(set.refused.map(({ rule: name, problem }) => [name, problem])).toEqual([
      ["bad-role", "roles.0: services is not a zita role"],
      ["no-valid", "fixtures.valid: Invalid input: expected array, received undefined"],
      ["extra-key", "severity: Unrecognized key: \"severity\""],
      ["bad-kind", expect.stringContaining("the pattern does not compile: `rule` is not configured correctly. Rule contains invalid kind matcher.")],
      ["bad-path", expect.stringMatching(/^exceptPaths\.0: must be a nonempty POSIX glob/)],
      ["twice", "another rule is already named twice"],
      [null, expect.stringMatching(/^not valid YAML: /)],
    ]);
  });

  test("with no rules folder there are no rules and nothing is refused", async () => {
    const root = repoWithRules({});
    expect(await loadRules(join(root, ".zita"))).toEqual({ dir: join(root, ".zita/rules"), rules: [], refused: [] });
  });

  test("a TypeScript rule reads .ts and .tsx files and nothing else", async () => {
    const root = repoWithRules({ "names.yml": rule("name-with-and") });
    const [loaded] = (await loadRules(join(root, ".zita"))).rules;
    const source = "function loadAndShow() { return <div />; }\n";
    expect(findMatches(loaded!, "src/view.tsx", source)).toEqual([{ line: 1, quote: "function loadAndShow() { return <div />; }" }]);
    expect(findMatches(loaded!, "src/a.ts", "function loadAndShow() {}\n")).toHaveLength(1);
    expect(findMatches(loaded!, "src/a.js", "function loadAndShow() {}\n")).toEqual([]);
  });

  test("a Python rule reads .py and .pyi files with the Python grammar, and nothing else", async () => {
    const root = repoWithRules({ "casts.yml": pythonRule });
    const [loaded] = (await loadRules(join(root, ".zita"))).rules;
    const source = "from typing import cast\n\nuser = cast(User, data)\nname = str(user)\n";
    expect(findMatches(loaded!, "app/users.py", source)).toEqual([{ line: 3, quote: "cast(User, data)" }]);
    expect(findMatches(loaded!, "app/users.pyi", source)).toHaveLength(1);
    expect(findMatches(loaded!, "app/users.ts", "const user = cast(User, data);\n")).toEqual([]);
  });

  test("refuses a Python rule whose pattern does not compile", async () => {
    const root = repoWithRules({ "casts.yml": pythonRule.replace("  pattern: cast($TYPE, $VALUE)", "  kind: nope") });
    expect((await loadRules(join(root, ".zita"))).refused).toEqual([
      { file: join(root, ".zita/rules/casts.yml"), rule: "no-typing-cast", problem: expect.stringContaining("the pattern does not compile") },
    ]);
  });
});
