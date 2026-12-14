import { chmodSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { describeEvidence, gatherEvidence } from "../src/check-evidence.ts";
import { CHECKS } from "../src/checks.ts";
import { zitaWith } from "../src/index.ts";
import type { ReviewerCore } from "../src/reviewer-cores.ts";
import { readRoleMap, type Role } from "../src/roles.ts";
import { readStack } from "../src/stack.ts";
import { partlyChecks, unavailableChecks } from "../src/turn-end/run.ts";
import { loadExtension, makeContext, makeDir, makeRepo, write, writeAllApplied, writeRoles } from "./helpers.ts";

beforeEach(() => {
  vi.stubEnv("ZITA_HOME", makeDir("zita-home-"));
  return () => vi.unstubAllEnvs();
});

/** A repo whose `.zita/` holds `checks` as its manifest. */
function repoWith(checks: string | null): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}');
  if (checks !== null) write(root, ".zita/checks.json", checks);
  return root;
}

/** A reviewer core standing in for the ones zita ships. */
const core = (name: string, checks: string[], roles: Role[]): ReviewerCore => ({
  name,
  title: name,
  checks: checks.map((id) => ({ id, section: "Only legal states" })),
  judges: "judges",
  model: "current",
  roles,
  exceptRoles: [],
});

/**
 * `/zita status` in `root`, with `reviewers` standing for the ones zita ships.
 * The blocks that follow the table, from the baseline on, are left out.
 */
async function status(root: string, reviewers: readonly ReviewerCore[] = []) {
  const { commands } = loadExtension(zitaWith({ reviewers }));
  const ctx = makeContext(root);
  await commands.get("zita")!("status", ctx);
  expect(ctx.notifications).toHaveLength(1);
  const { message, level } = ctx.notifications[0]!;
  // The baseline and the closed paths come last, each in its own block.
  const end = message.search(/\n\nBaseline/);
  return { message: end < 0 ? message : message.slice(0, end), level };
}

/** The table line for one ID, split on runs of two or more spaces. */
function row(text: string, id: string): string[] {
  const line = text.split("\n").find((candidate) => candidate.startsWith(`${id} `));
  expect(line, id).toBeDefined();
  return line!.split(/ {2,}/);
}

