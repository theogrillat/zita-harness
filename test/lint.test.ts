import { execFileSync } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, onTestFinished, test } from "vitest";
import { LintEngine, loadLint, matchingLint } from "../src/lint.ts";
import { readRoleMap } from "../src/roles.ts";
import { allApplied, makeDir, makeRepo, write } from "./helpers.ts";

const PIGEN_ZITA = fileURLToPath(new URL("./fixtures/pigen/.zita", import.meta.url));

/** The mapping of pigen's lint scan today (`scripts/quality/scans/lint.ts`): Biome rule to check ID. */
const PIGEN_SCAN: Record<string, string> = {
  noAlert: "FEA-11",
  noConsole: "PRD-14",
  noImportCycles: "ARC-2",
  noPrivateImports: "ARC-5",
  noExcessiveLinesPerFunction: "ARC-6",
  noExplicitAny: "ARC-7",
  noMagicNumbers: "ARC-10",
  useExhaustiveSwitchCases: "DAT-4",
  noNonNullAssertion: "DAT-5",
  noUnnecessaryConditions: "DAT-5",
  useExhaustiveDependencies: "DAT-12",
  noUselessCatch: "DES-10",
  noExcessiveCognitiveComplexity: "DES-11",
  noUnusedVariables: "SIM-1",
  noUnusedFunctionParameters: "SIM-1",
  noUnusedImports: "SIM-1",
  noTsIgnore: "SIM-4",
  useMaxParams: "SIM-7",
  noParameterAssign: "SIM-10",
  noFocusedTests: "TST-6",
  noSkippedTests: "TST-6",
  noFloatingPromises: "PRD-4",
  noMisusedPromises: "PRD-4",
  noEmptyBlockStatements: "PRD-16",
};

describe("pigen's lint mapping", () => {
  test("is its lint scan's mapping, and every rule loads with its options", async () => {
    const set = await loadLint(PIGEN_ZITA);
    expect(set.problem).toBeNull();
    expect(set.refused).toEqual([]);
    expect(Object.fromEntries(set.rules.map((rule) => [rule.name, rule.check.id]))).toEqual(PIGEN_SCAN);
  });

  test("scopes by role where pigen's Biome config scoped by folder", async () => {
    const set = await loadLint(PIGEN_ZITA);
    const roles = await readRoleMap(PIGEN_ZITA);
    const applied = new Set(Object.keys(allApplied()));
    const names = (file: string) => matchingLint(file, set.rules, roles, applied).map((rule) => rule.name);
    expect(names("apps/server/src/features/health/domain/health.ts")).toContain("noMagicNumbers");
    expect(names("apps/server/src/features/health/domain/health.test.ts")).not.toContain("noMagicNumbers");
    expect(names("apps/web/src/app/routes/index.tsx")).toContain("noExcessiveLinesPerFunction");
    expect(names("apps/server/src/features/health/domain/health.ts")).not.toContain("noExcessiveLinesPerFunction");
    // A file that plays no role, and a file that is not TypeScript, are not linted.
    expect(names("scripts/quality/scan.ts")).toEqual([]);
    expect(names("apps/web/src/features/x/style.css")).toEqual([]);
  });
});

describe("the lint reader", () => {
  test("a missing lint.json runs no lint; an invalid one names the problem", async () => {
    const root = makeRepo();
    expect(await loadLint(`${root}/.zita`)).toMatchObject({ problem: "missing", rules: [], refused: [] });
    write(root, ".zita/lint.json", JSON.stringify({ rules: {}, extra: 1 }));
    expect((await loadLint(`${root}/.zita`)).problem).toContain("extra");
  });

  test("an entry with an unknown key, no ID, an unknown role or a grouped name is refused", async () => {
    const root = makeRepo();
    write(
      root,
      ".zita/lint.json",
      JSON.stringify({
        rules: {
          noConsole: { check: "PRD-14", paths: ["src/**"] },
          noAlert: {},
          noExplicitAny: { check: "ARC-7", roles: ["controllers"] },
          "suspicious/noTsIgnore": { check: "SIM-4" },
        },
      }),
    );
    const set = await loadLint(`${root}/.zita`);
    expect(set.rules).toEqual([]);
    expect(set.refused.map((refusal) => refusal.rule)).toEqual(["noConsole", "noAlert", "noExplicitAny", "suspicious/noTsIgnore"]);
    expect(set.refused[0]!.problem).toContain("paths");
    expect(set.refused[1]!.problem).toBe("check: the lint rule names no zita check ID");
    expect(set.refused[2]!.problem).toBe("roles.0: controllers is not a zita role");
    expect(set.refused[3]!.problem).toBe("not a lint rule name: write the rule's own name, such as noConsole");
  });
});

