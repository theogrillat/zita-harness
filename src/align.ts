import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { CONFIG_FILE } from "./config.ts";
import { readStack } from "./stack.ts";
import { ZITA_DIR } from "./locate.ts";
import { checkTools, describeTools, type Machine, thisMachine } from "./machine.ts";
import { readManifest } from "./manifest.ts";
import { writeOnboarding } from "./onboarding.ts";
import { readRoleMap } from "./roles.ts";
import { readApplied, SKILLS } from "./skills.ts";
import type { ZitaStatus } from "./status.ts";
import { readThresholds } from "./thresholds.ts";

/** The skill `/zita align-harness` starts. */
export const ALIGN_SKILL = "align-harness";

/** The skill's file, shipped in the package and never served to pi: only the command starts it. */
export const ALIGN_SKILL_FILE = fileURLToPath(new URL(`../skills/${ALIGN_SKILL}/SKILL.md`, import.meta.url));

/**
 * zita's command line, in the built package, whatever runs this module: from
 * `src/` under the tests, from `dist/` once installed.
 */
export const CLI_FILE = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** The shell command that runs zita's command line: this node, the built CLI, then `command`. */
const cliCommand = (command: string) => `${JSON.stringify(process.execPath)} ${JSON.stringify(CLI_FILE)} ${command}`;

/** The shell command the skill runs to preview a role map, ready to take the map's path. */
export const ROLES_COMMAND = cliCommand("roles");

/** The shell command the skill runs to preview a stack, ready to take the stack's path. */
export const STACK_COMMAND = cliCommand("stack");

/** The shell command the skill runs to preview check statuses, ready to take the manifest's path. */
export const STATUSES_COMMAND = cliCommand("statuses");

/** The shell command the skill runs to preview one skill's applied part, ready to take the skill's name and the proposal's folder. */
export const APPLIED_COMMAND = cliCommand("applied");

/** The shell command that runs every rule in `.zita/rules/` on its own fixtures. */
export const TEST_RULES_COMMAND = cliCommand("test-rules");

/** Rewrites the generated part of `<zitaDir>/onboarding.md` from `.zita/`, keeping the notes. */
export async function refreshOnboarding(zitaDir: string) {
  const roles = await readRoleMap(zitaDir);
  const manifest = await readManifest(zitaDir);
  const skills = [];
  for (const skill of SKILLS) skills.push({ name: skill.name, applied: await readApplied(zitaDir, skill) });
  return writeOnboarding(zitaDir, { roles, stack: await readStack(zitaDir, roles), manifest, skills, thresholds: await readThresholds(zitaDir) });
}

/** What `/zita align-harness` found and did before handing over to the skill. */
export type Alignment =
  | { ok: false; problem: string }
  | { ok: true; zitaDir: string; created: boolean; onboarding: { file: string; text: string }; tools: string; prompt: string };

/** The `.zita/` the alignment works in: the one found, or a new one at the git root. */
async function ensureZitaDir(status: Exclude<ZitaStatus, { state: "no-repo" }>): Promise<{ zitaDir: string; created: boolean }> {
  if (status.state !== "no-zita") return { zitaDir: status.zitaDir, created: false };
  const zitaDir = join(status.gitRoot, ZITA_DIR);
  await mkdir(zitaDir, { recursive: true });
  await writeFile(join(zitaDir, CONFIG_FILE), `${JSON.stringify({ version: 1 })}\n`);
  return { zitaDir, created: true };
}

/** The message that starts the skill, in the shape pi gives a `/skill:` command: the skill, then the request. */
async function composePrompt(args: string, tools: string, onboarding: { file: string; text: string }): Promise<string> {
  const { body } = parseFrontmatter(await readFile(ALIGN_SKILL_FILE, "utf8"));
  const request = [
    args === "" ? "Start the alignment of this repo." : `Start the alignment of this repo. The developer adds: ${args}`,
    "",
    "## Tool check",
    "",
    tools,
    "",
    "## The role-map preview",
    "",
    "Run it from the repo, with the map's path: it reads the map through the same schema as `.zita/roles.json` and writes nothing.",
    "",
    "```sh",
    `${ROLES_COMMAND} <map.json>`,
    "```",
    "",
    "## The stack preview",
    "",
    "Run it from the repo, with the stack's path: it reads the stack through the same schema as `.zita/stack.json`, against the projects of `.zita/roles.json`, and writes nothing. It shows each project's language, the compiler configs it is read with and how many files each includes, its compiler and its test commands, its manifests and the folders its packages are installed in, the lockfiles, the entries zita would ignore, and what is not set. It exits 1 while an entry would be ignored, a config or compiler it names cannot be read, or a manifest it lists is not a file of the repo.",
    "",
    "```sh",
    `${STACK_COMMAND} <stack.json>`,
    "```",
    "",
    "## The check-status preview",
    "",
    "Run it from the repo, with the manifest's path: it reads the manifest through the same schema as `.zita/checks.json`, shows each check ID beside the evidence, grouped by skill, and writes nothing. It exits 1 while `/zita status` would flag the manifest.",
    "",
    "```sh",
    `${STATUSES_COMMAND} <checks.json>`,
    "```",
    "",
    "## The applied-part preview",
    "",
    "Run it from the repo, with a skill's name and a folder shaped like `.zita/` that holds the proposal (leave the folder out to read `.zita/` itself): it shows the skill's paradigm, applied text, check IDs with their statuses and evidence, the reviewers, rules and lint rules on those IDs, runs each rule's fixtures, and shows where each rule and lint rule flags the repo's code today. It reads the role map from `.zita/`, writes nothing, and exits 1 while something in the folder would be refused, fail or be flagged.",
    "",
    "```sh",
    `${APPLIED_COMMAND} <skill> <proposal-dir>`,
    "```",
    "",
    "## The fixture command",
    "",
    "Run it from the repo once rules are written: it runs every rule in `.zita/rules/` on its own fixtures, and exits 1 when one fails or is refused.",
    "",
    "```sh",
    TEST_RULES_COMMAND,
    "```",
    "",
    `## ${onboarding.file}, as it is now`,
    "",
    "~~~~markdown",
    onboarding.text.trimEnd(),
    "~~~~",
  ].join("\n");
  const skill = `<skill name="${ALIGN_SKILL}" location="${ALIGN_SKILL_FILE}">\nReferences are relative to ${dirname(ALIGN_SKILL_FILE)}.\n\n${body.trim()}\n</skill>`;
  return `${skill}\n\n${request}`;
}

/**
 * Everything `/zita align-harness` does before the skill runs: creates
 * `.zita/` when there is none, rewrites the counts in `onboarding.md`, runs
 * the tool check, and composes the message that starts the skill.
 */
export async function prepareAlignment(status: ZitaStatus, args: string, machine: Machine = thisMachine()): Promise<Alignment> {
  if (status.state === "no-repo") return { ok: false, problem: `${status.cwd} is not inside a git repo, so there is nowhere to put .zita/.` };
  const { zitaDir, created } = await ensureZitaDir(status);
  const onboarding = await refreshOnboarding(zitaDir);
  const roles = await readRoleMap(zitaDir);
  const tools = describeTools(await checkTools({ base: dirname(zitaDir), stack: await readStack(zitaDir, roles), roles }, machine));
  const prompt = await composePrompt(args, tools, onboarding);
  return { ok: true, zitaDir, created, onboarding, tools, prompt };
}
