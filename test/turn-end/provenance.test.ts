/**
 * Where a findings-log line comes from, read from real temporary git repos:
 * credentials never leave a remote URL, a repo with no commit has none, and
 * `repo.json` follows the repo it names.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, test } from "vitest";
import { logProvenance, readProvenance, REPO_FILE, withoutCredentials } from "../../src/turn-end/provenance.ts";
import { makeDir, makeRepo } from "../helpers.ts";

const git = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });

describe("a remote URL", () => {
  test("loses any user and password, and keeps the rest", () => {
    expect(withoutCredentials("https://x-access-token:ghp_s3cret@github.com/team/app.git")).toBe("https://github.com/team/app.git");
    // A token given as the user name.
    expect(withoutCredentials("https://ghp_s3cret@github.com/team/app.git")).toBe("https://github.com/team/app.git");
    expect(withoutCredentials("ssh://git:pw@example.com:2222/team/app.git")).toBe("ssh://example.com:2222/team/app.git");
    expect(withoutCredentials("https://github.com/team/app.git")).toBe("https://github.com/team/app.git");
    // scp-like syntax has a user and never a password.
    expect(withoutCredentials("git@github.com:team/app.git")).toBe("git@github.com:team/app.git");
    expect(withoutCredentials("/srv/git/app.git")).toBe("/srv/git/app.git");
  });
});

describe("where a line comes from", () => {
  test("a repo with no commit has no commit and no base, and its branch is the one HEAD names", () => {
    const root = makeRepo();
    git(root, "symbolic-ref", "HEAD", "refs/heads/trunk");
    git(root, "config", "user.name", "Ada Lovelace");
    git(root, "config", "user.email", "ada@example.com");
    expect(readProvenance(root)).toEqual({
      branch: "trunk",
      commit: null,
      base: null,
      repo: { name: basename(root), url: null },
      developer: { name: "Ada Lovelace", email: "ada@example.com" },
    });
  });

  test("repo.json names the repo and its path, and follows a changed remote", async () => {
    const root = makeRepo();
    const state = makeDir("zita-state-");
    const named = () => JSON.parse(readFileSync(join(state, REPO_FILE), "utf8")) as unknown;
    git(root, "remote", "add", "origin", "https://example.com/team/app.git");
    await logProvenance(root, state);
    expect(named()).toEqual({ name: basename(root), url: "https://example.com/team/app.git", path: root });

    git(root, "remote", "set-url", "origin", "https://ada:s3cret@example.com/team/renamed.git");
    await logProvenance(root, state);
    expect(named()).toEqual({ name: basename(root), url: "https://example.com/team/renamed.git", path: root });
  });
});
