/**
 * The code scans on code read from disk: each file typed with the compiler
 * config `.zita/stack.json` names for its project, the role-map projects the
 * stack does not say are TypeScript skipped and named, and the run of every
 * applied scan.
 */
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { named } from "../../src/turn-end/findings.ts";
import { loadCode } from "../../src/code-scans/code.ts";
import { CODE_SCANS, runCodeScans } from "../../src/code-scans/run.ts";
import { stateCardinalityScan } from "../../src/code-scans/scans/dat-1-state-cardinality.ts";
import { withStack } from "../../src/code-scans/stack.ts";
import { projectsNotTypeScript } from "../../src/code-scans/typescript.ts";
import { ConfigSchema, codeSettings, type CodeSettings } from "../../src/config.ts";
import { zitaWith } from "../../src/index.ts";
import { readRoleMap, type RoleMap } from "../../src/roles.ts";
import { readStack } from "../../src/stack.ts";
import { DEFAULT_THRESHOLDS } from "../../src/thresholds.ts";
import { failedFinding } from "../../src/turn-end/run.ts";
import { layoutOf } from "../../src/turn-end/layout.ts";
import { loadExtension, makeContext, makeDir, makeRepo, write, writeTypeScript } from "../helpers.ts";
import { fakeRepo } from "../turn-end/fake-repo.ts";

beforeEach(() => {
  vi.stubEnv("ZITA_HOME", makeDir("zita-home-"));
  return () => vi.unstubAllEnvs();
});

const NO_NAMES = codeSettings(null);
const ALL = new Set(CODE_SCANS.map((scan) => scan.id));

const tsconfig = (compilerOptions: Record<string, unknown>, include = ["src"]) => JSON.stringify({ compilerOptions, include });

/** The role map of the repo at `root`, and the code settings its stack gives. */
async function read(root: string): Promise<{ roles: RoleMap; settings: CodeSettings }> {
  const roles = await readRoleMap(join(root, ".zita"));
  return { roles, settings: withStack(NO_NAMES, await readStack(join(root, ".zita"), roles), roles) };
}

/**
 * A repo with three role-map projects: `web` (JSX, the DOM, an import alias
 * to the package) and `pkg` (no DOM), which the stack says are TypeScript,
 * each with its config above its root; and `py`, which it gives no language,
 * though a `tsconfig.json` sits in it.
 */
async function threeProjects(): Promise<{ root: string; roles: RoleMap; settings: CodeSettings }> {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}');
  write(
    root,
    ".zita/roles.json",
    JSON.stringify({
      projects: [
        { name: "web", root: "web/src", roles: { core: { include: ["**"] }, test: { include: ["**/*.test.ts"] } } },
        { name: "pkg", root: "pkg/src", roles: { platform: { include: ["**"] } } },
        { name: "py", root: "py", roles: { core: { include: ["**"] } } },
      ],
    }),
  );
  write(root, "web/tsconfig.json", tsconfig({ strict: true, jsx: "react-jsx", lib: ["ES2024", "DOM"], module: "Preserve", moduleResolution: "Bundler", paths: { "@pkg/*": ["../pkg/src/*"] } }));
  write(root, "pkg/tsconfig.json", tsconfig({ strict: true, lib: ["ES2024"], module: "Preserve", moduleResolution: "Bundler" }));
  write(root, "pkg/src/clock.ts", "export function elapsed(start: number, now: number) { return now - start; }\n");
  write(root, "web/src/view.tsx", 'import { elapsed } from "@pkg/clock";\nexport const view = <span>{elapsed(1, 2)}</span>;\n');
  write(root, "web/vite.config.ts", "export const a = 1;\n");
  write(root, "py/app.ts", "export const notRead = 1;\n");
  write(root, "py/main.py", "print(1)\n");
  write(root, "py/tsconfig.json", tsconfig({ strict: true }, ["."]));
  writeTypeScript(root, { web: "../tsconfig.json", pkg: "../tsconfig.json" });
  return { root, ...(await read(root)) };
}

const allFiles = ["pkg/src/clock.ts", "web/src/view.tsx", "web/vite.config.ts", "py/app.ts", "py/main.py"];

