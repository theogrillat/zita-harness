/**
 * Check seam: ruff's rules mapped in `.zita/lint.json`, its SARIF report read
 * back as findings. The tests that run a real ruff are skipped when none is
 * on `PATH`.
 */
import { chmodSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { LintEngine, lintOff, lintWarning, loadLint, matchingLint, ruffOf, type LintSet } from "../src/lint.ts";
import { findRuff, lintPython, readSarif, ruffArguments, ruffRules, ruffSettings, type Ruff } from "../src/ruff.ts";
import { DEFAULT_THRESHOLDS } from "../src/thresholds.ts";
import { readRoleMap } from "../src/roles.ts";
import { which } from "../src/tools.ts";
import { makeDir, makeRepo, write, writeRoles } from "./helpers.ts";

const RUFF = await which("ruff", process.env);
const withRuff = describe.skipIf(RUFF === null);

/** A ruff report as ruff 0.17 writes it, trimmed of its rule descriptions. */
const REPORT = JSON.stringify({
  $schema: "https://json.schemastore.org/sarif-2.1.0.json",
  runs: [
    {
      results: [
        {
          level: "error",
          locations: [{ physicalLocation: { artifactLocation: { uri: "file:///repo/src/a.py" }, region: { startLine: 3, startColumn: 5, endLine: 3, endColumn: 6 } } }],
          message: { text: "`f` is too complex (4 > 2)" },
          ruleId: "C901",
        },
        {
          level: "error",
          locations: [{ physicalLocation: { artifactLocation: { uri: "file:///repo/src/a.py" }, region: { startLine: 7, startColumn: 24, endLine: 7, endColumn: 36 } } }],
          message: { text: "Probable use of `requests` call without timeout" },
          ruleId: "S113",
        },
        // A syntax error carries no rule: it is no finding.
        { level: "error", locations: [{ physicalLocation: { region: { startLine: 1, startColumn: 1 } } }], message: { text: "SyntaxError" }, ruleId: null },
      ],
      tool: { driver: { name: "ruff", rules: [], version: "0.17.6" } },
    },
  ],
  version: "2.1.0",
});
const SOURCE = 'import requests\n\ndef f(x):\n    if x:\n        if x > 1:\n            if x > 2:\n                return requests.get("http://a")\n    return 1\n';

describe("the SARIF reader", () => {
  test("gives each result's rule, line, flagged code and message, and leaves out results with no rule", () => {
    expect(readSarif(REPORT, SOURCE)).toEqual([
      { rule: "C901", line: 3, quote: "f", message: "`f` is too complex (4 > 2)" },
      { rule: "S113", line: 7, quote: "requests.get", message: "Probable use of `requests` call without timeout" },
    ]);
  });

  test("quotes the whole line when the span is empty, counts columns in characters, and refuses a report that is not SARIF", () => {
    const report = (region: Record<string, number>) =>
      JSON.stringify({ runs: [{ results: [{ ruleId: "E1", message: { text: "m" }, locations: [{ physicalLocation: { region } }] }] }] });
    expect(readSarif(report({ startLine: 2, startColumn: 3, endLine: 2, endColumn: 3 }), "a\n  x = 1\n")[0]!.quote).toBe("x = 1");
    expect(readSarif(report({ startLine: 1, startColumn: 6, endLine: 1, endColumn: 7 }), 's = "é"; abc\n')[0]!.quote).toBe("é");
    expect(() => readSarif("{}", "")).toThrow("not SARIF");
    expect(() => readSarif("nope", "")).toThrow("not JSON");
  });
});

describe("ruff's options", () => {
  test("are ruff's own lint settings, passed as --config overrides with --isolated and only the mapped codes", () => {
    const read = ruffSettings({ mccabe: { "max-complexity": 12 }, "flake8-bandit": { "hardcoded-tmp-directory": ["/tmp/x"] }, "dummy-variable-rgx": "^_$" });
    expect(read).toEqual({
      settings: [
        { key: "lint.mccabe.max-complexity", value: "12" },
        { key: "lint.flake8-bandit.hardcoded-tmp-directory", value: '["/tmp/x"]' },
        { key: "lint.dummy-variable-rgx", value: '"^_$"' },
      ],
    });
    expect(ruffArguments(["C901", "S113"], [{ key: "lint.mccabe.max-complexity", value: "12" }], "/repo/a.py")).toEqual([
      "check",
      "--isolated",
      "--no-cache",
      "--select",
      "C901,S113",
      "--config",
      "lint.mccabe.max-complexity = 12",
      "--output-format",
      "sarif",
      "--stdin-filename",
      "/repo/a.py",
      "-",
    ]);
  });

  test("cannot pick rules or files, or hold a value ruff's settings do not take", () => {
    expect(ruffSettings({ "extend-select": ["E"] })).toEqual({ problem: "lint.extend-select picks which rules or files ruff reads; zita runs exactly the mapped codes" });
    expect(ruffSettings({ mccabe: { "max-complexity": null } })).toEqual({ problem: "lint.mccabe.max-complexity: null is not a value ruff's settings take" });
  });
});

/** A fake ruff at `file` that says its version. */
function fakeRuff(file: string, version: string): void {
  chmodSync(write("/", file, `#!/bin/sh\necho "ruff ${version}"\n`), 0o755);
}

describe("finding ruff", () => {
  test("runs the command the repo names: a path from the repo's folder, an absolute path, or a program on PATH", async () => {
    const root = makeDir();
    const onPath = makeDir();
    fakeRuff(join(root, ".venv/bin/ruff"), "0.0.1");
    fakeRuff(join(onPath, "ruff"), "0.0.2");
    const env = { PATH: onPath };
    expect(await findRuff(root, ".venv/bin/ruff", env)).toEqual({ command: join(root, ".venv/bin/ruff"), version: "0.0.1" });
    expect((await findRuff(root, join(root, ".venv/bin/ruff"), env))?.version).toBe("0.0.1");
    expect(await findRuff(root, "ruff", env)).toEqual({ command: join(onPath, "ruff"), version: "0.0.2" });
    // Nothing is guessed: a command that is not there, or not ruff, finds nothing.
    expect(await findRuff(root, "venv/bin/ruff", env)).toBeNull();
    expect(await findRuff(root, "ruff", { PATH: "" })).toBeNull();
    chmodSync(write(root, "bin/other", "#!/bin/sh\necho 'other 1.0'\n"), 0o755);
    expect(await findRuff(root, "bin/other", env)).toBeNull();
  });
});

describe("a ruff that hangs", () => {
  test("is stopped at its time limit with what it started, and the lint did not run: the reason names the linter, the file, the limit and the threshold to raise", async () => {
    const root = makeDir();
    const pidFile = join(makeDir("zita-pids-"), "sleeper.pid");
    const command = join(root, ".venv/bin/ruff");
    chmodSync(write("/", command, `#!/bin/sh\nsleep 600 &\necho $! > "${pidFile}"\nwait\n`), 0o755);
    const limits = { ...DEFAULT_THRESHOLDS, "lint-command-seconds-max": 1 };

    await expect(lintPython({ command, version: "0.0.1" }, ["S113"], [], join(root, "src/a.py"), "x = 1\n", root, limits)).rejects.toThrow(
      "ruff 0.0.1, the linter lint.json names, on src/a.py ran past its time limit of 1 s, and it and what it started were stopped. If it needs longer, raise lint-command-seconds-max in .zita/thresholds.json",
    );
    const sleeper = Number(readFileSync(pidFile, "utf8").trim());
    await vi.waitFor(() => expect(() => process.kill(sleeper, 0)).toThrow(), { timeout: 5000 });
  });
});

/** A lint.json with `rules`, and ruff at `.venv/bin/ruff` from the repo's folder unless `ruff` says otherwise (`null` leaves it unset). */
const ruffMapping = (rules: Record<string, unknown>, ruff: unknown = { command: ".venv/bin/ruff" }) =>
  JSON.stringify(ruff === null ? { rules } : { rules, ruff });

describe("the lint reader with ruff entries", () => {
  test("with ruff not set, the entries load unchecked and are off, \"not set in .zita/\"; a bad setting or a missing ruff says why", async () => {
    const root = makeRepo();
    const rules = { S113: { linter: "ruff", check: "PRD-1" }, noConsole: { check: "PRD-14" }, s113: { linter: "ruff", check: "PRD-1" } };
    write(root, ".zita/lint.json", ruffMapping(rules, null));
    const set = await loadLint(join(root, ".zita"), { env: { PATH: "" } });
    expect(set.ruff).toEqual({ kind: "unavailable", reason: "not set in .zita/: ruff.command in lint.json" });
    expect(set.rules.map((rule) => `${rule.linter} ${rule.name}`)).toEqual(["ruff S113", "biome noConsole"]);
    expect(set.refused).toEqual([{ rule: "s113", problem: "not a ruff rule code: write the rule's code, such as S113" }]);
    expect(lintWarning(set)).toBe(
      [
        `zita: 1 lint rule in ${join(root, ".zita/lint.json")} refused; it does not run:`,
        "- s113: not a ruff rule code: write the rule's code, such as S113",
        "zita: ruff is not set (not set in .zita/: ruff.command in lint.json): S113 is off.",
      ].join("\n"),
    );
    write(root, ".zita/lint.json", ruffMapping(rules, { command: "", extra: 1 }));
    expect((await loadLint(join(root, ".zita"), { env: { PATH: "" } })).ruff).toEqual({
      kind: "unavailable",
      reason: 'ruff in lint.json is invalid: command: must name the command; extra: Unrecognized key: "extra"',
    });
    write(root, ".zita/lint.json", ruffMapping(rules));
    const missing = await loadLint(join(root, ".zita"), { env: { PATH: "" } });
    expect(missing.ruff).toEqual({ kind: "unavailable", reason: "ruff not found at .venv/bin/ruff" });
    expect(lintWarning(missing)).toContain("zita: ruff cannot run (ruff not found at .venv/bin/ruff): S113 is off.");
  });

  test("looks for no ruff when nothing names it, and refuses a linter it does not know", async () => {
    const root = makeRepo();
    write(root, ".zita/lint.json", ruffMapping({ noConsole: { check: "PRD-14" }, S113: { linter: "pylint", check: "PRD-1" } }));
    const set = await loadLint(join(root, ".zita"), { env: { PATH: "" } });
    expect(set.ruff).toEqual({ kind: "not needed" });
    expect(set.refused).toEqual([{ rule: "S113", problem: "linter: must be biome or ruff" }]);
  });

  test("refuses a ruff setting another loaded rule gives a different value, ruff found or not", async () => {
    const root = makeRepo();
    write(
      root,
      ".zita/lint.json",
      ruffMapping({
        C901: { linter: "ruff", check: "DES-11", options: { mccabe: { "max-complexity": 12 } } },
        PLR0912: { linter: "ruff", check: "DES-11", options: { mccabe: { "max-complexity": 15 } } },
      }),
    );
    const set = await loadLint(join(root, ".zita"), { env: { PATH: "" } });
    expect(set.refused).toEqual([
      { rule: "PLR0912", problem: "sets lint.mccabe.max-complexity to 15, but C901 sets it to 12; every ruff rule runs with one value" },
    ]);
  });

  test("refuses a preview or removed rule, from the statuses ruff lists, and keeps stable and deprecated ones", async () => {
    const root = makeRepo();
    // A ruff that says its version and lists four rules, one per status.
    const rules = [
      { code: "S113", status: { Stable: { since: "0.0.1" } } },
      { code: "RUF900", status: { Preview: { since: "0.1.0" } } },
      { code: "PLR1701", status: { Removed: { since: "0.2.0" } } },
      { code: "UP038", status: { Deprecated: { since: "0.3.0" } } },
    ];
    const script = `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "ruff 9.9.9"; else echo '${JSON.stringify(rules)}'; fi\n`;
    chmodSync(write(root, ".venv/bin/ruff", script), 0o755);
    write(root, ".zita/lint.json", ruffMapping(Object.fromEntries(rules.map(({ code }) => [code, { linter: "ruff", check: "PRD-1" }]))));
    const set = await loadLint(join(root, ".zita"), { env: { PATH: "" } });
    expect(set.rules.map((rule) => rule.name)).toEqual(["S113", "UP038"]);
    expect(set.refused).toEqual([
      { rule: "RUF900", problem: "RUF900 is a preview rule in ruff 9.9.9; zita runs stable rules only" },
      { rule: "PLR1701", problem: "ruff 9.9.9 removed PLR1701" },
    ]);
  });

  test("ruff reads the projects .zita/stack.json says are Python, and none, with why, without it", async () => {
    const root = makeRepo();
    const domain = { domain: { include: ["**"] } };
    writeRoles(root, [
      { name: "api", root: "api", roles: domain },
      { name: "web", root: "web", roles: domain },
    ]);
    write(root, ".zita/lint.json", ruffMapping({ S113: { linter: "ruff", check: "PRD-1" } }));
    // A ruff that says its version and knows S113.
    const listed = JSON.stringify([{ code: "S113", status: { Stable: {} } }]);
    chmodSync(write(root, ".venv/bin/ruff", `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "ruff 9.9.9"; else echo '${listed}'; fi\n`), 0o755);
    const zita = join(root, ".zita");
    const roles = await readRoleMap(zita);
    const reads = async () => {
      const set = await loadLint(zita, { env: { PATH: "" } });
      return { set, files: ["api/a.py", "web/a.py"].filter((file) => matchingLint(file, set.rules, roles, new Set(["PRD-1"])).length > 0) };
    };
    // No stack file: nothing is guessed, so no project, and the rules say what is not set.
    const unset = await reads();
    expect(unset.files).toEqual([]);
    expect(lintOff(unset.set.rules[0]!, unset.set)).toBe("not set in .zita/stack.json: projects.<p>.language (run the stack stage of /zita align-harness)");
    // Only the Python project; a project roles.json does not name, and a language zita does not read, are flagged and ignored.
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { api: { language: "python" }, web: { language: "go" }, ghost: { language: "python" } } }));
    expect((await reads()).files).toEqual(["api/a.py"]);
    // No Python project, or an invalid file: the ruff rules are off, and say why.
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { api: { language: "typescript" } } }));
    const none = (await reads()).set;
    expect(lintOff(none.rules[0]!, none)).toBe(
      "not set in .zita/stack.json: projects.<p>.language (run the stack stage of /zita align-harness)",
    );
    write(root, ".zita/stack.json", JSON.stringify({ version: 2 }));
    const invalid = (await reads()).set;
    expect(lintOff(invalid.rules[0]!, invalid)).toBe("stack.json is invalid: version: must be 1");
  });

  test("Python files are read by the ruff rules only, TypeScript files by Biome's only", async () => {
    const root = makeRepo();
    writeRoles(root, [{ name: "app", root: ".", roles: { domain: { include: ["src/**"] } } }]);
    write(root, ".zita/lint.json", ruffMapping({ S113: { linter: "ruff", check: "PRD-1" }, noConsole: { check: "PRD-14" } }));
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { app: { language: "python" } } }));
    const set = await loadLint(join(root, ".zita"), { env: { PATH: "" } });
    const roles = await readRoleMap(join(root, ".zita"));
    const names = (file: string) => matchingLint(file, set.rules, roles, new Set(["PRD-1", "PRD-14"])).map((rule) => rule.name);
    expect(names("src/fetch.py")).toEqual(["S113"]);
    expect(names("src/fetch.ts")).toEqual(["noConsole"]);
    expect(names("src/fetch.pyc")).toEqual([]);
  });
});

