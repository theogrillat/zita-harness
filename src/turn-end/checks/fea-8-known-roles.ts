import { basename } from "node:path";
import { named, type GitCheck } from "../findings.ts";

/**
 * Every file inside a project's root plays a role, so its path says which
 * rules apply. Files outside every project are not judged. How a role's files
 * are named is the repo's own rule, not this check's.
 */
export const knownRolesCheck: GitCheck = {
  id: "FEA-8",
  roles: [],
  run(repo, layout) {
    return repo.files
      .filter((path) => {
        const placement = layout.placeOf(path);
        return placement.project !== null && placement.roles.size === 0;
      })
      .map((file) => ({
        blocking: true,
        subject: named(basename(file)),
        message: "this file plays no role in its project. Name it and place it by what it is, so its path says which rules apply",
        file,
        fix: "feature-slices › One shape for every feature",
      }));
  },
};
