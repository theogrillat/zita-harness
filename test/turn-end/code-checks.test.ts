/**
 * Check seam: the rules at a gate, on a fake repo, and on a change as big as
 * a whole repo read against the empty tree, as the run on the base commit
 * reads it (about 600k lines over 7k files). ast-grep's parser is wrapped to
 * count the files it parses; it still parses as it does.
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import type * as TS from "typescript";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { loadRules, type Rule } from "../../src/rules.ts";
import { emptyStack } from "../../src/stack.ts";
import { DEFAULT_THRESHOLDS } from "../../src/thresholds.ts";
import { runCodeChecks, type CodeChecks } from "../../src/turn-end/code-checks.ts";
import type { DiffLine, Repo } from "../../src/turn-end/repo.ts";
import { makeDir, write } from "../helpers.ts";
import { fakeRepo, mapOf } from "./fake-repo.ts";

const parses = vi.hoisted(() => ({ count: 0 }));
const stats = vi.hoisted(() => ({ paths: [] as string[] }));

// zita's own reads of a file's size and time; TypeScript's go through its own `fs` and are not counted.
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  const statSync = ((path: string, ...rest: unknown[]) => {
    stats.paths.push(String(path));
    return (original.statSync as (...args: unknown[]) => unknown)(path, ...rest);
  }) as typeof original.statSync;
  return { ...original, default: { ...original, statSync }, statSync };
});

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

describe("the type check at a gate", () => {
  /** A project whose code and tests have a config each, every file new: one error in the code, one in a test, and `tests` clean test files. */
  function project(tests: number) {
    const root = makeDir("zita-code-checks-types-");
    const head: Record<string, string> = {
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ["src"] }),
      "tsconfig.test.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ["tests"] }),
      "src/a.ts": 'export const a: number = "one";\n',
      "src/b.ts": 'import { a } from "./a";\nexport const b = a + 1;\n',
      "tests/broken.test.ts": 'import { b } from "../src/b";\nexport const c: string = b;\n',
    };
    for (let index = 0; index < tests; index += 1) head[`tests/t${String(index)}.test.ts`] = `import { b } from "../src/b";\nexport const t${String(index)} = b * 2;\n`;
    for (const [path, text] of Object.entries(head)) write(root, path, text);
    const roles = { ...mapOf([{ name: "app", root: ".", roles: { domain: { include: ["src/**"] }, test: { include: ["tests/**"] } } }]), base: root };
    const checks: CodeChecks = {
      ...checksOf([], join(root, ".zita")),
      types: { kind: "applied", typescript: { kind: "on", projects: [{ name: "app", configs: ["tsconfig.json", "tsconfig.test.json"], compiler: null }] }, commands: [] },
    };
    return { root, repo: fakeRepo({ head }), roles, checks };
  }

  test("reports each project's errors, and reads each file's version and each config a bounded number of times, however many files the change holds (TypeScript's own reads are not counted)", async () => {
    const ts = createRequire(import.meta.url)("typescript") as typeof TS;
    const configs = vi.spyOn(ts.sys, "readFile");
    onTestFinished(() => configs.mockRestore());
    const { root, repo, roles, checks } = project(60);
    stats.paths.length = 0;
    const run = await runCodeChecks(repo, roles, checks);
    expect(run.findings.map((finding) => `${finding.file ?? ""}:${String(finding.line)} ${finding.message.split(" (")[0] ?? ""}`)).toEqual([
      "src/a.ts:1 No type errors: TS2322 Type 'string' is not assignable to type 'number'.",
      "tests/broken.test.ts:2 No type errors: TS2322 Type 'number' is not assignable to type 'string'.",
    ]);
    const perFile = new Map<string, number>();
    for (const path of stats.paths) if (path.startsWith(root)) perFile.set(path, (perFile.get(path) ?? 0) + 1);
    expect(perFile.size).toBeGreaterThan(60);
    expect(Math.max(...perFile.values())).toBeLessThanOrEqual(4);
    const configReads = configs.mock.calls.filter(([path]) => path.startsWith(root) && path.endsWith(".json")).length;
    expect(configReads).toBeGreaterThan(0);
    expect(configReads).toBeLessThanOrEqual(8);
  });
});
