/**
 * The code scans on code read from disk: each file typed with its own
 * project's tsconfig, the role-map projects that are not TypeScript skipped
 * and named, and the run of every applied scan.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { named } from "../../src/turn-end/findings.ts";
import { loadCode } from "../../src/code-scans/code.ts";
import { CODE_SCANS, runCodeScans } from "../../src/code-scans/run.ts";
import { stateCardinalityScan } from "../../src/code-scans/scans/dat-1-state-cardinality.ts";
import { projectsNotTypeScript } from "../../src/code-scans/typescript.ts";
import { ConfigSchema, codeSettings } from "../../src/config.ts";
import { zitaWith } from "../../src/index.ts";
import { readRoleMap, type RoleMap } from "../../src/roles.ts";
import { DEFAULT_THRESHOLDS } from "../../src/thresholds.ts";
import { failedFinding } from "../../src/turn-end/run.ts";
import { layoutOf } from "../../src/turn-end/layout.ts";
import { loadExtension, makeContext, makeDir, makeRepo, write } from "../helpers.ts";
import { fakeRepo } from "../turn-end/fake-repo.ts";

beforeEach(() => {
  vi.stubEnv("ZITA_HOME", makeDir("zita-home-"));
  return () => vi.unstubAllEnvs();
});

const NO_NAMES = codeSettings(null);
const ALL = new Set(CODE_SCANS.map((scan) => scan.id));

const tsconfig = (compilerOptions: Record<string, unknown>, include = ["src"]) => JSON.stringify({ compilerOptions, include });

/**
 * A repo with three role-map projects: `web` (JSX, the DOM, an import alias
 * to the package), `pkg` (no DOM) and `py` (no tsconfig).
 */
async function threeProjects(): Promise<{ root: string; roles: RoleMap }> {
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
  return { root, roles: await readRoleMap(join(root, ".zita")) };
}

const allFiles = ["pkg/src/clock.ts", "web/src/view.tsx", "web/vite.config.ts", "py/app.ts", "py/main.py"];

describe("which code the scans read", () => {
  test("a project with no tsconfig.json from its root up to the folder holding .zita/ is not TypeScript", async () => {
    const { roles } = await threeProjects();
    expect(projectsNotTypeScript(roles)).toEqual(["py"]);
  });

  test("reads the TypeScript files that play a role and that a project includes, and follows a name from one project into another", async () => {
    const { root, roles } = await threeProjects();
    const code = loadCode(root, allFiles, layoutOf(roles), NO_NAMES);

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
    const roles = await readRoleMap(join(root, ".zita"));
    const paths = ["src/routes.gen.ts", "src/vendor/button.ts", "src/other.gen.ts", "src/main.ts"];

    const code = loadCode(root, paths, layoutOf(roles), NO_NAMES);

    // Only the list leaves a file out: other.gen.ts is not on it, so it is read.
    expect(code.files.map((file) => code.pathOf(file)).toSorted()).toEqual(["src/main.ts", "src/other.gen.ts"]);
    const main = code.files.find((file) => code.pathOf(file) === "src/main.ts")!;
    expect(main.getVariableDeclarationOrThrow("count").getType().getText()).toBe("number");
  });

  test("types each file with its own project's settings", async () => {
    const root = makeRepo();
    write(root, ".zita/roles.json", JSON.stringify({ projects: [{ name: "app", root: ".", roles: { core: { include: ["src/**"] } } }] }));
    const state = 'export interface Panel { open: boolean; busy: boolean; error: "x" | null }\n';
    write(root, "src/panel.ts", state);
    const roles = await readRoleMap(join(root, ".zita"));
    const repo = fakeRepo({ head: { "src/panel.ts": state } });
    const run = (strict: boolean) => {
      write(root, "tsconfig.json", tsconfig({ strict }));
      return stateCardinalityScan.run(loadCode(root, ["src/panel.ts"], layoutOf(roles), NO_NAMES), repo, DEFAULT_THRESHOLDS);
    };

    // With strict null checks `"x" | null` is two values, so 2 × 2 × 2 = 8; without, `null` is no value of its own.
    expect(run(true)).toMatchObject([{ message: /^this type allows 8 combinations/ }]);
    expect(run(false)).toEqual([]);
  });

  test("stops, saying why, when a typed package the code imports is not installed", async () => {
    const { root, roles } = await threeProjects();
    write(root, "pkg/src/schema.ts", 'import { z } from "zod";\nexport const id = z.string();\n');

    expect(() => loadCode(root, [...allFiles, "pkg/src/schema.ts"], layoutOf(roles), { ...NO_NAMES, typedPackages: ["zod"] })).toThrow(
      /^zod cannot be found: the dependencies of this checkout are not installed or out of date/,
    );
    // An outside package the repo does not name is not read at all.
    expect(() => loadCode(root, [...allFiles, "pkg/src/schema.ts"], layoutOf(roles), NO_NAMES)).not.toThrow();
  });
});

