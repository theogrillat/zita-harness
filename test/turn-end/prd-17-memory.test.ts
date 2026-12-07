import { describe, expect, test } from "vitest";
import { includePattern, MEMORIES_LIMIT, MOST_INCLUDED, scanWithMemory, type Match } from "../../src/turn-end/checks/prd-17-memory.ts";

interface Hit extends Match {
  rule: string;
}

/**
 * A fake opengrep over `tree`: a file whose text holds `bad` matches once. It
 * scans every file, or those the include patterns name, and records each call.
 */
function fakeScan(tree: Map<string, string>) {
  const calls: (readonly string[] | null)[] = [];
  let failing = false;
  const scan = (include: readonly string[] | null): Promise<Hit[]> => {
    calls.push(include);
    if (failing) return Promise.reject(new Error("opengrep crashed"));
    const named = include === null ? null : new Set(include);
    return Promise.resolve(
      [...tree]
        .filter(([path, text]) => (named === null || named.has(includePattern(path))) && text.includes("bad"))
        .map(([path]) => ({ path, rule: "bad" })),
    );
  };
  return {
    calls,
    fail: (on: boolean) => {
      failing = on;
    },
    run: (key: string) => scanWithMemory(key, [...tree.keys()], (path) => tree.get(path) ?? null, scan),
  };
}

let keys = 0;
const freshKey = () => `test-${String(++keys)}`;

describe("PRD-17's memory of opengrep's matches", () => {
  test("scans the whole tree first, then nothing while no file changes", async () => {
    const tree = new Map([
      ["b.ts", "bad"],
      ["a.ts", "fine"],
    ]);
    const opengrep = fakeScan(tree);
    const key = freshKey();
    expect(await opengrep.run(key)).toEqual([{ path: "b.ts", rule: "bad" }]);
    expect(await opengrep.run(key)).toEqual([{ path: "b.ts", rule: "bad" }]);
    expect(opengrep.calls).toEqual([null]);
  });

  test("rescans only the files whose text changed, and keeps the others' matches", async () => {
    const tree = new Map([
      ["a.ts", "fine"],
      ["b.ts", "bad"],
      ["c.ts", "bad"],
    ]);
    const opengrep = fakeScan(tree);
    const key = freshKey();
    await opengrep.run(key);
    tree.set("a.ts", "bad now");
    tree.set("b.ts", "fixed");
    tree.set("d.ts", "bad and new");
    expect(await opengrep.run(key)).toEqual([
      { path: "a.ts", rule: "bad" },
      { path: "c.ts", rule: "bad" },
      { path: "d.ts", rule: "bad" },
    ]);
    expect(opengrep.calls).toEqual([null, ["/a.ts", "/b.ts", "/d.ts"]]);
  });

  test("forgets a deleted file's matches without scanning", async () => {
    const tree = new Map([
      ["a.ts", "bad"],
      ["b.ts", "bad"],
    ]);
    const opengrep = fakeScan(tree);
    const key = freshKey();
    await opengrep.run(key);
    tree.delete("a.ts");
    expect(await opengrep.run(key)).toEqual([{ path: "b.ts", rule: "bad" }]);
    expect(opengrep.calls).toEqual([null]);
  });

  test("scans the whole tree again when an ignore file changes, or too many files did", async () => {
    const tree = new Map([
      ["a.ts", "bad"],
      ["web/.gitignore", "dist"],
    ]);
    const opengrep = fakeScan(tree);
    const key = freshKey();
    await opengrep.run(key);
    tree.set("web/.gitignore", "dist\nbuild");
    await opengrep.run(key);
    for (let index = 0; index <= MOST_INCLUDED; index++) tree.set(`many/${String(index)}.ts`, "fine");
    await opengrep.run(key);
    expect(opengrep.calls).toEqual([null, null, null]);
  });

  test("keeps what the last working run left when a scan fails, and rescans the same files next time", async () => {
    const tree = new Map([["a.ts", "fine"]]);
    const opengrep = fakeScan(tree);
    const key = freshKey();
    await opengrep.run(key);
    tree.set("a.ts", "bad");
    opengrep.fail(true);
    await expect(opengrep.run(key)).rejects.toThrow("opengrep crashed");
    opengrep.fail(false);
    expect(await opengrep.run(key)).toEqual([{ path: "a.ts", rule: "bad" }]);
    expect(opengrep.calls).toEqual([null, ["/a.ts"], ["/a.ts"]]);
  });

  test("keeps a few trees, dropping the one used longest ago", async () => {
    const tree = new Map([["a.ts", "bad"]]);
    const opengrep = fakeScan(tree);
    const kept = freshKey();
    await opengrep.run(kept);
    const others = Array.from({ length: MEMORIES_LIMIT }, freshKey);
    for (const [index, key] of others.entries()) {
      await opengrep.run(key);
      // Used again before the limit is reached: it stays.
      if (index === MEMORIES_LIMIT - 3) await opengrep.run(kept);
    }
    const [dropped] = others;
    opengrep.calls.length = 0;
    await opengrep.run(kept);
    await opengrep.run(dropped!);
    expect(opengrep.calls).toEqual([null]);
  });

  test("anchors a path and escapes its glob characters", () => {
    expect(includePattern("frontend/src/app/[projectId]/page.tsx")).toBe("/frontend/src/app/\\[projectId\\]/page.tsx");
    expect(includePattern("a/{b}*?.ts")).toBe("/a/\\{b\\}\\*\\?.ts");
  });
});
