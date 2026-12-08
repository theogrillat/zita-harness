/**
 * The thresholds: zita's names and defaults, the repo's overrides in
 * `.zita/thresholds.json`, and where they show. How an override changes one
 * check's result is tested beside each check, at the check seam; the warning
 * at session start, in `reviews-session.test.ts`.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { CHECKS } from "../src/checks.ts";
import zita from "../src/index.ts";
import { DEFAULT_THRESHOLDS, readThresholds, THRESHOLDS, thresholdsWarning } from "../src/thresholds.ts";
import { allApplied, loadExtension, makeContext, makeDir, makeRepo, write, writeRoles, writeTypeScript, writeZitaHooks } from "./helpers.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

beforeEach(() => {
  vi.stubEnv("ZITA_HOME", makeDir("zita-home-"));
  return () => vi.unstubAllEnvs();
});

function sourceFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)));
}

/** The folders that hold the checks: the code scans, the turn-end checks, the push gates and the judged checks. */
const CHECK_SOURCES = [...sourceFiles("src/code-scans/scans"), ...sourceFiles("src/turn-end/checks"), ...sourceFiles("src/gates"), ...sourceFiles("src/judged")];

/** What runs the repo's own commands: its tests, its type checker, its linter. */
const COMMAND_RUNNERS = ["src/turn-end/test-runner.ts", "src/type-command.ts", "src/ruff.ts"];

/**
 * Named numbers in the checks that are not thresholds: units, a fact about
 * booleans, an output buffer, how many planted bugs a message lists, and the
 * numbers a skill states as its rule, which a repo cannot move.
 */
const NOT_THRESHOLDS = new Set([
  "BOOLEAN_VALUES",
  "PERCENT",
  "MS_PER_DAY",
  "MS_PER_SECOND",
  "MAX_OUTPUT_BYTES",
  "MAX_LISTED",
  // How many words a judged finding lists, and how much code a question shows the model.
  "MAX_WORDS_LISTED",
  "MAX_CHARACTERS",
  // How much code around a disputed finding the judge is shown.
  "CONTEXT_LINES",
  "WHOLE_FILE_LINES",
  // feature-slices › Shared on the third use (SIM-5); deep-modules › One job (DES-15).
  "COPIES_ALLOWED_ACROSS_FEATURES",
  "MIN_FEATURES",
]);

describe("zita's thresholds", () => {
  test("each has a unique name that says what it measures, the check IDs that read it, and a valid default", () => {
    const names = THRESHOLDS.map((threshold) => threshold.name);
    expect(new Set(names).size).toBe(names.length);
    const ids = new Set(CHECKS.map((check) => check.id));
    for (const threshold of THRESHOLDS) {
      expect(threshold.name).toMatch(/^[a-z]+(-[a-z]+)*$/);
      expect(threshold.measures, threshold.name).not.toBe("");
      // `lint`: read by whatever check a lint rule of the repo's linter maps to. Otherwise, the IDs that read it.
      if (threshold.checks !== "lint") {
        expect(threshold.checks.length, threshold.name).toBeGreaterThan(0);
        for (const id of threshold.checks) expect(ids.has(id), `${threshold.name} reads ${id}`).toBe(true);
      }
      if (threshold.kind === "share") expect(threshold.default >= 0 && threshold.default <= 1, threshold.name).toBe(true);
      else expect(Number.isInteger(threshold.default) && threshold.default >= (threshold.min ?? 0), threshold.name).toBe(true);
    }
  });

  test("no check holds a number of its own: every named number in a check is a unit, a display limit or a skill's own rule", () => {
    for (const file of CHECK_SOURCES) {
      const named = [...readFileSync(join(ROOT, file), "utf8").matchAll(/^const ([A-Z][A-Z0-9_]*) = ("?[\d_.]+"?);/gm)].map((match) => match[1]!);
      expect(named.filter((name) => !NOT_THRESHOLDS.has(name)), file).toEqual([]);
    }
  });

  test("every threshold is read by a check, or, for a time limit, by what runs the repo's command", () => {
    const sources = [...CHECK_SOURCES, ...COMMAND_RUNNERS].map((file) => readFileSync(join(ROOT, file), "utf8")).join("\n");
    for (const threshold of THRESHOLDS) expect(sources, threshold.name).toContain(`"${threshold.name}"`);
  });
});