describe("running the code scans", () => {
  test("runs the applied scans on the TypeScript projects and names the projects it skipped", async () => {
    const { root, roles } = await threeProjects();
    const repo = fakeRepo({ head: Object.fromEntries(allFiles.map((path) => [path, readFileSync(join(root, path), "utf8")])) });

    const run = runCodeScans(repo, roles, new Set(["SIM-3", "TST-13", "DES-20"]), NO_NAMES, failedFinding);

    expect(run.ran).toEqual(["SIM-3", "TST-13"]);
    expect(run.notTypeScript).toEqual({ projects: ["py"], checks: ["SIM-3", "TST-13"] });
    expect(run.findings).toMatchObject([{ check: "SIM-3", blocking: false, file: "pkg/src/clock.ts", message: /^elapsed is new shared code with one caller, web\/src\/view.tsx/ }]);
  });

  test("runs nothing when no project is TypeScript", async () => {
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
    const { roles } = await threeProjects();
    const repo = fakeRepo({ head: { "pkg/src/clock.ts": "x" } });

    const unread = runCodeScans(repo, roles, new Set(["DES-3", "SIM-8"]), NO_NAMES, failedFinding, () => {
      throw new Error("no disk");
    });
    const didNotRun = named("the check itself failed, so it did not run");
    expect(unread.findings).toEqual([
      { check: "DES-3", blocking: true, subject: didNotRun, message: "the check itself failed, so it did not run: the code could not be read (no disk)" },
      { check: "SIM-8", blocking: true, subject: didNotRun, message: "the check itself failed, so it did not run: the code could not be read (no disk)" },
    ]);

    const crashing = runCodeScans(repo, roles, new Set(["DES-3"]), NO_NAMES, failedFinding, () => {
      throw new Error("boom");
    });
    expect(crashing.findings).toEqual([{ check: "DES-3", blocking: true, subject: didNotRun, message: "the check itself failed, so it did not run: the code could not be read (boom)" }]);
  });
});

describe("/zita status for the code scans", () => {
  test("shows each code scan and says which applied checks a project that is not TypeScript turns off", async () => {
    const { root } = await threeProjects();
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "DAT-1": { status: "applied" }, "DES-3": { status: "applied", blocking: false }, "TST-13": { status: "applied" } } }));
    // No reviewer: the row shows what the code scans do.
    const { commands } = loadExtension(zitaWith({ reviewers: [] }));
    const ctx = makeContext(root);
    await commands.get("zita")!("status", ctx);
    const text = ctx.notifications[0]!.message;
    const row = (id: string) => text.split("\n").find((line) => line.startsWith(`${id} `))!.split(/ {2,}/).at(-1);

    expect(row("DAT-1")).toBe("code scan (does not block; off in py: not TypeScript)");
    expect(row("DES-3")).toBe("code scan (does not block; off in py: not TypeScript)");
    expect(row("TST-13")).toBe("code scan (does not block; off in py: not TypeScript)");
    expect(row("SIM-8")).toBe("off");
    expect(text).toContain(
      "Not TypeScript (no tsconfig.json from the project's root up to the folder holding .zita/): py. The code scans skip it, so these applied checks are off there: DAT-1, DES-3, TST-13.",
    );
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
