/**
 * The base commit on a stack of branches, read from real temporary git repos:
 * a branch made from another local branch is checked against that branch, the
 * nearest one HEAD left; a branch at HEAD or ahead of it is never its parent;
 * HEAD detached, on the default branch, or with no other branch, as before.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { baseCommit, gitRepo } from "../../src/turn-end/git-repo.ts";
import { readProvenance } from "../../src/turn-end/provenance.ts";
import { makeDir, makeRepo, write } from "../helpers.ts";

const git = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();

/** Commits a file named after `message` and returns the new commit. */
function commit(root: string, message: string): string {
  write(root, `${message}.ts`, `${message}\n`);
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
  return git(root, "rev-parse", "HEAD");
}

/** A repo whose default branch is `main` (as `init.defaultBranch` names it), with one commit on it. */
function repoOnMain(): { root: string; mainTip: string } {
  const root = makeRepo();
  git(root, "symbolic-ref", "HEAD", "refs/heads/main");
  git(root, "config", "init.defaultBranch", "main");
  return { root, mainTip: commit(root, "m1") };
}

const changed = (root: string) => gitRepo(root, root).changedFiles.map((file) => file.path).toSorted();

describe("the base commit on a stack of branches", () => {
  test("on main → A → B with B checked out, the change is B's own commits and the working tree", () => {
    const { root } = repoOnMain();
    git(root, "checkout", "-q", "-b", "a");
    commit(root, "a1");
    const aTip = commit(root, "a2");
    git(root, "checkout", "-q", "-b", "b");
    commit(root, "b1");
    write(root, "wip.ts", "wip\n");

    expect(baseCommit(root)).toBe(aTip);
    expect(changed(root)).toEqual(["b1.ts", "wip.ts"]);
    // A moved on after B was made: B is still checked against where it left A.
    git(root, "checkout", "-q", "a");
    commit(root, "a3");
    git(root, "checkout", "-q", "b");
    expect(baseCommit(root)).toBe(aTip);
  });

  test("on a branch made straight from the default branch, the change is as before, whatever older branches are around", () => {
    const { root, mainTip } = repoOnMain();
    // A stale branch made from main earlier, and one made from it, are further from HEAD than main.
    git(root, "checkout", "-q", "-b", "old", "HEAD");
    commit(root, "o1");
    git(root, "checkout", "-q", "main");
    const forked = commit(root, "m2");
    git(root, "checkout", "-q", "-b", "work");
    commit(root, "w1");

    expect(baseCommit(root)).toBe(forked);
    expect(forked).not.toBe(mainTip);
    expect(changed(root)).toEqual(["w1.ts"]);
  });

  test("a branch at HEAD, or a child branch of HEAD, is never the parent", () => {
    const { root, mainTip } = repoOnMain();
    git(root, "checkout", "-q", "-b", "work");
    const head = commit(root, "w1");
    git(root, "branch", "copy");
    git(root, "checkout", "-q", "-b", "child");
    commit(root, "c1");
    git(root, "checkout", "-q", "work");

    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect(baseCommit(root)).toBe(mainTip);
  });

  test("on the default branch, an older local branch is not its parent: the base is HEAD, as before", () => {
    const { root } = repoOnMain();
    git(root, "branch", "stale");
    commit(root, "m2");
    const head = commit(root, "m3");
    write(root, "wip.ts", "wip\n");

    expect(baseCommit(root)).toBe(head);
    expect(changed(root)).toEqual(["wip.ts"]);
    // A new branch with no commit of its own is still on the default branch.
    git(root, "checkout", "-q", "-b", "fresh");
    expect(baseCommit(root)).toBe(head);
  });

  test("a detached HEAD, and a repo with no other branch, are as before", () => {
    const { root, mainTip } = repoOnMain();
    git(root, "checkout", "-q", "-b", "a");
    commit(root, "a1");
    git(root, "checkout", "-q", "-b", "b");
    commit(root, "b1");
    git(root, "checkout", "-q", "--detach");
    expect(baseCommit(root)).toBe(mainTip);

    // No default branch named and no other branch: HEAD.
    const lone = makeRepo();
    git(lone, "symbolic-ref", "HEAD", "refs/heads/solo");
    const loneTip = commit(lone, "s1");
    expect(baseCommit(lone)).toBe(loneTip);
  });

  test("on a tie, the default branch wins, then the branch name in sort order", () => {
    // HEAD merges two branches, so each is two commits behind it: one commit of the other and the merge.
    const { root } = repoOnMain();
    git(root, "checkout", "-q", "-b", "beta");
    const betaTip = commit(root, "b1");
    git(root, "checkout", "-q", "-b", "alpha", "main");
    const alphaTip = commit(root, "a1");
    git(root, "checkout", "-q", "-b", "work", "beta");
    git(root, "-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-edit", "alpha");

    expect(baseCommit(root)).toBe(alphaTip);
    // main moved to where beta is: the default branch wins the tie over alpha.
    git(root, "branch", "-f", "main", "beta");
    expect(baseCommit(root)).toBe(betaTip);
  });

  test("with no default branch named, a local branch HEAD left is the parent", () => {
    const { root } = repoOnMain();
    git(root, "config", "--unset", "init.defaultBranch");
    git(root, "checkout", "-q", "-b", "a");
    const aTip = commit(root, "a1");
    git(root, "checkout", "-q", "-b", "b");
    commit(root, "b1");

    expect(baseCommit(root)).toBe(aTip);
  });

  test("from a linked worktree, the branches of the main checkout are candidates too", () => {
    const { root } = repoOnMain();
    git(root, "checkout", "-q", "-b", "a");
    const aTip = commit(root, "a1");
    const linked = join(makeDir(), "wt");
    git(root, "worktree", "add", "-q", "-b", "b", linked, "a");
    commit(linked, "b1");

    expect(baseCommit(linked)).toBe(aTip);
    expect(changed(linked)).toEqual(["b1.ts"]);
    // The branch checked out in the main checkout is no parent of itself.
    expect(baseCommit(root)).toBe(git(root, "rev-parse", "main"));
  });

  test("the findings log line names the base commit used", () => {
    const { root } = repoOnMain();
    git(root, "checkout", "-q", "-b", "a");
    const aTip = commit(root, "a1");
    git(root, "checkout", "-q", "-b", "b");
    commit(root, "b1");

    expect(readProvenance(root).base).toBe(aTip);
  });
});
