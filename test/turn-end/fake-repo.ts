import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROLE_IDS, RoleMapSchema, roleMap, type Project, type RoleMap, type RoleScope, type Role } from "../../src/roles.ts";
import { layoutOf, type Layout } from "../../src/turn-end/layout.ts";
import type { ChangedFile, DiffLine, Repo } from "../../src/turn-end/repo.ts";

type Files = Readonly<Record<string, string>>;

/** The lines of a file, or none when that side of the tree does not have it. */
function linesOf(content: string | undefined): string[] {
  return content === undefined ? [] : content.split("\n");
}

function linesOnlyIn(path: string, from: string | undefined, other: string | undefined): DiffLine[] {
  const otherLines = new Set(linesOf(other));
  return linesOf(from)
    .map((text, index) => ({ path, line: index + 1, text }))
    .filter((diffLine) => !otherLines.has(diffLine.text));
}

/**
 * Check seam: a repository built from the files at the base commit and the
 * files in the working tree. A line counts as added when the base version of
 * its file does not contain it, and as removed the other way round.
 */
export function fakeRepo(tree: { base?: Files; head: Files }): Repo {
  const base = tree.base ?? {};
  const head = tree.head;
  const paths = [...new Set([...Object.keys(base), ...Object.keys(head)])];
  const addedLines = paths.flatMap((path) => linesOnlyIn(path, head[path], base[path]));
  const removedLines = paths.flatMap((path) => linesOnlyIn(path, base[path], head[path]));
  const count = (diffLines: readonly DiffLine[], path: string): number => diffLines.filter((diffLine) => diffLine.path === path).length;
  const kindOf = (path: string): ChangedFile["kind"] => {
    if (!(path in base)) return "added";
    return path in head ? "modified" : "deleted";
  };
  return {
    files: Object.keys(head),
    filesAtBase: Object.keys(base),
    changedFiles: paths
      .filter((path) => base[path] !== head[path])
      .map((path) => ({ path, kind: kindOf(path), added: count(addedLines, path), deleted: count(removedLines, path) })),
    addedLines,
    removedLines,
    read: (path) => head[path] ?? null,
    readAtBase: (path) => base[path] ?? null,
  };
}

/** A role map from `projects` as `.zita/roles.json` would list them. They must be valid. */
export function mapOf(projects: unknown): RoleMap {
  const parsed = RoleMapSchema.parse({ projects });
  return roleMap(
    "/repo",
    parsed.projects.map((project): Project => {
      const roles: Partial<Record<Role, RoleScope>> = {};
      for (const role of ROLE_IDS) {
        const scope = project.roles[role];
        if (scope !== undefined) roles[role] = { include: scope.include, exclude: scope.exclude ?? [] };
      }
      return { name: project.name, root: project.root, roles };
    }),
  );
}

/** pigen's role map, from the fixture that maps its layout onto zita's roles. */
export function pigenMap(): RoleMap {
  const text = readFileSync(join(import.meta.dirname, "..", "fixtures", "pigen", ".zita", "roles.json"), "utf8");
  return mapOf((JSON.parse(text) as { projects: unknown }).projects);
}

/** The layout the checks read pigen's paths through. */
export function pigen(): Layout {
  return layoutOf(pigenMap());
}
