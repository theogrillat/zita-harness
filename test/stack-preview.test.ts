/**
 * `zita stack <file>`, through the command seam: the built command run on
 * temporary repos, on a proposal outside the repo and on `.zita/stack.json`.
 * Then the reader: what `typeConfig` and `types.compiler` accept, and that
 * pigen's stack reads clean.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { readRoleMap, roleMap } from "../src/roles.ts";
import { installedFolders, isLockfile, manifestsOf, parseStack, readStack, typeConfigsFor, typedProjects } from "../src/stack.ts";
import { listFiles, makeDir, makeRepo, write } from "./helpers.ts";

const CLI = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "dist/cli.js");
/** zita's own TypeScript, as the preview names it. */
const OWN = (createRequire(import.meta.url)("typescript/package.json") as { version: string }).version;

/** Command seam: zita's built command run in `cwd`. */
function run(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * A repo with three role-map projects: `web`, whose code and tests are read
 * with two configs kept in `web/config/`; `api`, in Python; and `tools`.
 */
function repo(): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}\n');
  write(
    root,
    ".zita/roles.json",
    JSON.stringify({
      projects: [
        { name: "web", root: "web", roles: { core: { include: ["src/**"] }, test: { include: ["**/*.test.ts"] } } },
        { name: "api", root: "api", roles: { core: { include: ["app/**"] } } },
        { name: "tools", root: "tools", roles: { platform: { include: ["**"] } } },
      ],
    }),
  );
  write(root, "web/config/tsconfig.app.json", JSON.stringify({ compilerOptions: { strict: true }, include: ["../src"], exclude: ["../src/**/*.test.ts"] }));
  write(root, "web/config/tsconfig.test.json", JSON.stringify({ compilerOptions: { strict: true }, include: ["../src/**/*.test.ts"] }));
  write(root, "web/src/cart.ts", "export const cart = 1;\n");
  write(root, "web/src/total.ts", "export const total = 2;\n");
  write(root, "web/src/cart.test.ts", "export const tested = 1;\n");
  write(root, "web/bin/test", "#!/bin/sh\n");
  write(root, "api/app/main.py", "print(1)\n");
  write(root, "tools/build.ts", "export const build = 1;\n");
  return root;
}

const WEB = {
  language: "typescript",
  typeConfig: ["config/tsconfig.app.json", "config/tsconfig.test.json"],
  tests: { command: ["bin/test", "--junit={junit}"] },
};

/** What the preview says of a project that lists no manifest, and of one that does not say where its packages are installed: the setting as `/zita status` and the gates name it, then what it turns off. */
const STAGE = "(run the stack stage of /zita align-harness)";
const manifestsNotSet = (project: string) =>
  `  not set in .zita/stack.json: projects.${project}.manifests ${STAGE}: no new dependency of this project is reported (PRD-18), and no dead code is looked for from a manifest of its own (SIM-1); write [] when it has no manifest`;
const installedNotSet = (project: string) =>
  `  not set in .zita/stack.json: projects.${project}.installed ${STAGE}: TST-1, which works on a copy of the tree, is off, and the import graph of a TypeScript project; write [] when it installs nothing`;

