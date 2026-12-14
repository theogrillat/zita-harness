/**
 * The check-status stage of `align-harness`: the evidence for each check ID,
 * the preview that shows a proposed manifest beside it grouped by skill, and
 * `zita statuses <file>` run on temporary repos.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { describeEvidence, gatherEvidence, type Surroundings } from "../src/check-evidence.ts";
import { describeChecks } from "../src/check-table.ts";
import { CHECKS } from "../src/checks.ts";
import { loadLint, type LintSet } from "../src/lint.ts";
import { NOT_DECIDED, readManifestFile, type Manifest } from "../src/manifest.ts";
import { previewManifest } from "../src/manifest-preview.ts";
import { generatedPart } from "../src/onboarding.ts";
import { readRoleMap, readRoleMapFile, roleMap, type RoleMap } from "../src/roles.ts";
import { loadRules, type RuleSet } from "../src/rules.ts";
import { SKILLS } from "../src/skills.ts";
import { defaultThresholds } from "../src/thresholds.ts";
import { allApplied, allTypeScript, listFiles, makeDir, makeRepo, write } from "./helpers.ts";
import { emptyStack, parseStack, readStack } from "../src/stack.ts";

const CLI = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "dist/cli.js");
const fixture = (name: string) => join(import.meta.dirname, "fixtures", name);
const PIGEN_ZITA = fixture("pigen/.zita");
const NO_RULES: RuleSet = { dir: "/nowhere", rules: [], refused: [] };
const NO_LINT: LintSet = { file: "/nowhere/lint.json", problem: "missing", rules: [], refused: [], ruff: { kind: "not needed" }, python: null };

type Entry = { status: string; reason?: string };

/** Reads `checks` as a manifest through the same schema as `.zita/checks.json`. */
async function manifestOf(checks: Record<string, Entry>): Promise<Manifest> {
  return readManifestFile(write(makeDir(), "checks.json", JSON.stringify({ checks })));
}

/** Every ID applied with a reason, but for the changes given. */
function everyId(changes: Record<string, Entry | null> = {}): Record<string, Entry> {
  const checks: Record<string, Entry> = {};
  for (const [id] of Object.entries(allApplied())) checks[id] = { status: "applied", reason: "enforced here" };
  for (const [id, entry] of Object.entries(changes)) {
    if (entry === null) delete checks[id];
    else checks[id] = entry;
  }
  return checks;
}

function surroundings(roles: RoleMap, overrides: Partial<Surroundings> = {}): Surroundings {
  return { roles, reviewers: null, rules: null, lint: null, unavailable: new Map(), stack: allTypeScript(roles), ...overrides };
}

/** pigen as zita sees it: its role map, rules, lint and stack, every tool present, every project TypeScript. */
async function pigen(): Promise<Surroundings> {
  const roles = await readRoleMap(PIGEN_ZITA);
  return surroundings(roles, { rules: await loadRules(PIGEN_ZITA), lint: await loadLint(PIGEN_ZITA), stack: await readStack(PIGEN_ZITA, roles) });
}

const evidenceOf = (where: Surroundings, id: string) => gatherEvidence(where).find((entry) => entry.check.id === id)!;

