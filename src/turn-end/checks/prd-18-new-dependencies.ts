import { z } from "zod";
import type { TurnEndCheck } from "../findings.ts";

const ManifestSchema = z.looseObject({
  dependencies: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
});

/** A version that points inside the repo: a workspace package, not a new dependency. */
const LOCAL_VERSION = /^(workspace|file|link|portal):/;

/**
 * The outside packages a manifest depends on. A manifest that is missing or
 * does not parse lists none: the install already fails loudly on it.
 */
function dependencyNames(manifest: string | null): string[] {
  if (manifest === null) return [];
  try {
    const parsed = ManifestSchema.parse(JSON.parse(manifest));
    return Object.entries({ ...parsed.dependencies, ...parsed.devDependencies })
      .filter(([, version]) => !LOCAL_VERSION.test(version))
      .map(([name]) => name);
  } catch {
    return [];
  }
}

/** Packages a change added to any `package.json`. */
export const newDependenciesCheck: TurnEndCheck = {
  id: "PRD-18",
  roles: [],
  run(repo) {
    return repo.changedFiles
      .map((file) => file.path)
      .filter((path) => /(^|\/)package\.json$/.test(path))
      .flatMap((path) => {
        const before = new Set(dependencyNames(repo.readAtBase(path)));
        return dependencyNames(repo.read(path))
          .filter((name) => !before.has(name))
          .map((name) => ({
            blocking: false,
            message: `new dependency ${name}. Say in the commit what it is for and why an installed package would not do`,
            file: path,
            fix: "outside-services › New dependencies are a decision",
          }));
      });
  },
};
