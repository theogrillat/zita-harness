/**
 * zita's roles, and the repo's map from paths to them.
 *
 * zita's checks are written against a fixed list of roles. The repo's
 * `.zita/roles.json` lists its projects and, for each, the path patterns that
 * play each role. A file can play several roles. A file that plays none is
 * skipped by every role-based check, and a check that needs a role no project
 * maps is off. The map can also list paths no check reads at all, such as
 * generated or vendored files: those play no role and sit in no project.
 */
import { execFile } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { matchesGlob, normalizeRelative, validRelativeGlob } from "./globs.ts";

/** Every role zita defines, in the order `/zita status` lists them. A repo cannot add roles. */
export const ROLE_IDS = [
  "feature",
  "registry",
  "core",
  "platform",
  "action",
  "adapter",
  "domain",
  "edge",
  "wire-types",
  "ui-kit",
  "test",
] as const;

export type Role = (typeof ROLE_IDS)[number];

/** What each role means. Names no language, library or repo. */
export const ROLES: Readonly<Record<Role, string>> = {
  feature: "Code that belongs to one feature and to nothing else.",
  registry: "Where the features are plugged into the app: the lists that name them.",
  core: "Code an app's features share, which speaks the product.",
  platform: "Building blocks with no product knowledge.",
  action: "One use case, called by an entry point.",
  adapter: "Code that talks to an outside service, store or library and hands back the app's own types.",
  domain: "Pure rules and types: no input or output, no clock, no randomness.",
  edge: "Entry points: where outside input is parsed and handed to a use case.",
  "wire-types": "The types that cross the network.",
  "ui-kit": "Generic interface components that know nothing of the product.",
  test: "Tests.",
};

export function isRole(value: string): value is Role {
  return (ROLE_IDS as readonly string[]).includes(value);
}

/** The roles file's name inside a repo's `.zita/`. */
export const ROLES_FILE = "roles.json";

/** The segment a pattern uses to capture the feature's name. */
export const FEATURE_CAPTURE = "<feature>";

/** Any character that makes a glob segment a wildcard. */
const WILDCARD = /[*?[\]{}()!+@]/;

/** A pattern may hold `<feature>` once, inside a segment that has no other wildcard. */
function validRolePattern(value: string): boolean {
  const segments = value.split("/");
  const capturing = segments.filter((segment) => segment.includes(FEATURE_CAPTURE));
  if (value.split(FEATURE_CAPTURE).length > 2) return false;
  if (capturing.some((segment) => WILDCARD.test(segment.replace(FEATURE_CAPTURE, "")))) return false;
  return validRelativeGlob(value.replace(FEATURE_CAPTURE, "*")) && !/[<>]/.test(value.replace(FEATURE_CAPTURE, ""));
}

const PatternSchema = z.string().refine(validRolePattern, {
  message: `must be a nonempty project-relative POSIX glob with balanced syntax, holding ${FEATURE_CAPTURE} at most once`,
});
const RootSchema = z.string().refine((value) => value === "." || (validRelativeGlob(value) && !WILDCARD.test(value)), {
  message: 'must be "." or a relative folder path with no wildcard',
});
const ScopeSchema = z.strictObject({
  include: z.array(PatternSchema).min(1),
  exclude: z.array(PatternSchema).optional(),
});
const ProjectSchema = z.strictObject({
  name: z.string().refine((value) => value.trim() === value && value.length > 0 && !/\p{Cc}/u.test(value), {
    message: "must be nonempty without surrounding spaces",
  }),
  root: RootSchema,
  roles: z.partialRecord(z.enum(ROLE_IDS), ScopeSchema),
});

const UnreadSchema = z.string().refine(validRelativeGlob, {
  message: "must be a nonempty POSIX glob relative to the folder holding .zita/, with balanced syntax",
});