describe("the evidence for each check ID", () => {
  test("names zita's own check and the repo's enforcers, and why each is off", async () => {
    const root = makeDir();
    const roles = await readRoleMapFile(
      write(root, "roles.json", JSON.stringify({ projects: [{ name: "app", root: ".", roles: { feature: { include: ["src/<feature>/**"] } } }] })),
      join(root, ".zita"),
    );
    const where = surroundings(roles, {
      unavailable: new Map([["PRD-13", { tag: "tool missing", reason: "gitleaks is not installed" }]]),
      reviewers: [{ name: "layers", checks: ["ARC-1"], model: "current", prompt: "?", roles: ["domain"] }],
      rules: await loadRules(PIGEN_ZITA),
      lint: await loadLint(PIGEN_ZITA),
      // No stack.json: nothing says the project is TypeScript.
      stack: emptyStack(join(root, ".zita")),
    });

    expect(describeEvidence(evidenceOf(where, "FEA-2"))).toBe("turn-end check (can run)");
    expect(describeEvidence(evidenceOf(where, "TST-9"))).toBe("turn-end check (off: role not mapped (needs domain, test))");
    expect(describeEvidence(evidenceOf(where, "PRD-13"))).toBe(
      "turn-end check (off: cannot run here: gitleaks is not installed), rule prd-13-no-secrets-in-logs [TypeScript] (can run)",
    );
    expect(describeEvidence(evidenceOf(where, "ARC-16"))).toContain("rule arc-16-pure-domain-imports [TypeScript] (off: role not mapped (needs one of domain))");
    expect(describeEvidence(evidenceOf(where, "ARC-16"))).toMatch(/; zita has no check of its own for it$/);
    expect(describeEvidence(evidenceOf(where, "DES-6"))).toBe("code scan (off: not set in .zita/stack.json: projects.app.language)");
    expect(describeEvidence(evidenceOf(where, "BLD-1"))).toBe("type check (off: not set in .zita/stack.json: projects.app.language)");
    expect(describeEvidence(evidenceOf(where, "ARC-1"))).toMatch(/^push check|^turn-end check/);
    expect(describeEvidence(evidenceOf(where, "ARC-1"))).toContain("reviewer layers (off: role not mapped (needs one of domain))");
    expect(describeEvidence(evidenceOf(where, "PRD-14"))).toContain("lint noConsole (off: not set in .zita/stack.json: projects.app.language)");
    expect(describeEvidence(evidenceOf(where, "DAT-8"))).toBe(
      "nothing enforces it here yet: zita has no check of its own for it, and the repo has no reviewer, rule or lint rule for it",
    );
  });

  test("a code scan says which projects it skips, and the stack setting that is missing for each", async () => {
    const roles = roleMap("/repo", [
      { name: "web", root: "web", roles: { domain: { include: ["**"], exclude: [] } } },
      { name: "api", root: "api", roles: { domain: { include: ["**"], exclude: [] } } },
    ]);
    // web is TypeScript with a config; api is TypeScript too, but names no config.
    const stack = parseStack(JSON.stringify({ version: 1, projects: { web: { language: "typescript", typeConfig: "tsconfig.json" }, api: { language: "typescript" } } }), roles);
    const entry = evidenceOf(surroundings(roles, { stack }), "DES-6");
    expect(describeEvidence(entry)).toBe("code scan (can run); the code scan skips api: not set in .zita/stack.json: projects.api.typeConfig");
    expect(describeEvidence(evidenceOf(surroundings(roles, { stack }), "BLD-1"))).toBe("type check (can run)");
  });
});

