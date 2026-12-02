import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { loadLint } from "../src/lint.ts";
import { previewRoleMap, spread, switchedOff, type RepoEnforcers } from "../src/role-preview.ts";
import { readRoleMap, readRoleMapFile, roleMap, type RoleMap } from "../src/roles.ts";
import { loadRules } from "../src/rules.ts";
import { listFiles, makeDir, makeRepo, write } from "./helpers.ts";

const CLI = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "dist/cli.js");
const fixture = (name: string) => join(import.meta.dirname, "fixtures", name);
const pigenFiles = readFileSync(fixture("pigen-files.txt"), "utf8").trim().split("\n");
const NO_ENFORCERS: RepoEnforcers = { reviewers: null, rules: null, lint: null };

/** Reads `projects` as a role map through the same schema as `.zita/roles.json`, which must be valid. */
async function mapOf(projects: unknown[]): Promise<RoleMap> {
  const root = makeDir();
  const file = write(root, "proposal.json", JSON.stringify({ projects }));
  const map = await readRoleMapFile(file, join(root, ".zita"));
  expect(map.problem).toBeNull();
  return map;
}

/** The lines of a preview from the one starting with `start` up to the next blank line. */
function section(lines: readonly string[], start: string): string[] {
  const from = lines.findIndex((line) => line.startsWith(start));
  expect(from, start).toBeGreaterThanOrEqual(0);
  const to = lines.indexOf("", from);
  return lines.slice(from, to === -1 ? undefined : to);
}

