import { join } from "node:path";
import { expect, test } from "vitest";
import { pathsNamedBy, refusalForCall } from "../src/guard.ts";
import { makeRepo, write } from "./helpers.ts";

/** Prior art: pi-off-limits' guard tests, narrowed to `.zita/`. */

function repo(): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}');
  write(root, ".zita/rules/a.json", "{}");
  return root;
}

const refused = (input: unknown, cwd: string) => refusalForCall(input, cwd)?.path ?? null;

test("refuses a path argument under .zita/", () => {
  const root = repo();
  expect(refused({ path: ".zita/rules/a.json" }, root)).toBe(join(root, ".zita/rules/a.json"));
  expect(refused({ path: join(root, ".zita") }, root)).toBe(join(root, ".zita"));
  expect(refused({ paths: ["src/a.ts", "./.zita/zita.json"] }, root)).toBe(join(root, ".zita/zita.json"));
  expect(refused({ path: "../.zita/zita.json" }, join(root, "src"))).toBe(join(root, ".zita/zita.json"));
});

test("lets through paths that only look like .zita/", () => {
  const root = repo();
  write(root, ".zita-notes.md", "x");
  expect(refused({ path: ".zita-notes.md" }, root)).toBeNull();
  expect(refused({ path: "src/zita/a.ts" }, root)).toBeNull();
  expect(refused({ path: "src/.zita/a.ts" }, root)).toBeNull();
  expect(refused({ pattern: ".zita", exclude: ".zita/" }, root)).toBeNull();
  expect(refused({ path: "a.ts", edits: [{ oldText: ".zita/zita.json", newText: "" }] }, root)).toBeNull();
});

test("refuses a command or a script naming .zita/", () => {
  const root = repo();
  expect(refused({ command: "ls .zita/rules/*.json" }, root)).toBe(join(root, ".zita/rules"));
  expect(refused({ command: `cd ${root} && rg -n x .zita` }, "/")).toBe(join(root, ".zita"));
  expect(refused({ code: 'await tools.read({ path: ".zita/zita.json" })' }, root)).toBe(join(root, ".zita/zita.json"));
  expect(refused({ command: "npm run check && git status" }, root)).toBeNull();
});

test("reads paths out of nested arguments", () => {
  expect(pathsNamedBy({ tasks: [{ cwd: "/a", task: "look at /b" }, { cwd: "/c" }] }, "/")).toEqual(["/a", "/c"]);
});
