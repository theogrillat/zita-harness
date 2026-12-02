/**
 * The applied-text stage of `align-harness`: the preview of one skill's
 * applied part (its applied text, rules, lint rules, reviewer notes and the
 * statuses of its IDs) beside the evidence and the repo's code, on pigen's
 * hand-written applied parts, and `zita applied` run on temporary repos.
 */
import { spawnSync } from "node:child_process";
import { cpSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { previewApplied, skillChecks } from "../src/applied-preview.ts";
import { gatherEvidence } from "../src/check-evidence.ts";
import { CHECKS } from "../src/checks.ts";
import { loadLint } from "../src/lint.ts";
import { readManifest } from "../src/manifest.ts";
import { loadReviewers } from "../src/reviews/reviewers.ts";
import { readRoleMap } from "../src/roles.ts";
import { loadRules } from "../src/rules.ts";
import { paradigmFile, readApplied, SKILLS } from "../src/skills.ts";
import { listFiles, makeDir, makeRepo, write, writeTypeScript } from "./helpers.ts";
import { readStack } from "../src/stack.ts";

const CLI = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "dist/cli.js");
const fixture = (name: string) => join(import.meta.dirname, "fixtures", name);

/** Command seam: zita's built command run in `cwd`. */
function run(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

type Entry = { status: string; reason?: string };

/** Every ID decided: functional-core's as given, every other one applied by a turn-end stand-in or pending. */
function manifest(own: Record<string, Entry>): string {
  const checks: Record<string, Entry> = {};
  for (const check of CHECKS) checks[check.id] = { status: "pending", reason: "nothing enforces it yet" };
  return JSON.stringify({ checks: { ...checks, ...own } });
}

const ARC_16_RULE = `id: arc-16-no-clock-in-domain
check: ARC-16
roles: [domain]
exceptRoles: [test]
language: TypeScript
message: "Domain code never reads the clock: take now as an argument. → functional-core › Values in, values out"
rule:
  any:
    - pattern: Date.now()
    - pattern: new Date()
fixtures:
  invalid:
    - const now = Date.now();
  valid:
    - const later = new Date(now.getTime() + 1000);
`;

/** A repo with one project: `src/domain/` plays domain, tests play test. One domain file reads the clock and logs. */
function repo(): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}\n');
  write(
    root,
    ".zita/roles.json",
    JSON.stringify({
      projects: [{ name: "app", root: ".", roles: { domain: { include: ["src/domain/**"] }, test: { include: ["**/*.test.ts"] } } }],
    }),
  );
  write(root, ".zita/checks.json", manifest({}));
  write(root, "tsconfig.json", '{"compilerOptions":{"strict":true},"include":["src"]}\n');
  writeTypeScript(root);
  write(root, "src/domain/age.ts", "export function age(born: Date): number {\n  console.log(born);\n  return Date.now() - born.getTime();\n}\n");
  write(root, "src/domain/age.test.ts", "const now = Date.now();\n");
  write(root, "src/domain/total.ts", "export const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);\n");
  return root;
}

/** A copy of the repo's `.zita/`, outside the repo, as the skill drafts in. */
function copyOf(root: string): string {
  const copy = join(makeDir(), "zita-functional-core");
  cpSync(join(root, ".zita"), copy, { recursive: true });
  return copy;
}

