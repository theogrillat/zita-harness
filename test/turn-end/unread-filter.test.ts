/**
 * Check seam: the filter that drops the paths no check reads from a change,
 * on a change as big as a whole repo read against the empty tree, as the run
 * on the base commit reads it. minimatch is wrapped to count the globs it
 * compiles and the paths it matches; it still matches as it does.
 */
import { describe, expect, test, vi } from "vitest";
import { roleMap } from "../../src/roles.ts";
import { withoutUnread } from "../../src/turn-end/check-change.ts";
import type { DiffLine } from "../../src/turn-end/repo.ts";
import { fakeRepo } from "./fake-repo.ts";

const counts = vi.hoisted(() => ({ compiled: [] as string[], matched: 0 }));

vi.mock("minimatch", async (importOriginal) => {
  const original = await importOriginal<typeof import("minimatch")>();
  class Counted extends original.Minimatch {
    constructor(pattern: string, options?: import("minimatch").MinimatchOptions) {
      super(pattern, options);
      counts.compiled.push(pattern);
    }
    override match(file: string, partial?: boolean): boolean {
      counts.matched += 1;
      return super.match(file, partial);
    }
  }
  const minimatch = (file: string, pattern: string, options?: import("minimatch").MinimatchOptions) => new Counted(pattern, options).match(file);
  return { ...original, Minimatch: Counted, minimatch };
});

const mapWith = (unread: readonly string[]) => roleMap("/repo", [], undefined, null, unread);

/** A change that adds `files` files of `lines` lines each, half of them under `generated/`. */
function wholeRepo(files: number, lines: number) {
  const addedLines: DiffLine[] = [];
  const changedFiles = [];
  for (let index = 0; index < files; index += 1) {
    const path = index % 2 === 0 ? `apps/web/src/features/f${index % 50}/file${index}.ts` : `apps/web/generated/file${index}.ts`;
    changedFiles.push({ path, kind: "added" as const, added: lines, deleted: 0 });
    for (let line = 1; line <= lines; line += 1) addedLines.push({ path, line, text: `export const x${line} = ${line};` });
  }
  return { ...fakeRepo({ head: {} }), changedFiles, addedLines };
}

describe("withoutUnread", () => {
  test("drops the lines and files of the paths no check reads, and keeps the rest", () => {
    const repo = fakeRepo({
      head: { "src/a.ts": "a\nb", "src/routes.gen.ts": "c", "vendor/lib.js": "d", ".github/x.yml": "e", "src/b.ts": "f" },
      base: { "src/b.ts": "g", "vendor/lib.js": "h" },
    });
    const kept = withoutUnread(repo, mapWith(["**/*.gen.ts", "vendor/**", ".github/**"]));
    expect(kept.changedFiles.map((file) => file.path)).toEqual(["src/b.ts", "src/a.ts"]);
    expect(kept.addedLines.map((line) => `${line.path}:${line.text}`)).toEqual(["src/b.ts:f", "src/a.ts:a", "src/a.ts:b"]);
    expect(kept.removedLines.map((line) => `${line.path}:${line.text}`)).toEqual(["src/b.ts:g"]);
  });

  test("asks whether a path is unread once per distinct path, not once per line", () => {
    // None matches, so each question tries every pattern.
    const patterns = ["nothing-a/**", "nothing-b/**", "nothing-c/**"];
    const repo = wholeRepo(40, 25);
    counts.matched = 0;
    const kept = withoutUnread(repo, mapWith(patterns));
    expect(kept.addedLines).toHaveLength(1000);
    expect(counts.matched).toBe(40 * patterns.length);
  });

  test("compiles each pattern once, however many paths it is matched against", () => {
    const patterns = ["once-a/**", "**/once-b/**", "**/*.once-c.ts"];
    counts.compiled.length = 0;
    withoutUnread(wholeRepo(200, 2), mapWith(patterns));
    withoutUnread(wholeRepo(200, 2), mapWith(patterns));
    expect(counts.compiled.filter((pattern) => patterns.includes(pattern)).sort()).toEqual([...patterns].sort());
  });

  test("filters a change of about 600k lines over 7k files well under a second", () => {
    const repo = wholeRepo(7000, 86);
    expect(repo.addedLines).toHaveLength(602_000);
    const unread = ["**/generated/**", "**/*.gen.ts", "vendor/**", "**/*.min.js", "dist/**"];
    const started = performance.now();
    const kept = withoutUnread(repo, mapWith(unread));
    const elapsed = performance.now() - started;
    expect(kept.addedLines).toHaveLength(301_000);
    expect(kept.changedFiles).toHaveLength(3500);
    expect(elapsed).toBeLessThan(500);
  });
});
