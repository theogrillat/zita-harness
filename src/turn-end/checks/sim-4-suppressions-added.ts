import { flaggedCode, type GitCheck } from "../findings.ts";

/** Comments that switch a type checker, linter or pattern rule off for a line or a file. */
const SUPPRESSION =
  /biome-ignore|@ts-expect-error|@ts-ignore|@ts-nocheck|ast-grep-ignore|eslint-disable|oxlint-disable|deno-lint-ignore|# *noqa\b|# *type: *ignore|pylint: *disable|# *pyright: *ignore|\/\/ *nolint\b|rubocop:disable|NOSONAR|#\[allow\(/;

/** Each suppression a change adds to a file that plays a role. Docs and rules that spell them out play none. */
export const suppressionsAddedCheck: GitCheck = {
  id: "SIM-4",
  roles: [],
  run(repo, layout) {
    return repo.addedLines
      .filter((added) => SUPPRESSION.test(added.text) && layout.playsAnyRole(added.path))
      .map((added) => ({
        blocking: false,
        subject: flaggedCode(added.text),
        message: "this change adds a suppression. Each one is a rule switched off for a line: fix the finding where you can",
        file: added.path,
        line: added.line,
        fix: "quality-check › Fixing, not passing",
      }));
  },
};
