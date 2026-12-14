import { Node, type SourceFile, SyntaxKind } from "ts-morph";
import { isJudged, loadCode } from "../code-scans/code.ts";
import { changedCode } from "../turn-end/checks/tests.ts";
import { named, type Found, type TurnEndCheck } from "../turn-end/findings.ts";
import type { Layout } from "../turn-end/layout.ts";
import type { Repo } from "../turn-end/repo.ts";
import type { Toolbox } from "../turn-end/toolbox.ts";
import { noRunner, oneAtATime, runVitestIn, TURN_END_AND_PUSH } from "./common.ts";
import { type ScratchTree, withScratchTree } from "./scratch-tree.ts";

const SUFFIX = "Renamed";

/**
 * The names a file writes as `{ helper }`. Renaming one would change the key
 * of that object, and with it what the code does, so they keep their names.
 */
function namesUsedAsKeys(file: SourceFile): Set<string> {
  return new Set(file.getDescendantsOfKind(SyntaxKind.ShorthandPropertyAssignment).map((property) => property.getName()));
}

/** What a file keeps to itself: private members, and whatever it declares and does not export. */
function hiddenDeclarations(file: SourceFile) {
  const exported = new Set<Node>([...file.getExportedDeclarations().values()].flat());
  const usedAsKeys = namesUsedAsKeys(file);
  const topLevel = [...file.getFunctions(), ...file.getClasses(), ...file.getVariableDeclarations()].filter((declaration) => !exported.has(declaration));
  const privateMembers = file
    .getClasses()
    .flatMap((owner) => [...owner.getMethods(), ...owner.getProperties()])
    .filter((member) => member.hasModifier(SyntaxKind.PrivateKeyword));
  return [...topLevel, ...privateMembers].filter((declaration) => {
    const name = declaration.getNameNode();
    return name !== undefined && Node.isIdentifier(name) && !usedAsKeys.has(name.getText());
  });
}

/**
 * Renames everything a file keeps to itself, one name at a time since each
 * rename rewrites the file. What the file does stays the same. Returns how
 * many names changed.
 */
export function renameHiddenNames(file: SourceFile): number {
  const declaration = hiddenDeclarations(file).find((hidden) => hidden.getName()?.endsWith(SUFFIX) !== true);
  if (declaration === undefined) return 0;
  declaration.rename(`${declaration.getName() ?? ""}${SUFFIX}`);
  return 1 + renameHiddenNames(file);
}

/**
 * Rewrites the changed production code in the copy. The tests are left out
 * of the program on purpose: a test that names something hidden must not be
 * fixed up by the rename.
 */
function refactor(tree: ScratchTree, repo: Repo, layout: Layout, tools: Toolbox, targets: readonly string[]): number {
  const code = loadCode(
    tree.base,
    repo.files.filter((path) => !layout.plays(path, "test")),
    layout,
    tools.settings,
  );
  const wanted = new Set(targets);
  return code.files
    .filter((file) => wanted.has(code.pathOf(file)))
    .reduce((count, file) => {
      const renamed = renameHiddenNames(file);
      if (renamed > 0) file.saveSync();
      return count + renamed;
    }, 0);
}

/**
 * TST-1: a refactor that changes no behaviour breaks no test. On a copy, this
 * renames the hidden names of the changed code and reruns its tests. A test
 * that passed before and fails after depends on how the code is written.
 * It runs at turn end and push, and only when the change touches judged
 * production code: a change to tests or to unjudged files alone runs nothing.
 */
export const refactorSurvivalCheck: TurnEndCheck = {
  id: "TST-1",
  roles: [],
  stages: TURN_END_AND_PUSH,
  unavailable: noRunner,
  async run(repo, layout, tools) {
    const targets = changedCode(repo).filter((path) => isJudged(layout, path) && !layout.plays(path, "test"));
    if (targets.length === 0) return [];
    return oneAtATime(tools, "TST-1", () =>
      withScratchTree(tools, async (tree): Promise<Found[]> => {
        const related = ["related", "--run", ...targets];
        const before = await runVitestIn(tree, tools, related, "tests-before-refactor", repo.files);
        const passing = new Set(before.filter((test) => test.status === "passed").map((test) => `${test.file} ${test.name}`));
        if ((await tools.progress.step("TST-1 renaming the hidden names", async () => refactor(tree, repo, layout, tools, targets))) === 0) return [];
        const after = await runVitestIn(tree, tools, related, "tests-after-refactor", repo.files);
        return after
          .flatMap((test) => (test.status === "failed" && passing.has(`${test.file} ${test.name}`) ? [test] : []))
          .map((test) => ({
            subject: named(test.name),
            message: `this test passes, and fails once the private names of the changed files are renamed: ${test.name}. ${test.failure}. It depends on how the code is written, not on what it does`,
            ...(test.file === null ? {} : { file: test.file }),
            fix: "testing › Through the front door",
          }));
      }, "TST-1"),
    );
  },
};