describe("which code the scans read", () => {
  test("a project the stack gives no language is not TypeScript, whatever files it holds", async () => {
    const { roles, settings } = await threeProjects();
    expect(projectsNotTypeScript(roles, settings)).toEqual(["py"]);
  });

  test("with no stack.json no project is TypeScript, and no file is read", async () => {
    const { root, roles } = await threeProjects();
    rmSync(join(root, ".zita/stack.json"));
    const { settings } = await read(root);

    expect(projectsNotTypeScript(roles, settings)).toEqual(["web", "pkg", "py"]);
    expect(loadCode(root, allFiles, layoutOf(roles), settings).files).toEqual([]);
  });

  test("a project whose typeConfig sits in a subfolder, under another name, is read with it", async () => {
    const root = makeRepo();
    write(root, ".zita/roles.json", JSON.stringify({ projects: [{ name: "app", root: "app", roles: { core: { include: ["src/**"] } } }] }));
    write(root, "app/config/tsconfig.app.json", tsconfig({ strict: true }, ["../src"]));
    write(root, "app/src/panel.ts", 'export interface Panel { open: boolean; busy: boolean; error: "x" | null }\n');
    writeTypeScript(root, { app: "config/tsconfig.app.json" });
    const { roles, settings } = await read(root);

    const code = loadCode(root, ["app/src/panel.ts"], layoutOf(roles), settings);

    expect(code.files.map((file) => code.pathOf(file))).toEqual(["app/src/panel.ts"]);
    // Read with that config's settings: strict null checks make `"x" | null` two values, so 2 × 2 × 2 = 8.
    const repo = fakeRepo({ head: { "app/src/panel.ts": readFileSync(join(root, "app/src/panel.ts"), "utf8") } });
    expect(stateCardinalityScan.run(code, repo, DEFAULT_THRESHOLDS)).toMatchObject([{ message: /^this type allows 8 combinations/ }]);
  });

  test("a project that names several configs reads each file with the first one that includes it", async () => {
    const root = makeRepo();
    write(root, ".zita/roles.json", JSON.stringify({ projects: [{ name: "app", root: ".", roles: { core: { include: ["src/**"] }, test: { include: ["**/*.test.ts"] } } }] }));
    write(root, "tsconfig.json", JSON.stringify({ compilerOptions: { strict: true }, include: ["src"], exclude: ["**/*.test.ts"] }));
    write(root, "tsconfig.test.json", JSON.stringify({ compilerOptions: { strict: false }, include: ["src/**/*.test.ts"] }));
    write(root, "src/panel.ts", "export const panel = 1;\n");
    write(root, "src/panel.test.ts", "export const tested = 1;\n");
    const paths = ["src/panel.ts", "src/panel.test.ts"];

    writeTypeScript(root, { app: "tsconfig.json" });
    const one = await read(root);
    expect(loadCode(root, paths, layoutOf(one.roles), one.settings).files.map((file) => file.getBaseName())).toEqual(["panel.ts"]);

    writeTypeScript(root, { app: ["tsconfig.json", "tsconfig.test.json"] });
    const both = await read(root);
    const code = loadCode(root, paths, layoutOf(both.roles), both.settings);
    expect(code.files.map((file) => file.getBaseName()).toSorted()).toEqual(["panel.test.ts", "panel.ts"]);
    const strictOf = (name: string) => code.files.find((file) => file.getBaseName() === name)!.getProject().getCompilerOptions().strict;
    expect([strictOf("panel.ts"), strictOf("panel.test.ts")]).toEqual([true, false]);
  });

  test("reads the TypeScript files that play a role and that a project includes, and follows a name from one project into another", async () => {
    const { root, roles, settings } = await threeProjects();
    const code = loadCode(root, allFiles, layoutOf(roles), settings);

    expect(code.files.map((file) => code.pathOf(file)).toSorted()).toEqual(["pkg/src/clock.ts", "web/src/view.tsx"]);
    // The two projects type code differently (JSX, the DOM), so each has its own program; a use is found across them.
    const clock = code.files.find((file) => code.pathOf(file) === "pkg/src/clock.ts")!;
    const uses = code.usesOf(clock.getFunctionOrThrow("elapsed").getNameNodeOrThrow());
    expect(uses.map((use) => `${code.pathOf(use)}:${String(use.getStartLineNumber())}`)).toEqual(["web/src/view.tsx:2"]);
  });

  test("leaves out a file the role map says no check reads, whatever its name, while the code importing it still types", async () => {
    const root = makeRepo();
    write(
      root,
      ".zita/roles.json",
      JSON.stringify({ unread: ["src/routes.gen.ts", "src/vendor/**"], projects: [{ name: "app", root: ".", roles: { core: { include: ["src/**"] } } }] }),
    );
    write(root, "tsconfig.json", tsconfig({ strict: true }));
    write(root, "src/routes.gen.ts", "export const routes = [1, 2];\n");
    write(root, "src/vendor/button.ts", "export const button = 1;\n");
    write(root, "src/other.gen.ts", "export const other = 1;\n");
    write(root, "src/main.ts", 'import { routes } from "./routes.gen";\nexport const count = routes.length;\n');
    writeTypeScript(root);
    const { roles, settings } = await read(root);
    const paths = ["src/routes.gen.ts", "src/vendor/button.ts", "src/other.gen.ts", "src/main.ts"];

    const code = loadCode(root, paths, layoutOf(roles), settings);

    // Only the list leaves a file out: other.gen.ts is not on it, so it is read.
    expect(code.files.map((file) => code.pathOf(file)).toSorted()).toEqual(["src/main.ts", "src/other.gen.ts"]);
    const main = code.files.find((file) => code.pathOf(file) === "src/main.ts")!;
    expect(main.getVariableDeclarationOrThrow("count").getType().getText()).toBe("number");
  });

  test("follows no import into a folder the stack lists as installed, and knows no such folder by its name", async () => {
    const typeOf = async (installed: string[] | undefined) => {
      const root = makeRepo();
      write(root, ".zita/zita.json", '{"version":1}');
      write(root, ".zita/roles.json", JSON.stringify({ projects: [{ name: "app", root: ".", roles: { core: { include: ["src/**"] } } }] }));
      write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { app: { language: "typescript", typeConfig: "tsconfig.json", installed } } }));
      write(root, "tsconfig.json", tsconfig({ strict: true, module: "esnext", moduleResolution: "bundler" }));
      write(root, "node_modules/dep/package.json", '{"name":"dep","types":"index.d.ts"}');
      write(root, "node_modules/dep/index.d.ts", "export declare const limit: number;\n");
      write(root, "src/a.ts", 'import { limit } from "dep";\nexport const n = limit;\n');
      const { roles, settings } = await read(root);
      const [file] = loadCode(root, ["src/a.ts"], layoutOf(roles), settings).files;
      return file?.getVariableDeclarationOrThrow("n").getType().getText();
    };

    // Listed: the package is left unread, so its types are not known.
    expect(await typeOf(["node_modules"])).toBe("any");
    // The project says it installs nothing: the folder is not one of packages, and is read as the repo's own code.
    expect(await typeOf([])).toBe("number");
    // No project says: a package of the repo cannot be told from an outside one, so none the compiler finds through a package folder is read.
    expect(await typeOf(undefined)).toBe("any");
  });

  test("types each file with its own project's settings", async () => {
    const root = makeRepo();
    write(root, ".zita/roles.json", JSON.stringify({ projects: [{ name: "app", root: ".", roles: { core: { include: ["src/**"] } } }] }));
    const state = 'export interface Panel { open: boolean; busy: boolean; error: "x" | null }\n';
    write(root, "src/panel.ts", state);
    writeTypeScript(root);
    const { roles, settings } = await read(root);
    const repo = fakeRepo({ head: { "src/panel.ts": state } });
    const run = (strict: boolean) => {
      write(root, "tsconfig.json", tsconfig({ strict }));
      return stateCardinalityScan.run(loadCode(root, ["src/panel.ts"], layoutOf(roles), settings), repo, DEFAULT_THRESHOLDS);
    };

    // With strict null checks `"x" | null` is two values, so 2 × 2 × 2 = 8; without, `null` is no value of its own.
    expect(run(true)).toMatchObject([{ message: /^this type allows 8 combinations/ }]);
    expect(run(false)).toEqual([]);
  });

  test("stops, saying why, when a typed package the code imports is not installed", async () => {
    const { root, roles, settings } = await threeProjects();
    write(root, "pkg/src/schema.ts", 'import { z } from "zod";\nexport const id = z.string();\n');

    expect(() => loadCode(root, [...allFiles, "pkg/src/schema.ts"], layoutOf(roles), { ...settings, typedPackages: ["zod"] })).toThrow(
      /^zod cannot be found: the dependencies of this checkout are not installed or out of date/,
    );
    // An outside package the repo does not name is not read at all.
    expect(() => loadCode(root, [...allFiles, "pkg/src/schema.ts"], layoutOf(roles), settings)).not.toThrow();
  });
});

