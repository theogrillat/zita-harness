/**
 * pigen's sixty-seven ast-grep rules, rewritten in zita's form in its `.zita/`
 * (kept here until pigen carries it, TECH-172).
 *
 * pigen scoped each rule by folder (`files` and `ignores`); zita scopes it by
 * role. Where roles cannot say what the folders said, the rule reads more or
 * fewer files than before: each such change is listed below with its reason,
 * and the tests hold every rule to pigen's own scope expectations except there.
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
import { matchesGlob } from "../src/globs.ts";
import { placeOf, readRoleMap, type RoleMap } from "../src/roles.ts";
import { findMatches, loadRules, matchingRules, type Rule, type RuleSet } from "../src/rules.ts";
import { SKILLS } from "../src/skills.ts";
import { makeDir } from "./helpers.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(resolve(HERE, ".."), "dist/cli.js");
const PIGEN = join(HERE, "fixtures/pigen");
const PIGEN_ZITA = join(PIGEN, ".zita");
const ALL_APPLIED: ReadonlySet<string> = new Set(CHECKS.map((check) => check.id));

/**
 * The rules whose old folder scope roles cannot say. `wider`: zita reads these
 * files too, which pigen's rule skipped. `narrower`: zita skips these files,
 * which pigen's rule read. Paths are pigen's.
 */
const SCOPE_CHANGES: Readonly<Record<string, { wider?: readonly string[]; narrower?: readonly string[]; why: string }>> = {
  "arc-1-only-registries-know-the-app": {
    wider: ["packages/**"],
    why: "the rule read everything under the apps' src but app/; the apps' common/ is platform, and so are the packages",
  },
  "fea-1-nothing-reaches-into-a-feature": {
    wider: ["packages/**"],
    why: "the rule read the apps' src outside features/ and app/, which is core and platform; the packages are platform too",
  },
  "fea-6-platform-never-imports-up": {
    wider: ["packages/catalog/**"],
    why: "the rule read the apps' common/ only; the packages are platform too, and only ui (ui-kit) and protocol (wire types) can be left out by role",
  },
  "arc-4-receive-dependencies": {
    wider: ["apps/server/src/features/**"],
    why: "the rule read every action and the web app's features; no role is the web app's features alone, so the server's feature files outside actions/ are read too",
  },
  "arc-6-thin-route-files": {
    wider: ["apps/*/src/app/**"],
    why: "the rule read the web app's app/routes/ only; no role is the route files, so it reads the whole registry of both apps",
  },
  "dat-9-navigation-lives-in-the-url": {
    wider: ["apps/server/src/**"],
    why: "the rule read the web app's app/ and features/; no role is one app, so the server's registry and features are read too",
  },
  ...Object.fromEntries(
    [
      "dat-10-shared-state-lives-in-atoms",
      "dat-11-writes-in-a-row",
      "dat-12-effect-that-only-sets-state",
      "dat-13-flag-watched-by-an-effect",
      "dat-15-effect-without-cleanup",
      "dat-2-second-boolean-state",
      "dat-3-async-status-in-state",
      "dat-3-fetch-in-effect",
      "dat-7-state-seeded-from-another-owner",
      "fea-11-server-data-through-atoms",
      "fea-11-tokens-not-literals",
      "prd-8-no-clobbered-updates",
    ].map((id) => [
      id,
      {
        wider: ["apps/server/src/**"],
        why: "the rule read the web app and packages/catalog; no role is one app, so the server's src is read too",
      },
    ]),
  ),
  "arc-8-agent-sdks-only-in-adapters": {
    narrower: ["apps/web/src/**/adapters/**"],
    why: "the rule skipped the server's adapters only; no role is one app's adapters, so it skips every adapter",
  },
  "arc-8-a2ui-renderer-only-in-catalog": {
    narrower: ["apps/*/src/common/**", "apps/server/src/**/adapters/**"],
    why: "the rule skipped packages/catalog and the web app's adapters; packages/catalog is platform like the apps' common/, so the rule leaves out platform and every adapter",
  },
  "fea-11-toasts-through-notifications": {
    narrower: ["apps/*/src/**/adapters/**"],
    wider: ["apps/web/src/common/notifications.{ts,tsx}"],
    why: "the rule skipped one file, apps/web/src/common/notifications.ts(x); a rule names no file, so it skips every adapter instead, and the notifications service belongs in an adapters/ folder",
  },
};

