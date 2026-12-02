import type { RoleMap } from "./roles.ts";
import { STACK_FILE, type Stack } from "./stack.ts";
import { locateProgram, NO_TEST_COMMAND, testProjects } from "./turn-end/test-runner.ts";
import { BUNDLED_TOOLS, locateBundled, MACHINE_TOOLS, PACKAGE_ROOT, which, type BundledTool } from "./tools.ts";
import { locateTypeCommands } from "./type-command.ts";
import { TOOL_MISSING } from "./turn-end/findings.ts";

export { which } from "./tools.ts";

/** The oldest Node zita runs on. */
export const MIN_NODE = 24;

/** What kind of thing a tool check looks at. */
export type ToolKind = "runtime" | "git" | "pi" | "bundled" | "machine" | "key" | "test-runner" | "type-checker";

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

/** The environment variable that holds the model service key. */
export const MODEL_SERVICE_KEY = "TYPESAFE_API_KEY";

/** What the tool check reads from the machine. Tests pass their own. */
export interface Machine {
  env: NodeJS.ProcessEnv;
  nodeVersion: string;
  /** Where zita's own dependencies are looked for, up through each `node_modules`. */
  packageRoot: string;
  /** The tools zita brings. */
  bundled: readonly BundledTool[];
}

export const thisMachine = (): Machine => ({
  env: process.env,
  nodeVersion: process.versions.node,
  packageRoot: PACKAGE_ROOT,
  bundled: BUNDLED_TOOLS,
});

const ok = (kind: ToolKind, name: string, detail: string): ToolCheck => ({ kind, name, state: "ok", detail, install: "" });
const missing = (kind: ToolKind, name: string, detail: string, install: string): ToolCheck => ({
  kind,
  name,
  state: "missing",
  detail,
  install,
});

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

/**
 * The test commands `.zita/stack.json` gives per project, and whether each
 * program can be found. With none set, what to set: zita names no test runner.
 */
export async function checkTestCommands(base: string, stack: Stack, roles: RoleMap, env: NodeJS.ProcessEnv): Promise<ToolCheck[]> {
  const projects = testProjects({ stack, roles });
  if (projects.length === 0) return [missing("test-runner", "test command", `${NO_TEST_COMMAND.reason}, so zita runs no tests`, "write it in .zita/stack.json")];
  const checks: ToolCheck[] = [];
  for (const project of projects)
    for (const [label, args] of [["command", project.tests.command], ["related", project.tests.related]] as const) {
      if (args === undefined) continue;
      const name = `tests.${label} of ${project.name}`;
      const program = await locateProgram(base, project, args, env);
      checks.push("path" in program ? ok("test-runner", name, `${args.join(" ")} (${program.path})`) : missing("test-runner", name, program.missing, `install it, or fix it in .zita/${STACK_FILE}`));
    }
  return checks;
}

/**
 * The type commands `.zita/stack.json` gives per project, and whether each
 * program can be found. A project with none is not listed: `/zita status`
 * says which setting is missing.
 */
async function checkTypeCommands(base: string, stack: Stack, roles: RoleMap, env: NodeJS.ProcessEnv): Promise<ToolCheck[]> {
  return (await locateTypeCommands({ base, stack, roles, env })).flatMap((command): ToolCheck[] => {
    if (command.kind === "ready") return [ok("type-checker", `types.command of ${command.project.name}`, `${command.project.args.join(" ")} (${command.program})`)];
    return command.off.tag === TOOL_MISSING ? [missing("type-checker", `types.command of ${command.name}`, command.off.reason, `install it, or fix it in .zita/${STACK_FILE}`)] : [];
  });
}

/**
 * The tool check: the runtime, git, pi, the tools zita brings, the tools the
 * machine must have, the model service key, and the repo's test and type
 * commands. Reads only; runs nothing.
 */
export async function checkTools(tests: { base: string; stack: Stack; roles: RoleMap }, machine: Machine = thisMachine()): Promise<ToolCheck[]> {
  const { env } = machine;
  const checks: ToolCheck[] = [
    checkRuntime(machine.nodeVersion),
    await checkOnPath("git", "git", "git", env, "brew install git (or https://git-scm.com/downloads)"),
    await checkOnPath("pi", "pi", "pi", env, "npm install -g @earendil-works/pi-coding-agent"),
  ];
  for (const tool of machine.bundled) {
    const file = await locateBundled(tool, machine.packageRoot);
    checks.push(
      file !== null
        ? ok("bundled", tool.name, file)
        : missing("bundled", tool.name, `not in zita's dependencies; ${tool.why}`, `reinstall zita: pi install ${PACKAGE_ROOT}`),
    );
  }
  for (const tool of MACHINE_TOOLS) {
    const found = await tool.locate(env);
    checks.push(found !== null ? ok("machine", tool.name, found) : missing("machine", tool.name, `not found; ${tool.why}`, tool.install));
  }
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
  checks.push(...(await checkTestCommands(tests.base, tests.stack, tests.roles, env)));
  checks.push(...(await checkTypeCommands(tests.base, tests.stack, tests.roles, env)));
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
