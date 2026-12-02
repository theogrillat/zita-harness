/**
 * The tools behind the single-run checks, and where each is found.
 *
 * zita brings the analysers in its own dependencies (dead code, the import
 * graph, copy-paste) and the mutation tester, Stryker, whose vitest runner
 * runs the repo's own vitest. The repo brings its test runner. Two tools must be on
 * the machine: the secrets scanner, and the security scanner with its rule
 * pack, which zita cannot ship. A check whose tool cannot be found is off,
 * with the reason; it is never a silent pass.
 */
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** zita's package root. Its dependencies are found from here, the way Node finds them. */
export const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** 256 MiB: room for a tool's JSON report, which would overflow a small buffer. */
const MAX_OUTPUT_BYTES = 268_435_456;

export async function isExecutable(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function isReadable(file: string): Promise<boolean> {
  try {
    await access(file, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/** The first `name` on `PATH` that can run, or `null`. */
export async function which(name: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  for (const dir of (env["PATH"] ?? "").split(delimiter)) {
    if (dir === "") continue;
    const file = join(dir, name);
    if (await isExecutable(file)) return file;
  }
  return null;
}

/**
 * The program a repo's command names, as its first item: a path from `root`
 * when it has a `/`, else looked for on `PATH`. When it cannot run, where it
 * was looked for: `on PATH`, or `at <path>`.
 */
export async function locateCommandProgram(root: string, named: string, env: NodeJS.ProcessEnv): Promise<{ path: string } | { notFound: string }> {
  const path = named.includes("/") ? resolve(root, named) : await which(named, env);
  if (path !== null && (await isExecutable(path))) return { path };
  return { notFound: path === null ? "on PATH" : `at ${path}` };
}

/** A tool zita brings in its own dependencies. */
export interface BundledTool {
  name: string;
  /** The npm package that provides it. */
  package: string;
  /** The key of its `bin` field to run. */
  bin: string;
  why: string;
}

export const KNIP: BundledTool = { name: "knip", package: "knip", bin: "knip", why: "finds dead code (SIM-1)" };
export const DEPENDENCY_CRUISER: BundledTool = {
  name: "dependency-cruiser",
  package: "dependency-cruiser",
  bin: "depcruise",
  why: "reads the import graph (FEA-1, FEA-6, FEA-7, ARC-1)",
};
export const JSCPD: BundledTool = { name: "jscpd", package: "jscpd", bin: "jscpd", why: "finds copy-paste (SIM-5)" };
/** Stryker, with its vitest runner beside it, which runs the repo's own vitest. */
export const STRYKER: BundledTool = {
  name: "stryker",
  package: "@stryker-mutator/core",
  bin: "stryker",
  why: "plants bugs in the new lines to see whether a test fails (TST-7, DES-1)",
};

/** The tools zita brings. */
export const BUNDLED_TOOLS: readonly BundledTool[] = [KNIP, DEPENDENCY_CRUISER, JSCPD, STRYKER];

/**
 * The script a bundled tool runs, found from `packageRoot` up through each
 * `node_modules`, as Node resolves a dependency. Null when it is not installed.
 */
export async function locateBundled(tool: BundledTool, packageRoot: string = PACKAGE_ROOT): Promise<string | null> {
  const folder = await findUp(
    packageRoot,
    "/",
    (dir) => join(dir, "node_modules", tool.package),
    async (dir) => (await binOf(dir, tool.bin)) !== null,
  );
  return folder === null ? null : binOf(folder, tool.bin);
}

/** The script the package in `folder` runs as `bin`, as its manifest says; null when the folder holds no such package or the script cannot be read. */
export async function binOf(folder: string, bin: string): Promise<string | null> {
  try {
    const manifest = JSON.parse(await readFile(join(folder, "package.json"), "utf8")) as { bin?: string | Record<string, string> };
    const script = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.[bin];
    if (script === undefined) return null;
    const file = join(folder, script);
    return (await isReadable(file)) ? file : null;
  } catch {
    return null;
  }
}

/** A tool, or a file a tool needs, that must be on the machine. */
export interface MachineTool {
  name: string;
  why: string;
  install: string;
  /** Where it is on this machine, or null. */
  locate(env: NodeJS.ProcessEnv): Promise<string | null>;
}

/** Where pi-lens keeps the tools it installs: `$PI_LENS_HOME`, else `~/.pi-lens`. */
function piLensHome(env: NodeJS.ProcessEnv): string {
  return env["PI_LENS_HOME"] ?? join(env["HOME"] ?? homedir(), ".pi-lens");
}

export const GITLEAKS: MachineTool = {
  name: "gitleaks",
  why: "scans staged changes for secrets (PRD-13)",
  install: "brew install gitleaks (or https://github.com/gitleaks/gitleaks#installing)",
  locate: (env) => which("gitleaks", env),
};

export const OPENGREP: MachineTool = {
  name: "opengrep",
  why: "runs the security rules (PRD-17)",
  install: "put opengrep on PATH (https://github.com/opengrep/opengrep#installation), or install pi-lens, which keeps it in ~/.pi-lens/bin",
  locate: async (env) => {
    const onPath = await which("opengrep", env);
    if (onPath !== null) return onPath;
    const piLens = join(piLensHome(env), "bin", "opengrep");
    return (await isExecutable(piLens)) ? piLens : null;
  },
};

/** The environment variable that names the security rule pack. */
export const OPENGREP_RULES_VARIABLE = "ZITA_OPENGREP_RULES";

export const OPENGREP_RULES: MachineTool = {
  name: "opengrep rule pack",
  why: "the security rules opengrep runs (PRD-17); its licence keeps it out of zita",
  install: `set ${OPENGREP_RULES_VARIABLE} to a rule file, or install pi-lens, which keeps the registry pack in ~/.pi-lens/rules/opengrep-registry.yaml`,
  locate: async (env) => {
    const file = env[OPENGREP_RULES_VARIABLE] || join(piLensHome(env), "rules", "opengrep-registry.yaml");
    return (await isReadable(file)) ? resolve(file) : null;
  },
};

/** The tools the machine must have. */
export const MACHINE_TOOLS: readonly MachineTool[] = [GITLEAKS, OPENGREP, OPENGREP_RULES];

/** Why a machine tool is missing, for the check it turns off. */
export function missingMachineTool(tool: MachineTool): string {
  return `${tool.name} is not on this machine. Install: ${tool.install}`;
}

/**
 * A program in the repo's `node_modules/.bin`, looked for from `from` up to
 * `gitRoot`: the repo's own install, never zita's.
 */
export async function locateInRepo(bin: string, from: string, gitRoot: string): Promise<string | null> {
  return findUp(from, gitRoot, (dir) => join(dir, "node_modules", ".bin", bin), isExecutable);
}

/** A package installed in the repo, looked for from `from` up to `gitRoot`. Returns its folder. */
export async function locatePackageInRepo(name: string, from: string, gitRoot: string): Promise<string | null> {
  const manifest = await findUp(from, gitRoot, (dir) => join(dir, "node_modules", name, "package.json"), isReadable);
  return manifest === null ? null : dirname(manifest);
}

/** The first `candidate(dir)` that passes `test`, from `from` up to `top` (both included). */
export async function findUp(from: string, top: string, candidate: (dir: string) => string, test: (file: string) => Promise<boolean>): Promise<string | null> {
  const stop = resolve(top);
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    const file = candidate(dir);
    if (await test(file)) return file;
    const inside = relative(stop, dir);
    if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || dirname(dir) === dir) return null;
  }
}

/** What a program did. `error` is set when it could not start. */
export interface ToolRun {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

/** Runs a program and waits for it, without blocking pi. With `timeoutMs`, a program still running then is killed: its status is null. */
export function execTool(file: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv = process.env, timeoutMs?: number): Promise<ToolRun> {
  return new Promise((done) => {
    const child = spawn(file, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }) });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    const collect = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_OUTPUT_BYTES) into.push(chunk);
    };
    child.stdout.on("data", collect(out));
    child.stderr.on("data", collect(err));
    child.on("error", (error) => done({ status: null, stdout: "", stderr: "", error: error.message }));
    child.on("close", (status) =>
      done({ status, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") }),
    );
  });
}