/** pigen's harness skips these for every rule (`scan-rules.ts`); zita has no repo-wide skip, and the role map gives them roles. */
const SKIPPED_BY_PIGEN = ["**/*.gen.ts", "packages/ui/src/components/ui/**"];

const roleMap = () => readRoleMap(PIGEN_ZITA);

/** Whether `rule` runs on `file` when every check is applied. */
const runsOn = (rule: Rule, file: string, roles: RoleMap) => matchingRules(file, [rule], roles, ALL_APPLIED).length > 0;

/** Why zita and pigen's harness disagree on `file` for `rule`, or `null` when nothing explains it. */
function explain(rule: string, file: string, zitaFires: boolean, roles: RoleMap): string | null {
  if (!zitaFires && placeOf(roles, file).project === null) return "the file plays no role in pigen's role map";
  if (zitaFires && SKIPPED_BY_PIGEN.some((glob) => matchesGlob(file, glob))) return "pigen's harness skips generated and vendored files";
  const scope = SCOPE_CHANGES[rule];
  const changed = (zitaFires ? scope?.wider : scope?.narrower) ?? [];
  if (scope !== undefined && changed.some((glob) => matchesGlob(file, glob))) return scope.why;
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

  test("every scope change names a rule that exists", async () => {
    const ids = new Set((await loadRules(PIGEN_ZITA)).rules.map((rule) => rule.id));
    expect(Object.keys(SCOPE_CHANGES).filter((id) => !ids.has(id))).toEqual([]);
  });
});

const ScopesSchema = z.record(z.string(), z.object({ fires: z.array(z.string()), silent: z.array(z.string()) }));
/** pigen's `rules/ast-grep-rules/rule-scopes.json`: per rule, paths where it must fire and paths where it must stay silent. */
const SCOPES = ScopesSchema.parse(JSON.parse(readFileSync(join(HERE, "fixtures/pigen-rule-scopes.json"), "utf8")));

describe("pigen's scope expectations", () => {
  test.each(Object.entries(SCOPES))("%s fires and stays silent where it did, but for a listed scope change", async (id, scope) => {
    const [set, roles] = await Promise.all([loadRules(PIGEN_ZITA), roleMap()]);
    const rule = set.rules.find((candidate) => candidate.id === id);
    expect(rule, id).toBeDefined();
    const expectations = [
      ...scope.fires.map((file) => ({ file, fires: true })),
      ...scope.silent.map((file) => ({ file, fires: false })),
    ];
    for (const { file, fires } of expectations) {
      // Where a listed change explains it, zita does the opposite of what pigen expected.
      const changed = explain(id, file, !fires, roles) !== null;
      expect(runsOn(rule!, file, roles), `${id} on ${file}`).toBe(changed ? !fires : fires);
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

  test("each rule reports the same lines, but where explained", async () => {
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
    ].filter(({ report, zitaFires }) => explain(report.rule, report.file, zitaFires, roles) === null);
    expect(unexplained).toEqual([]);
    expect(after.length).toBeGreaterThan(0);
  });

  test("with each rule's first invalid example in every code file, each rule fires in the same files, but where explained", async () => {
    const [set, roles] = await Promise.all([loadRules(PIGEN_ZITA), roleMap()]);
    const code = tracked().filter((file) => /\.(ts|tsx|mts|cts)$/.test(file));
    const harness = pigenHarness(pigenDir);
    const unexplained: string[] = [];
    const seen = new Set<string>();
    for (const rule of set.rules) {
      const example = rule.fixtures.invalid[0]!;
      const tree = makeDir("zita-pigen-planted-");
      writeTree(tree, code, () => example);
      const before = new Set(harness(tree, rule.id).map((report) => report.file));
      for (const file of code) {
        const zitaFires = runsOn(rule, file, roles) && findMatches(rule, file, example).length > 0;
        if (before.has(file) === zitaFires) continue;
        const why = explain(rule.id, file, zitaFires, roles);
        if (why === null) unexplained.push(`${rule.id} ${zitaFires ? "fires" : "is silent"} in ${file}`);
        else if (SCOPE_CHANGES[rule.id]?.why === why) seen.add(rule.id);
      }
    }
    expect(unexplained).toEqual([]);
    // Every listed scope change shows on pigen's tree: the list holds nothing stale.
    expect([...seen].sort()).toEqual(Object.keys(SCOPE_CHANGES).sort());
  });
});