describe("the role-map preview", () => {
  test("on pigen's map: each role with its count, features and examples; no project file left without a role", async () => {
    const map = await readRoleMap(fixture("pigen/.zita"));
    const lines = previewRoleMap(map, pigenFiles, NO_ENFORCERS);

    expect(lines[0]).toBe(`Role map from ${map.file}, read over ${String(pigenFiles.length)} files under ${map.base} (git's files, .zita/ left out).`);
    const server = section(lines, "Project server");
    expect(server[0]).toBe("Project server (apps/server/src): 51 files, 0 play no role.");
    expect(server.slice(1, 6)).toEqual([
      "  feature: features/<feature>/**",
      "    35 files, 3 features: health, session, windows",
      // One example per feature, so they show the spread.
      "    e.g. apps/server/src/features/health/actions/check-health.ts",
      "    e.g. apps/server/src/features/session/actions/end-window-session.ts",
      "    e.g. apps/server/src/features/windows/actions/act-on-focused-window.ts",
    ]);
    // pigen keeps core mapped for code to come: the preview says it matches nothing yet.
    expect(server).toContain("  core: **  except features/**, app/**, common/**");
    expect(server[server.indexOf("  core: **  except features/**, app/**, common/**") + 1]).toBe("    matches no file");
    // Without route-tree.gen.ts, which no check reads.
    expect(section(lines, "Project web")[0]).toBe("Project web (apps/web/src): 37 files, 0 play no role.");
    expect(section(lines, "Read by no check")).toEqual([
      "Read by no check: **/*.gen.ts, packages/ui/src/components/ui/**, **/dist/** (9 files). They play no role, and no check reads or reports on them.",
      "  apps/web/src/app/route-tree.gen.ts",
      ...pigenFiles.filter((file) => file.startsWith("packages/ui/src/components/ui/")).map((file) => `  ${file}`),
    ]);
    expect(section(lines, "Project packages")).toContain("    5 files, 5 features: health, http, index, session, windows");
    expect(lines.some((line) => line.startsWith("  No role"))).toBe(false);
    expect(lines.at(-1)).toBe("Every role is mapped: no check is off for a missing role.");
  });

  test("lists the files in no project by folder, and files beside a project's root one by one", async () => {
    const map = await readRoleMap(fixture("pigen/.zita"));
    const outside = section(previewRoleMap(map, pigenFiles, NO_ENFORCERS), "In no project");
    expect(outside[0]).toMatch(/^In no project \(\d+\): no role-based check reads these\.$/);
    expect(outside).toContain("  .agents/ (13 files)");
    expect(outside).toContain("  apps/server/package.json");
    expect(outside).toContain("  apps/server/scripts/ (1 file)");
    expect(outside.at(-1)).toMatch(/^ {2}\.\.\. and \d+ more$/);
  });

  test("a repo with features at the top of a project: features found, the files the map leaves out listed", async () => {
    const map = await mapOf([
      {
        name: "backend",
        root: "backend",
        roles: {
          feature: { include: ["<feature>/**"], exclude: ["config/**", "manage.py"] },
          test: { include: ["**/test_*.py"] },
        },
      },
    ]);
    const files = [
      "backend/billing/models.py",
      "backend/billing/test_models.py",
      "backend/invoices/views.py",
      "backend/users/views.py",
      "backend/config/settings.py",
      "backend/manage.py",
      "README.md",
    ];
    const lines = previewRoleMap(map, files, NO_ENFORCERS);
    expect(section(lines, "Project backend")).toEqual([
      "Project backend (backend): 6 files, 2 play no role.",
      "  feature: <feature>/**  except config/**, manage.py",
      "    4 files, 3 features: billing, invoices, users",
      "    e.g. backend/billing/models.py",
      "    e.g. backend/invoices/views.py",
      "    e.g. backend/users/views.py",
      "  test: **/test_*.py",
      "    1 file",
      "    e.g. backend/billing/test_models.py",
      "  No role (2): every role-based check skips these, and FEA-8 flags each one a change touches.",
      "    backend/config/settings.py",
      "    backend/manage.py",
    ]);
    expect(section(lines, "In no project")).toEqual(["In no project (1): no role-based check reads these.", "  README.md"]);
  });

  test("names the roles not mapped and every check that turns off, zita's and the repo's", async () => {
    const map = await mapOf([{ name: "app", root: ".", roles: { feature: { include: ["src/features/<feature>/**"] } } }]);
    const rules = await loadRules(fixture("pigen/.zita"));
    const lint = await loadLint(fixture("pigen/.zita"));
    const reviewers = [{ name: "layers", checks: ["ARC-1"], model: "current", prompt: "?", roles: ["domain" as const, "adapter" as const] }];
    const lines = previewRoleMap(map, ["src/features/a/x.ts"], { reviewers, rules, lint });
    const tail = lines.slice(lines.findIndex((line) => line.startsWith("Not mapped:")));

    expect(tail[0]).toBe("Not mapped: registry, core, platform, action, adapter, domain, edge, wire-types, ui-kit, test.");
    expect(tail[1]).toBe("Off while they stay unmapped (role not mapped):");
    expect(tail).toContain("- TST-9 Core rules have unit tests (turn-end check): needs domain, test");
    expect(tail).toContain("- TST-10 Every feature has a front-door test (turn-end check): needs test");
    expect(tail).toContain("- TST-13 Small tests (code scan): needs test");
    expect(tail).toContain("- reviewer layers (ARC-1): needs one of domain, adapter");
    expect(tail).toContain("- rule arc-16-pure-domain-imports (ARC-16): needs one of domain");
    // A check that needs only mapped roles stays on.
    expect(tail.some((line) => line.startsWith("- FEA-2 "))).toBe(false);
    // A lint rule with no roles reads every file that plays one, so it stays on while any role is mapped.
    expect(tail.some((line) => line.startsWith("- lint noConsole "))).toBe(false);
    expect(switchedOff(map, NO_ENFORCERS).every((line) => /^[A-Z]{3}-\d+ /.test(line))).toBe(true);
  });

  test("a lint rule with no roles is off only when no role is mapped", async () => {
    const lint = await loadLint(fixture("pigen/.zita"));
    const off = switchedOff(roleMap("/repo", []), { reviewers: null, rules: null, lint });
    expect(off).toContain("lint noConsole (PRD-14): needs any role");
  });

  test("an invalid map says why and shows nothing else", async () => {
    const root = makeDir();
    const file = write(root, "proposal.json", JSON.stringify({ projects: [{ name: "x", root: "a", roles: { utils: { include: ["**"] } } }] }));
    const map = await readRoleMapFile(file, join(root, ".zita"));
    expect(previewRoleMap(map, ["a/b.ts"], NO_ENFORCERS)).toEqual([
      `${file} is invalid: projects.0.roles: Unrecognized key: "utils"`,
      "It maps no role. Fix it and run this again.",
    ]);
  });

  test("examples spread over the list: first, last and between", () => {
    expect(spread([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([1, 4, 7]);
    expect(spread([1, 2], 3)).toEqual([1, 2]);
  });
});

/** Command seam: zita's built command run in `cwd`. */
function run(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("zita roles", () => {
  function repo(): string {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}\n');
    write(root, "src/features/billing/pay.ts", "export {};\n");
    write(root, "src/features/billing/pay.test.ts", "export {};\n");
    write(root, "src/main.ts", "export {};\n");
    write(root, "package.json", "{}\n");
    return root;
  }
  const proposal = {
    projects: [{ name: "app", root: "src", roles: { feature: { include: ["features/<feature>/**"] }, test: { include: ["**/*.test.ts"] } } }],
  };

  test("previews a proposed map from outside the repo, read against the repo's files, and writes nothing", () => {
    const root = repo();
    const file = write(makeDir(), "roles.json", JSON.stringify(proposal));
    const before = listFiles(root);
    const { code, stdout } = run(join(root, "src"), "roles", file);
    expect(code).toBe(0);
    expect(stdout).toContain(`Role map from ${file}, read over 4 files under ${root} (git's files, .zita/ left out).`);
    expect(stdout).toContain("Project app (src): 3 files, 1 play no role.");
    expect(stdout).toContain("    2 files, 1 feature: billing");
    expect(stdout).toContain("  No role (1): every role-based check skips these, and FEA-8 flags each one a change touches.\n    src/main.ts\n");
    expect(stdout).toContain("In no project (1): no role-based check reads these.\n  package.json\n");
    expect(stdout).toContain("- TST-9 Core rules have unit tests (turn-end check): needs domain");
    expect(listFiles(root)).toEqual(before);
  });

  test("reads .zita/roles.json the same way, while zita.json is still invalid", () => {
    const root = repo();
    write(root, ".zita/zita.json", '{"version":2}\n');
    write(root, ".zita/roles.json", JSON.stringify(proposal));
    const { code, stdout } = run(root, "roles", ".zita/roles.json");
    expect(code).toBe(0);
    expect(stdout).toContain(`Role map from ${join(root, ".zita/roles.json")}`);
    expect(stdout).toContain("Project app (src): 3 files, 1 play no role.");
  });

  test("exits 1 on an invalid map, a missing one, or no .zita/", () => {
    const root = repo();
    const bad = write(makeDir(), "roles.json", JSON.stringify({ projects: [{ name: "app", root: "src/*", roles: {} }] }));
    const invalid = run(root, "roles", bad);
    expect(invalid.code).toBe(1);
    expect(invalid.stdout).toBe(`${bad} is invalid: projects.0.root: must be "." or a relative folder path with no wildcard\nIt maps no role. Fix it and run this again.\n`);

    const missing = run(root, "roles", "nope.json");
    expect(missing.code).toBe(1);
    expect(missing.stdout).toBe(`${join(root, "nope.json")} does not exist.\n`);

    const bare = makeRepo();
    const none = run(bare, "roles", bad);
    expect(none.code).toBe(1);
    expect(none.stderr).toMatch(/^No \.zita\/ between /);
  });

  test("with no file, prints the usage", () => {
    const { code, stderr } = run(repo(), "roles");
    expect(code).toBe(2);
    expect(stderr).toContain("zita roles <file>");
  });
});