/** Strict schema for `.zita/roles.json`. Unknown keys and unknown roles are rejected. */
export const RoleMapSchema = z
  .strictObject({ projects: z.array(ProjectSchema), unread: z.array(UnreadSchema).optional() })
  .superRefine((data, ctx) => {
    const seen = { names: new Set<string>(), roots: new Set<string>() };
    data.projects.forEach((project, index) => {
      if (seen.names.has(project.name)) ctx.addIssue({ code: "custom", path: ["projects", index, "name"], message: `${project.name} names two projects` });
      if (seen.roots.has(project.root)) ctx.addIssue({ code: "custom", path: ["projects", index, "root"], message: `${project.root} is the root of two projects` });
      seen.names.add(project.name);
      seen.roots.add(project.root);
    });
  });

/** The paths that play one role in one project, relative to the project's root. */
export interface RoleScope {
  include: readonly string[];
  exclude: readonly string[];
}

export interface Project {
  name: string;
  /** The project's folder relative to the map's base, `.` for the base itself. */
  root: string;
  roles: Partial<Record<Role, RoleScope>>;
}

/** The repo's role map, read from `.zita/roles.json`. */
export interface RoleMap {
  file: string;
  /** The folder holding `.zita/`, through symlinks. Paths are matched relative to it. */
  base: string;
  /** `missing`, or why the file is invalid; with a problem, no role is mapped. `null` when it was read. */
  problem: string | null;
  projects: readonly Project[];
  /** The roles at least one project maps. */
  mapped: ReadonlySet<Role>;
  /**
   * Paths no check reads, relative to the base: generated or vendored files.
   * A file one of them matches plays no role, sits in no project, and no
   * check reports on it.
   */
  unread: readonly string[];
}

/** Where one file sits in the map. */
export interface Placement {
  /** The project holding the file: the one with the deepest root. `null` when it is in none. */
  project: string | null;
  roles: ReadonlySet<Role>;
  /** The feature's name, captured by a `<feature>` pattern; from the feature role first. */
  feature: string | null;
}

/** A role map from projects already checked, for `base`. */
export function roleMap(
  base: string,
  projects: readonly Project[],
  file = join(base, ".zita", ROLES_FILE),
  problem: string | null = null,
  unread: readonly string[] = [],
): RoleMap {
  const mapped = new Set<Role>();
  for (const project of projects) for (const role of ROLE_IDS) if (project.roles[role] !== undefined) mapped.add(role);
  return { file, base, problem, projects, mapped, unread };
}

/** Reads `<zitaDir>/roles.json`. Never throws: a missing or bad file maps no role. */
export function readRoleMap(zitaDir: string): Promise<RoleMap> {
  return readRoleMapFile(join(zitaDir, ROLES_FILE), zitaDir);
}

/**
 * Reads `file` as the role map of the repo whose `.zita/` is `zitaDir`,
 * through the same schema as `roles.json`: a proposed map is judged exactly
 * as the written one will be. Never throws: a missing or bad file maps no role.
 */
