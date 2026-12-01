/**
 * Check seam: each turn-end check run on a fake repo, read through a role map.
 * These are pigen's scan tests, with pigen's folder rules replaced by its role
 * map (`test/fixtures/pigen/.zita/roles.json`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { measured, named } from "../../src/turn-end/findings.ts";
import { findCheck } from "../../src/checks.ts";
import { SKILLS } from "../../src/skills.ts";
import { changeSize, changeSizeCheck } from "../../src/turn-end/checks/ctx-1-change-size.ts";
import { vagueFileNamesCheck } from "../../src/turn-end/checks/des-20-vague-file-names.ts";
import { featureGrowthCheck } from "../../src/turn-end/checks/fea-10-feature-growth.ts";
import { featureLocalityCheck } from "../../src/turn-end/checks/fea-2-feature-locality.ts";
import { coreChurnCheck } from "../../src/turn-end/checks/fea-3-core-churn.ts";
import { knownRolesCheck } from "../../src/turn-end/checks/fea-8-known-roles.ts";
import { plugInCostCheck } from "../../src/turn-end/checks/fea-9-plug-in-cost.ts";
import { newDependenciesCheck } from "../../src/turn-end/checks/prd-18-new-dependencies.ts";
import { suppressionsAddedCheck } from "../../src/turn-end/checks/sim-4-suppressions-added.ts";
import { frontDoorTestCheck } from "../../src/turn-end/checks/tst-10-front-door-test.ts";
import { weakenedSuiteCheck } from "../../src/turn-end/checks/tst-6-weakened-suite.ts";
import { domainHasUnitTestsCheck } from "../../src/turn-end/checks/tst-9-domain-has-unit-tests.ts";
import { layoutOf } from "../../src/turn-end/layout.ts";
import { GIT_CHECKS, TURN_END_CHECKS } from "../../src/turn-end/run.ts";
import { fakeRepo, mapOf, pigen } from "./fake-repo.ts";

describe("the turn-end checks", () => {
  test("are the twelve that need only git and paths, the eleven that run a tool, then the nine push gates, each a check ID zita defines", () => {
    expect(GIT_CHECKS.map((check) => check.id)).toEqual([
      "CTX-1",
      "DES-20",
      "FEA-10",
      "FEA-2",
      "FEA-3",
      "FEA-8",
      "FEA-9",
      "PRD-18",
      "SIM-4",
      "TST-10",
      "TST-6",
      "TST-9",
    ]);
    expect(TURN_END_CHECKS.slice(GIT_CHECKS.length).map((check) => check.id)).toEqual([
      "BLD-2",
      "TST-8",
      "TST-19",
      "SIM-1",
      "FEA-1",
      "FEA-6",
      "ARC-1",
      "FEA-7",
      "SIM-5",
      "PRD-13",
      "PRD-17",
      "FEA-4",
      "TST-1",
      "TST-21",
      "TST-7",
      "DES-1",
      "FEA-5",
      "DES-15",
      "DES-22",
      "DES-23",
    ]);
    for (const check of TURN_END_CHECKS) expect(findCheck(check.id), check.id).toBeDefined();
  });

  test("every fix names a section of a skill zita serves", () => {
    const repo = fakeRepo({
      base: {
        "apps/web/src/features/health/HealthStatus.tsx": "a",
        "apps/server/src/features/health/routes.ts": "a",
        "apps/server/src/features/health/health.test.ts": "expect(1);",
        "apps/web/package.json": "{}",
        "vitest.config.ts": "a",
      },
      head: {
        "apps/web/src/features/health/HealthStatus.tsx": "a\nb\n// @ts-ignore",
        "apps/server/src/features/sessions/routes.ts": "a",
        "apps/server/src/features/health/domain/uptime.ts": "export function up() {}",
        "apps/server/src/common/utils.ts": "x",
        "apps/web/package.json": '{"dependencies":{"x":"1"}}',
        "vitest.config.ts": "b",
      },
    });
    const fixes = GIT_CHECKS.flatMap((check) => check.run(repo, pigen()).flatMap((found) => found.fix ?? []));
    expect(fixes.length).toBeGreaterThan(5);
    for (const fix of new Set(fixes)) {
      const [skill = "", section = ""] = fix.split(" › ");
      expect(SKILLS.map((served) => served.name), fix).toContain(skill);
      const paradigm = readFileSync(join(import.meta.dirname, "..", "..", "paradigms", `${skill}.md`), "utf8");
      expect(paradigm.split("\n"), fix).toContain(`## ${section}`);
    }
  });
});

describe("CTX-1 change size", () => {
  test("counts changed files and lines, leaving out lockfiles and generated files", () => {
    const repo = fakeRepo({
      base: { "apps/web/src/a.ts": "one" },
      head: {
        "apps/web/src/a.ts": "one\ntwo",
        "apps/web/src/b.ts": "three",
        "bun.lock": "lots",
        "apps/web/package-lock.json": "lots",
        "apps/web/src/app/route-tree.gen.ts": "generated",
      },
    });

    expect(changeSize(repo)).toEqual({ files: 2, lines: 2 });
    expect(changeSizeCheck.run(repo, pigen())).toEqual([{ blocking: false, subject: measured("change", 2), message: "2 lines changed in 2 files" }]);
  });
});

describe("DES-20 file names", () => {
  test("flags files that play a role and are named after nothing", () => {
    const repo = fakeRepo({
      head: {
        "apps/web/src/common/utils.ts": "",
        "apps/server/src/features/health/helpers.ts": "",
        "apps/web/src/common/clock.ts": "",
        "apps/web/src/common/adapters/api-client.ts": "",
        // Plays no role: not judged.
        "docs/shared.md": "",
      },
    });

    expect(vagueFileNamesCheck.run(repo, pigen())).toMatchObject([
      { blocking: true, file: "apps/web/src/common/utils.ts" },
      { blocking: true, file: "apps/server/src/features/health/helpers.ts" },
    ]);
  });
});

describe("FEA-10 features that keep growing", () => {
  test("reports how much a touched feature grew, tests left out", () => {
    const repo = fakeRepo({
      base: { "apps/web/src/features/health/HealthStatus.tsx": "a\nb" },
      head: {
        "apps/web/src/features/health/HealthStatus.tsx": "a\nb\nc",
        "apps/web/src/features/health/health-atoms.ts": "d",
        "apps/web/src/features/health/HealthStatus.test.tsx": "e\nf\ng",
      },
    });

    expect(featureGrowthCheck.run(repo, pigen())).toMatchObject([
      { blocking: false, message: 'feature "health" grew from 2 to 4 lines (+100%)' },
    ]);
  });

  test("says nothing about a new feature, which has no size to compare with", () => {
    const repo = fakeRepo({ head: { "apps/web/src/features/health/HealthStatus.tsx": "a" } });

    expect(featureGrowthCheck.run(repo, pigen())).toEqual([]);
  });
});

describe("FEA-2 feature locality", () => {
  test("reports the share of changed code lines inside the feature, its wire types in, registry lines out", () => {
    const repo = fakeRepo({
      head: {
        "apps/web/src/features/health/HealthStatus.tsx": "a\nb",
        "packages/protocol/src/health.ts": "c",
        "apps/web/src/common/clock.ts": "d",
        "apps/web/src/app/routes/index.tsx": "e\nf\ng",
      },
    });

    expect(featureLocalityCheck.run(repo, pigen())).toMatchObject([
      { blocking: false, message: '75% of the changed code lines are inside feature "health" (3 of 4)' },
    ]);
  });

  test("says nothing when the change touches no feature", () => {
    const repo = fakeRepo({ head: { "apps/web/src/common/clock.ts": "d" } });

    expect(featureLocalityCheck.run(repo, pigen())).toEqual([]);
  });
});

describe("FEA-3 core churn", () => {
  test("reports core and platform lines changed along with a feature", () => {
    const repo = fakeRepo({
      head: {
        "apps/server/src/features/health/routes.ts": "a",
        "apps/server/src/common/clock.ts": "b\nc",
      },
    });

    expect(coreChurnCheck.run(repo, pigen())).toMatchObject([
      { blocking: false, message: "this feature change also changed 2 core or platform lines: apps/server/src/common/clock.ts" },
    ]);
  });

  test("says nothing when only the feature changed", () => {
    const repo = fakeRepo({ head: { "apps/server/src/features/health/routes.ts": "a" } });

    expect(coreChurnCheck.run(repo, pigen())).toEqual([]);
  });
});

describe("FEA-8 every file has a known role", () => {
  test("accepts pigen's files: under its map, every file in a project plays a role", () => {
    const files = readFileSync(join(import.meta.dirname, "..", "fixtures", "pigen-files.txt"), "utf8").trim().split("\n");
    const repo = fakeRepo({ head: Object.fromEntries(files.map((file) => [file, ""])) });

    expect(knownRolesCheck.run(repo, pigen())).toEqual([]);
  });

  test("flags a file inside a project that plays no role, and leaves files outside every project alone", () => {
    const layout = layoutOf(
      mapOf([
        {
          name: "web",
          root: "apps/web/src",
          roles: {
            feature: { include: ["features/<feature>/**"] },
            registry: { include: ["app/**"] },
            platform: { include: ["common/**"] },
          },
        },
      ]),
    );
    const repo = fakeRepo({
      head: {
        "apps/web/src/features/health/HealthStatus.tsx": "",
        "apps/web/src/app/main.tsx": "",
        "apps/web/src/loose.ts": "",
        "apps/web/src/stray/thing.ts": "",
        "apps/web/vite.config.ts": "",
        "README.md": "",
      },
    });

    expect(knownRolesCheck.run(repo, layout)).toMatchObject([
      { blocking: true, file: "apps/web/src/loose.ts" },
      { blocking: true, file: "apps/web/src/stray/thing.ts" },
    ]);
  });
});

describe("FEA-9 new features plug in cheaply", () => {
  test("reports files a new feature changed outside its folders and the registries", () => {
    const repo = fakeRepo({
      base: { "apps/server/src/common/clock.ts": "a" },
      head: {
        "apps/server/src/common/clock.ts": "a\nb",
        "apps/server/src/features/sessions/routes.ts": "c",
        "apps/server/src/app/create-app.ts": "d",
        "packages/protocol/src/sessions.ts": "e",
      },
    });

    expect(plugInCostCheck.run(repo, pigen())).toMatchObject([
      {
        blocking: false,
        message: 'new feature "sessions" came with 1 files changed outside its folders and the registries: apps/server/src/common/clock.ts',
      },
    ]);
  });

  test("says nothing when the feature already existed", () => {
    const repo = fakeRepo({
      base: { "apps/server/src/features/sessions/routes.ts": "c" },
      head: {
        "apps/server/src/features/sessions/routes.ts": "c",
        "apps/server/src/common/clock.ts": "a",
      },
    });

    expect(plugInCostCheck.run(repo, pigen())).toEqual([]);
  });
});

describe("PRD-18 new dependencies", () => {
  test("reports packages a change adds, workspace packages left out", () => {
    const repo = fakeRepo({
      base: { "apps/web/package.json": '{"dependencies":{"react":"19"}}' },
      head: {
        "apps/web/package.json": '{"dependencies":{"react":"19","sonner":"2","@pigen/ui":"workspace:*"},"devDependencies":{"vite":"8"}}',
      },
    });

    expect(newDependenciesCheck.run(repo, pigen())).toMatchObject([
      {
        blocking: false,
        file: "apps/web/package.json",
        message: "new dependency sonner. Say in the commit what it is for and why an installed package would not do",
      },
      { message: expect.stringMatching(/^new dependency vite\./) },
    ]);
  });

  test("says nothing about a manifest that does not parse", () => {
    const repo = fakeRepo({ head: { "package.json": "{ nope" } });

    expect(newDependenciesCheck.run(repo, pigen())).toEqual([]);
  });

  test("reports packages a change adds to a pyproject.toml, in every section that lists them", () => {
    const repo = fakeRepo({
      base: { "backend/pyproject.toml": '[project]\nname = "api"\ndependencies = ["FastAPI>=0.110"]\n' },
      head: {
        "backend/pyproject.toml": [
          "[project]",
          'name = "api"',
          "dependencies = [",
          '  "fastapi>=0.111",  # same package, other spelling',
          '  "httpx[http2]>=0.27 ; python_version >= \'3.11\'",',
          '  "shared @ file:///repo/libs/shared",',
          "]",
          "[project.optional-dependencies]",
          'docs = ["mkdocs"]',
          "[dependency-groups]",
          'dev = ["pytest", { include-group = "lint" }]',
          'lint = ["ruff"]',
          "[tool.poetry.dependencies]",
          'python = "^3.12"',
          'pydantic = "^2"',
          'local-lib = { path = "../local-lib", develop = true }',
          "[tool.poetry.group.test.dependencies]",
          'pytest-cov = "*"',
          "[tool.poetry.dev-dependencies]",
          'black = "*"',
        ].join("\n"),
      },
    });

    expect(newDependenciesCheck.run(repo, pigen()).map((found) => [found.file, found.message.split(".")[0]])).toEqual(
      ["httpx", "mkdocs", "pytest", "ruff", "pydantic", "pytest-cov", "black"].map((name) => ["backend/pyproject.toml", `new dependency ${name}`]),
    );
  });

  test("reports packages a change adds to a requirements file, options and local paths left out", () => {
    const repo = fakeRepo({
      base: { "requirements.txt": "django==5.0\n" },
      head: {
        "requirements.txt": "django==5.1\n# a comment\ncelery[redis]>=5  # queue\n-r requirements-dev.txt\n-e ./libs/shared\n./wheels/x.whl\n",
        "requirements-dev.txt": "pytest\n",
        "backend/notes.txt": "requests\n",
      },
    });

    expect(newDependenciesCheck.run(repo, pigen())).toMatchObject([
      { blocking: false, file: "requirements.txt", message: expect.stringMatching(/^new dependency celery\./) },
      { blocking: false, file: "requirements-dev.txt", message: expect.stringMatching(/^new dependency pytest\./) },
    ]);
  });

  test("leaves out the project naming its own extras, and local requirements, and reads a requirements/ folder", () => {
    const repo = fakeRepo({
      head: {
        "pyproject.toml": '[project]\nname = "My_Proj"\ndependencies = ["lib @ git+file:///repo/lib"]\n[project.optional-dependencies]\nall = ["my-proj[docs]"]\n',
        "requirements/base.txt": "attrs\n",
      },
    });

    expect(newDependenciesCheck.run(repo, pigen())).toMatchObject([{ file: "requirements/base.txt", message: expect.stringMatching(/^new dependency attrs\./) }]);
  });

  test("says nothing about a pyproject.toml that does not parse", () => {
    const repo = fakeRepo({ head: { "pyproject.toml": "[project\ndependencies = [" } });

    expect(newDependenciesCheck.run(repo, pigen())).toEqual([]);
  });
});

describe("SIM-4 suppressions added", () => {
  test("reports each suppression a change adds", () => {
    const repo = fakeRepo({
      base: { "apps/web/src/common/clock.ts": "const a = 1;" },
      head: {
        "apps/web/src/common/clock.ts": "const a = 1;\n// biome-ignore lint/style/noMagicNumbers: the spec says 7\nconst b = 7;",
      },
    });

    expect(suppressionsAddedCheck.run(repo, pigen())).toMatchObject([
      { blocking: false, file: "apps/web/src/common/clock.ts", line: 2 },
    ]);
  });

  test("leaves alone the rules and docs that spell the directives out: they play no role", () => {
    const repo = fakeRepo({
      head: {
        "rules/ast-grep-rules/rules/x.yml": "regex: '@ts-ignore'",
        "docs/harness/checks.md": "a bare biome-ignore is rejected",
      },
    });

    expect(suppressionsAddedCheck.run(repo, pigen())).toEqual([]);
  });
});

describe("TST-10 every feature has a front-door test", () => {
  test("accepts a feature with a test outside its domain rules, in each project", () => {
    const repo = fakeRepo({
      head: {
        "apps/server/src/features/health/routes.ts": "",
        "apps/server/src/features/health/health.test.ts": "const app = createApp(deps);",
        "apps/web/src/features/health/HealthStatus.tsx": "",
        "apps/web/src/features/health/HealthStatus.test.tsx": "render(<HealthStatus />);",
      },
    });

    expect(frontDoorTestCheck.run(repo, pigen())).toEqual([]);
  });

  test("flags a feature whose only tests are domain unit tests", () => {
    const repo = fakeRepo({
      head: {
        "apps/server/src/features/health/routes.ts": "",
        "apps/server/src/features/health/domain/uptime.test.ts": "const app = createApp(deps);",
      },
    });

    expect(frontDoorTestCheck.run(repo, pigen())).toMatchObject([
      { blocking: true, file: "apps/server/src/features/health", message: expect.stringContaining("project server") },
    ]);
  });

  test("judges each project's half of a feature on its own", () => {
    const repo = fakeRepo({
      head: {
        "apps/server/src/features/health/routes.ts": "",
        "apps/server/src/features/health/health.test.ts": "",
        "apps/web/src/features/health/HealthStatus.tsx": "",
      },
    });

    expect(frontDoorTestCheck.run(repo, pigen())).toMatchObject([{ file: "apps/web/src/features/health" }]);
  });
});

describe("TST-6 don't weaken the suite", () => {
  const ROUTES = "apps/server/src/features/health/routes.ts";
  const TEST = "apps/server/src/features/health/health.test.ts";

  test("flags a test deleted while its feature stays", () => {
    const repo = fakeRepo({ base: { [ROUTES]: "a", [TEST]: "expect(1).toBe(1);" }, head: { [ROUTES]: "a" } });

    expect(weakenedSuiteCheck.run(repo, pigen())).toMatchObject([{ blocking: true, file: TEST }]);
  });

  test("accepts tests deleted together with their feature", () => {
    const repo = fakeRepo({ base: { [ROUTES]: "a", [TEST]: "expect(1).toBe(1);" }, head: {} });

    expect(weakenedSuiteCheck.run(repo, pigen())).toEqual([]);
  });

  test("accepts a test deleted together with the file it sits next to", () => {
    const code = "apps/server/src/common/clock.ts";
    const test = "apps/server/src/common/clock.test.ts";
    const deletedWithItsCode = fakeRepo({ base: { [code]: "a", [test]: "expect(1).toBe(1);" }, head: {} });
    const deletedAlone = fakeRepo({ base: { [code]: "a", [test]: "expect(1).toBe(1);" }, head: { [code]: "a" } });

    expect(weakenedSuiteCheck.run(deletedWithItsCode, pigen())).toEqual([]);
    expect(weakenedSuiteCheck.run(deletedAlone, pigen())).toMatchObject([{ blocking: true, file: test }]);
  });

  test("flags a test that loses more assertions than it gains", () => {
    const repo = fakeRepo({
      base: { [TEST]: "expect(a).toBe(1);\nexpect(b).toBe(2);" },
      head: { [TEST]: "expect(a).toBe(1);" },
    });

    expect(weakenedSuiteCheck.run(repo, pigen())).toMatchObject([
      {
        blocking: true,
        file: TEST,
        message: "this change removes 1 more assertions than it adds. A change never weakens the suite: keep what each one protected",
      },
    ]);
  });

  test("flags a test that is switched off", () => {
    const repo = fakeRepo({ head: { [TEST]: 'it.todo("reports the uptime");' } });

    expect(weakenedSuiteCheck.run(repo, pigen())).toMatchObject([{ blocking: true, file: TEST, line: 1 }]);
  });

  test("leaves alone a file that plays no test role", () => {
    const repo = fakeRepo({ head: { "docs/testing.md": 'it.todo("x") is refused' } });

    expect(weakenedSuiteCheck.run(repo, pigen())).toEqual([]);
  });

  test("reports an edit to the test configuration", () => {
    const repo = fakeRepo({ base: { "vitest.config.ts": "a" }, head: { "vitest.config.ts": "b" } });

    expect(weakenedSuiteCheck.run(repo, pigen())).toMatchObject([{ blocking: false, file: "vitest.config.ts" }]);
  });
});

describe("TST-9 core rules have unit tests", () => {
  const UPTIME = "apps/server/src/features/health/domain/uptime.ts";
  const SOURCE = "const A = 1;\nexport function uptimeSeconds() {}\nexport const clamp = (n: number) => n;";

  test("flags each exported domain function no test beside it names", () => {
    const repo = fakeRepo({
      head: {
        [UPTIME]: SOURCE,
        "apps/server/src/features/health/domain/uptime.test.ts": "expect(uptimeSeconds()).toBe(1);",
      },
    });

    expect(domainHasUnitTestsCheck.run(repo, pigen())).toMatchObject([{ blocking: true, file: UPTIME, line: 3 }]);
  });

  test("flags every exported function when the folder has no test", () => {
    const repo = fakeRepo({ head: { [UPTIME]: SOURCE } });

    expect(domainHasUnitTestsCheck.run(repo, pigen())).toMatchObject([
      { file: UPTIME, line: 2 },
      { file: UPTIME, line: 3 },
    ]);
  });

  test("reads Python: each public top-level function no test beside it names", () => {
    const python = layoutOf(
      mapOf([{ name: "api", root: "backend/app", roles: { domain: { include: ["**/domain/**"] }, test: { include: ["**/test_*.py"] } } }]),
    );
    const PRICING = "backend/app/billing/domain/pricing.py";
    const source = [
      "import math",
      "def total(items):",
      "    def inner(x):",
      "        return x",
      "    return sum(items)",
      "async def refund(order):",
      "    pass",
      "def _round(value):",
      "    return value",
      "class Invoice:",
      "    def amount(self):",
      "        return 1",
    ].join("\n");
    const repo = fakeRepo({ head: { [PRICING]: source, "backend/app/billing/domain/test_pricing.py": "def test_total():\n    assert total([1]) == 1\n" } });

    expect(domainHasUnitTestsCheck.run(repo, python)).toEqual([
      {
        blocking: true,
        subject: named("refund"),
        message: "domain function refund has no unit test beside it. The pure core is where fast, exact tests are cheapest: cover its rules there",
        file: PRICING,
        line: 6,
        fix: "functional-core › Values in, values out",
      },
    ]);
  });
});
