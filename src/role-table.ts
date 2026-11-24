import { isUnread, placeOf, ROLE_IDS, type RoleMap, type RoleScope } from "./roles.ts";

const plural = (count: number, one: string, many = `${one}s`) => `${String(count)} ${count === 1 ? one : many}`;

function scopeText(scope: RoleScope): string {
  const include = scope.include.join(", ");
  return scope.exclude.length > 0 ? `${include}  except ${scope.exclude.join(", ")}` : include;
}

/**
 * The role map as `/zita status` shows it: each project with the patterns of
 * each role it maps, the roles no project maps, the paths no check reads and
 * how many of `files` they match, then how many of `files` (relative to the
 * map's base) play no role.
 */
export function describeRoleMap(map: RoleMap, files: readonly string[]): string[] {
  const lines: string[] = [];
  if (map.problem === "missing") lines.push(`No ${map.file}: no role is mapped.`);
  else if (map.problem !== null) lines.push(`${map.file} is invalid: ${map.problem}. No role is mapped.`);
  else lines.push(`Roles from ${map.file}`);

  const placements = files.map((file) => placeOf(map, file));
  const width = Math.max(...ROLE_IDS.map((role) => role.length));
  for (const project of map.projects) {
    const own = placements.filter((placement) => placement.project === project.name);
    const idle = own.filter((placement) => placement.roles.size === 0).length;
    lines.push(`project ${project.name} (${project.root}): ${plural(own.length, "file")}, ${String(idle)} play no role`);
    for (const role of ROLE_IDS) {
      const scope = project.roles[role];
      if (scope !== undefined) lines.push(`  ${role.padEnd(width)}  ${scopeText(scope)}`);
    }
  }

  const unmapped = ROLE_IDS.filter((role) => !map.mapped.has(role));
  if (unmapped.length > 0) {
    lines.push(`Not mapped: ${unmapped.join(", ")}. A check that needs only these is off: role not mapped.`);
  }
  const unread = files.filter((file) => isUnread(map, file)).length;
  if (map.unread.length > 0) {
    lines.push(`Read by no check: ${map.unread.join(", ")} (${plural(unread, "file")}). These play no role and no check reports on them.`);
  }
  const none = placements.filter((placement) => placement.roles.size === 0).length;
  const outside = placements.filter((placement) => placement.project === null).length - unread;
  const unreadText = map.unread.length > 0 ? `, ${String(unread)} read by no check` : "";
  lines.push(`${plural(files.length, "file")}: ${String(none)} play no role (${String(outside)} in no project${unreadText}).`);
  return lines;
}
