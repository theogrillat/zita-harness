/**
 * Check seam: the rules at a gate, on a fake repo, and on a change as big as
 * a whole repo read against the empty tree, as the run on the base commit
 * reads it (about 600k lines over 7k files). ast-grep's parser is wrapped to
 * count the files it parses; it still parses as it does.
 */
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { loadRules, type Rule } from "../../src/rules.ts";
import { emptyStack } from "../../src/stack.ts";
import { DEFAULT_THRESHOLDS } from "../../src/thresholds.ts";
import { runCodeChecks, type CodeChecks } from "../../src/turn-end/code-checks.ts";
import type { DiffLine, Repo } from "../../src/turn-end/repo.ts";
import { makeDir, write } from "../helpers.ts";
import { fakeRepo, mapOf } from "./fake-repo.ts";

const parses = vi.hoisted(() => ({ count: 0 }));

vi.mock("@ast-grep/napi", async (importOriginal) => {
  const original = await importOriginal<typeof import("@ast-grep/napi")>();
  return {
    ...original,
    parse: (...args: Parameters<typeof original.parse>) => {
      parses.count += 1;
      return original.parse(...args);
    },
  };
});

const rule = (id: string, check: string, language: string, kind: string, invalid: string, valid: string) =>
  `id: ${id}\ncheck: ${check}\nroles: [domain]\nlanguage: ${language}\nmessage: Not here.\nrule:\n  kind: ${kind}\nfixtures:\n  invalid:\n    - ${invalid}\n  valid:\n    - ${valid}\n`;

/** Three rules: a cast and a non-null assertion in TypeScript (which also reads TSX), and any JSX element in TSX. */
async function threeRules(): Promise<{ rules: readonly Rule[]; zitaDir: string }> {
  const root = makeDir("zita-code-checks-");
  write(root, ".zita/rules/casts.yml", rule("no-casts", "DAT-6", "TypeScript", "as_expression", "const a = b as C;", "const a = c(b);"));
  write(root, ".zita/rules/non-null.yml", rule("no-non-null", "DAT-6", "TypeScript", "non_null_expression", "const a = b!;", "const a = b;"));
  write(root, ".zita/rules/jsx.yml", rule("no-jsx", "DES-12", "Tsx", "jsx_self_closing_element", "const a = <B />;", "const a = b;"));
  const zitaDir = join(root, ".zita");
  const loaded = await loadRules(zitaDir);
  expect(loaded.refused).toEqual([]);
  return { rules: loaded.rules, zitaDir };
}

const roles = mapOf([{ name: "app", root: ".", roles: { domain: { include: ["src/**"] } } }]);

const checksOf = (rules: readonly Rule[], zitaDir: string): CodeChecks => ({
  rules,
  lint: [],
  ruff: null,
  lintOff: [],
  types: { kind: "not applied" },
  stack: emptyStack(zitaDir),
  thresholds: DEFAULT_THRESHOLDS,
});

/** A change that adds `files` files of `lines` lines each: a cast, then blank lines, which cost the parser little. */
function wholeRepo(files: number, lines: number): Repo {
  const source = ["export const x = y as Z;", ...Array.from({ length: lines - 1 }, () => "")].join("\n");
  const addedLines: DiffLine[] = [];
  const changedFiles = [];
  const paths: string[] = [];
  for (let index = 0; index < files; index += 1) {
    const path = `src/features/f${String(index % 50)}/file${String(index)}.ts`;
    paths.push(path);
    changedFiles.push({ path, kind: "added" as const, added: lines, deleted: 0 });
    for (let line = 1; line <= lines; line += 1) addedLines.push({ path, line, text: line === 1 ? "export const x = y as Z;" : "" });
  }
  const known = new Set(paths);
  return { ...fakeRepo({ head: {} }), files: paths, changedFiles, addedLines, read: (path) => (known.has(path) ? source : null) };
}

describe("rules at a gate", () => {
  test("each rule reports its matches per file, those on added lines first, at most the limit", async () => {
    const { rules, zitaDir } = await threeRules();
    const old = Array.from({ length: 4 }, (_, index) => `const old${String(index)} = a as B;`);
    const repo = fakeRepo({
      base: { "src/user.ts": old.join("\n") },
      head: {
        "src/user.ts": [...old, "const added = a as B;", "const sure = a!;", "const both = (a as B)!;"].join("\n"),
        "src/view.tsx": "const view = <Card />;\nconst cast = a as B;\nconst twice = <A />; const again = <A />;",
        "lib/outside.ts": "const outside = a as B;",
      },
    });
    const run = await runCodeChecks(repo, roles, checksOf(rules, zitaDir), undefined, 3);
    const found = run.findings.map((finding) => `${finding.by ?? ""} ${finding.file ?? ""}:${String(finding.line)} ${finding.subject.kind === "code" ? finding.subject.text : ""}`);
    expect(found).toEqual([
      "no-casts src/user.ts:5 a as B",
      "no-casts src/user.ts:7 a as B",
      "no-casts src/user.ts:1 a as B",
      "no-non-null src/user.ts:6 a!",
      "no-non-null src/user.ts:7 (a as B)!",
      "no-casts src/view.tsx:2 a as B",
      "no-jsx src/view.tsx:1 <Card />",
      "no-jsx src/view.tsx:3 <A />",
    ]);
    expect(run.ran.toSorted()).toEqual(["DAT-6", "DES-12"]);
  });

  test("parses each file once, however many rules read it", async () => {
    const { rules, zitaDir } = await threeRules();
    const repo = fakeRepo({ head: { "src/a.ts": "const a = b as C;", "src/b.tsx": "const b = <B />;", "src/c.ts": "const c = d!;" } });
    parses.count = 0;
    const run = await runCodeChecks(repo, roles, checksOf(rules, zitaDir));
    expect(run.findings).toHaveLength(3);
    expect(parses.count).toBe(3);
  });

  test("runs on a change of about 600k lines over 7k files in seconds: each file's added lines are not looked for among the whole repo's", async () => {
    const { rules, zitaDir } = await threeRules();
    const repo = wholeRepo(7000, 86);
    expect(repo.addedLines).toHaveLength(602_000);
    const started = performance.now();
    const run = await runCodeChecks(repo, roles, checksOf(rules.filter((each) => each.id === "no-casts"), zitaDir));
    const elapsed = performance.now() - started;
    expect(run.findings).toHaveLength(7000);
    expect(elapsed).toBeLessThan(10_000);
  }, 60_000);
});
