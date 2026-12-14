/**
 * Command seam: with a `.zita/baseline.json`, the turn-end checks block only
 * what the change made. They run on temporary git repos
 * (`turn-end-check.ts`); `zita baseline` is the built command; the run on the
 * base commit is the real one, on a copy of that commit.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test, vi } from "vitest";
import { repoHome } from "../src/home.ts";
import { processStart } from "../src/process-identity.ts";
import { baseRunFile, baseRunsHome } from "../src/turn-end/base-run.ts";
import { checkChange } from "../src/turn-end/check-change.ts";
import type { AtBase } from "../src/turn-end/ratchet.ts";
import { FINDINGS_LOG } from "../src/turn-end/log.ts";
import { makeDir, write, writeRoles } from "./helpers.ts";
import { checkAtTurnEnd } from "./turn-end-check.ts";

const CLI = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "dist/cli.js");

/** A person in a terminal outside pi: no user or system git config, zita's files in a throwaway folder. */
const home = makeDir("zita-home-");
const globalConfig = join(home, "gitconfig");
writeFileSync(globalConfig, "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n");
const env: NodeJS.ProcessEnv = { ...process.env, ZITA_HOME: home, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1", PI_CODING_AGENT: undefined };

function run(command: string, args: readonly string[], cwd: string) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}
const git = (cwd: string, ...args: string[]) => run("git", args, cwd);
const zita = (cwd: string, ...args: string[]) => run(process.execPath, [CLI, ...args], cwd);
/** The turn-end checks on the working tree of `root`, outside pi. */
const turnEnd = (root: string, onBaseRun?: (line: string) => void) => checkAtTurnEnd(root, env, onBaseRun);

const castRule = (matcher = "kind: as_expression") => `id: no-blind-casts
check: DAT-6
roles: [domain]
language: TypeScript
message: A cast tells the compiler to stop checking. Parse or narrow the value instead.
rule:
  ${matcher}
fixtures:
  invalid:
    - const user = input as User;
  valid:
    - const user = parse(input);
`;

const OLD = "export const a = input as Order;\n";
const CAST = (code: string, line: number, file = "src/orders.ts") =>
  `- DAT-6 · No blind casts: A cast tells the compiler to stop checking. Parse or narrow the value instead. (rule no-blind-casts: \`${code}\`) (${file}:${String(line)}) → choose-the-right-state`;

function commitAll(root: string, message: string): void {
  git(root, "add", "-A");
  expect(git(root, "commit", "-qm", message, "--no-verify").code).toBe(0);
}

/** A repo on its default branch with zita on, the cast rule (its IDs blocking), one old cast, and the baseline recorded and committed. */
function recordedRepo(checks: readonly string[] = ["DAT-6"], files: Record<string, string> = {}, rule = castRule()): string {
  const root = makeDir();
  git(root, "init", "-q");
  write(root, ".zita/zita.json", '{"version":1}');
  // Marked blocking: these tests are about what sends the agent back.
  write(root, ".zita/checks.json", JSON.stringify({ checks: Object.fromEntries(checks.map((id) => [id, { status: "applied", blocking: true }])) }));
  write(root, ".zita/rules/casts.yml", rule);
  writeRoles(root);
  for (const [path, content] of Object.entries({ "src/orders.ts": OLD, ...files })) write(root, path, content);
  commitAll(root, "start");
  const recorded = zita(root, "baseline", "--quiet");
  expect(recorded.stderr).toBe("");
  expect(recorded.stdout).toContain("- DAT-6 No blind casts: ");
  commitAll(root, "baseline");
  return root;
}

/** The last run's line in the checkout's findings log. */
function lastRun(root: string): Record<string, unknown> {
  const lines = readFileSync(join(repoHome(root, env), FINDINGS_LOG), "utf8").trim().split("\n");
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>).findLast((line) => line["type"] === "run")!;
}
const findingLines = (root: string) =>
  readFileSync(join(repoHome(root, env), FINDINGS_LOG), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line["type"] === "finding");

