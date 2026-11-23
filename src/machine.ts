import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The oldest Node zita runs on. */
export const MIN_NODE = 24;

/** zita's package root, where its own tools are installed. */
const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** What kind of thing a tool check looks at. */
export type ToolKind = "runtime" | "git" | "pi" | "bundled" | "machine" | "key" | "test-runner";

/** One line of the tool check. */
export interface ToolCheck {
  kind: ToolKind;
  name: string;
  /** `unknown` when zita cannot tell, such as a project with no test runner it recognises. */
  state: "ok" | "missing" | "unknown";
  /** Where it was found, or what was found instead. */
  detail: string;
  /** How to install or set it. Empty when it is there. */
  install: string;
}

/** A tool zita brings in its own dependencies. Later tickets add the analysers here. */
export interface BundledTool {
  name: string;
  /** The binary name in zita's `node_modules/.bin`. */
  bin: string;
}

/** A tool that must be on the machine, with what needs it and how to install it. */
export interface MachineTool {
  name: string;
  bin: string;
  why: string;
  install: string;
}

/** The tools zita brings. None yet: the checks that use them come in later tickets. */
export const BUNDLED_TOOLS: readonly BundledTool[] = [];

/** The tools the machine must have. */
export const MACHINE_TOOLS: readonly MachineTool[] = [
  {
    name: "gitleaks",
    bin: "gitleaks",
    why: "scans staged changes for secrets (PRD-13)",
    install: "brew install gitleaks (or https://github.com/gitleaks/gitleaks#installing)",
  },
];

/** The environment variable that holds the model service key. */
export const MODEL_SERVICE_KEY = "TYPESAFE_API_KEY";

/** What the tool check reads from the machine. Tests pass their own. */
export interface Machine {
  env: NodeJS.ProcessEnv;
  nodeVersion: string;
  /** Where zita's own `node_modules/.bin` is. */
  bundledBin: string;
  /** The tools zita brings. */
  bundled: readonly BundledTool[];
}

export const thisMachine = (): Machine => ({
  env: process.env,
  nodeVersion: process.versions.node,
  bundledBin: join(PACKAGE_ROOT, "node_modules", ".bin"),
  bundled: BUNDLED_TOOLS,
});

async function isExecutable(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK);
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

const ok = (kind: ToolKind, name: string, detail: string): ToolCheck => ({ kind, name, state: "ok", detail, install: "" });
const missing = (kind: ToolKind, name: string, detail: string, install: string): ToolCheck => ({
  kind,
  name,
  state: "missing",
  detail,
  install,
});

const unknown = (kind: ToolKind, name: string, detail: string): ToolCheck => ({ kind, name, state: "unknown", detail, install: "" });

function checkRuntime(version: string): ToolCheck {
  const major = Number(version.split(".")[0]);
  const name = `Node ${String(MIN_NODE)} or later`;
  if (major >= MIN_NODE) return ok("runtime", name, `Node ${version}`);
  return missing("runtime", name, `Node ${version}`, `nvm install ${String(MIN_NODE)} (or https://nodejs.org)`);
}

async function checkOnPath(kind: ToolKind, name: string, bin: string, env: NodeJS.ProcessEnv, install: string, why = "") {
  const found = await which(bin, env);
  if (found !== null) return ok(kind, name, found);
  return missing(kind, name, why === "" ? "not on PATH" : `not on PATH; ${why}`, install);
}

/** A test runner zita recognises, by the package that provides it. */
const NODE_RUNNERS = ["vitest", "jest", "mocha", "ava"] as const;

/** The package manager a project uses, from its lockfile. */
async function installCommand(root: string): Promise<string> {
  const locks: [string, string][] = [
    ["bun.lock", "bun install"],
    ["bun.lockb", "bun install"],
    ["pnpm-lock.yaml", "pnpm install"],
    ["yarn.lock", "yarn install"],
  ];
  for (const [file, command] of locks) {
    try {
      await access(join(root, file));
      return command;
    } catch {
      // Not this one.
    }
  }
  return "npm install";
}

async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * The test runner of one project and whether it can run. A project is its
 * root folder; until the role map lists projects, the git root is the only one.
 */