describe("running the code scans", () => {
  test("runs the applied scans on the TypeScript projects and names the projects it skipped", async () => {
    const { root, roles, settings } = await threeProjects();
    const repo = fakeRepo({ head: Object.fromEntries(allFiles.map((path) => [path, readFileSync(join(root, path), "utf8")])) });

    const run = runCodeScans(repo, roles, new Set(["SIM-3", "TST-13", "DES-20"]), settings, failedFinding);

    expect(run.ran).toEqual(["SIM-3", "TST-13"]);
    expect(run.notTypeScript).toEqual({ projects: ["py"], checks: ["SIM-3", "TST-13"] });
    expect(run.findings).toMatchObject([{ check: "SIM-3", blocking: false, file: "pkg/src/clock.ts", message: /^elapsed is new shared code with one caller, web\/src\/view.tsx/ }]);
  });

  test("runs nothing when the stack says no project is TypeScript", async () => {
    const root = makeRepo();
    write(root, ".zita/roles.json", JSON.stringify({ projects: [{ name: "py", root: ".", roles: { core: { include: ["**"] } } }] }));
    const roles = await readRoleMap(join(root, ".zita"));

    const run = runCodeScans(fakeRepo({ head: { "a.py": "x" } }), roles, ALL, NO_NAMES, failedFinding, () => {
      throw new Error("not read");
    });

    expect(run.ran).toEqual([]);
    expect(run.notTypeScript).toEqual({ projects: ["py"], checks: CODE_SCANS.map((scan) => scan.id).filter((id) => !["TST-13", "TST-14"].includes(id)) });
    expect(run.roleNotMapped).toEqual(["TST-13", "TST-14"]);
    expect(run.findings).toEqual([]);
  });

  test("code that cannot be read is a blocking finding per scan, and a scan that crashes says it did not run", async () => {
    const { roles, settings } = await threeProjects();
    const repo = fakeRepo({ head: { "pkg/src/clock.ts": "x" } });

    const unread = runCodeScans(repo, roles, new Set(["DES-3", "SIM-8"]), settings, failedFinding, () => {
      throw new Error("no disk");
    });
    const didNotRun = named("the check itself failed, so it did not run");
    expect(unread.findings).toEqual([
      { check: "DES-3", blocking: true, subject: didNotRun, message: "the check itself failed, so it did not run: the code could not be read (no disk)" },
      { check: "SIM-8", blocking: true, subject: didNotRun, message: "the check itself failed, so it did not run: the code could not be read (no disk)" },
    ]);

    const crashing = runCodeScans(repo, roles, new Set(["DES-3"]), settings, failedFinding, () => {
      throw new Error("boom");
    });
    expect(crashing.findings).toEqual([{ check: "DES-3", blocking: true, subject: didNotRun, message: "the check itself failed, so it did not run: the code could not be read (boom)" }]);
  });
});