describe("the lint engine", () => {
  test("sees files changed on disk since its last run", async () => {
    const root = makeRepo();
    write(root, ".zita/lint.json", JSON.stringify({ rules: { noImportCycles: { check: "ARC-2" } } }));
    const set = await loadLint(`${root}/.zita`);
    const engine = new LintEngine(root, set.rules);
    write(root, "src/b.ts", 'import { a } from "./a.ts";\nexport const b = () => a();\n');
    const a = 'import { b } from "./b.ts";\nexport const a = () => b();\n';
    write(root, "src/a.ts", a);
    try {
      expect((await engine.lint(`${root}/src/a.ts`, a)).map((diagnostic) => diagnostic.rule)).toEqual(["suspicious/noImportCycles"]);
      // b.ts no longer imports a.ts: the cycle is gone.
      write(root, "src/b.ts", "export const b = () => 1;\n");
      expect(await engine.lint(`${root}/src/a.ts`, a)).toEqual([]);
    } finally {
      await engine.dispose();
    }
  });

  test("for one run, lists the repo's files once, however many files it lints, and finds the same", async () => {
    const root = makeRepo();
    write(root, ".zita/lint.json", JSON.stringify({ rules: { noImportCycles: { check: "ARC-2" }, noExplicitAny: { check: "ARC-7" } } }));
    const set = await loadLint(`${root}/.zita`);
    const sources: Record<string, string> = {
      "src/a.ts": 'import { b } from "./b.ts";\nexport const a = () => b();\n',
      "src/b.ts": 'import { a } from "./a.ts";\nexport const b = (x: any) => a();\n',
      "src/c.ts": "export const c = (x: any) => x;\n",
      "src/d.ts": "export const d = 1;\n",
    };
    for (const [path, source] of Object.entries(sources)) write(root, path, source);
    const lintAll = async (engine: LintEngine) => {
      try {
        const found: string[] = [];
        for (const [path, source] of Object.entries(sources))
          for (const diagnostic of await engine.lint(`${root}/${path}`, source)) found.push(`${path}:${String(diagnostic.line)} ${diagnostic.rule}`);
        return found;
      } finally {
        await engine.dispose();
      }
    };
    const listed = countingGit();
    const each = await lintAll(new LintEngine(root, set.rules));
    const eachLists = listed();
    const run = await lintAll(new LintEngine(root, set.rules, null, null, "once"));
    expect(run).toEqual(each);
    expect(run).toEqual(["src/a.ts:1 suspicious/noImportCycles", "src/b.ts:1 suspicious/noImportCycles", "src/b.ts:2 suspicious/noExplicitAny", "src/c.ts:1 suspicious/noExplicitAny"]);
    expect(eachLists).toBeGreaterThan(1);
    expect(listed() - eachLists).toBe(1);
  });
});

/** Puts a `git` first on PATH that counts the file listings it is asked for, then runs the real one. Returns the count so far. */
function countingGit(): () => number {
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const dir = makeDir("zita-git-");
  const log = join(dir, "calls");
  writeFileSync(log, "");
  write(dir, "bin/git", `#!/bin/sh\ncase " $* " in *" ls-files "*) echo >> "${log}" ;; esac\nexec "${real}" "$@"\n`);
  chmodSync(join(dir, "bin/git"), 0o755);
  const path = process.env["PATH"];
  process.env["PATH"] = `${join(dir, "bin")}:${path ?? ""}`;
  onTestFinished(() => {
    if (path === undefined) delete process.env["PATH"];
    else process.env["PATH"] = path;
  });
  return () => readFileSync(log, "utf8").length;
}