export async function checkTestRunner(root: string, env: NodeJS.ProcessEnv): Promise<ToolCheck> {
  const name = `test runner of ${root}`;
  const pkgText = await readText(join(root, "package.json"));
  if (pkgText !== null) {
    let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; scripts?: Record<string, string> };
    try {
      pkg = JSON.parse(pkgText) as typeof pkg;
    } catch {
      return unknown("test-runner", name, "package.json is not valid JSON");
    }
    const declared = { ...pkg.dependencies, ...pkg.devDependencies };
    const script = pkg.scripts?.["test"] ?? "";
    const runner =
      NODE_RUNNERS.find((candidate) => Object.hasOwn(declared, candidate)) ??
      NODE_RUNNERS.find((candidate) => new RegExp(`(^|\\s)${candidate}(\\s|$)`).test(script));
    if (runner === undefined) {
      const detail = script === "" ? "no test runner found in package.json" : `scripts.test is "${script}", a runner zita does not recognise`;
      return unknown("test-runner", name, detail);
    }
    const local = join(root, "node_modules", ".bin", runner);
    if (await isExecutable(local)) return ok("test-runner", `${runner} (${root})`, local);
    return missing("test-runner", `${runner} (${root})`, "declared but not installed", `cd ${root} && ${await installCommand(root)}`);
  }
  const python = [await readText(join(root, "pyproject.toml")), await readText(join(root, "pytest.ini")), await readText(join(root, "setup.cfg"))];
  if (python.some((text) => text !== null && text.includes("pytest"))) {
    return checkOnPath("test-runner", `pytest (${root})`, "pytest", env, "pip install pytest");
  }
  return unknown("test-runner", name, "no package.json or pytest setup found");
}

/**
 * The tool check: the runtime, git, pi, the tools zita brings, the tools the
 * machine must have, the model service key and each project's test runner.
 * Reads only; runs nothing.
 */
export async function checkTools(projects: readonly string[], machine: Machine = thisMachine()): Promise<ToolCheck[]> {
  const { env } = machine;
  const checks: ToolCheck[] = [
    checkRuntime(machine.nodeVersion),
    await checkOnPath("git", "git", "git", env, "brew install git (or https://git-scm.com/downloads)"),
    await checkOnPath("pi", "pi", "pi", env, "npm install -g @earendil-works/pi-coding-agent"),
  ];
  for (const tool of machine.bundled) {
    const file = join(machine.bundledBin, tool.bin);
    checks.push(
      (await isExecutable(file))
        ? ok("bundled", tool.name, file)
        : missing("bundled", tool.name, "not in zita's dependencies", `reinstall zita: pi install ${PACKAGE_ROOT}`),
    );
  }
  for (const tool of MACHINE_TOOLS) checks.push(await checkOnPath("machine", tool.name, tool.bin, env, tool.install, tool.why));
  checks.push(
    env[MODEL_SERVICE_KEY]
      ? ok("key", MODEL_SERVICE_KEY, "set")
      : missing(
          "key",
          MODEL_SERVICE_KEY,
          "not set; reviews still run, but only exact duplicate findings are filtered",
          `export ${MODEL_SERVICE_KEY}=<key> before starting pi`,
        ),
  );
  for (const root of projects) checks.push(await checkTestRunner(root, env));
  return checks;
}

/** The tool check as text: what is missing first, with how to install each, then what is there. */
export function describeTools(checks: readonly ToolCheck[]): string {
  const missingOnes = checks.filter((check) => check.state === "missing");
  const unclear = checks.filter((check) => check.state === "unknown");
  const present = checks.filter((check) => check.state === "ok");
  const lines: string[] = [];
  if (missingOnes.length === 0) lines.push("Nothing is missing.");
  else {
    lines.push(`Missing (${String(missingOnes.length)}):`);
    for (const check of missingOnes) lines.push(`- ${check.name}: ${check.detail}. Install: ${check.install}`);
  }
  if (unclear.length > 0) {
    lines.push("", "Could not tell:");
    for (const check of unclear) lines.push(`- ${check.name}: ${check.detail}`);
  }
  if (present.length > 0) {
    lines.push("", "Present:");
    for (const check of present) lines.push(`- ${check.name}: ${check.detail}`);
  }
  return lines.join("\n");
}