describe("zita stack", () => {
  test("previews a proposed stack from outside the repo, read against the role map's projects, and writes nothing", () => {
    const root = repo();
    spawnSync("chmod", ["+x", join(root, "web/bin/test")]);
    const file = write(makeDir(), "stack.json", JSON.stringify({ version: 1, projects: { web: WEB, api: { language: "python" } }, code: { testCalls: ["test"] } }));
    const before = listFiles(root);

    const { code, stdout } = run(join(root, "web"), "stack", file);

    expect(stdout.split("\n")).toEqual([
      `Stack from ${file}, read against the 3 projects of ${join(root, ".zita/roles.json")}. Paths under a project are from its root.`,
      "",
      "Project web (web): language typescript",
      "  typeConfig config/tsconfig.app.json: 2 files",
      "  typeConfig config/tsconfig.test.json: 1 file",
      `  types.compiler: not set: zita's own TypeScript ${OWN} checks it`,
      `  tests.command: bin/test --junit={junit} (program at ${join(root, "web/bin/test")})`,
      "  tests.related: not set: zita runs none of this project's tests (it never runs the full suite)",
      manifestsNotSet("web"),
      installedNotSet("web"),
      "",
      "Project api (api): language python",
      "  types: not set: the type check (BLD-1) skips this project",
      "  tests: not set: zita runs no tests for this project",
      manifestsNotSet("api"),
      installedNotSet("api"),
      "",
      "Project tools (tools): language not set: no check that parses code reads this project",
      "  tests: not set: zita runs no tests for this project",
      manifestsNotSet("tools"),
      installedNotSet("tools"),
      "",
      "Code idioms, read in the Python projects (api):",
      "  code.testCalls: test",
      "  code.assertCalls: not set: the checks that read Python find nothing it would name",
      "  code.callAssertions: not set: the checks that read Python find nothing it would name",
      "  code.callRecords: not set: the checks that read Python find nothing it would name",
      "  code.raisesCalls: not set: the checks that read Python find nothing it would name",
      "",
      "Files:",
      "  not set in .zita/stack.json: files.lockfiles (run the stack stage of /zita align-harness): the size of a change is not measured (CTX-1); write [] when the repo has no lockfile",
      "",
      "Not set (15): projects.web.manifests, projects.web.installed, projects.api.types, projects.api.tests, projects.api.manifests, projects.api.installed, projects.tools.language, projects.tools.tests, projects.tools.manifests, projects.tools.installed, code.assertCalls, code.callAssertions, code.callRecords, code.raisesCalls, files.lockfiles. Each turns off the checks that read it; /zita status says which.",
      "Nothing to fix: zita would read .zita/stack.json as shown.",
      "",
    ]);
    expect(code).toBe(0);
    expect(listFiles(root)).toEqual(before);
  });

  test("shows the files that play a role and no named config includes", () => {
    const root = repo();
    const file = write(makeDir(), "stack.json", JSON.stringify({ version: 1, projects: { web: { language: "typescript", typeConfig: "config/tsconfig.app.json" } } }));

    const { code, stdout } = run(root, "stack", file);

    expect(code).toBe(0);
    expect(stdout).toContain(
      "  typeConfig config/tsconfig.app.json: 2 files\n  1 TypeScript file plays a role and no typeConfig includes it: the type check and the code scans skip it.\n    e.g. web/src/cart.test.ts\n",
    );
  });

  test("reads .zita/stack.json the same way, and a TypeScript project with no typeConfig is listed as not set", () => {
    const root = repo();
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { web: { language: "typescript" } } }));

    const { code, stdout } = run(root, "stack", ".zita/stack.json");

    expect(code).toBe(0);
    expect(stdout).toContain(`Stack from ${join(root, ".zita/stack.json")}, read against the 3 projects`);
    expect(stdout).toContain("Project web (web): language typescript\n  typeConfig: not set: the type check and the code scans skip this project\n");
    expect(stdout).toContain("Not set (13): projects.web.typeConfig, projects.web.tests, projects.web.manifests, projects.web.installed, projects.api.language, projects.api.tests, projects.api.manifests, projects.api.installed, projects.tools.language, projects.tools.tests, projects.tools.manifests, projects.tools.installed, files.lockfiles.");
  });

  test("shows each manifest with its format, each installed folder with whether it is there, and the files each lockfile glob matches", () => {
    const root = repo();
    write(root, "web/package.json", "{}");
    write(root, "api/pyproject.toml", "");
    write(root, "api/uv.lock", "");
    write(root, ".gitignore", ".venv\n");
    write(root, "api/.venv/pyvenv.cfg", "");
    const file = write(
      makeDir(),
      "stack.json",
      JSON.stringify({
        version: 1,
        projects: {
          web: { manifests: [{ path: "package.json", format: "npm" }], installed: ["node_modules"] },
          api: { manifests: [{ path: "pyproject.toml", format: "pep621" }, { path: "requirements.txt", format: "requirements" }], installed: [".venv"] },
          tools: { manifests: [], installed: [] },
        },
        files: { lockfiles: ["**/uv.lock", "bun.lock"] },
      }),
    );

    const { code, stdout } = run(root, "stack", file);

    expect(stdout).toContain("  manifests package.json: npm\n  installed node_modules: not on this machine: nothing is linked from it\n");
    expect(stdout).toContain(
      "  manifests pyproject.toml: pep621\n! manifests requirements.txt: api/requirements.txt is not a file of the repo\n  installed .venv: found\n",
    );
    expect(stdout).toContain("  manifests: none listed: the project has no manifest\n  installed: none listed: the project installs nothing\n");
    expect(stdout).toContain("Files:\n  files.lockfiles **/uv.lock: 1 file\n  files.lockfiles bun.lock: matches no file\n");
    expect(stdout).toContain("Not set (6): projects.web.language, projects.web.tests, projects.api.language, projects.api.tests, projects.tools.language, projects.tools.tests. Each");
    expect(stdout).toContain("Fix the lines marked ! before writing .zita/stack.json.\n");
    expect(code).toBe(1);
  });

  test("exits 1, marking each line, on an entry zita would ignore, a config it cannot read and a compiler it cannot load", () => {
    const root = repo();
    write(root, "web/vendor/typescript/package.json", JSON.stringify({ name: "typescript", main: "index.js" }));
    write(root, "web/vendor/typescript/index.js", "module.exports = {};\n");
    const file = write(
      makeDir(),
      "stack.json",
      JSON.stringify({
        version: 1,
        projects: {
          web: { language: "typescript", typeConfig: ["config/tsconfig.app.json", "tsconfig.json"], types: { compiler: "vendor/typescript" } },
          api: { language: "python", typeConfig: "tsconfig.json" },
          tools: { language: "cobol", runner: "make" },
          mobile: { language: "typescript" },
        },
      }),
    );

    const { code, stdout } = run(root, "stack", file);

    expect(code).toBe(1);
    expect(stdout).toContain("  typeConfig config/tsconfig.app.json: 2 files\n! typeConfig tsconfig.json: web/tsconfig.json cannot be read\n");
    expect(stdout).toContain(`! types.compiler vendor/typescript: web/vendor/typescript could not be loaded as a compiler package; zita's own TypeScript ${OWN} would check it\n`);
    expect(stdout).toContain(
      [
        "Ignored (4): zita does not read these entries.",
        "! projects.api.typeConfig: read only when language is typescript",
        "! projects.tools.runner: not a setting zita knows",
        "! projects.tools.language: must be typescript or python",
        "! projects.mobile: no project of that name in roles.json",
        "",
      ].join("\n"),
    );
    expect(stdout).toContain("Fix the lines marked ! before writing .zita/stack.json.\n");
  });

  test("exits 1 on an invalid stack, a missing one, or no .zita/", () => {
    const root = repo();
    const bad = write(makeDir(), "stack.json", JSON.stringify({ version: 2 }));
    const invalid = run(root, "stack", bad);
    expect(invalid.code).toBe(1);
    expect(invalid.stdout).toBe(`${bad} is invalid: version: must be 1\nIt sets nothing. Fix it and run this again.\n`);

    const missing = run(root, "stack", "nope.json");
    expect(missing.code).toBe(1);
    expect(missing.stdout).toBe(`${join(root, "nope.json")} does not exist.\n`);

    const none = run(makeRepo(), "stack", bad);
    expect(none.code).toBe(1);
    expect(none.stderr).toMatch(/^No \.zita\/ between /);
  });

  test("with no file, prints the usage", () => {
    const { code, stderr } = run(repo(), "stack");
    expect(code).toBe(2);
    expect(stderr).toContain("zita stack <file>");
  });
});

