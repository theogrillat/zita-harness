import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { repoHome } from "./home.ts";

/** A skill zita ships: its name and description. Its paradigm is `paradigms/<name>.md` in the package. */
export interface SkillDefinition {
  name: string;
  description: string;
  /** Only a person starts it: pi hides it from the model, and `/skill:<name>` still works. */
  personOnly?: boolean;
}

/** Every skill zita serves. */
export const SKILLS: readonly SkillDefinition[] = [
  {
    name: "choose-the-right-state",
    description:
      "Use when deciding where a piece of state lives or who owns it; adding local or shared state; " +
      "copying a value from the server, the address or an input; tracking loading, error and data; " +
      "modelling several flags or optional fields; branching on a set of states; writing an optimistic " +
      "update; or starting a listener, timer or subscription. Also for sync bugs: a value that drifts, " +
      "goes stale after a link or a refresh, or a handler that outlives its owner.",
  },
  {
    name: "design-doctrine",
    description:
      "Use when choosing between designs, proposing or reviewing a refactor, deciding what the client decides and " +
      "what the server decides, about to add a layer, interface, wrapper, helper, option or abstraction \"for later\", " +
      "about to write a helper that may already exist, or adding a new path next to an old one.",
  },
  {
    name: "deep-modules",
    description:
      "Use when creating or reshaping a module, class, service, shared function or interface; when a file grows " +
      "hard to read or hard to name; when adding to shared code; when about to write a wrapper that forwards to " +
      "another object, a chain of type checks, a function with many parameters or a boolean mode flag, or a name " +
      "with \"and\", \"utils\", \"helper\" or \"manager\" in it.",
  },
  {
    name: "functional-core",
    description:
      "Use when writing or changing a rule that decides something (how events become what a screen shows, " +
      "ordering, grouping, naming, limits, validation), a value type or a closed set of variants, or any domain " +
      "code. Also use when about to read the clock, create an ID or draw a random value inside a rule, import a " +
      "framework or an outside service's client into domain code, or grow an action or a view that both decides " +
      "and coordinates.",
  },
  {
    name: "feature-slices",
    description:
      "Use when adding, changing or deleting a feature, a route or a registry line; when code imports from " +
      "another feature; when creating a file or folder and choosing the role it plays (feature, registry, shared " +
      "code); when deciding whether code moves into shared code; or when a file has no obvious place.",
  },
  {
    name: "testing",
    description:
      "Use when writing or changing a test (of an entry point, a screen or a domain rule), when adding a fake or a " +
      "fixture, or when deciding what a change needs tested. Load it before replacing a module or spying on a " +
      "function in a test, asserting that something was called, taking a snapshot, sharing mutable state between " +
      "tests, or importing an action or an entry point directly in a test.",
  },
  {
    name: "outside-services",
    description:
      "Use when calling a vendor's library, a model provider, a remote API, or the server and its event stream from " +
      "a client; when handling a token or a key; or when adding a dependency. Load it whenever you would otherwise " +
      "import a vendor outside an adapter, make a raw network call outside an adapter, write a retry loop, or make " +
      "an outside call that cannot be cancelled.",
  },
  {
    name: "server-use-case",
    description:
      "Use when writing or changing a server endpoint (a handler, its request and response schemas, an action, a " +
      "failure and its status, a log line) or anything about who may call the server. Load it before reaching an " +
      "adapter or domain code from a handler, throwing in an action, writing a catch-all, calling an action from " +
      "another, printing to the console, or putting a value inside a log message.",
  },
  {
    name: "frontend-dialect",
    description:
      "Use when writing, editing or reviewing UI code: a page, a view, a dialog, a notice, a style or the shared UI " +
      "kit. Load it whenever you would otherwise write a response type by hand, call a notice library directly, " +
      "open the browser's confirm box, write a colour value, put logic in a page file, edit a generated primitive, " +
      'or add a "helper" module. State and server data live in choose-the-right-state.',
  },
  {
    name: "quality-check",
    description:
      "Use when you are given a finding to fix, a message that points at a skill section, or a reviewer's finding " +
      "to accept or reject.",
  },
  {
    name: "skills-retrospective",
    description:
      "Use when the user asks for a skills retrospective. Turn recent check findings and learnings into skill " +
      "improvements, and purge stale learnings, with the user's approval at every step.",
    personOnly: true,
  },
];

/** Where the repo writes the applied part of a skill, relative to `.zita/`. */
export const appliedPath = (name: string) => join("skills", `${name}.md`);

/** The heading that opens the applied part in a served skill. */
export const APPLIED_HEADING = "## In this codebase";

/** pi rejects a skill whose description is longer than this. */
const MAX_DESCRIPTION = 1024;

const PARADIGMS_DIR = fileURLToPath(new URL("../paradigms/", import.meta.url));

/** A skill's paradigm, shipped in the package. The repo never changes it. */
export const paradigmFile = (name: string) => join(PARADIGMS_DIR, `${name}.md`);

/** The skill zita serves under `name`, or `undefined`. */
export const findSkill = (name: string) => SKILLS.find((skill) => skill.name === name);

