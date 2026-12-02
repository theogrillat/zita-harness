/**
 * pigen's sixty-seven ast-grep rules, rewritten in zita's form in its `.zita/`
 * (kept here until pigen carries it, TECH-172).
 *
 * pigen scoped each rule by folder (`files` and `ignores`); zita scopes it by
 * role. Where roles alone cannot say what the folders said, the rule lists the
 * paths it skips (`exceptPaths`), and the role map lists the generated and
 * vendored files pigen's harness skips as read by no check. The tests hold
 * every rule to pigen's own scope expectations.
 *
 * Set PIGEN_DIR to a pigen checkout with its dependencies installed to also
 * compare zita with pigen's own harness (the ast-grep CLI, as pigen's
 * `scripts/quality/scan-rules.ts` runs it) on pigen's tree.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { CHECKS } from "../src/checks.ts";
import { isUnread, placeOf, readRoleMap, type RoleMap } from "../src/roles.ts";
import { findMatches, loadRules, matchingRules, type Rule, type RuleSet } from "../src/rules.ts";
import { SKILLS } from "../src/skills.ts";
import { makeDir } from "./helpers.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(resolve(HERE, ".."), "dist/cli.js");
const PIGEN = join(HERE, "fixtures/pigen");
const PIGEN_ZITA = join(PIGEN, ".zita");
const ALL_APPLIED: ReadonlySet<string> = new Set(CHECKS.map((check) => check.id));

/** pigen's harness skips these for every rule (`scan-rules.ts`); zita lists them in the role map as paths no check reads. */
const SKIPPED_BY_PIGEN = ["**/*.gen.ts", "packages/ui/src/components/ui/**"];
/** Built output, which pigen's import-graph config left out by name: the role map now says so, since zita names no folder. */
const BUILT = ["**/dist/**"];

const roleMap = () => readRoleMap(PIGEN_ZITA);

/** Whether `rule` runs on `file` when every check is applied. */
const runsOn = (rule: Rule, file: string, roles: RoleMap) => matchingRules(file, [rule], roles, ALL_APPLIED).length > 0;

/**
 * Why zita and pigen's harness disagree on `file`, or `null` when nothing
 * explains it. Only one thing does: zita is silent on a file that plays no
 * role in pigen's role map (its `scripts/`, the apps' config files), which
 * pigen's folder scopes read. Every rule otherwise covers what it covers in pigen.
 */
function explain(file: string, zitaFires: boolean, roles: RoleMap): string | null {
  if (!zitaFires && !isUnread(roles, file) && placeOf(roles, file).project === null) return "the file plays no role in pigen's role map";
  return null;
}

describe("pigen's rules in .zita/", () => {
  test("all sixty-seven load, none is refused, and each keeps its id under its zita check ID", async () => {
    const set = await loadRules(PIGEN_ZITA);
    expect(set.refused).toEqual([]);
    expect(set.rules).toHaveLength(67);
    for (const rule of set.rules) {
      expect(rule.id.startsWith(`${rule.check.id.toLowerCase()}-`), rule.id).toBe(true);
      expect(rule.roles.length, rule.id).toBeGreaterThan(0);
      expect(rule.fixtures.invalid.length, rule.id).toBeGreaterThan(0);
      expect(rule.fixtures.valid.length, rule.id).toBeGreaterThan(0);
    }
  });

  test("each message names the zita skill that teaches its fix", async () => {
    const skills = new Set(SKILLS.map((skill) => skill.name));
    for (const rule of (await loadRules(PIGEN_ZITA)).rules) {
      const skill = /→ ([a-z-]+)/.exec(rule.message)?.[1];
      expect(skill !== undefined && skills.has(skill), `${rule.id}: ${rule.message}`).toBe(true);
    }
  });

  test("zita test-rules passes every rule on its own fixtures", () => {
    const result = spawnSync(process.execPath, [CLI, "test-rules"], { cwd: PIGEN, encoding: "utf8" });
    expect(result.stdout.trim().split("\n").at(-1)).toBe("67 rules: 67 pass, 0 fail, 0 refused.");
    expect(result.status).toBe(0);
  });

  test("the role map lists the generated and vendored files pigen's harness skips as read by no check", async () => {
    expect((await roleMap()).unread).toEqual([...SKIPPED_BY_PIGEN, ...BUILT]);
  });

  test("no rule runs on a generated or vendored file", async () => {
    const [set, roles] = await Promise.all([loadRules(PIGEN_ZITA), roleMap()]);
    for (const file of ["apps/web/src/app/route-tree.gen.ts", "packages/ui/src/components/ui/button.tsx"]) {
      expect(matchingRules(file, set.rules, roles, ALL_APPLIED).map((rule) => rule.id), file).toEqual([]);
    }
  });
});