describe("typeConfig and types.compiler in stack.json", () => {
  const roles = roleMap("/repo", [
    { name: "web", root: "apps/web/src", roles: { core: { include: ["**"], exclude: [] } } },
    { name: "api", root: "api", roles: { core: { include: ["**"], exclude: [] } } },
  ]);
  const stackOf = (web: unknown, api: unknown = { language: "python" }) => parseStack(JSON.stringify({ version: 1, projects: { web, api } }), roles);

  test("typeConfig is one path or a list, from the project's root; the projects are given from the folder holding .zita/", () => {
    const one = stackOf({ language: "typescript", typeConfig: "../tsconfig.json" });
    expect(one.flags).toEqual([]);
    expect(one.projects.get("web")).toMatchObject({ language: "typescript", typeConfig: ["../tsconfig.json"], compiler: null, tests: null });
    expect(typedProjects(one, roles)).toEqual([{ name: "web", configs: ["apps/web/tsconfig.json"], compiler: null }]);

    const several = stackOf({ language: "typescript", typeConfig: ["../tsconfig.json", "../tsconfig.test.json"], types: { compiler: "../../../node_modules/typescript" } });
    expect(several.flags).toEqual([]);
    expect(typedProjects(several, roles)).toEqual([
      { name: "web", configs: ["apps/web/tsconfig.json", "apps/web/tsconfig.test.json"], compiler: "node_modules/typescript" },
    ]);
  });

  test("a project with no language, or a TypeScript one with no typeConfig, is not read as TypeScript", () => {
    expect(typedProjects(stackOf({ typeConfig: "../tsconfig.json" }), roles)).toEqual([]);
    expect(typedProjects(stackOf({ language: "typescript" }), roles)).toEqual([]);
    expect(typedProjects(parseStack("{", roles), roles)).toEqual([]);
  });

  test("a value of the wrong kind, an absolute path, or one set for another language is flagged and ignored", () => {
    const stack = stackOf(
      { language: "typescript", typeConfig: ["/etc/tsconfig.json"], types: { compiler: 5, command: ["tsc"] } },
      { language: "python", typeConfig: "tsconfig.json", types: { compiler: "node_modules/typescript" } },
    );
    expect(stack.flags).toEqual([
      "projects.web.typeConfig: must be a path from the project's root",
      // `types` is read once: with one value of the wrong kind, none of it is read.
      "projects.web.types: compiler: must be a path from the project's root",
      "projects.api.typeConfig: read only when language is typescript",
      "projects.api.types.compiler: read only when language is typescript",
    ]);
    expect(stack.projects.get("web")).toMatchObject({ typeConfig: null, compiler: null });
    expect(stack.projects.get("api")).toMatchObject({ language: "python", typeConfig: null, compiler: null });
    expect(stackOf({ language: "typescript", typeConfig: [] }).flags).toEqual(["projects.web.typeConfig: must be a path from the project's root, or a list of them"]);
    expect(stackOf({ language: "typescript", typeConfig: 5 }).flags).toEqual(["projects.web.typeConfig: must be a path from the project's root, or a list of them"]);
  });

  test("a file is read with its own project's configs; a file in no project, with any project's", () => {
    const typed = [
      { name: "web", configs: ["web/tsconfig.json", "web/tsconfig.test.json"], compiler: null },
      { name: "admin", configs: ["admin/tsconfig.json"], compiler: null },
    ];
    expect(typeConfigsFor(typed, "web")).toEqual(["web/tsconfig.json", "web/tsconfig.test.json"]);
    expect(typeConfigsFor(typed, "api")).toEqual([]);
    expect(typeConfigsFor(typed, null)).toEqual(["web/tsconfig.json", "web/tsconfig.test.json", "admin/tsconfig.json"]);
  });

  test("pigen's stack reads clean: each project is TypeScript and names its configs and its compiler", async () => {
    const dir = join(import.meta.dirname, "fixtures", "pigen", ".zita");
    const pigen = await readRoleMap(dir);
    const stack = await readStack(dir, pigen);
    expect(stack.problem).toBeNull();
    expect(stack.flags).toEqual([]);
    expect(typedProjects(stack, pigen)).toEqual([
      { name: "server", configs: ["apps/server/tsconfig.json"], compiler: "node_modules/typescript" },
      { name: "web", configs: ["apps/web/tsconfig.json"], compiler: "node_modules/typescript" },
      { name: "packages", configs: ["packages/catalog/tsconfig.json", "packages/protocol/tsconfig.json", "packages/ui/tsconfig.json"], compiler: "node_modules/typescript" },
    ]);
  });
});

