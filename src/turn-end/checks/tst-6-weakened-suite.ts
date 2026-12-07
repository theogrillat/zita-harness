import { flaggedCode, measured, named, type Found, type GitCheck } from "../findings.ts";
import type { Layout } from "../layout.ts";
import type { DiffLine, Repo } from "../repo.ts";

const FIX = "testing › A test must be able to fail";
const ASSERTION = /\b(?:expect|assert\w*)\b/;
/** A test switched off, focused, or expected to fail. */
const DISABLED_TEST =
  /\.(?:skip|only|todo|skipIf|runIf|fails)\(|\b(?:xit|xdescribe|xtest|fit|fdescribe)\(|@pytest\.mark\.(?:skip|skipif|xfail)\b|@(?:Disabled|Ignore)\b|#\[ignore\]/;
/** A test runner's configuration file. */
const TEST_CONFIG = /(^|\/)(?:vitest|vite|jest|karma|playwright|cypress|mocha|ava)\.config\.[^/]+$|(^|\/)(?:\.mocharc\.[^/]+|pytest\.ini|conftest\.py)$/;
/** The marker that makes a file a test of its neighbour: `clock.test.ts`, `clock_test.go`, `test_clock.py`. */
const TEST_MARKER = /[._-](?:test|spec)s?(?=\.)|^test_/;

function countAssertions(lines: readonly DiffLine[], path: string): number {
  return lines.filter((diffLine) => diffLine.path === path && ASSERTION.test(diffLine.text)).length;
}

function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/") + 1);
}

/** A file's name up to its first dot. */
function stemOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.split(".")[0] ?? name;
}

/** A folder that only holds tests: the code they cover sits one folder up. */
const TESTS_FOLDER = /(?:^|\/)(?:__tests__|tests?|specs?)\/$/;

/**
 * The files a test sits next to and covers: `clock.test.ts` covers `clock.ts`
 * or `clock.tsx` beside it, and `__tests__/clock.test.ts` the one a folder up.
 */
function codeNextTo(layout: Layout, testPath: string, files: readonly string[]): string[] {
  const name = testPath.slice(testPath.lastIndexOf("/") + 1);
  const stem = stemOf(name.replace(TEST_MARKER, ""));
  const folder = folderOf(testPath);
  const folders = TESTS_FOLDER.test(folder) ? [folder, folder.replace(/[^/]+\/$/, "")] : [folder];
  return files.filter((path) => path !== testPath && folders.includes(folderOf(path)) && stemOf(path) === stem && !layout.plays(path, "test"));
}

/** Whether the change left less of the code a test covers: a file of it deleted, or more of its lines removed than added. */
function coveredCodeShrank(repo: Repo, layout: Layout, testPath: string): boolean {
  const covered = codeNextTo(layout, testPath, repo.filesAtBase);
  if (covered.length === 0) return false;
  const files = new Set(repo.files);
  const lines = (all: readonly DiffLine[]) => all.filter((line) => covered.includes(line.path)).length;
  return covered.some((path) => !files.has(path)) || lines(repo.removedLines) > lines(repo.addedLines);
}

/**
 * Deleted tests, unless what they covered was deleted with them: the file
 * next to the test, or the whole feature for a test with no such file.
 */
function deletedTests(repo: Repo, layout: Layout): Found[] {
  const liveFeatures = new Set(layout.featureNames(repo.files));
  const files = new Set(repo.files);
  return repo.changedFiles
    .filter((file) => file.kind === "deleted" && layout.plays(file.path, "test"))
    .filter((file) => {
      const covered = codeNextTo(layout, file.path, repo.filesAtBase);
      if (covered.length > 0) return covered.some((path) => files.has(path));
      const feature = layout.placeOf(file.path).feature;
      return feature === null || liveFeatures.has(feature);
    })
    .map((file) => ({
      blocking: true,
      subject: named("deleted"),
      message: "this test file was deleted while the code it covers stays. Move its cases to the new front door instead of dropping them",
      file: file.path,
      fix: FIX,
    }));
}

/**
 * Tests that lost more assertions than they gained, unless the code they
 * cover lost some too: what was removed from the code has nothing left to assert.
 */
function removedAssertions(repo: Repo, layout: Layout): Found[] {
  return repo.changedFiles
    .filter((file) => file.kind === "modified" && layout.plays(file.path, "test") && !coveredCodeShrank(repo, layout, file.path))
    .map((file) => ({
      path: file.path,
      lost: countAssertions(repo.removedLines, file.path) - countAssertions(repo.addedLines, file.path),
    }))
    .filter(({ lost }) => lost > 0)
    .map(({ path, lost }) => ({
      blocking: true,
      subject: measured("assertions removed", lost),
      message: `this change removes ${String(lost)} more assertions than it adds. A change never weakens the suite: keep what each one protected`,
      file: path,
      fix: FIX,
    }));
}

function disabledTests(repo: Repo, layout: Layout): Found[] {
  return repo.addedLines
    .filter((added) => layout.plays(added.path, "test") && DISABLED_TEST.test(added.text))
    .map((added) => ({
      blocking: true,
      subject: flaggedCode(added.text),
      message: "this test is switched off, focused or expected to fail. Fix it or delete it with the behaviour it covered",
      file: added.path,
      line: added.line,
      fix: FIX,
    }));
}

function configEdits(repo: Repo): Found[] {
  return repo.changedFiles
    .filter((file) => file.kind !== "added" && TEST_CONFIG.test(file.path))
    .map((file) => ({
      blocking: false,
      subject: named("test configuration changed"),
      message: "the test configuration changed. Check it does not exclude tests or lower a threshold",
      file: file.path,
      fix: FIX,
    }));
}

/** Tests deleted, loosened or switched off, and edits to the test configuration. */
export const weakenedSuiteCheck: GitCheck = {
  id: "TST-6",
  roles: ["test"],
  run(repo, layout) {
    return [...deletedTests(repo, layout), ...removedAssertions(repo, layout), ...disabledTests(repo, layout), ...configEdits(repo)];
  },
};
