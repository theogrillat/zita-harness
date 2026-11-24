/**
 * What a role map does to a repo, shown before it is agreed: for each project
 * and role, how many files play it and a few examples; the files left with no
 * role; the roles no project maps and the checks that turns off.
 *
 * `zita roles <file>` prints it for a proposed map or for `.zita/roles.json`,
 * and the `align-harness` skill shows it to the developer before the map is
 * written.
 */
import { findCheck } from "./checks.ts";
import { CODE_SCANS } from "./code-scans/run.ts";
import { JUDGED_CHECKS } from "./judged/run.ts";
import { lintRoleNotMapped, type LintSet } from "./lint.ts";
import type { ReviewerConfig } from "./reviews/reviewers.ts";
import { roleNotMapped } from "./reviews/reviewers.ts";
import { isUnread, placeOf, ROLE_IDS, unmappedRoles, type Placement, type Role, type RoleMap, type RoleScope } from "./roles.ts";
import { ruleRoleNotMapped, type RuleSet } from "./rules.ts";
import { TURN_END_CHECKS } from "./turn-end/run.ts";

/** Examples shown per role. */
export const EXAMPLES_PER_ROLE = 3;
/** Feature names shown per project. */
const FEATURES_SHOWN = 12;
/** Files with no role listed per project, and folders listed outside every project. */
const UNPLACED_SHOWN = 25;

/** The repo's own enforcers that read roles. Each is `null` when it is not there or does not load. */
export interface RepoEnforcers {
  reviewers: readonly ReviewerConfig[] | null;
  rules: RuleSet | null;
  lint: LintSet | null;
}

const plural = (count: number, one: string, many = `${one}s`) => `${String(count)} ${count === 1 ? one : many}`;

function scopeText(scope: RoleScope): string {
  const include = scope.include.join(", ");
  return scope.exclude.length > 0 ? `${include}  except ${scope.exclude.join(", ")}` : include;
}

/** Up to `count` items spread over the sorted list: the first, the last and some in between. */
export function spread<T>(items: readonly T[], count: number): T[] {
  if (items.length <= count) return [...items];
  if (count === 1) return [items[0]!];
  const picked: T[] = [];
  for (let index = 0; index < count; index += 1) picked.push(items[Math.round((index * (items.length - 1)) / (count - 1))]!);
  return picked;
}

/** Examples for one role: one file per feature first when the role captures features, so they show the spread. */
function examplesOf(files: readonly { file: string; placement: Placement }[]): string[] {
  const byFeature = new Map<string, string>();
  for (const { file, placement } of files) if (placement.feature !== null && !byFeature.has(placement.feature)) byFeature.set(placement.feature, file);
  if (byFeature.size > 1) return spread([...byFeature.values()], EXAMPLES_PER_ROLE);
  return spread(
    files.map(({ file }) => file),
    EXAMPLES_PER_ROLE,
  );
}

function limited(lines: readonly string[], shown: number, indent: string): string[] {
  if (lines.length <= shown) return lines.map((line) => `${indent}${line}`);
  return [...lines.slice(0, shown).map((line) => `${indent}${line}`), `${indent}... and ${String(lines.length - shown)} more`];
}

/**
 * Files outside every project, counted per folder: the shallowest folder that
 * holds no project root. A file beside a project root's folders (an app's
 * config, say) counts as itself.
 */
function outsideGroups(files: readonly string[], roots: readonly string[]): string[] {
  const holdsRoot = (folder: string) => roots.some((root) => root === "." || root.startsWith(folder));
  const groups = new Map<string, number>();
  for (const file of files) {
    const parts = file.split("/");
    let key = file;
    for (let depth = 1; depth < parts.length; depth += 1) {
      const folder = `${parts.slice(0, depth).join("/")}/`;
      if (!holdsRoot(folder)) {
        key = folder;
        break;
      }
    }
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([key, count]) => (key.endsWith("/") ? `${key} (${plural(count, "file")})` : key));
}

const checkName = (id: string) => `${id} ${findCheck(id)?.name ?? ""}`.trimEnd();

/**
 * What stops running while the map leaves some roles unmapped, with the roles
 * each one waits for. zita's own checks first, then the repo's reviewers,
 * rules and lint rules, whatever their status: statuses come later.
 */