const escaped = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("the turn end with a baseline", () => {
  test("a change to a file with a baselined cast passes: the old finding stays quiet, counted in the log", async () => {
    const root = recordedRepo();
    write(root, "src/orders.ts", `${OLD}export const b = 1;\n`);

    const result = await turnEnd(root);

    expect(result).toMatchObject({ blocked: false, text: "" });
    expect(lastRun(root)).toMatchObject({ stage: "turn-end", outcome: "clean", findings: 0, baseline: { state: "used", counts: [{ check: "DAT-6", old: 1, new: 0, drift: 0 }] } });
  });

  test("a second cast in that file blocks on the new one only", async () => {
    const root = recordedRepo();
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\n`);

    const result = await turnEnd(root);

    expect(result.blocked).toBe(true);
    expect(result.text).toContain("1 blocking finding:");
    expect(result.text).toContain(CAST("other as Item", 2));
    expect(result.text).not.toContain("input as Order");
    expect(lastRun(root)).toMatchObject({ outcome: "sent-back", findings: 1, baseline: { state: "used", counts: [{ check: "DAT-6", old: 1, new: 1, drift: 0 }] } });
    // Code that is not in the file at the base commit needs no run there.
    expect(existsSync(join(baseRunsHome(root, join(root, ".zita"), env), baseRunFile(git(root, "rev-parse", "HEAD").stdout.trim())))).toBe(false);
    // The old finding has no line in the log: it is only counted.
    expect(findingLines(root).map((line) => line["line"])).toEqual([2]);
  });

  test("old findings never hide a new one: past the limit per file, on a line the change did not add, it still blocks", async () => {
    // The rule also flags `satisfies` once the file calls strict(): a finding the change makes on a line it does not touch.
    const rule = castRule(
      "any:\n    - kind: as_expression\n    - all:\n        - kind: satisfies_expression\n        - inside:\n            kind: program\n            stopBy: end\n            has:\n              pattern: strict()\n              stopBy: end",
    );
    const many = Array.from({ length: 12 }, (_, index) => `export const v${String(index)} = input as T${String(index)};`).join("\n");
    const root = recordedRepo(["DAT-6"], { "src/many.ts": `${many}\nexport const last = input satisfies Last;\n` }, rule);
    write(root, "src/many.ts", `${many}\nexport const last = input satisfies Last;\nstrict();\n`);

    const result = await turnEnd(root);

    // Twelve old casts come before it in the file: the limit of ten applies to what the baseline leaves.
    expect(result.blocked).toBe(true);
    expect(result.text).toContain("1 blocking finding:");
    expect(result.text).toContain(CAST("input satisfies Last", 13, "src/many.ts"));
    expect(lastRun(root)).toMatchObject({ baseline: { counts: [{ check: "DAT-6", old: 12, new: 1, drift: 0 }], baseRunFailed: [] } });
  });

  test("moved to another file, or rewritten, the old cast is new: whoever refactors brings it up to the checks", async () => {
    const root = recordedRepo();
    git(root, "mv", "src/orders.ts", "src/moved.ts");
    expect((await turnEnd(root)).text).toContain(CAST("input as Order", 1, "src/moved.ts"));

    git(root, "mv", "src/moved.ts", "src/orders.ts");
    write(root, "src/orders.ts", "export const a = (input) as Order;\n");
    const rewritten = await turnEnd(root);
    expect(rewritten.blocked).toBe(true);
    expect(rewritten.text).toContain(CAST("(input) as Order", 1));

    // Reindented, with lines above it: the same cast, still old.
    write(root, "src/orders.ts", "// a note\nexport const a =\n      input as Order;\n");
    expect(await turnEnd(root)).toMatchObject({ blocked: false, text: "" });
  });

  test("a violation fixed on the default branch and brought back is new, though the baseline still lists it", async () => {
    const root = recordedRepo();
    write(root, "src/orders.ts", "export const a = parse(input);\n");
    commitAll(root, "fix the cast");
    git(root, "checkout", "-q", "-b", "work");
    write(root, "src/orders.ts", OLD);
    commitAll(root, "bring it back");

    const result = await turnEnd(root);

    expect(result.blocked).toBe(true);
    expect(result.text).toContain(CAST("input as Order", 1));
    expect(lastRun(root)).toMatchObject({ baseline: { counts: [{ check: "DAT-6", old: 0, new: 1, drift: 0 }] } });
  });

  test("a cast a teammate merged after the baseline is drift: shown, never blocking, found by a run on a copy of the base commit, kept for the next turn end", async () => {
    const root = recordedRepo();
    // Merged without zita.
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\n`);
    commitAll(root, "a teammate's cast");
    git(root, "checkout", "-q", "-b", "work");
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\nexport const c = 1;\n`);
    const before = git(root, "status", "--porcelain").stdout;

    const result = await turnEnd(root);

    // The run on the base commit says what it checks, why, and each step, as `zita baseline` does.
    const base = git(root, "merge-base", "HEAD", "main").stdout.trim().slice(0, 7);
    expect(result.baseRun).toEqual([`zita: first check of base ${base}, may take minutes`, "zita: started the rules", expect.stringMatching(/^zita: finished the rules in [\d.]+ s: 2 findings$/)]);
    expect(result.blocked).toBe(false);
    expect(result.text).toContain("zita: drift, never blocking (1 finding). They reached the default branch after the baseline was recorded. Fix one, or record it with `zita baseline --add <id> --reason <text>`:");
    expect(result.text).toMatch(new RegExp(`${escaped(CAST("other as Item", 2))} \\[[0-9a-f]{8}\\]`));
    expect(result.text).not.toContain("input as Order");
    expect(lastRun(root)).toMatchObject({ outcome: "clean", findings: 0, baseline: { state: "used", counts: [{ check: "DAT-6", old: 1, new: 0, drift: 1 }], baseRunFailed: [] } });

    // The run on the base commit left the checkout as it was, and nothing behind but what it found.
    expect(git(root, "status", "--porcelain").stdout).toBe(before);
    expect(git(root, "worktree", "list").stdout.trim().split("\n")).toHaveLength(1);
    const stateDir = repoHome(root, env);
    expect(readdirSync(stateDir).filter((name) => name.startsWith("base-"))).toEqual([]);
    const baseCommit = git(root, "merge-base", "HEAD", "main").stdout.trim();
    const kept = JSON.parse(readFileSync(join(baseRunsHome(root, join(root, ".zita"), env), baseRunFile(baseCommit)), "utf8")) as { commit: string; checks: Record<string, { findings: { file: string; count: number }[] }> };
    expect(kept.commit).toBe(baseCommit);
    expect(kept.checks["DAT-6"]!.findings.map(({ file, count }) => ({ file, count }))).toEqual([
      { file: "src/orders.ts", count: 1 },
      { file: "src/orders.ts", count: 1 },
    ]);

    // The next turn end reads what was kept: the same answer.
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\nexport const c = 2;\n`);
    const again = await turnEnd(root);
    expect(again.blocked).toBe(false);
    expect(again.baseRun).toEqual([]);
    expect(again.text).toContain("zita: drift, never blocking (1 finding).");

    // A person records the drift by its ID: it is old from then on.
    const id = /\[([0-9a-f]{8})\]/.exec(result.text)![1]!;
    expect(zita(root, "baseline", "--add", id, "--reason", "merged before zita").code).toBe(0);
    expect(await turnEnd(root)).toMatchObject({ blocked: false, text: "" });
  });

  test("another worktree of the repo on the same base commit reads what the first one's run there kept: it runs nothing there", async () => {
    const root = recordedRepo();
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\n`);
    commitAll(root, "a teammate's cast");
    git(root, "checkout", "-q", "-b", "work");
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\nexport const c = 1;\n`);
    commitAll(root, "work");
    const other = join(makeDir("zita-worktree-"), "other");
    expect(git(root, "worktree", "add", "-q", "-b", "other-work", other, "work").code).toBe(0);
    write(other, "src/orders.ts", `${OLD}export const b = other as Item;\nexport const d = 2;\n`);

    expect((await turnEnd(root)).baseRun[0]).toContain("first check of base");
    const second = await turnEnd(other);

    expect(second.baseRun).toEqual([]);
    expect(second.text).toContain("zita: drift, never blocking (1 finding).");
  });

  test("the run on the base commit starts only when the sort by the baseline asks it, after the checks", async () => {
    const root = recordedRepo();
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\n`);
    commitAll(root, "a teammate's cast");
    git(root, "checkout", "-q", "-b", "work");
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\nexport const c = 1;\n`);

    const said: string[] = [];
    const progress = { step: async <T>(name: string, work: () => Promise<T>) => (said.push(`started ${name}`), await work().finally(() => said.push(`finished ${name}`))) };
    const atBase = async (checks: readonly string[]) => (
      said.push(`asked the base commit of ${checks.join(", ")}`), new Map(checks.map((check): [string, AtBase] => [check, { kind: "failed", reason: "a fake" }]))
    );

    const checked = await checkChange(root, join(root, ".zita"), "turn-end", { stateDir: makeDir("zita-state-"), progress, atBase });

    expect(said.filter((line) => line.startsWith("asked"))).toEqual(["asked the base commit of DAT-6"]);
    expect(said.indexOf("asked the base commit of DAT-6")).toBeGreaterThan(said.indexOf("finished the git, tool and gate checks"));
    expect(checked!.run.baseline).toMatchObject({ kind: "sorted" });
  });

  test("while a live process holds the lock of that run, the turn end waits, says so, and runs it once the lock is free", async () => {
    const root = recordedRepo();
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\n`);
    commitAll(root, "a teammate's cast");
    git(root, "checkout", "-q", "-b", "work");
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\nexport const c = 1;\n`);
    const commit = git(root, "merge-base", "HEAD", "main").stdout.trim();
    const keptIn = baseRunsHome(root, join(root, ".zita"), env);
    // This test's own process holds it, as another session would.
    const lock = write(keptIn, `base-run.${commit}.lock`, JSON.stringify({ pid: process.pid, started: processStart(process.pid), token: "another session" }));

    const said: string[] = [];
    const running = turnEnd(root, (line) => said.push(line));
    await vi.waitFor(() => expect(said).toContain(`zita: waiting for another session's base run of base ${commit.slice(0, 7)}`), { timeout: 30_000, interval: 50 });
    expect(said.some((line) => line.includes("first check of base"))).toBe(false);
    rmSync(lock);

    const result = await running;
    expect(said[1]).toBe(`zita: first check of base ${commit.slice(0, 7)}, may take minutes`);
    expect(result.text).toContain("zita: drift, never blocking (1 finding).");
    expect(existsSync(lock)).toBe(false);
  });

  test("a finding a person added with a reason is old, though its code is not on the default branch yet", async () => {
    const root = recordedRepo();
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\n`);
    const blocked = await turnEnd(root);
    expect(blocked.blocked).toBe(true);
    const id = /\[([0-9a-f]{8})\]/.exec(blocked.text)![1]!;

    expect(zita(root, "baseline", "--add", id, "--reason", "the vendor types it as any").code).toBe(0);

    expect(await turnEnd(root)).toMatchObject({ blocked: false, text: "" });
    expect(lastRun(root)).toMatchObject({ baseline: { counts: [{ check: "DAT-6", old: 2, new: 0, drift: 0 }] } });
  });

  test("a stale check never blocks: its findings are shown until it is recorded again", async () => {
    const root = recordedRepo();
    // The rule's matcher changed: the recorded findings come from another definition.
    write(root, ".zita/rules/casts.yml", castRule("any:\n    - kind: as_expression\n    - kind: satisfies_expression"));
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\n`);

    const result = await turnEnd(root);

    expect(result.blocked).toBe(false);
    expect(result.text).toBe("zita: 2 findings of 1 stale check in the baseline (DAT-6) never block: run `zita baseline` to record it again.");
    expect(lastRun(root)).toMatchObject({ outcome: "clean", findings: 0, baseline: { state: "used", counts: [], stale: ["DAT-6"], notRecorded: [] } });
  });

  test("a check applied after the baseline, with no section in it, never blocks: its findings are shown until it is recorded", async () => {
    const root = recordedRepo();
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "DAT-6": { status: "applied" }, "DES-20": { status: "applied" } } }));
    write(root, "src/utils.ts", "export const d = 1;\n");

    const result = await turnEnd(root);

    expect(result.blocked).toBe(false);
    expect(result.text).toContain("zita: not recorded in the baseline, never blocking (1 finding: DES-20). The baseline has no section for the check. `zita baseline --check <ID>` records it:");
    expect(result.text).toContain("- DES-20 · ");
    expect(lastRun(root)).toMatchObject({ baseline: { state: "used", notRecorded: ["DES-20"] } });
  });

  test("a check the baseline never records blocks as before: a check of the change alone", async () => {
    const root = recordedRepo(["DAT-6", "TST-6"], { "src/orders.test.ts": "test('a', () => { expect(a).toBe(1); });\n" });
    git(root, "rm", "-q", "src/orders.test.ts");

    const result = await turnEnd(root);

    expect(result.blocked).toBe(true);
    expect(result.text).toContain("- TST-6 · ");
  });

  test("with no baseline every finding counts as new, and the run says so beside what blocks", async () => {
    const root = recordedRepo();
    git(root, "rm", "-q", ".zita/baseline.json");
    write(root, "src/orders.ts", `${OLD}export const b = 1;\n`);

    const result = await turnEnd(root);

    expect(result.blocked).toBe(true);
    expect(result.text).toContain(`No baseline: there is no ${join(root, ".zita/baseline.json")}, so every finding counts as new. \`zita baseline\` records what is already wrong.`);
    expect(result.text).toContain(CAST("input as Order", 1));
    expect(lastRun(root)).toMatchObject({ outcome: "sent-back", baseline: { state: "missing" } });
  });

  test("an invalid baseline loosens nothing: every finding counts as new", async () => {
    const root = recordedRepo();
    write(root, ".zita/baseline.json", "{ nope");
    write(root, "src/orders.ts", `${OLD}export const b = 1;\n`);

    const result = await turnEnd(root);

    expect(result.blocked).toBe(true);
    expect(result.text).toMatch(/No baseline: .*baseline\.json is invalid \(not valid JSON: .*\), so every finding counts as new\./);
    expect(lastRun(root)).toMatchObject({ baseline: { state: "invalid" } });
  });
});
