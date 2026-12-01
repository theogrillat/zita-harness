import { named, type GitCheck } from "../findings.ts";
import type { Layout } from "../layout.ts";

/** Roles whose tests reach a feature's inside, not its front door. */
const INSIDE = ["domain", "action", "adapter"] as const;

/** The deepest folder holding every one of the files. */
function commonFolder(files: readonly string[]): string {
  const parts = files.map((file) => file.split("/").slice(0, -1));
  const first = parts[0] ?? [];
  let depth = 0;
  while (depth < first.length && parts.every((segments) => segments[depth] === first[depth])) depth += 1;
  return first.slice(0, depth).join("/");
}

function isFrontDoorTest(layout: Layout, path: string): boolean {
  return layout.plays(path, "test") && !INSIDE.some((role) => layout.plays(path, role));
}

/**
 * Each feature, in each project, has a test of its own that does not sit
 * among its domain rules, actions or adapters: one that goes in through the
 * feature's entry point.
 */
export const frontDoorTestCheck: GitCheck = {
  id: "TST-10",
  roles: ["feature", "test"],
  run(repo, layout) {
    const halves = new Map<string, { project: string; feature: string; files: string[] }>();
    for (const path of repo.files) {
      const placement = layout.placeOf(path);
      if (!placement.roles.has("feature") || placement.feature === null || placement.project === null) continue;
      const key = `${placement.project}\0${placement.feature}`;
      const half = halves.get(key) ?? { project: placement.project, feature: placement.feature, files: [] };
      half.files.push(path);
      halves.set(key, half);
    }
    return [...halves.values()]
      .filter(({ files }) => !files.some((path) => isFrontDoorTest(layout, path)))
      .map(({ project, feature, files }) => ({
        blocking: true,
        subject: named(project, feature),
        message: `feature "${feature}" has no front-door test in project ${project}. Add one that goes in through its entry point, the way a caller does`,
        file: commonFolder(files),
        fix: "testing › Through the front door",
      }));
  },
};