describe("the check-status preview", () => {
  test("shows every check ID once, grouped by skill in the order zita serves them", async () => {
    const { lines } = previewManifest(await manifestOf({}), gatherEvidence(await pigen()));
    const ids = lines.flatMap((line) => line.match(/^ {2}([A-Z]{3}-\d+) /)?.[1] ?? []);
    expect(ids.sort()).toEqual(CHECKS.map((check) => check.id).sort());

    const groups = lines.flatMap((line) => line.match(/^([a-z-]+): \d+ check IDs? \(/)?.[1] ?? []);
    expect(groups).toEqual(SKILLS.map((skill) => skill.name).filter((name) => CHECKS.some((check) => check.skill === name)));
    let skill = "";
    for (const line of lines) {
      skill = line.match(/^([a-z-]+): \d+ check ID/)?.[1] ?? skill;
      const id = line.match(/^ {2}([A-Z]{3}-\d+) /)?.[1];
      if (id !== undefined) expect(CHECKS.find((check) => check.id === id)!.skill).toBe(skill);
    }
  });

  test("a proposal shows each ID's status, reason, what it protects and the evidence", async () => {
    const manifest = await manifestOf(everyId({ "PRD-17": { status: "not-applicable", reason: "nothing listens on a port" } }));
    const { lines, flagged } = previewManifest(manifest, gatherEvidence(await pigen()));
    const at = lines.indexOf("  PRD-17 Security findings: not-applicable");
    expect(lines.slice(at, at + 4)).toEqual([
      "  PRD-17 Security findings: not-applicable",
      "    protects: The code has no known security weakness, and a server listens only where it should.",
      "    reason: nothing listens on a port",
      expect.stringMatching(/^ {4}evidence: turn-end check \(can run\), rule prd-17-listen-on-loopback-only/),
    ]);
    expect(flagged).toBe(false);
  });

  test("an applied status that nothing can enforce is set against the evidence", async () => {
    const where = surroundings(roleMap("/repo", [{ name: "app", root: ".", roles: { feature: { include: ["<feature>/**"], exclude: [] } } }]));
    const { lines, flagged } = previewManifest(await manifestOf(everyId({ "CTX-1": { status: "applied" } })), gatherEvidence(where));
    const against = lines.slice(lines.findIndex((line) => line.startsWith("Status against evidence")));
    expect(against).toContain(
      "- DAT-8: applied, but nothing enforces it here: applied runs nothing. Make it pending until a reviewer, rule or lint rule enforces it.",
    );
    expect(against).toContain(
      "- TST-9: applied, but everything that would enforce it is off here: make it pending, or remove the cause (map the role, install the tool).",
    );
    expect(against).toContain("- CTX-1: applied with no reason: say what enforces it here.");
    expect(lines[lines.indexOf("  DAT-8 The server owns the rules: applied") + 4]).toMatch(/^ {4}! applied, but nothing enforces it here/);
    // The disagreements are the alignment's to settle; /zita status does not flag them.
    expect(flagged).toBe(false);
  });

  test("on pigen, the manifest written by hand from pigen's harness agrees with the evidence and /zita status flags nothing", async () => {
    const manifest = await readManifestFile(fixture("pigen-checks.json"));
    const where = await pigen();
    const { lines, flagged } = previewManifest(manifest, gatherEvidence(where));
    expect(manifest.problem).toBeNull();
    expect(flagged).toBe(false);
    expect(lines.filter((line) => line.startsWith("    ! "))).toEqual([]);
    expect(lines.at(-1)).toBe(`${String(CHECKS.length)} check IDs: 98 applied, 13 pending, 0 not-applicable, 0 not decided yet, 0 undecided.`);
    // pigen ran these through reviewers and LLM judges, which zita does not carry yet: they wait.
    expect(manifest.rows.filter((row) => row.status === "pending").map((row) => row.check.id)).toEqual([
      "ARC-17",
      "DAT-8",
      "DAT-14",
      "DES-8",
      "DES-9",
      "DES-13",
      "DES-21",
      "SIM-6",
      "SIM-11",
      "SIM-13",
      "TST-18",
      "PRD-2",
      "PRD-15",
    ]);
    const status = describeChecks(manifest, [], where.roles, [], where.rules!, where.lint!, where.stack);
    expect(status.flagged).toBe(false);
    expect(status.text).not.toContain("Flagged");
  });

  test("stopping after one skill: the rest pending and not decided yet, each with a reason; nothing flagged", async () => {
    const checks: Record<string, Entry> = {};
    for (const check of CHECKS)
      checks[check.id] =
        check.skill === "feature-slices" ? { status: "applied", reason: "enforced here" } : { status: "pending", reason: `${NOT_DECIDED}: proposed applied, enforced here` };
    const manifest = await manifestOf(checks);
    const { lines, flagged } = previewManifest(manifest, gatherEvidence(await pigen()));
    const rest = CHECKS.filter((check) => check.skill !== "feature-slices").map((check) => check.id);

    expect(flagged).toBe(false);
    expect(lines).toContain("feature-slices: 10 check IDs (10 applied, 0 pending, 0 not-applicable)");
    expect(lines).toContain("  DAT-1 Count the possible states: pending, not decided yet");
    expect(lines).toContain(`Not decided yet (${String(rest.length)}): ${rest.join(", ")}`);
    expect(lines).toContain("/zita status would flag nothing in it.");
    expect(manifest.rows.every((row) => row.reason !== null)).toBe(true);

    const roles = await readRoleMap(PIGEN_ZITA);
    const stack = await readStack(PIGEN_ZITA, roles);
    expect(describeChecks(manifest, [], roles, [], NO_RULES, NO_LINT, stack).flagged).toBe(false);
    expect(generatedPart({ roles, manifest, skills: [], thresholds: defaultThresholds(PIGEN_ZITA), stack })).toContain(
      `- Check statuses: in progress: nothing flagged, ${String(rest.length)} IDs are pending and not decided yet`,
    );
  });

  test("an ID the manifest does not know yet, as after a zita update, shows as undecided", async () => {
    const newest = CHECKS.at(-1)!;
    const manifest = await manifestOf(everyId({ [newest.id]: null }));
    const { lines, flagged } = previewManifest(manifest, gatherEvidence(await pigen()));
    expect(flagged).toBe(true);
    expect(lines).toContain(`  ${newest.id} ${newest.name}: UNDECIDED (no status: new in this zita, or not proposed yet)`);
    expect(lines).toContain(`Undecided (1): ${newest.id}`);
    expect(lines).toContain("/zita status would flag (1):");
    expect(lines).toContain(`- ${newest.id} has no status.`);
  });

  test("a missing file shows every ID undecided, with its evidence", async () => {
    const manifest = await readManifestFile(join(makeDir(), "checks.json"));
    const { lines, flagged } = previewManifest(manifest, gatherEvidence(await pigen()));
    expect(flagged).toBe(true);
    expect(lines[0]).toBe(`${manifest.file} does not exist: every check ID is undecided. The evidence for each follows.`);
    expect(lines.filter((line) => line.startsWith("    evidence: "))).toHaveLength(CHECKS.length);
    expect(lines.at(-1)).toBe(`${String(CHECKS.length)} check IDs: 0 applied, 0 pending, 0 not-applicable, 0 not decided yet, ${String(CHECKS.length)} undecided.`);
  });
});

/** Command seam: zita's built command run in `cwd`. */
function run(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("zita statuses", () => {
  function repo(): string {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}\n');
    write(root, ".zita/roles.json", JSON.stringify({ projects: [{ name: "app", root: "src", roles: { feature: { include: ["features/<feature>/**"] } } }] }));
    write(root, "src/features/billing/pay.ts", "export {};\n");
    return root;
  }

  test("shows a proposed manifest from outside the repo beside the evidence, exits 0 when nothing is flagged, and writes nothing", () => {
    const root = repo();
    const file = write(makeDir(), "checks.json", JSON.stringify({ checks: everyId() }));
    const before = listFiles(root);
    const { code, stdout } = run(join(root, "src"), "statuses", file);
    expect(code).toBe(0);
    expect(stdout).toContain(`Check statuses from ${file}, beside the evidence in this repo.`);
    expect(stdout).toContain("  TST-9 Core rules have unit tests: applied\n");
    expect(stdout).toContain("    evidence: turn-end check (off: role not mapped (needs domain, test))\n");
    // No stack.json in this repo: nothing says the project is TypeScript, and the evidence names the setting.
    expect(stdout).toContain("    evidence: code scan (off: not set in .zita/stack.json: projects.app.language)\n");
    expect(stdout).toContain("/zita status would flag nothing in it.");
    expect(listFiles(root)).toEqual(before);
  });

  test("on .zita/checks.json missing an ID, as after a zita update: the ID is undecided and the exit code 1", () => {
    const root = repo();
    write(root, ".zita/zita.json", '{"version":2}\n');
    write(root, ".zita/checks.json", JSON.stringify({ checks: everyId({ "BLD-2": null }) }));
    const { code, stdout } = run(root, "statuses", ".zita/checks.json");
    expect(code).toBe(1);
    expect(stdout).toContain("  BLD-2 Tests pass: UNDECIDED (no status: new in this zita, or not proposed yet)\n");
    expect(stdout).toContain("Undecided (1): BLD-2\n");
  });

  test("exits 1 on a missing file, an invalid one, or no .zita/", () => {
    const root = repo();
    const missing = run(root, "statuses", ".zita/checks.json");
    expect(missing.code).toBe(1);
    expect(missing.stdout).toContain(`${join(root, ".zita/checks.json")} does not exist: every check ID is undecided.`);

    const bad = write(makeDir(), "checks.json", JSON.stringify({ checks: { "FEA-1": { status: "on" } } }));
    const invalid = run(root, "statuses", bad);
    expect(invalid.code).toBe(1);
    expect(invalid.stdout.split("\n")[0]).toMatch(new RegExp(`^${bad.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is invalid: checks\\.FEA-1\\.status: `));

    const none = run(makeRepo(), "statuses", bad);
    expect(none.code).toBe(1);
    expect(none.stderr).toMatch(/^No \.zita\/ between .*: the manifest has nothing to be read against\./);
  });

  test("with no file, prints the usage", () => {
    const { code, stderr } = run(repo(), "statuses");
    expect(code).toBe(2);
    expect(stderr).toContain("zita statuses <file>");
  });
});

test("the pigen manifest fixture names every check ID zita defines", () => {
  const { checks } = JSON.parse(readFileSync(fixture("pigen-checks.json"), "utf8")) as { checks: Record<string, Entry> };
  expect(Object.keys(checks).sort()).toEqual(CHECKS.map((check) => check.id).sort());
});