describe("zita applied", () => {
  test("shows a proposal drafted in a copy of .zita/: the paradigm, the applied text, each ID beside the evidence, and where the repo goes against it; writes nothing", () => {
    const root = repo();
    const copy = copyOf(root);
    write(copy, "skills/functional-core.md", "---\ntriggers: domain folder\n---\nRules live in `src/domain/`.\n");
    write(copy, "rules/functional-core/arc-16.yml", ARC_16_RULE);
    write(copy, "lint.json", JSON.stringify({ rules: { noConsole: { check: "ARC-16", roles: ["domain"], exceptRoles: ["test"] } } }));
    write(copy, "reviewers.json", JSON.stringify({ reviewers: { declarative: { note: "The declarative forms here are map and reduce." } } }));
    write(copy, "checks.json", manifest({ "ARC-16": { status: "applied", reason: "rule arc-16-no-clock-in-domain and lint noConsole" } }));
    const before = listFiles(root);

    const { code, stdout } = run(join(root, "src"), "applied", "functional-core", copy);
    expect(code).toBe(0);
    expect(stdout).toContain(`functional-core: the applied part in ${copy}, against the repo at ${root}.`);
    expect(stdout).toContain(`Paradigm: ${paradigmFile("functional-core")} (zita's; never changed by the alignment)`);
    expect(stdout).toContain(`Applied text: ${join(copy, "skills/functional-core.md")}: valid, 1 line, trigger words: domain folder.`);
    expect(stdout).toContain("  ARC-16 Pure domain: applied\n");
    expect(stdout).toContain(
      "    evidence: rule arc-16-no-clock-in-domain [TypeScript] (can run), lint noConsole (can run); zita has no check of its own for it\n",
    );
    // Applied with old code against it: the places are counted for the baseline, and nothing is set against the evidence.
    expect(stdout).toContain(
      "    the repo goes against it today: rule arc-16-no-clock-in-domain: 1 place, lint noConsole: 1 place\n    applied; 2 places go into the baseline\n",
    );
    expect(stdout).not.toContain("    ! ");
    expect(stdout).toContain("  ok    arc-16-no-clock-in-domain (ARC-16) [TypeScript]: roles: domain; except: test\n");
    expect(stdout).toContain("      fixtures: 1 invalid example and 1 valid example, each behaves\n");
    // The test file plays domain and test: the rule's exceptRoles keep it out.
    expect(stdout).toContain("      in the repo today: flags 1 place in 1 file\n        src/domain/age.ts:3 `Date.now()`\n");
    expect(stdout).toContain("  noConsole (ARC-16): roles: domain; except: test\n      in the repo today: flags 1 place in 1 file\n        src/domain/age.ts:2 `console.log`\n");
    expect(stdout).toContain("  declarative (SIM-15): can run;");
    expect(stdout).toContain("    note: The declarative forms here are map and reduce.\n");
    expect(stdout).toContain("  ui-text-in-core (ARC-17): can run;");
    expect(stdout).toContain("    note: none yet\n");
    expect(stdout).toContain("Where the repo goes against these IDs today (1):\n- ARC-16: rule arc-16-no-clock-in-domain: 1 place, lint noConsole: 1 place\n");
    expect(stdout).toContain(`${String(skillChecks(SKILLS.find((skill) => skill.name === "functional-core")!).length)} check IDs: 1 applied,`);
    expect(stdout).toContain("Nothing would be refused or flagged.");
    expect(listFiles(root)).toEqual(before);
  });

  test("an ID applied while its rule flags the repo's code is not flagged: it exits 0 and prints how many places go into the baseline", () => {
    const root = repo();
    const copy = copyOf(root);
    write(copy, "rules/functional-core/arc-16.yml", ARC_16_RULE);
    write(copy, "checks.json", manifest({ "ARC-16": { status: "applied", reason: "rule arc-16-no-clock-in-domain" } }));
    const { code, stdout } = run(root, "applied", "functional-core", copy);
    expect(code).toBe(0);
    expect(stdout).toContain("    the repo goes against it today: rule arc-16-no-clock-in-domain: 1 place\n    applied; 1 place goes into the baseline\n");
    expect(stdout).not.toContain("    ! ");
    expect(stdout).not.toContain("Status against evidence");
    expect(stdout).toContain("Nothing would be refused or flagged.");
  });

  test("an ID that is not applied shows where the repo goes against it, and no baseline count: only applied checks are recorded", () => {
    const root = repo();
    const copy = copyOf(root);
    write(copy, "rules/functional-core/arc-16.yml", ARC_16_RULE);
    write(copy, "checks.json", manifest({ "ARC-16": { status: "pending", reason: "not decided yet: proposed applied, rule arc-16-no-clock-in-domain" } }));
    const { code, stdout } = run(root, "applied", "functional-core", copy);
    expect(code).toBe(0);
    expect(stdout).toContain("  ARC-16 Pure domain: pending, not decided yet\n");
    expect(stdout).toContain("    the repo goes against it today: rule arc-16-no-clock-in-domain: 1 place\n");
    expect(stdout).not.toContain("into the baseline");
  });

  test("an applied ID whose rule flags nothing in the repo puts nothing into the baseline", () => {
    const root = repo();
    write(root, "src/domain/age.ts", "export function age(born: Date, now: Date): number {\n  return now.getTime() - born.getTime();\n}\n");
    write(root, ".zita/rules/functional-core/arc-16.yml", ARC_16_RULE);
    write(root, ".zita/checks.json", manifest({ "ARC-16": { status: "applied", reason: "rule arc-16-no-clock-in-domain" } }));
    const { code, stdout } = run(root, "applied", "functional-core");
    expect(code).toBe(0);
    expect(stdout).toContain(`functional-core: the applied part in ${join(root, ".zita")}`);
    expect(stdout).toContain("      in the repo today: flags nothing\n");
    expect(stdout).toContain("Where the repo goes against these IDs today (0):\n  nowhere a rule or lint rule here can see\n");
    expect(stdout).not.toContain("    ! ");
    expect(stdout).not.toContain("into the baseline");
    expect(stdout).toContain(`Applied text: ${join(root, ".zita/skills/functional-core.md")} does not exist yet: the skill is served as its paradigm alone.`);
  });

  test("a rule whose fixtures do not behave, a refused rule and an invalid applied text exit 1, each named", () => {
    const root = repo();
    const copy = copyOf(root);
    write(copy, "skills/functional-core.md", "---\nname: functional-core\n---\nText.\n");
    write(copy, "rules/functional-core/arc-16.yml", ARC_16_RULE.replace("    - const later = new Date(now.getTime() + 1000);", "    - const later = new Date();"));
    write(copy, "rules/other.yml", "id: no-check\nroles: [domain]\nlanguage: TypeScript\nmessage: x\nrule: { pattern: x }\nfixtures: { invalid: [x], valid: [y] }\n");
    const { code, stdout } = run(root, "applied", "functional-core", copy);
    expect(code).toBe(1);
    expect(stdout).toContain(`Applied text: ${join(copy, "skills/functional-core.md")} is INVALID: (frontmatter): Unrecognized key: "name"`);
    expect(stdout).toContain("  FAIL  arc-16-no-clock-in-domain (ARC-16)");
    expect(stdout).toContain("      fixtures: 1 invalid example and 1 valid example; 1 does not behave:\n      valid example 1 is flagged:\n        const later = new Date();\n");
    expect(stdout).toContain("  REFUSED no-check (other.yml): check: the rule names no zita check ID");
    expect(stdout).toContain("Problems (3):\n");
    expect(stdout).toContain("- rule arc-16-no-clock-in-domain fails its fixtures\n");
  });

  test("an invalid reviewers.json, an invalid lint.json or a manifest /zita status would flag exit 1", () => {
    const root = repo();
    const copy = copyOf(root);
    write(copy, "reviewers.json", JSON.stringify({ reviewers: { mine: { note: "x" } } }));
    write(copy, "lint.json", "{");
    write(copy, "checks.json", JSON.stringify({ checks: { "ARC-16": { status: "pending" } } }));
    const { code, stdout } = run(root, "applied", "functional-core", copy);
    expect(code).toBe(1);
    expect(stdout).toContain("Reviewers: reviewers.json is INVALID: ");
    expect(stdout).toContain(`Lint: ${join(copy, "lint.json")} is INVALID: not valid JSON`);
    expect(stdout).toMatch(/- \/zita status would flag .*checks\.json: .*ARC-16 is pending with no reason/);
  });

  test("an unknown skill, a folder that is not one, or no .zita/ exit 1; no skill prints the usage", () => {
    const root = repo();
    const unknown = run(root, "applied", "naming");
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("naming is not a zita skill. The skills: choose-the-right-state,");

    const notDir = run(root, "applied", "functional-core", join(root, "nowhere"));
    expect(notDir.code).toBe(1);
    expect(notDir.stderr).toContain(`${join(root, "nowhere")} is not a folder`);

    const none = run(makeRepo(), "applied", "functional-core");
    expect(none.code).toBe(1);
    expect(none.stderr).toMatch(/^No \.zita\/ between .*: the applied part has nothing to be read against\./);

    const usage = run(root, "applied");
    expect(usage.code).toBe(2);
    expect(usage.stderr).toContain("zita applied <skill> [dir]");
  });
});

