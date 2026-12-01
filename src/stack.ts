/**
 * The repo's stack, read from `.zita/stack.json`: what zita cannot guess
 * about a repo's projects (their language, their commands), keyed by the
 * role map's project names.
 *
 * `readStack` is the one reader. It never throws and never turns zita off:
 * a missing file gives no settings, an invalid one is named, and a bad entry
 * is flagged and ignored while the others hold.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { RoleMap } from "./roles.ts";

/** The stack file's name inside a repo's `.zita/`. */
export const STACK_FILE = "stack.json";

/** What to run to fill in a missing stack setting. */
export const STACK_STAGE = "run the stack stage of /zita align-harness";

// ---- projects.<p>.language (TECH-369) ----
/** The languages zita reads a project in. */
const LANGUAGES = ["typescript", "python"] as const;
export type Language = (typeof LANGUAGES)[number];
const LanguageSchema = z.enum(LANGUAGES, { error: () => `must be ${LANGUAGES.join(" or ")}` });
// ---- end projects.<p>.language ----

/** What one project of the role map says about itself. Other tickets add their keys here. */
export interface StackProject {
  language: Language | null;
}

/** The repo's stack settings, and what was wrong with them. */
export interface Stack {
  file: string;
  /** `missing`, or why the file is invalid; with a problem, no setting holds. `null` when it was read. */
  problem: string | null;
  /** The settings per role-map project, by name. */
  projects: ReadonlyMap<string, StackProject>;
  /** Entries flagged and ignored, each with why. */
  flags: readonly string[];
}

const FileSchema = z.object({
  version: z.literal(1, { error: () => "must be 1" }),
  projects: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
});

/** Reads `<zitaDir>/stack.json` against the role map's projects. Never throws. */
export async function readStack(zitaDir: string, roles: RoleMap): Promise<Stack> {
  const file = join(zitaDir, STACK_FILE);
  const empty = (problem: string): Stack => ({ file, problem, projects: new Map(), flags: [] });
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return empty(code === "ENOENT" ? "missing" : `cannot be read (${code ?? String(error)})`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return empty(`not valid JSON: ${(error as Error).message}`);
  }
  const parsed = FileSchema.safeParse(data);
  if (!parsed.success) return empty(parsed.error.issues.map((issue) => `${issue.path.join(".") || "file"}: ${issue.message}`).join("; "));
  const known = new Set(roles.projects.map((project) => project.name));
  const projects = new Map<string, StackProject>();
  const flags: string[] = [];
  for (const [name, entry] of Object.entries(parsed.data.projects ?? {})) {
    if (!known.has(name)) {
      flags.push(`projects.${name}: no project of that name in roles.json`);
      continue;
    }
    let language: Language | null = null;
    if (entry["language"] !== undefined) {
      const read = LanguageSchema.safeParse(entry["language"]);
      if (read.success) language = read.data;
      else flags.push(`projects.${name}.language: ${read.error.issues[0]?.message ?? "invalid"}`);
    }
    projects.set(name, { language });
  }
  return { file, problem: null, projects, flags };
}

/** Which projects a language's tools read: every one (no stack file), the named ones, or none, with why. */
export type LanguageScope = { kind: "every project" } | { kind: "projects"; names: ReadonlySet<string> } | { kind: "off"; reason: string };

/**
 * The projects `stack` says are in `language`. With no stack file, every
 * project is read; with an invalid one, or none in `language`, none is, and
 * the reason says why.
 */
export function projectsIn(stack: Stack, language: Language): LanguageScope {
  if (stack.problem === "missing") return { kind: "every project" };
  if (stack.problem !== null) return { kind: "off", reason: `${STACK_FILE} is invalid: ${stack.problem}` };
  const names = new Set([...stack.projects].filter(([, project]) => project.language === language).map(([name]) => name));
  return names.size > 0
    ? { kind: "projects", names }
    : { kind: "off", reason: `not set in .zita/${STACK_FILE}: no project's language is ${language} (${STACK_STAGE})` };
}