describe("check definitions", () => {
  test("zita defines every check ID once, each with a name, what it protects and a skill", () => {
    const ids = CHECKS.map((check) => check.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(106);
    for (const prefix of ["FEA", "ARC", "DAT", "DES", "SIM", "TST", "PRD", "CTX", "BLD"]) {
      expect(ids.some((id) => id.startsWith(`${prefix}-`)), prefix).toBe(true);
    }
    for (const check of CHECKS) {
      expect(check.id).toMatch(/^[A-Z]{3}-\d+$/);
      expect(check.name.trim(), check.id).not.toBe("");
      expect(check.protects, check.id).toMatch(/^[A-Z].*\.$/);
      expect(check.skill, check.id).toMatch(/^[a-z]+(-[a-z]+)*$/);
    }
  });

  test("no definition names a repo, a language or a library", () => {
    const banned =
      /\b(pigen|belidor|typescript|javascript|python|django|react|jsx|tsx|jotai|zod|ts-pattern|tanstack|biome|eslint|tsc|ast-grep|vitest|jest|stryker|knip|jscpd|gitleaks|opengrep|ts-morph|bun|node|npm|css|hono|a2ui|useState|useEffect|useMemo)\b/i;
    for (const check of CHECKS) {
      expect(`${check.name} ${check.protects}`, check.id).not.toMatch(banned);
    }
  });
});

describe("/zita status", () => {
  test("lists every ID with its name, status, reason and what enforces it, then the flags and the counts", async () => {
    const root = repoWith(
      JSON.stringify({
        checks: {
          "DAT-2": { status: "applied" },
          "DAT-5": { status: "applied" },
          "TST-9": { status: "applied" },
          "FEA-10": { status: "applied" },
          "FEA-5": { status: "pending", reason: "  history too short to read  " },
          "PRD-17": { status: "not-applicable", reason: "nothing listens on a port" },
          "TST-20": { status: "pending" },
          "ARC-10": { status: "not-applicable", reason: "   " },
          "XYZ-1": { status: "applied" },
          // A check zita removed (TECH-627) reads as any unknown ID.
          "TST-21": { status: "applied" },
        },
      }),
    );
    writeRoles(root);
    const { message, level } = await status(root, [core("states", ["DAT-2", "FEA-5"], ["domain"]), core("second", ["DAT-2"], ["domain"])]);
    expect(level).toBe("warning");
    expect(message.split("\n")[0]).toBe(`Check statuses from ${join(root, ".zita/checks.json")}`);

    expect(row(message, "ID")).toEqual(["ID", "Check", "Status", "Blocks", "Reason", "Enforced by"]);
    expect(row(message, "DAT-2")).toEqual([
      "DAT-2",
      "Flags that pile up",
      "applied",
      "no (default)",
      "-",
      "reviewer states (does not block), reviewer second (does not block)",
    ]);
    expect(row(message, "DAT-5")).toEqual(["DAT-5", 'No fake "nothing"', "applied", "no (default)", "-", "nothing yet"]);
    // The turn-end checks enforce their IDs; one that needs a role no project maps is off.
    expect(row(message, "TST-9")).toEqual(["TST-9", "Core rules have unit tests", "applied", "no (default)", "-", "turn-end check (does not block)"]);
    expect(row(message, "FEA-10")).toEqual([
      "FEA-10",
      "Features that keep growing",
      "applied",
      "no (default)",
      "-",
      "turn-end check (off: role not mapped)",
    ]);
    expect(row(message, "FEA-5")).toEqual(["FEA-5", "Hidden coupling", "pending", "no (default)", "history too short to read", "off"]);
    expect(row(message, "PRD-17")).toEqual(["PRD-17", "Security findings", "not-applicable", "no (default)", "nothing listens on a port", "off"]);
    expect(row(message, "TST-20")).toEqual(["TST-20", "Tests don't share state", "pending", "no (default)", "-", "off"]);
    expect(row(message, "SIM-1")).toEqual(["SIM-1", "No dead code", "NO STATUS", "no (default)", "-", "off"]);
    // Every ID zita defines has a row, in zita's order.
    const listed = message.split("\n").flatMap((line) => /^([A-Z]{3}-\d+) /.exec(line)?.[1] ?? []);
    expect(listed).toEqual(CHECKS.map((check) => check.id));

    const flags = message.slice(message.indexOf("Flagged ("));
    expect(flags).toContain("Flagged (102):");
    expect(flags).toContain("- SIM-1 has no status.");
    expect(flags).toContain("- XYZ-1 is not a zita check ID; its status is ignored.");
    expect(flags).toContain("- TST-21 is not a zita check ID; its status is ignored.");
    expect(flags).toContain("- TST-20 is pending with no reason.");
    expect(flags).toContain("- ARC-10 is not-applicable with no reason.");
    expect(flags).not.toContain("FEA-5");
    expect(flags).not.toContain("DAT-2");

    expect(message.split("\n").at(-1)).toBe("106 check IDs: 4 applied, 2 not-applicable, 2 pending, 98 with no status.");
  });

  test("shows the role map of each project and how many files play no role", async () => {
    const root = repoWith(null);
    const reviewers = [core("actions", ["ARC-3"], ["action"]), core("edges", ["ARC-3"], ["edge"])];
    writeAllApplied(root);
    writeRoles(root, [
      {
        name: "backend",
        root: "backend",
        roles: {
          feature: { include: ["<feature>/**"], exclude: ["config/**"] },
          action: { include: ["*/services/**"] },
        },
      },
      { name: "frontend", root: "frontend", roles: { feature: { include: ["src/features/<feature>/**"] } } },
    ]);
    for (const file of [
      "backend/billing/models.py",
      "backend/billing/services/pay.py",
      "backend/config/settings.py",
      "frontend/src/features/cart/cart.tsx",
      "frontend/src/main.tsx",
      "README.md",
    ])
      write(root, file, "");
    const { message, level } = await status(root, reviewers);
    expect(level).toBe("info");
    const lines = message.split("\n");
    const map = lines.slice(lines.indexOf(`Roles from ${join(root, ".zita/roles.json")}`));
    expect(map.slice(0, 8)).toEqual([
      `Roles from ${join(root, ".zita/roles.json")}`,
      "project backend (backend): 3 files, 1 play no role",
      "  feature     <feature>/**  except config/**",
      "  action      */services/**",
      "project frontend (frontend): 2 files, 1 play no role",
      "  feature     src/features/<feature>/**",
      "Not mapped: registry, core, platform, adapter, domain, edge, wire-types, ui-kit, test. A check that needs only these is off: role not mapped.",
      "6 files: 3 play no role (1 in no project).",
    ]);
    expect(row(message, "ARC-3")).toEqual([
      "ARC-3",
      "One use case per action",
      "applied",
      "no (default)",
      "-",
      "reviewer actions (does not block), reviewer edges (off: role not mapped)",
    ]);
  });

  test("lists the paths no check reads and how many files they match", async () => {
    const root = repoWith(null);
    writeAllApplied(root);
    write(
      root,
      ".zita/roles.json",
      JSON.stringify({ unread: ["**/*.gen.ts", "src/vendor/**"], projects: [{ name: "app", root: "src", roles: { core: { include: ["**"] } } }] }),
    );
    for (const file of ["src/a.ts", "src/routes.gen.ts", "src/vendor/button.tsx", "README.md"]) write(root, file, "");
    const lines = (await status(root)).message.split("\n");
    expect(lines).toContain("project app (src): 1 file, 0 play no role");
    expect(lines).toContain("Read by no check: **/*.gen.ts, src/vendor/** (2 files). These play no role and no check reports on them.");
    expect(lines).toContain("4 files: 3 play no role (1 in no project, 2 read by no check).");
  });

  test("says when roles.json is missing or invalid", async () => {
    const root = repoWith(null);
    writeAllApplied(root);
    write(root, "src/a.ts", "");
    expect((await status(root)).message).toContain(`No ${join(root, ".zita/roles.json")}: no role is mapped.\n`);
    expect((await status(root)).message).toContain("1 file: 1 play no role (1 in no project).");
    write(root, ".zita/roles.json", JSON.stringify({ projects: [{ name: "a", root: "../x", roles: {} }] }));
    const { message, level } = await status(root);
    expect(level).toBe("warning");
    expect(message).toContain(`${join(root, ".zita/roles.json")} is invalid: projects.0.root: `);
  });

  test("a manifest that gives every ID a status raises no flag", async () => {
    const root = repoWith(null);
    writeAllApplied(root);
    const { message, level } = await status(root);
    expect(level).toBe("info");
    expect(message).not.toContain("Flagged");
    expect(message.split("\n").at(-1)).toBe("106 check IDs: 106 applied, 0 not-applicable, 0 pending, 0 with no status.");
  });

  test("lists each applied check whose tool is missing, and why it is off", async () => {
    const root = repoWith(JSON.stringify({ checks: { "PRD-17": { status: "applied" }, "PRD-13": { status: "applied" }, "BLD-2": { status: "applied" } } }));
    // A machine with no gitleaks, no opengrep and no rule pack; the repo installs no vitest.
    vi.stubEnv("PATH", makeDir("zita-empty-path-"));
    const { message } = await status(root);
    expect(row(message, "PRD-13").at(-1)).toBe("turn-end check (off: tool missing)");
    expect(row(message, "PRD-17").at(-1)).toBe("turn-end check (off: tool missing)");
    // No test command: there is nothing to install, the repo has to list its command.
    expect(row(message, "BLD-2").at(-1)).toBe("turn-end check (off: not set in .zita/stack.json: projects.<project>.tests)");
    const lines = message.split("\n");
    const off = lines.slice(lines.indexOf("Off here, though applied (3):"));
    expect(off.slice(1, 4)).toEqual([
      expect.stringMatching(/^- BLD-2: not set in \.zita\/stack\.json: projects\.<project>\.tests \(run the stack stage/),
      expect.stringMatching(/^- PRD-13: gitleaks is not on this machine\. Install: brew install gitleaks/),
      expect.stringMatching(/^- PRD-17: opengrep is not on this machine\. Install: put opengrep on PATH/),
    ]);
  });

  test("says the tests are off when no project names its related tests, since zita runs no full suite, and lists the commands with the ones refused", async () => {
    const root = repoWith(JSON.stringify({ checks: { "BLD-2": { status: "applied" }, "TST-8": { status: "applied" } } }));
    chmodSync(write(root, "bin/pytest", "#!/bin/sh\n"), 0o755);
    writeRoles(root);
    write(
      root,
      ".zita/stack.json",
      JSON.stringify({ version: 1, projects: { app: { tests: { command: ["bin/pytest", "--junitxml={junit}"] } }, gone: { tests: { command: ["x", "{junit}"] } } } }),
    );
    const { message, level } = await status(root);
    expect(row(message, "BLD-2").at(-1)).toBe("turn-end check (off: not set in .zita/stack.json: projects.app.tests.related)");
    expect(row(message, "TST-8").at(-1)).toBe("turn-end check (off: not set in .zita/stack.json: projects.app.tests.related)");
    expect(message).toContain("- app: language not set; tests bin/pytest --junitxml={junit} (the full suite, which zita does not run: no related tests)");
    expect(message).toContain("- projects.gone: no project of that name in roles.json: ignored");
    expect(level).toBe("warning");
  });

  test("names the setting to write on each check a missing list turns off, and lists each project's manifests and installed folders and the lockfiles", async () => {
    const applied = Object.fromEntries(["CTX-1", "PRD-18", "SIM-1", "BLD-2"].map((id) => [id, { status: "applied" }]));
    const root = repoWith(JSON.stringify({ checks: applied }));
    chmodSync(write(root, "bin/pytest", "#!/bin/sh\n"), 0o755);
    writeRoles(root);
    const tests = { command: ["bin/pytest", "--junitxml={junit}"] };
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { app: { language: "python", tests } } }));

    const unset = (await status(root)).message;

    expect(row(unset, "CTX-1").at(-1)).toBe("turn-end check (off: not set in .zita/stack.json: files.lockfiles)");
    expect(row(unset, "PRD-18").at(-1)).toBe("turn-end check (off: not set in .zita/stack.json: projects.app.manifests)");
    expect(row(unset, "SIM-1").at(-1)).toBe("turn-end check (off: not set in .zita/stack.json: projects.app.manifests)");
    // zita never runs a full suite: with no related tests, the tests are off.
    expect(row(unset, "BLD-2").at(-1)).toBe("turn-end check (off: not set in .zita/stack.json: projects.app.tests.related)");
    expect(unset).toContain("- CTX-1: not set in .zita/stack.json: files.lockfiles (run the stack stage of /zita align-harness)");
    expect(unset).toContain("- BLD-2: not set in .zita/stack.json: projects.app.tests.related (run the stack stage of /zita align-harness)");
    expect(unset).toContain("- app: language python; types not set; tests bin/pytest --junitxml={junit} (the full suite, which zita does not run: no related tests); manifests not set; installed not set");
    expect(unset).toContain("- files.lockfiles: not set");

    const app = { language: "python", tests, manifests: [{ path: "pyproject.toml", format: "pep621" }], installed: [".venv"] };
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { app }, files: { lockfiles: ["uv.lock"] } }));

    const set = (await status(root)).message;

    for (const id of ["CTX-1", "PRD-18"]) expect(row(set, id).at(-1), id).not.toContain("off");
    expect(row(set, "BLD-2").at(-1)).toBe("turn-end check (off: not set in .zita/stack.json: projects.app.tests.related)");
    expect(set).toContain("; manifests pyproject.toml (pep621); installed .venv");
    expect(set).toContain("- files.lockfiles: uv.lock");
  });

  test("says the tests are off in a project that does not name its related tests, with the setting to write", async () => {
    const root = repoWith(JSON.stringify({ checks: { "BLD-2": { status: "applied" } } }));
    for (const project of ["web", "api"]) chmodSync(write(root, `${project}/bin/pytest`, "#!/bin/sh\n"), 0o755);
    const roles = { core: { include: ["src/**"] } };
    writeRoles(root, [
      { name: "web", root: "web", roles },
      { name: "api", root: "api", roles },
    ]);
    const command = ["bin/pytest", "--junitxml={junit}"];
    const projects = { web: { tests: { command, related: [...command, "{changed}"] }, installed: [] }, api: { tests: { command }, installed: [] } };
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects }));

    const { message } = await status(root);

    expect(row(message, "BLD-2").at(-1)).toBe("turn-end check (does not block; off in api: not set in .zita/stack.json: projects.api.tests.related)");

    // The evidence says it runs, in part.
    const roleMap = await readRoleMap(join(root, ".zita"));
    const stack = await readStack(join(root, ".zita"), roleMap);
    const where = { base: roleMap.base, gitRoot: root, roles: roleMap, stack, applied: new Set(["BLD-2"]), env: process.env, packageRoot: root };
    const evidence = gatherEvidence({ roles: roleMap, reviewers: null, rules: null, lint: null, stack, unavailable: await unavailableChecks(where), offIn: await partlyChecks(where) });
    expect(describeEvidence(evidence.find((entry) => entry.check.id === "BLD-2")!)).toBe(
      "turn-end check (can run); the turn-end check is off in api: not set in .zita/stack.json: projects.api.tests.related",
    );
  });

  test("without checks.json every ID has no status and is flagged", async () => {
    const root = repoWith(null);
    const { message, level } = await status(root);
    expect(level).toBe("warning");
    expect(message.split("\n")[0]).toBe(`No ${join(root, ".zita/checks.json")}: no check ID has a status.`);
    expect(message).toContain("Flagged (106):");
    expect(message.split("\n").at(-1)).toBe("106 check IDs: 0 applied, 0 not-applicable, 0 pending, 106 with no status.");
  });

  test("an invalid checks.json is named, and every ID counts as having no status", async () => {
    const root = repoWith(JSON.stringify({ checks: { "DAT-2": { status: "done" } } }));
    const { message } = await status(root);
    expect(message.split("\n")[0]).toMatch(
      new RegExp(`^${join(root, ".zita/checks.json").replaceAll(".", "\\.")} is invalid: checks\\.DAT-2\\.status: `),
    );
    expect(message.split("\n").at(-1)).toBe("106 check IDs: 0 applied, 0 not-applicable, 0 pending, 106 with no status.");
  });

  test("shows per ID whether it blocks, tags each enforcer, and marks every override", async () => {
    const checks: Record<string, unknown> = {};
    for (const check of CHECKS) checks[check.id] = { status: "applied" };
    checks["DAT-6"] = { status: "applied", blocking: false };
    checks["DAT-2"] = { status: "applied", blocking: true };
    checks["FEA-5"] = { status: "pending", reason: "later", blocking: false };
    checks["TST-6"] = { status: "applied", blocking: true };
    const root = repoWith(JSON.stringify({ checks }));
    const reviewers = [core("states", ["DAT-2"], ["domain"]), core("nulls", ["DAT-5"], ["domain"])];
    writeRoles(root);
    const rule = (id: string, check: string) =>
      [
        `id: ${id}`,
        `check: ${check}`,
        "roles: [domain]",
        "language: TypeScript",
        "message: m",
        "rule:",
        "  kind: as_expression",
        "fixtures:",
        "  invalid:",
        "    - const a = b as C;",
        "  valid:",
        "    - const a = b;",
        "",
      ].join("\n");
    write(root, ".zita/rules/r.yml", [rule("casts", "DAT-6"), rule("absence", "DAT-5")].join("---\n"));

    const { message, level } = await status(root, reviewers);
    expect(level).toBe("info");
    // Defaults: nothing blocks.
    expect(row(message, "DAT-5")).toEqual([
      "DAT-5",
      'No fake "nothing"',
      "applied",
      "no (default)",
      "-",
      "reviewer nulls (does not block), rule absence (does not block)",
    ]);
    expect(row(message, "TST-9").slice(3)).toEqual(["no (default)", "-", "turn-end check (does not block)"]);
    // A check whose minor findings never block says so once the repo makes it blocking.
    expect(row(message, "TST-6").slice(3)).toEqual(["yes (override)", "-", "turn-end check (blocks; never for an edit to the test configuration)"]);
    // Overrides apply to every finding of the ID, whatever its source, and are marked.
    expect(row(message, "DAT-6")).toEqual(["DAT-6", "No blind casts", "applied", "no (override)", "-", "rule casts (does not block)"]);
    expect(row(message, "DAT-2")).toEqual(["DAT-2", "Flags that pile up", "applied", "yes (override)", "-", "reviewer states (blocks)"]);
    expect(row(message, "FEA-5")).toEqual(["FEA-5", "Hidden coupling", "pending", "no (override)", "later", "off"]);
    expect(message).toContain("4 check IDs override zita's blocking default.");
    expect(message).toContain("Blocks: By default no finding blocks: each is accepted or rejected. An ID blocks when");
    expect(message).toContain("Open disputes in this session: 0");
  });

  test("a blocking key that is not true or false makes checks.json invalid", async () => {
    const root = repoWith(JSON.stringify({ checks: { "DAT-2": { status: "applied", blocking: "no" } } }));
    const { message } = await status(root);
    expect(message.split("\n")[0]).toContain("is invalid: checks.DAT-2.blocking: ");
  });

  test("says why when zita is off", async () => {
    const root = makeRepo();
    expect(await status(root)).toEqual({
      message: `zita is off: no .zita/ directory between ${root} and the git root ${root}.`,
      level: "info",
    });
  });
});