describe("when lint could not run on the repo", () => {
  test("an applied ID with lint rules gives its count as a lower bound, and says lint is not in it", async () => {
    const root = repo();
    const dir = join(root, ".zita");
    write(root, ".zita/rules/functional-core/arc-16.yml", ARC_16_RULE);
    write(root, ".zita/lint.json", JSON.stringify({ rules: { noConsole: { check: "ARC-16", roles: ["domain"] } } }));
    write(root, ".zita/checks.json", manifest({ "ARC-16": { status: "applied", reason: "rule arc-16-no-clock-in-domain and lint noConsole" } }));
    const roles = await readRoleMap(dir);
    const [rules, lint, reviewers] = [await loadRules(dir), await loadLint(dir), await loadReviewers(dir)];
    const skill = SKILLS.find((candidate) => candidate.name === "functional-core")!;
    const { lines, flagged } = previewApplied({
      skill,
      dir,
      roles,
      applied: await readApplied(dir, skill),
      manifest: await readManifest(dir),
      reviewers,
      rules,
      lint,
      evidence: gatherEvidence({ roles, reviewers, rules, lint, unavailable: new Map(), stack: await readStack(dir, roles) }),
      flags: { rules: new Map([["arc-16-no-clock-in-domain", { places: 2, files: 1, examples: [] }]]), lint: { error: "the linter crashed" } },
    });
    expect(lines).toContain("    the repo goes against it today: rule arc-16-no-clock-in-domain: 2 places");
    expect(lines).toContain("    applied; at least 2 places go into the baseline (lint could not run: its lint rules are not counted)");
    expect(lines).toContain("  Lint could not run on the repo: the linter crashed");
    expect(flagged).toBe(false);
  });
});