export function switchedOff(map: RoleMap, enforcers: RepoEnforcers): string[] {
  const lines: string[] = [];
  const builtIn = [
    ...TURN_END_CHECKS.map((check) => ({ id: check.id, kind: "turn-end check", roles: check.roles })),
    ...CODE_SCANS.map((scan) => ({ id: scan.id, kind: "code scan", roles: scan.roles })),
    ...JUDGED_CHECKS.map((check) => ({ id: check.id, kind: "judged check", roles: check.roles })),
  ];
  for (const check of builtIn) {
    const missing = unmappedRoles(map, check.roles);
    if (missing.length > 0) lines.push(`${checkName(check.id)} (${check.kind}): needs ${missing.join(", ")}`);
  }
  for (const [index, reviewer] of (enforcers.reviewers ?? []).entries()) {
    if (roleNotMapped(reviewer, map))
      lines.push(`reviewer ${reviewer.name ?? `#${String(index + 1)}`} (${reviewer.checks.join(", ")}): needs one of ${reviewer.roles.join(", ")}`);
  }
  for (const rule of enforcers.rules?.rules ?? []) {
    if (ruleRoleNotMapped(rule, map)) lines.push(`rule ${rule.id} (${rule.check.id}): needs one of ${rule.roles.join(", ")}`);
  }
  for (const rule of enforcers.lint?.rules ?? []) {
    if (lintRoleNotMapped(rule, map)) lines.push(`lint ${rule.name} (${rule.check.id}): needs ${rule.roles === null ? "any role" : `one of ${rule.roles.join(", ")}`}`);
  }
  return lines;
}

/**
 * The preview of `map` over `files`, paths relative to the map's base. A map
 * with a problem maps nothing: the preview says why and shows nothing else.
 */
export function previewRoleMap(map: RoleMap, files: readonly string[], enforcers: RepoEnforcers): string[] {
  if (map.problem === "missing") return [`${map.file} does not exist.`];
  if (map.problem !== null) return [`${map.file} is invalid: ${map.problem}`, "It maps no role. Fix it and run this again."];

  const placed = [...files].sort().map((file) => ({ file, placement: placeOf(map, file) }));
  const lines = [`Role map from ${map.file}, read over ${plural(files.length, "file")} under ${map.base} (git's files, .zita/ left out).`];

  for (const project of map.projects) {
    const own = placed.filter(({ placement }) => placement.project === project.name);
    const idle = own.filter(({ placement }) => placement.roles.size === 0);
    lines.push("", `Project ${project.name} (${project.root}): ${plural(own.length, "file")}, ${String(idle.length)} play no role.`);
    for (const role of ROLE_IDS) {
      const scope = project.roles[role];
      if (scope === undefined) continue;
      const playing = own.filter(({ placement }) => placement.roles.has(role));
      lines.push(`  ${role}: ${scopeText(scope)}`);
      if (playing.length === 0) {
        lines.push("    matches no file");
        continue;
      }
      const features = [...new Set(playing.flatMap(({ placement }) => (placement.feature === null ? [] : [placement.feature])))].sort();
      const named = role === "feature" || role === "wire-types" ? features : [];
      const featureText = named.length === 0 ? "" : `, ${plural(named.length, "feature")}: ${named.slice(0, FEATURES_SHOWN).join(", ")}${named.length > FEATURES_SHOWN ? ", ..." : ""}`;
      lines.push(`    ${plural(playing.length, "file")}${featureText}`);
      for (const example of examplesOf(playing)) lines.push(`    e.g. ${example}`);
    }
    if (idle.length > 0) {
      lines.push(`  No role (${String(idle.length)}): every role-based check skips these, and FEA-8 flags each one a change touches.`);
      lines.push(...limited(idle.map(({ file }) => file), UNPLACED_SHOWN, "    "));
    }
  }

  if (map.unread.length > 0) {
    const unread = placed.filter(({ file }) => isUnread(map, file)).map(({ file }) => file);
    lines.push("", `Read by no check: ${map.unread.join(", ")} (${plural(unread.length, "file")}). They play no role, and no check reads or reports on them.`);
    lines.push(...limited(unread, UNPLACED_SHOWN, "  "));
  }

  const outside = placed.filter(({ file, placement }) => placement.project === null && !isUnread(map, file)).map(({ file }) => file);
  lines.push("", `In no project (${String(outside.length)}): no role-based check reads these.`);
  lines.push(...limited(outsideGroups(outside, map.projects.map((project) => `${project.root}/`)), UNPLACED_SHOWN, "  "));

  const unmapped: Role[] = ROLE_IDS.filter((role) => !map.mapped.has(role));
  lines.push("");
  if (unmapped.length === 0) {
    lines.push("Every role is mapped: no check is off for a missing role.");
    return lines;
  }
  lines.push(`Not mapped: ${unmapped.join(", ")}.`);
  const off = switchedOff(map, enforcers);
  if (off.length === 0) lines.push("No check is off for that.");
  else lines.push(`Off while ${unmapped.length === 1 ? "it stays" : "they stay"} unmapped (role not mapped):`, ...off.map((line) => `- ${line}`));
  return lines;
}
