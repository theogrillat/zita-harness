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
import { parseStack, readStack, typeConfigsFor, typedProjects } from "../src/stack.ts";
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
      "  tests.related: not set: the full suite runs, at push only",
      "",
      "Project api (api): language python",
      "  tests: not set: zita runs no tests for this project",
      "",
      "Project tools (tools): language not set: no check that parses code reads this project",
      "  tests: not set: zita runs no tests for this project",
      "",
      "Code idioms, read in the Python projects (api):",
      "  code.testCalls: test",
      "  code.assertCalls: not set: the checks that read Python find nothing it would name",
      "  code.callAssertions: not set: the checks that read Python find nothing it would name",
      "  code.callRecords: not set: the checks that read Python find nothing it would name",
      "  code.raisesCalls: not set: the checks that read Python find nothing it would name",
      "",
      "Not set (7): projects.api.tests, projects.tools.language, projects.tools.tests, code.assertCalls, code.callAssertions, code.callRecords, code.raisesCalls. Each turns off the checks that read it; /zita status says which.",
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
    expect(stdout).toContain("Not set (6): projects.web.typeConfig, projects.web.tests, projects.api.language, projects.api.tests, projects.tools.language, projects.tools.tests.");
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
    expect(one.projects.get("web")).toEqual({ language: "typescript", typeConfig: ["../tsconfig.json"], compiler: null, tests: null });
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
      "projects.web.types: compiler: must be a path from the project's root; types: Unrecognized key: \"command\"",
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