describe("on pigen's hand-written applied parts", () => {
  /** pigen's `.zita/` with its hand-written statuses, as the stage would leave it once every skill is done. */
  function pigenZita(): string {
    const dir = join(makeDir(), ".zita");
    cpSync(fixture("pigen/.zita"), dir, { recursive: true });
    cpSync(fixture("pigen-checks.json"), join(dir, "checks.json"));
    return dir;
  }

  test("every skill reads as valid, with every rule's fixtures behaving and no status set against the evidence", async () => {
    const dir = pigenZita();
    const roles = await readRoleMap(dir);
    const rules = await loadRules(dir);
    const lint = await loadLint(dir);
    const reviewers = await loadReviewers(dir);
    const evidence = gatherEvidence({ roles, reviewers, rules, lint, unavailable: new Map(), stack: await readStack(dir, roles) });
    for (const skill of SKILLS) {
      const { lines, flagged } = previewApplied({
        skill,
        dir,
        roles,
        applied: await readApplied(dir, skill),
        manifest: await readManifest(dir),
        reviewers,
        rules,
        lint,
        evidence,
        flags: { rules: new Map(), lint: new Map() },
      });
      expect({ skill: skill.name, flagged, against: lines.filter((line) => line.startsWith("    ! ")) }).toEqual({ skill: skill.name, flagged: false, against: [] });
      expect(lines).toContain("Nothing would be refused or flagged.");
      expect(lines.some((line) => line.startsWith("Applied text: ") && line.includes(": valid, "))).toBe(true);
    }
  });

  test("functional-core: the hand-written rules on its IDs, pigen's notes, and its IDs' statuses", async () => {
    const dir = pigenZita();
    const roles = await readRoleMap(dir);
    const [rules, lint, reviewers] = [await loadRules(dir), await loadLint(dir), await loadReviewers(dir)];
    const skill = SKILLS.find((candidate) => candidate.name === "functional-core")!;
    const { lines } = previewApplied({
      skill,
      dir,
      roles,
      applied: await readApplied(dir, skill),
      manifest: await readManifest(dir),
      reviewers,
      rules,
      lint,
      evidence: gatherEvidence({ roles, reviewers, rules, lint, unavailable: new Map(), stack: await readStack(dir, roles) }),
      flags: { rules: new Map(), lint: new Map() },
    });
    expect(lines.filter((line) => /^ {2}(ok {2}|FAIL) {2}/.test(line)).map((line) => line.split(" ").filter(Boolean)[1])).toEqual([
      "arc-16-pure-domain-imports",
      "arc-16-pure-domain-calls",
      "sim-15-transform-dont-loop",
    ]);
    expect(lines).toContain("  ARC-17 No UI text in core: pending");
    expect(lines.at(-3)).toBe("5 check IDs: 4 applied, 1 pending, 0 not-applicable, 0 undecided; something can enforce 5 of them here.");
    expect(readFileSync(join(dir, "skills/functional-core.md"), "utf8")).toContain("### The shell here");
  });
});
