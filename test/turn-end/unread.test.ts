/**
 * Engine seam: the paths the role map says no check reads, at a gate. The
 * same change is checked with and without the list: without it every kind of
 * check reports on the generated and vendored files, with it none does, but
 * the secrets scan: a secret leaks from any file.
 */
import { execFileSync } from "node:child_process";
import { chmodSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { measured } from "../../src/turn-end/findings.ts";
import { checkChange } from "../../src/turn-end/check-change.ts";
import { makeDir, makeRepo, write, writeTypeScript } from "../helpers.ts";

const APPLIED = ["CTX-1", "DES-20", "FEA-8", "SIM-4", "BLD-1"];

/** Code every check here reports on: a vague file name, a suppression, a name a rule flags and a type error. */
const FLAGGED = '// @ts-ignore\nexport function loadAndSave(): number {\n  const x: number = "s";\n  return x;\n}\n';

const RULE = `id: name-with-and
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
`;

function roles(unread: readonly string[]): string {
  return JSON.stringify({ unread, projects: [{ name: "app", root: "src", roles: { domain: { include: ["**/*.ts"] } } }] });
}

/** A repo with one commit, then a change that adds generated and vendored files. */
function changedRepo(): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}');
  write(root, ".zita/checks.json", JSON.stringify({ checks: Object.fromEntries(APPLIED.map((id) => [id, { status: "applied" }])) }));
  write(root, ".zita/rules/names.yml", RULE);
  write(root, "tsconfig.json", JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }));
  // The project's root is `src/`: its config sits one folder above.
  writeTypeScript(root, { app: "../tsconfig.json" });
  write(root, "src/a.ts", "export const a = 1;\n");
  execFileSync("git", ["-C", root, "add", "-A"]);
  execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base"]);
  write(root, "src/vendor/utils.ts", FLAGGED);
  write(root, "src/routes.gen.ts", FLAGGED);
  // In the project, and plays no role: FEA-8 would flag it.
  write(root, "src/lib/vendored.js", "module.exports = 1;\n");
  return root;
}

const check = (root: string) => checkChange(root, join(root, ".zita"), "turn-end", { stateDir: makeDir("zita-state-") });
const filesOf = (findings: readonly { file?: string }[]) =>
  [...new Set(findings.flatMap((finding) => (finding.file === undefined ? [] : [finding.file])))].sort();

describe("paths no check reads, at a gate", () => {
  test("without the list, every kind of check reports on the generated and vendored files", async () => {
    const root = changedRepo();
    write(root, ".zita/roles.json", roles([]));

    const found = (await check(root))!.run.findings;

    expect(new Set(found.map((finding) => `${finding.check}${finding.source === undefined ? "" : ` ${finding.source}`}`))).toEqual(
      new Set(["CTX-1", "DES-20", "FEA-8", "SIM-4", "DES-20 rule", "BLD-1 types"]),
    );
    expect(filesOf(found)).toEqual(["src/lib/vendored.js", "src/routes.gen.ts", "src/vendor/utils.ts"]);
  });

  test("with the list, a change to those files alone is no change, and with another file no check reports on them", async () => {
    const root = changedRepo();
    write(root, ".zita/roles.json", roles(["**/*.gen.ts", "src/vendor/**", "src/lib/vendored.js"]));

    expect(await check(root)).toBeNull();

    write(root, "src/b.ts", "export const b = 2;\n");
    const checked = (await check(root))!;
    expect(checked.run.ran).toEqual(expect.arrayContaining(APPLIED));
    expect(checked.size).toEqual({ files: 1, lines: 1 });
    expect(checked.run.findings).toEqual([{ check: "CTX-1", blocking: false, subject: measured("change", 1), message: "1 lines changed in 1 files" }]);
  });
});

/**
 * A stand-in gitleaks on PATH that reports one secret in `file`, relative to
 * the git root, whatever is staged: the test is about what zita keeps.
 */
function fakeGitleaks(file: string): void {
  const bin = makeDir("zita-bin-");
  const report = JSON.stringify([{ RuleID: "aws-access-token", Description: "AWS key", File: file, StartLine: 1 }]);
  const script = write(
    bin,
    "gitleaks",
    `#!${process.execPath}\nconst out = process.argv.find((arg) => arg.startsWith("--report-path=")).slice("--report-path=".length);\nrequire("node:fs").writeFileSync(out, ${JSON.stringify(report)});\n`,
  );
  chmodSync(script, 0o755);
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env["PATH"] ?? ""}`);
}

describe("the secrets scan, on paths no check reads", () => {
  test("still stops a commit for a secret in an unread file, alone or beside other files, while every other finding there is dropped", async () => {
    const root = changedRepo();
    write(root, ".zita/checks.json", JSON.stringify({ checks: Object.fromEntries([...APPLIED.map((id) => [id, { status: "applied" }]), ["PRD-13", { status: "applied", blocking: true }]]) }));
    write(root, ".zita/roles.json", roles(["**/*.gen.ts", "src/vendor/**", "src/lib/vendored.js"]));
    fakeGitleaks("src/vendor/utils.ts");
    try {
      const alone = (await check(root))!;
      expect(alone.run.ran).toEqual(["PRD-13"]);
      expect(alone.run.findings).toMatchObject([{ check: "PRD-13", blocking: true, file: "src/vendor/utils.ts", line: 1 }]);

      write(root, "src/b.ts", "export const b = 2;\n");
      const beside = (await check(root))!;
      expect(beside.run.findings.map((finding) => [finding.check, finding.file])).toEqual([
        ["CTX-1", undefined],
        ["PRD-13", "src/vendor/utils.ts"],
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