describe(".zita/thresholds.json", () => {
  const zitaDir = (content: string | null) => {
    const root = makeDir();
    if (content !== null) write(root, ".zita/thresholds.json", content);
    return join(root, ".zita");
  };

  test("missing: every threshold is zita's default, and nothing is said", async () => {
    const set = await readThresholds(zitaDir(null));
    expect(set).toMatchObject({ problem: "missing", overrides: [], flags: [] });
    expect(set.values).toEqual(DEFAULT_THRESHOLDS);
    expect(thresholdsWarning(set)).toBeNull();
  });

  test("an override replaces the default for the checks; the rest keep zita's", async () => {
    const set = await readThresholds(zitaDir(JSON.stringify({ thresholds: { "common-case-callers-min": 3, "planted-bugs-caught-share-min": 0.6 } })));
    expect(set.problem).toBeNull();
    expect(set.values).toEqual({ ...DEFAULT_THRESHOLDS, "common-case-callers-min": 3, "planted-bugs-caught-share-min": 0.6 });
    expect(set.overrides.map(({ threshold, value }) => [threshold.name, value])).toEqual([
      ["common-case-callers-min", 3],
      ["planted-bugs-caught-share-min", 0.6],
    ]);
    expect(thresholdsWarning(set)).toBeNull();
  });

  test("an unknown name or a value out of range is flagged and ignored; the other overrides apply", async () => {
    const dir = zitaDir(
      JSON.stringify({ thresholds: { "test-lines-max": 50, "no-such-threshold": 3, "coupled-commits-share-min": 70, "redone-lines-min": 2.5, "young-code-days": "7" } }),
    );
    const set = await readThresholds(dir);
    expect(set.values).toEqual({ ...DEFAULT_THRESHOLDS, "test-lines-max": 50 });
    expect(set.flags).toEqual([
      { kind: "unknown", name: "no-such-threshold" },
      { kind: "bad-value", name: "coupled-commits-share-min", value: 70, expected: "a number from 0 to 1" },
      { kind: "bad-value", name: "young-code-days", value: "7", expected: "a whole number, 1 or more" },
      { kind: "bad-value", name: "redone-lines-min", value: 2.5, expected: "a whole number, 1 or more" },
    ]);
    expect(thresholdsWarning(set)).toBe(
      `zita: ${join(dir, "thresholds.json")}: 1 unknown threshold, 3 values out of range; those overrides are ignored. /zita status lists them.`,
    );
  });

  test("a file that is not JSON or has the wrong shape warns once, and every threshold keeps its default", async () => {
    for (const content of ["{ nope", JSON.stringify({ "test-lines-max": 50 })]) {
      const set = await readThresholds(zitaDir(content));
      expect(set.problem).not.toBeNull();
      expect(set.values).toEqual(DEFAULT_THRESHOLDS);
      expect(thresholdsWarning(set)).toMatch(/^zita: .*thresholds\.json is invalid: .*\. Every threshold keeps zita's default\./);
    }
  });
});

/** A repo with zita on and a role map, and the given thresholds file. */
function activeRepo(thresholds: unknown): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}');
  write(root, ".zita/checks.json", JSON.stringify({ checks: allApplied() }));
  writeRoles(root);
  if (thresholds !== null) write(root, ".zita/thresholds.json", typeof thresholds === "string" ? thresholds : JSON.stringify(thresholds));
  return root;
}

async function status(root: string) {
  writeZitaHooks(root);
  const { commands } = loadExtension(zita);
  const ctx = makeContext(root);
  await commands.get("zita")!("status", ctx);
  return ctx.notifications[0]!;
}