describe("/zita status for the code scans", () => {
  test("shows each code scan and says which applied checks a project with no language turns off, naming the setting", async () => {
    const { root } = await threeProjects();
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "DAT-1": { status: "applied" }, "DES-3": { status: "applied", blocking: false }, "TST-13": { status: "applied" } } }));
    // No reviewer: the row shows what the code scans do.
    const { commands } = loadExtension(zitaWith({ reviewers: [] }));
    const ctx = makeContext(root);
    await commands.get("zita")!("status", ctx);
    const text = ctx.notifications[0]!.message;
    const row = (id: string) => text.split("\n").find((line) => line.startsWith(`${id} `))!.split(/ {2,}/).at(-1);

    const skipped = "off in py: not set in .zita/stack.json: projects.py.language";
    expect(row("DAT-1")).toBe(`code scan (does not block; ${skipped})`);
    expect(row("DES-3")).toBe(`code scan (does not block; ${skipped})`);
    expect(row("TST-13")).toBe(`code scan (does not block; ${skipped})`);
    expect(row("SIM-8")).toBe("off");
    expect(text).toContain(
      "Not read as TypeScript: py. not set in .zita/stack.json: projects.py.language (run the stack stage of /zita align-harness). The type check and the code scans skip it, so these applied checks are off there: DAT-1, DES-3, TST-13.",
    );
    expect(text).not.toContain("tsconfig.json from the project's root");
  });

  test("a TypeScript project with no typeConfig is off, and the row names that setting; with no stack.json, every project is", async () => {
    const { root } = await threeProjects();
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "DAT-1": { status: "applied" }, "BLD-1": { status: "applied" } } }));
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { web: { language: "typescript", typeConfig: "../tsconfig.json" }, pkg: { language: "typescript" }, py: { language: "python" } } }));
    const status = async () => {
      const { commands } = loadExtension(zitaWith({ reviewers: [] }));
      const ctx = makeContext(root);
      await commands.get("zita")!("status", ctx);
      const text = ctx.notifications[0]!.message;
      return { text, row: (id: string) => text.split("\n").find((line) => line.startsWith(`${id} `))!.split(/ {2,}/).at(-1) };
    };

    const partly = await status();
    expect(partly.row("DAT-1")).toBe("code scan (does not block; off in pkg: not set in .zita/stack.json: projects.pkg.typeConfig; off in py: not read in Python yet)");
    // The Python project names no type command: the type check is off there, and the row says which setting to write.
    expect(partly.row("BLD-1")).toBe("type check (blocks; off in py: not set in .zita/stack.json: projects.py.types)");
    expect(partly.text).toContain(
      "Not read as TypeScript: pkg. not set in .zita/stack.json: projects.pkg.typeConfig (run the stack stage of /zita align-harness). The type check and the code scans skip it, so these applied checks are off there: BLD-1, DAT-1.",
    );

    rmSync(join(root, ".zita/stack.json"));
    const none = await status();
    const notSet = "not set in .zita/stack.json: projects.web.language, projects.pkg.language, projects.py.language";
    expect(none.row("DAT-1")).toBe(`code scan (off: ${notSet})`);
    expect(none.row("BLD-1")).toBe(`type check (off: ${notSet})`);
    expect(none.text).toContain(`Not read as TypeScript: web, pkg, py. ${notSet} (run the stack stage of /zita align-harness).`);
  });
});

