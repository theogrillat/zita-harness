import { measured, type GitCheck } from "../findings.ts";

/** Core and platform lines changed by a change that also touches a feature. Tests left out. */
export const coreChurnCheck: GitCheck = {
  id: "FEA-3",
  roles: ["feature"],
  run(repo, layout) {
    const code = repo.changedFiles.filter((file) => layout.playsAnyRole(file.path) && !layout.plays(file.path, "test"));
    const touchesFeature = code.some((file) => layout.plays(file.path, "feature"));
    const shared = code.filter((file) => layout.plays(file.path, "core") || layout.plays(file.path, "platform"));
    if (!touchesFeature || shared.length === 0) return [];
    const lines = shared.reduce((sum, file) => sum + file.added + file.deleted, 0);
    return [
      {
        blocking: false,
        subject: measured("core and platform lines", lines),
        message: `this feature change also changed ${String(lines)} core or platform lines: ${shared.map((file) => file.path).join(", ")}`,
        fix: "feature-slices › Shared on the third use",
      },
    ];
  },
};
