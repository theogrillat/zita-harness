/**
 * Check seam: what each scan's scope reports on, on a fake change, and on a
 * change as big as a whole repo read against the empty tree, as the run on
 * the base commit reads it (about 600k lines over 7k files).
 */
import { describe, expect, test } from "vitest";
import type { Code } from "../../src/code-scans/code.ts";
import { SCOPES, scopeOf, type CodeScanId } from "../../src/code-scans/scope.ts";
import type { DiffLine } from "../../src/turn-end/repo.ts";
import { fakeRepo } from "../turn-end/fake-repo.ts";

// The scopes asked here go by path and line, and never read the code.
const NO_CODE = {} as Code;

describe("a scan's scope", () => {
  test("reports on added lines, changed files, or all code, as the scan's scope says", () => {
    const repo = fakeRepo({ base: { "src/a.ts": "one\ntwo", "src/same.ts": "x" }, head: { "src/a.ts": "one\nnew\ntwo", "src/b.ts": "b", "src/same.ts": "x" } });
    const added = scopeOf("SIM-3", NO_CODE, repo);
    expect([added.reportsAt("src/a.ts", 1), added.reportsAt("src/a.ts", 2), added.reportsAt("src/b.ts", 1), added.reportsAt("src/same.ts", 1)]).toEqual([false, true, true, false]);
    expect(added.judgesPath("src/same.ts")).toBe(true);
    const changed = scopeOf("TST-11", NO_CODE, repo);
    expect([changed.judgesPath("src/a.ts"), changed.judgesPath("src/same.ts"), changed.reportsAt("src/a.ts", 1)]).toEqual([true, false, true]);
    const all = scopeOf("DES-3", NO_CODE, repo);
    expect([all.judgesPath("src/same.ts"), all.reportsAt("src/same.ts", 1)]).toEqual([true, true]);
  });

  test("every scan's scope on a change of about 600k lines over 7k files takes well under a second", () => {
    const addedLines: DiffLine[] = [];
    const changedFiles = [];
    for (let index = 0; index < 7000; index += 1) {
      const path = `src/f${String(index % 50)}/file${String(index)}.ts`;
      changedFiles.push({ path, kind: "added" as const, added: 86, deleted: 0 });
      for (let line = 1; line <= 86; line += 1) addedLines.push({ path, line, text: "" });
    }
    const repo = { ...fakeRepo({ head: {} }), changedFiles, addedLines };
    const started = performance.now();
    const ids = Object.keys(SCOPES) as CodeScanId[];
    const asked = ids.map((id) => {
      const scope = scopeOf(id, NO_CODE, repo);
      return `${id} ${String(scope.reportsAt("src/f3/file3.ts", 86))} ${String(scope.reportsAt("src/f3/file3.ts", 87))}`;
    });
    const elapsed = performance.now() - started;
    // Line 86 was added and line 87 was not: only the scans that report on added lines leave 87 out.
    const addedOnly = new Set(["DES-12", "SIM-3"]);
    expect(asked).toEqual(ids.map((id) => `${id} true ${addedOnly.has(id) ? "false" : "true"}`));
    expect(elapsed).toBeLessThan(1000);
  });
});