describe("manifests, installed and files.lockfiles in stack.json", () => {
  const roles = roleMap("/repo", [
    { name: "web", root: "apps/web/src", roles: { core: { include: ["**"], exclude: [] } } },
    { name: "api", root: "api", roles: { core: { include: ["**"], exclude: [] } } },
  ]);
  const stackOf = (file: unknown) => parseStack(JSON.stringify({ version: 1, ...(file as object) }), roles);

  test("a project lists its manifests, each with its format, and the folders its packages are installed in, from its root", () => {
    const stack = stackOf({
      projects: {
        web: { manifests: [{ path: "../package.json", format: "npm" }, { path: "../../../package.json", format: "npm" }], installed: ["../node_modules", "../../../node_modules"] },
        api: {
          manifests: [{ path: "pyproject.toml", format: "pep621" }, { path: "legacy/pyproject.toml", format: "poetry" }, { path: "requirements/dev.txt", format: "requirements" }],
          installed: [".venv"],
        },
      },
    });

    expect(stack.flags).toEqual([]);
    expect(manifestsOf(stack, roles)).toEqual([
      { project: "web", path: "apps/web/package.json", format: "npm" },
      { project: "web", path: "package.json", format: "npm" },
      { project: "api", path: "api/pyproject.toml", format: "pep621" },
      { project: "api", path: "api/legacy/pyproject.toml", format: "poetry" },
      { project: "api", path: "api/requirements/dev.txt", format: "requirements" },
    ]);
    expect(installedFolders(stack, roles)).toEqual(["apps/web/node_modules", "node_modules", "api/.venv"]);
  });

  test("a manifest or a folder two projects list is read once", () => {
    const stack = stackOf({
      projects: {
        web: { manifests: [{ path: "../../../package.json", format: "npm" }], installed: ["../../../node_modules"] },
        api: { manifests: [{ path: "../package.json", format: "npm" }], installed: ["../node_modules/"] },
      },
    });

    expect(manifestsOf(stack, roles)).toEqual([{ project: "web", path: "package.json", format: "npm" }]);
    expect(installedFolders(stack, roles)).toEqual(["node_modules"]);
  });

  test("nothing is listed for a project that sets neither, and nothing is guessed", () => {
    const stack = stackOf({ projects: { web: { language: "typescript" }, api: { manifests: [], installed: [] } } });

    expect(stack.flags).toEqual([]);
    expect(stack.projects.get("web")).toMatchObject({ manifests: null, installed: null });
    expect(stack.projects.get("api")).toMatchObject({ manifests: [], installed: [] });
    expect(manifestsOf(stack, roles)).toEqual([]);
    expect(installedFolders(stack, roles)).toEqual([]);
  });

  test("a format zita does not read, an absolute path or a value of the wrong kind is flagged and ignored", () => {
    const stack = stackOf({
      projects: {
        web: { manifests: [{ path: "../Cargo.toml", format: "cargo" }], installed: "node_modules" },
        api: { manifests: [{ path: "/etc/pyproject.toml", format: "pep621" }, { path: "setup.py" }], installed: ["/opt/venv"] },
      },
    });

    expect(stack.flags).toEqual([
      "projects.web.manifests: 0.format: must be npm, pep621, poetry or requirements",
      "projects.web.installed: must be a list of folders, each a path from the project's root",
      "projects.api.manifests: 0.path: must be a path from the project's root; 1.format: must be npm, pep621, poetry or requirements",
      "projects.api.installed: 0: must be a path from the project's root",
    ]);
    expect(manifestsOf(stack, roles)).toEqual([]);
    // No project says where its packages are installed: that is not an empty list.
    expect(installedFolders(stack, roles)).toBeNull();
  });

  test("files.lockfiles lists globs from the folder holding .zita/", () => {
    const stack = stackOf({ files: { lockfiles: ["bun.lock", "**/uv.lock"] } });

    expect(stack.flags).toEqual([]);
    expect(stack.files.lockfiles).toEqual(["bun.lock", "**/uv.lock"]);
    expect(["bun.lock", "uv.lock", "api/uv.lock", "apps/web/bun.lock", "api/uv.lock.md"].filter((path) => isLockfile(stack, path))).toEqual(["bun.lock", "uv.lock", "api/uv.lock"]);
  });

  test("with no files.lockfiles, no file is a lockfile; a glob that leaves the folder, or a key zita does not know, is flagged and ignored", () => {
    const none = stackOf({});
    expect(none.files.lockfiles).toBeNull();
    expect(isLockfile(none, "bun.lock")).toBe(false);

    const bad = stackOf({ files: { lockfiles: ["../bun.lock"], vendored: ["x"] } });
    expect(bad.flags).toEqual(["files.lockfiles: must be a list of globs from the folder holding .zita/", "files.vendored: not a setting zita knows"]);
    expect(bad.files.lockfiles).toBeNull();
    expect(stackOf({ files: [] }).problem).toMatch(/^files: /);
  });

  test("pigen's stack lists its six manifests, the folder its packages are installed in, and its lockfile", async () => {
    const dir = join(import.meta.dirname, "fixtures", "pigen", ".zita");
    const pigen = await readRoleMap(dir);
    const stack = await readStack(dir, pigen);

    expect(manifestsOf(stack, pigen).map((manifest) => `${manifest.path} (${manifest.format})`)).toEqual([
      "apps/server/package.json (npm)",
      "apps/web/package.json (npm)",
      "package.json (npm)",
      "packages/catalog/package.json (npm)",
      "packages/protocol/package.json (npm)",
      "packages/ui/package.json (npm)",
    ]);
    expect(installedFolders(stack, pigen)).toEqual(["apps/server/node_modules", "apps/web/node_modules", "node_modules", "packages/catalog/node_modules", "packages/protocol/node_modules", "packages/ui/node_modules"]);
    expect(stack.files.lockfiles).toEqual(["bun.lock"]);
  });
});