withRuff("the lint reader and engine on the machine's ruff", () => {
  /** A repo whose `.venv/bin/ruff` is the machine's ruff, with `rules` mapped, read with nothing on PATH. */
  async function repoWith(rules: Record<string, unknown>): Promise<{ root: string; set: LintSet }> {
    const root = makeRepo();
    write(root, ".zita/lint.json", ruffMapping(rules));
    write(root, ".venv/bin/.keep", "");
    symlinkSync(RUFF!, join(root, ".venv/bin/ruff"));
    return { root, set: await loadLint(join(root, ".zita"), { env: { PATH: "" } }) };
  }

  test("refuses a code ruff does not have, a prefix and options ruff does not take, as a bad Biome name is", async () => {
    const { set } = await repoWith({
      S113: { linter: "ruff", check: "PRD-1" },
      ZZZ999: { linter: "ruff", check: "PRD-1" },
      S: { linter: "ruff", check: "PRD-1" },
      PLR0913: { linter: "ruff", check: "SIM-7", options: { pylint: { "max-args": "four" } } },
      C901: { linter: "ruff", check: "DES-11", options: { mccabe: { "most-complexity": 12 } } },
    });
    expect(set.ruff.kind).toBe("found");
    expect(set.rules.map((rule) => rule.name)).toEqual(["S113"]);
    const problems = Object.fromEntries(set.refused.map((refusal) => [refusal.rule, refusal.problem]));
    expect(problems["ZZZ999"]).toMatch(/^ruff \S+ has no rule ZZZ999$/);
    expect(problems["S"]).toBe("S is a prefix of ruff's codes, not one rule: map each rule by its own code, such as S113");
    expect(problems["PLR0913"]).toMatch(/^ruff does not take these options for PLR0913: \{"pylint":\{"max-args":"four"\}\}: invalid type/);
    expect(problems["C901"]).toContain("unknown field `most-complexity`");
  });

  test("reads the statuses this ruff lists, and refuses one of its preview and removed rules", async () => {
    const ruff: Ruff = { command: RUFF!, version: "machine" };
    const statuses = [...(await ruffRules(ruff))];
    const preview = statuses.find(([, status]) => status === "preview")?.[0];
    const removed = statuses.find(([, status]) => status === "removed")?.[0];
    expect(statuses.find(([code]) => code === "S113")?.[1]).toBe("stable");
    const { set } = await repoWith(Object.fromEntries([preview, removed].flatMap((code) => (code === undefined ? [] : [[code, { linter: "ruff", check: "PRD-1" }]]))));
    expect(set.rules).toEqual([]);
    expect(set.refused.map((refusal) => refusal.problem)).toEqual([
      ...(preview === undefined ? [] : [expect.stringContaining("is a preview rule")]),
      ...(removed === undefined ? [] : [expect.stringContaining(`removed ${removed}`)]),
    ]);
  });

  test("runs only the mapped codes with their options, whatever the repo's own ruff config says", async () => {
    const { root, set } = await repoWith({
      S113: { linter: "ruff", check: "PRD-1" },
      C901: { linter: "ruff", check: "DES-11", options: { mccabe: { "max-complexity": 2 } } },
    });
    expect(set.refused).toEqual([]);
    // The repo's own config ignores S113, selects E and F, and allows complexity 50. zita reads none of it.
    write(root, "pyproject.toml", '[tool.ruff.lint]\nselect = ["E", "F"]\nignore = ["S113"]\n[tool.ruff.lint.mccabe]\nmax-complexity = 50\n');
    const engine = new LintEngine(root, set.rules, ruffOf(set));
    const diagnostics = await engine.lint(join(root, "src/a.py"), `${SOURCE}import os\n`);
    expect(diagnostics.map((diagnostic) => `${diagnostic.rule}:${String(diagnostic.line)}:${diagnostic.quote}`)).toEqual(["C901:3:f", "S113:7:requests.get"]);
    // A TypeScript file is no business of ruff's.
    expect(await engine.lint(join(root, "src/a.ts"), "console.log(1);\n")).toEqual([]);
    await engine.dispose();
  });
});