const ScopesSchema = z.record(z.string(), z.object({ fires: z.array(z.string()), silent: z.array(z.string()) }));
/** pigen's `rules/ast-grep-rules/rule-scopes.json`: per rule, paths where it must fire and paths where it must stay silent. */
const SCOPES = ScopesSchema.parse(JSON.parse(readFileSync(join(HERE, "fixtures/pigen-rule-scopes.json"), "utf8")));

describe("pigen's scope expectations", () => {
  test.each(Object.entries(SCOPES))("%s fires and stays silent where it did", async (id, scope) => {
    const [set, roles] = await Promise.all([loadRules(PIGEN_ZITA), roleMap()]);
    const rule = set.rules.find((candidate) => candidate.id === id);
    expect(rule, id).toBeDefined();
    const expectations = [
      ...scope.fires.map((file) => ({ file, fires: true })),
      ...scope.silent.map((file) => ({ file, fires: false })),
    ];
    for (const { file, fires } of expectations) {
      // A file that plays no role is the one place zita is silent where pigen fired.
      const explained = explain(file, !fires, roles) !== null;
      expect(runsOn(rule!, file, roles), `${id} on ${file}`).toBe(explained ? !fires : fires);
    }
  });
});

/** A rule reporting a line in a file. */
interface Report {
  rule: string;
  file: string;
  line: number;
}
const reportKey = (report: Report) => `${report.rule} ${report.file}:${String(report.line)}`;

const CliMatchesSchema = z.array(
  z.object({ ruleId: z.string(), file: z.string(), range: z.object({ start: z.object({ line: z.number() }) }) }),
);

/**
 * pigen's harness, as its `scripts/quality/scan-rules.ts` runs it: the ast-grep
 * CLI with every rule and a Tsx twin of each TypeScript rule, over apps,
 * packages and scripts, skipping generated and vendored files.
 */
function pigenHarness(pigenDir: string) {
  const rulesDir = join(pigenDir, "rules/ast-grep-rules/rules");
  const twins = makeDir("zita-pigen-twins-");
  for (const file of readdirSync(rulesDir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".yml"))) {
    const documents = readFileSync(join(rulesDir, file), "utf8")
      .split(/^---$/m)
      .filter((document) => /^language: TypeScript$/m.test(document))
      .map((document) => document.replace(/^id: (.+)$/m, "id: $1-tsx").replace(/^language: TypeScript$/m, "language: Tsx"));
    if (documents.length > 0) writeFileSync(join(twins, file.replaceAll("/", "__")), documents.join("---"));
  }
  const cli = join(pigenDir, "node_modules/.bin/ast-grep");
  /** Scans `tree`, a copy of pigen's paths: the CLI reads `files` and `ignores` relative to its config, so the config goes there. */
  return (tree: string, onlyRule?: string): Report[] => {
    writeFileSync(join(tree, "sgconfig.yml"), `ruleDirs:\n  - ${rulesDir}\n  - ${twins}\n`);
    const result = spawnSync(
      cli,
      [
        "scan",
        "--config",
        "sgconfig.yml",
        ...SKIPPED_BY_PIGEN.flatMap((glob) => ["--globs", `!${glob}`]),
        ...(onlyRule === undefined ? [] : ["--filter", `^${onlyRule}(-tsx)?$`]),
        "--json=compact",
        ...["apps", "packages", "scripts"].filter((folder) => readdirSync(tree).includes(folder)),
      ],
      { cwd: tree, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    );
    if (result.error !== undefined) throw result.error;
    const parsed = CliMatchesSchema.safeParse(JSON.parse(result.stdout || "null"));
    if (!parsed.success) throw new Error(`ast-grep scan failed: ${result.stderr}`);
    return parsed.data.map((match) => ({
      rule: match.ruleId.replace(/-tsx$/, ""),
      file: match.file.replace(/^\.\//, ""),
      line: match.range.start.line + 1,
    }));
  };
}

/** What zita reports on `files` under `tree`, every check applied. */
function zitaReports(set: RuleSet, roles: RoleMap, tree: string, files: readonly string[]): Report[] {
  return files.flatMap((file) => {
    const rules = matchingRules(file, set.rules, roles, ALL_APPLIED);
    if (rules.length === 0) return [];
    const source = readFileSync(join(tree, file), "utf8");
    return rules.flatMap((rule) => findMatches(rule, file, source).map((match) => ({ rule: rule.id, file, line: match.line })));
  });
}

function writeTree(root: string, files: readonly string[], content: (file: string) => string | Buffer): void {
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content(file));
  }
}