describe("/zita status", () => {
  test("with no override, says every check uses zita's defaults", async () => {
    const { message, level } = await status(activeRepo(null));
    expect(message).toContain(`Thresholds: none overridden; every check uses zita's defaults (${String(THRESHOLDS.length)} thresholds).`);
    expect(message).not.toContain("Flagged thresholds");
    expect(level).toBe("info");
  });

  test("lists each override beside zita's default, and only the overrides", async () => {
    const root = activeRepo({ thresholds: { "test-lines-max": 50, "planted-bugs-caught-share-min": 0.6, "hotspots-ranked": 10 } });
    const { message } = await status(root);
    const lines = message.split("\n");
    const start = lines.indexOf(`Thresholds overridden in ${join(root, ".zita/thresholds.json")} (3 of ${String(THRESHOLDS.length)}):`);
    expect(start).toBeGreaterThan(-1);
    expect(lines.slice(start + 1, start + 4)).toEqual([
      "- test-lines-max (TST-13): 50, zita's default 30. Measures the most lines a test may take.",
      "- planted-bugs-caught-share-min (TST-7): 0.6 (60%), zita's default 0.8 (80%). Measures the share of bugs planted in the new lines that the tests must catch for the push to go on.",
      "- hotspots-ranked (DES-22): 10, same as zita's default. Measures how many of the worst hotspots a change may not make longer.",
    ]);
    expect(message).not.toContain("state-combinations-max");
  });

  test("flags an unknown threshold and a bad value", async () => {
    const root = activeRepo({ thresholds: { "test-lines-max": 50, "no-such-threshold": 3, "young-code-days": 0 } });
    const { message, level } = await status(root);
    expect(level).toBe("warning");
    expect(message).toContain("- test-lines-max (TST-13): 50, zita's default 30.");
    expect(message).toContain(
      [
        "Flagged thresholds (2):",
        "- no-such-threshold is not a zita threshold; its override is ignored.",
        "- young-code-days is set to 0, not a whole number, 1 or more; its override is ignored and zita's default holds.",
      ].join("\n"),
    );
  });

  test("names an invalid file", async () => {
    const root = activeRepo("{ nope");
    const { message, level } = await status(root);
    expect(level).toBe("warning");
    expect(message).toMatch(/\.zita\/thresholds\.json is invalid: not valid JSON.*\. Every threshold keeps zita's default\./);
  });
});

describe("onboarding.md", () => {
  test("lists the threshold overrides with their defaults", async () => {
    const root = activeRepo({ thresholds: { "test-lines-max": 50, "no-such-threshold": 1 } });
    const { commands } = loadExtension(zita);
    await commands.get("zita")!("onboarding", makeContext(root));
    const text = readFileSync(join(root, ".zita/onboarding.md"), "utf8");
    expect(text).toContain(
      ["Overridden: 1 threshold:", "", "- test-lines-max (TST-13): 50, zita's default 30", "", "1 flag in thresholds.json; `/zita status` lists them."].join("\n"),
    );
  });
});

/** Command seam: `zita check commit` on a temporary repo, a code scan judging by the repo's thresholds. */
describe("zita check", () => {
  const CLI = join(ROOT, "dist/cli.js");
  const home = makeDir("zita-home-");
  const globalConfig = join(home, "gitconfig");
  writeFileSync(globalConfig, "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n");
  const env = { ...process.env, ZITA_HOME: home, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1" };
  const run = (cwd: string, command: string, ...args: string[]) => {
    const result = spawnSync(command, args, { cwd, encoding: "utf8", env });
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  };

  /** Three callers pass the same literal: fewer than the five DES-6 asks for by default. */
  function repoWithThreeCallers(thresholds: unknown): string {
    const root = makeDir();
    run(root, "git", "init", "-q");
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "DES-6": { status: "applied", blocking: true } } }));
    writeRoles(root);
    writeTypeScript(root);
    if (thresholds !== null) write(root, ".zita/thresholds.json", JSON.stringify(thresholds));
    write(root, "tsconfig.json", JSON.stringify({ compilerOptions: { strict: true, lib: ["ES2024"], module: "Preserve", moduleResolution: "Bundler" }, include: ["src"] }));
    write(root, "src/start.ts", "export const start = 0;\n");
    run(root, "git", "add", ".");
    expect(run(root, "git", "commit", "-qm", "start", "--no-verify").code).toBe(0);
    write(root, "src/bytes.ts", "export function formatBytes(size: number, binary: boolean): number {\n  return binary ? size / 1024 : size / 1000;\n}\n");
    write(root, "src/sizes.ts", 'import { formatBytes } from "./bytes";\nexport const sizes = [formatBytes(1, true), formatBytes(2, true), formatBytes(3, true)];\n');
    return root;
  }

  test("an override changes whether the commit is stopped", () => {
    expect(run(repoWithThreeCallers(null), process.execPath, CLI, "check", "commit")).toMatchObject({ code: 0 });

    const { code, stderr } = run(repoWithThreeCallers({ thresholds: { "common-case-callers-min": 3 } }), process.execPath, CLI, "check", "commit");
    expect(code).toBe(1);
    expect(stderr).toContain("3 of 3 callers of formatBytes pass true for binary. Make that the default");
  });
});