export async function readRoleMapFile(file: string, zitaDir: string): Promise<RoleMap> {
  let base = dirname(zitaDir);
  try {
    base = await realpath(base);
  } catch {
    // Keep the path as given; nothing under it will be read.
  }
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return roleMap(base, [], file, code === "ENOENT" ? "missing" : `cannot be read (${code ?? String(error)})`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return roleMap(base, [], file, `not valid JSON: ${(error as Error).message}`);
  }
  const parsed = RoleMapSchema.safeParse(data);
  if (!parsed.success) {
    const problem = parsed.error.issues
      .map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "(root)"}: ${issue.message}`)
      .join("; ");
    return roleMap(base, [], file, problem);
  }
  const projects = parsed.data.projects.map((project): Project => {
    const roles: Partial<Record<Role, RoleScope>> = {};
    for (const role of ROLE_IDS) {
      const scope = project.roles[role];
      if (scope !== undefined) roles[role] = { include: scope.include, exclude: scope.exclude ?? [] };
    }
    return { name: project.name, root: project.root, roles };
  });
  return roleMap(base, projects, file, null, parsed.data.unread ?? []);
}

/** The one warning shown at session start when `roles.json` exists but is invalid, or `null`. */
export function roleMapWarning(map: RoleMap): string | null {
  if (map.problem === null || map.problem === "missing") return null;
  return `zita: ${map.file} is invalid: ${map.problem}. No role is mapped, so every role-based check is off. /zita status shows the map.`;
}

/** Whether glob segments can match zero path segments. */
const matchesNothing = (segments: readonly string[]) => segments.every((segment) => segment === "**");

function matchesSegments(file: readonly string[], glob: readonly string[]): boolean {
  if (file.length === 0 || glob.length === 0) return file.length === 0 && matchesNothing(glob);
  return matchesGlob(file.join("/"), glob.join("/"));
}

/** Whether `file` matches `pattern`, and the feature name its `<feature>` segment captured. */
function matchPattern(file: string, pattern: string): { matched: boolean; feature: string | null } {
  if (!pattern.includes(FEATURE_CAPTURE)) return { matched: matchesGlob(file, pattern), feature: null };
  if (!matchesGlob(file, pattern.replace(FEATURE_CAPTURE, "*"))) return { matched: false, feature: null };
  const glob = pattern.split("/");
  const at = glob.findIndex((segment) => segment.includes(FEATURE_CAPTURE));
  const [before, after] = glob[at]!.split(FEATURE_CAPTURE) as [string, string];
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const segment = new RegExp(`^${escape(before)}(.+)${escape(after)}$`);
  const parts = file.split("/");
  for (let index = 0; index < parts.length; index += 1) {
    const name = segment.exec(parts[index]!)?.[1];
    if (name === undefined) continue;
    if (matchesSegments(parts.slice(0, index), glob.slice(0, at)) && matchesSegments(parts.slice(index + 1), glob.slice(at + 1))) {
      return { matched: true, feature: name };
    }
  }
  return { matched: true, feature: null };
}

/** The part of `file` inside `root`, or `null` when it is outside. */
function inside(file: string, root: string): string | null {
  if (root === ".") return file;
  return file.startsWith(`${root}/`) ? file.slice(root.length + 1) : null;
}

const NOWHERE: Placement = { project: null, roles: new Set(), feature: null };

/** Whether `file`, relative to the map's base, is on the map's list of paths no check reads. */
export function isUnread(map: RoleMap, file: string): boolean {
  if (map.unread.length === 0) return false;
  const normalized = normalizeRelative(file);
  return normalized !== null && map.unread.some((pattern) => matchesGlob(normalized, pattern));
}

/**
 * Where `file`, relative to the map's base, sits: its project, the roles it
 * plays and its feature. A file no check reads sits nowhere.
 */
export function placeOf(map: RoleMap, file: string): Placement {
  const normalized = normalizeRelative(file);
  if (normalized === null || isUnread(map, normalized)) return NOWHERE;
  const depth = (root: string) => (root === "." ? 0 : root.split("/").length);
  let holder: { project: Project; path: string } | null = null;
  for (const project of map.projects) {
    const path = inside(normalized, project.root);
    if (path === null) continue;
    if (holder === null || depth(project.root) > depth(holder.project.root)) holder = { project, path };
  }
  if (holder === null) return NOWHERE;
  const roles = new Set<Role>();
  let feature: string | null = null;
  for (const role of ROLE_IDS) {
    const scope = holder.project.roles[role];
    if (scope === undefined) continue;
    const included = scope.include.map((pattern) => matchPattern(holder.path, pattern)).find((match) => match.matched);
    if (included === undefined) continue;
    if (scope.exclude.some((pattern) => matchPattern(holder.path, pattern).matched)) continue;
    roles.add(role);
    if (feature === null) feature = included.feature;
  }
  return { project: holder.project.name, roles, feature };
}

/** The roles in `needed` that no project maps. A check that needs one of them is off: "role not mapped". */
export function unmappedRoles(map: RoleMap, needed: readonly Role[]): Role[] {
  return needed.filter((role) => !map.mapped.has(role));
}

const run = promisify(execFile);

/** The files under the map's base that git tracks or would track, `.zita/` left out. Empty when git fails. */
export async function listRepoFiles(base: string): Promise<string[]> {
  try {
    const { stdout } = await run("git", ["-C", base, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      maxBuffer: 64 * 1024 * 1024,
    });
    return [...new Set(stdout.split("\0"))].filter((file) => file !== "" && !file.startsWith(".zita/"));
  } catch {
    return [];
  }
}