const PIGEN_DIR = process.env["PIGEN_DIR"];

describe.skipIf(PIGEN_DIR === undefined)("on pigen's tree, against pigen's own harness (PIGEN_DIR)", () => {
  const pigenDir = PIGEN_DIR ?? "";
  const tracked = () =>
    execFileSync("git", ["-C", pigenDir, "ls-files"], { encoding: "utf8" })
      .trim()
      .split("\n")
      .filter((file) => /^(apps|packages|scripts)\//.test(file));

  test("each rule reports the same lines, but in files that play no role, and none in a generated or vendored file", async () => {
    const [set, roles] = await Promise.all([loadRules(PIGEN_ZITA), roleMap()]);
    const files = tracked();
    const tree = makeDir("zita-pigen-tree-");
    writeTree(tree, files, (file) => readFileSync(join(pigenDir, file)));
    const before = pigenHarness(pigenDir)(tree);
    const after = zitaReports(set, roles, tree, files);
    const beforeKeys = new Set(before.map(reportKey));
    const afterKeys = new Set(after.map(reportKey));
    const unexplained = [
      ...before.filter((report) => !afterKeys.has(reportKey(report))).map((report) => ({ report, zitaFires: false })),
      ...after.filter((report) => !beforeKeys.has(reportKey(report))).map((report) => ({ report, zitaFires: true })),
    ].filter(({ report, zitaFires }) => explain(report.file, zitaFires, roles) === null);
    expect(unexplained).toEqual([]);
    expect(after.filter((report) => isUnread(roles, report.file))).toEqual([]);
    expect(after.length).toBeGreaterThan(0);
  });

  test("with each rule's first invalid example in every code file, each rule fires in the same files, but in files that play no role", async () => {
    const [set, roles] = await Promise.all([loadRules(PIGEN_ZITA), roleMap()]);
    const code = tracked().filter((file) => /\.(ts|tsx|mts|cts)$/.test(file));
    const harness = pigenHarness(pigenDir);
    const unexplained: string[] = [];
    const unread: string[] = [];
    for (const rule of set.rules) {
      const example = rule.fixtures.invalid[0]!;
      const tree = makeDir("zita-pigen-planted-");
      writeTree(tree, code, () => example);
      const before = new Set(harness(tree, rule.id).map((report) => report.file));
      for (const file of code) {
        const zitaFires = runsOn(rule, file, roles) && findMatches(rule, file, example).length > 0;
        if (zitaFires && isUnread(roles, file)) unread.push(`${rule.id} fires in ${file}`);
        if (before.has(file) === zitaFires) continue;
        if (explain(file, zitaFires, roles) === null) unexplained.push(`${rule.id} ${zitaFires ? "fires" : "is silent"} in ${file}`);
      }
    }
    expect(unexplained).toEqual([]);
    expect(unread).toEqual([]);
  });
});