/** The optional frontmatter of an applied file. Unknown keys are rejected. */
const AppliedFrontmatter = z.strictObject({
  triggers: z.string().trim().min(1).optional(),
});

/** A repo's applied part of a skill, read from `.zita/skills/<name>.md`. */
export type Applied =
  | { kind: "applied"; file: string; body: string; description: string }
  | { kind: "missing"; file: string }
  | { kind: "invalid"; file: string; problem: string };

export interface ServedSkill {
  name: string;
  /** The `SKILL.md` handed to pi. */
  file: string;
  applied: Applied;
}

/** zita's description, with the repo's trigger words after it. */
function describe(skill: SkillDefinition, triggers: string | undefined): string {
  return triggers === undefined ? skill.description : `${skill.description} In this codebase, also: ${triggers}`;
}

/** Reads a skill's applied part from `.zita/`. Never throws. */
export async function readApplied(zitaDir: string, skill: SkillDefinition): Promise<Applied> {
  const file = join(zitaDir, appliedPath(skill.name));
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { kind: "missing", file };
    return { kind: "invalid", file, problem: `cannot be read (${code ?? String(error)})` };
  }

  let parsed: { frontmatter: Record<string, unknown>; body: string };
  try {
    parsed = parseFrontmatter(text);
  } catch (error) {
    return { kind: "invalid", file, problem: `frontmatter is not valid YAML: ${(error as Error).message}` };
  }
  const frontmatter = AppliedFrontmatter.safeParse(parsed.frontmatter);
  if (!frontmatter.success) {
    const problem = frontmatter.error.issues
      .map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "(frontmatter)"}: ${issue.message}`)
      .join("; ");
    return { kind: "invalid", file, problem };
  }
  const body = parsed.body.trim();
  if (body === "") return { kind: "invalid", file, problem: "has no text after its frontmatter" };
  const description = describe(skill, frontmatter.data.triggers);
  if (description.length > MAX_DESCRIPTION) {
    return { kind: "invalid", file, problem: `triggers make the description longer than ${MAX_DESCRIPTION} characters` };
  }
  return { kind: "applied", file, body, description };
}

/**
 * The text of a served skill: frontmatter, the paradigm, then "In this codebase"
 * and the applied part. Without an applied part, the paradigm alone.
 */
export function composeSkill(skill: SkillDefinition, paradigm: string, applied: Applied): string {
  const description = applied.kind === "applied" ? applied.description : skill.description;
  const lines = ["---", `name: ${skill.name}`, `description: ${JSON.stringify(description)}`];
  if (skill.personOnly === true) lines.push("disable-model-invocation: true");
  lines.push("---", "", paradigm.trim(), "");
  if (applied.kind === "applied") {
    lines.push(
      APPLIED_HEADING,
      "",
      "> How the paradigm above is carried out in this codebase. If this part and the paradigm disagree, the paradigm wins.",
      "",
      applied.body,
      "",
    );
  }
  return lines.join("\n");
}

async function writeIfChanged(file: string, content: string): Promise<void> {
  try {
    if ((await readFile(file, "utf8")) === content) return;
  } catch {
    // Not built yet.
  }
  await writeFile(file, content);
}

/**
 * Builds every skill zita serves for one repo, in `<repoHome>/skills/`, and
 * returns where each one is. Runs on every session start and reload, so a
 * change to `.zita/` or to zita shows after a reload. Writes nothing in the repo.
 */
export async function buildSkills(gitRoot: string, zitaDir: string): Promise<ServedSkill[]> {
  const served: ServedSkill[] = [];
  for (const skill of SKILLS) {
    const paradigm = await readFile(paradigmFile(skill.name), "utf8");
    const applied = await readApplied(zitaDir, skill);
    const file = servedFile(gitRoot, skill.name);
    await mkdir(dirname(file), { recursive: true });
    await writeIfChanged(file, composeSkill(skill, paradigm, applied));
    served.push({ name: skill.name, file, applied });
  }
  return served;
}

/** Where zita builds a skill for one repo: `<repoHome>/skills/<name>/SKILL.md`. */
export function servedFile(gitRoot: string, name: string): string {
  return join(repoHome(gitRoot), "skills", name, "SKILL.md");
}

/** A skill pi loaded instead of zita's, because it has the same name and was found first. */
export interface Shadow {
  name: string;
  /** The `SKILL.md` pi kept. */
  by: string;
}

/**
 * The served skills that another skill of the same name hides. pi keeps the
 * first skill of a name it finds, and extension skills come last, so a user or
 * project skill named like one of zita's wins. `loaded` is pi's command list.
 */
export function findShadows(
  loaded: readonly { name: string; source: string; sourceInfo?: { path?: string } }[],
  served: readonly { name: string; file: string }[],
): Shadow[] {
  const shadows: Shadow[] = [];
  for (const skill of served) {
    const other = loaded.find((command) => command.source === "skill" && command.name === `skill:${skill.name}`);
    const by = other?.sourceInfo?.path;
    if (by !== undefined && resolve(by) !== resolve(skill.file)) shadows.push({ name: skill.name, by });
  }
  return shadows;
}