describe("the library names in zita.json", () => {
  test("are optional lists of names; an unknown key is refused", () => {
    expect(codeSettings(ConfigSchema.parse({ version: 1, code: { stateCalls: ["useState"] } }))).toEqual({
      typedPackages: [],
      stateCalls: ["useState"],
      classNameCalls: [],
      matchCalls: [],
    });
    expect(ConfigSchema.safeParse({ version: 1, code: { libraries: ["zod"] } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ version: 1, code: { stateCalls: [""] } }).success).toBe(false);
  });
});

describe("the code scans' source", () => {
  test("names no path, package or library of pigen", () => {
    const dir = join(import.meta.dirname, "..", "..", "src", "code-scans");
    const sources = [...readdirSync(dir), ...readdirSync(join(dir, "scans")).map((file) => `scans/${file}`)].filter((file) => file.endsWith(".ts"));
    expect(sources.length).toBeGreaterThan(17);
    const banned = /pigen|apps\/|packages\/|@\/|\bsrc\/|features\/|common\/|domain\/|adapters\/|protocol|\bzod\b|ts-pattern|useState|\batom\b|\bclsx\b|\bcva\b|"cn"|\bbun\b/;
    for (const file of sources) {
      const text = readFileSync(join(dir, file), "utf8");
      expect(text.match(banned)?.[0], file).toBeUndefined();
    }
  });
});
