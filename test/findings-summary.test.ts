import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { named } from "../src/turn-end/findings.ts";
import { parseLog } from "../src/findings-log.ts";
import { formatSummary, isDay, NO_CHECK, readSince, summarize, summarizeLog } from "../src/findings-summary.ts";
import { repoHome } from "../src/home.ts";
import { FINDINGS_LOG, logDecision, logRun, logSettlement } from "../src/turn-end/log.ts";
import { makeDir, makeRepo, PROVENANCE } from "./helpers.ts";

const CLI = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "dist/cli.js");
const FIXTURE = join(import.meta.dirname, "fixtures", "findings.jsonl");
const fixture = () => parseLog(readFileSync(FIXTURE, "utf8"));

describe("summarising the findings log", () => {
  test("groups by skill then by check, counts gate findings by runs and files, and decisions once each", () => {
    const { records, unreadable } = fixture();
    const summary = summarize(records, null, unreadable);

    expect(summary).toMatchObject({ runs: 2, stages: { "turn-end": 1, push: 1 }, decisions: 7, days: { first: "2026-01-05", last: "2026-01-06" }, unreadable: 1 });
    expect(summary.skills.map((skill) => [skill.skill, skill.checks.map((check) => check.check)])).toEqual([
      ["choose-the-right-state", ["DAT-6", "DAT-5"]],
      [NO_CHECK, [NO_CHECK]],
      ["testing", ["TST-8"]],
    ]);
    const [state] = summary.skills;
    expect(state).toMatchObject({ fired: 5, runs: 2, files: 2, decided: 5, rejected: 1, disputed: 2 });
    // DAT-6: seen by two runs in two files, decided four times, two of them disputed.
    expect(state!.checks[0]).toMatchObject({ check: "DAT-6", name: "No blind casts", fired: 4, runs: 2, files: 2, decided: 4, rejected: 0, disputed: 2 });
  });

  test("keeps the latest rejection and dispute reasons per check, newest first, and no acceptance", () => {
    const { records } = fixture();
    const checks = summarize(records).skills.flatMap((skill) => skill.checks);
    expect(checks.find((check) => check.check === "DAT-6")!.reasons).toEqual([
      { time: "2026-01-06T11:05:00.000Z", decision: "dispute", reason: "the library types it as any" },
      { time: "2026-01-05T10:01:00.000Z", decision: "dispute", reason: "input is parsed by the caller" },
    ]);
    expect(checks.find((check) => check.check === NO_CHECK)!.reasons).toEqual([]);
  });

  test("a start date leaves out everything before that day", () => {
    const { records } = fixture();
    const summary = summarize(records, "2026-01-06");
    expect(summary).toMatchObject({ since: "2026-01-06", runs: 1, stages: { push: 1 }, decisions: 4 });
    expect(summary.skills.map((skill) => skill.skill)).toEqual(["choose-the-right-state", NO_CHECK]);
    expect(summarize(records, "2026-02-01").days).toBeNull();
  });

  test("prints counts by skill and by check, with the share rejected and disputed per check", () => {
    const { records, unreadable } = fixture();
    expect(formatSummary(summarize(records, "2026-01-06", unreadable)).split("\n")).toEqual([
      "Findings since 2026-01-06: 1 run (1 push) and 4 decisions, 2026-01-06 to 2026-01-06.",
      "fired: the runs (turn end; commit and push in older logs) that logged its findings, plus the findings the agent decided after an edit.",
      "files: the files those runs found them in. rejected, disputed: of the findings the agent decided.",
      "waived, upheld: the disputes settled as wrong here or right, by a person or the judge.",
      "",
      "     fired    runs   files decided    rejected      disputed  waived  upheld  skill / check",
      "         4       1       1       3      1  33%        1  33%       0       0  choose-the-right-state",
      "         3       1       1       2      0   0%        1  50%       0       0    DAT-6 No blind casts",
      "                                                                                  disputed 2026-01-06: “the library types it as any”",
      '         1       0       0       1      1 100%        0   0%       0       0    DAT-5 No fake "nothing"',
      "                                                                                  rejected 2026-01-06: “user is never null here”",
      "         1       0       0       1      0   0%        0   0%       0       0  (no check)",
      "         1       0       0       1      0   0%        0   0%       0       0    (no check)",
      "",
      "1 line of the log could not be read and was left out.",
    ]);
  });

  test("a check with findings but no decision shows no share", () => {
    const { records } = parseLog(
      [
        '{"type":"run","time":"2026-01-05T10:00:00.000Z","stage":"commit"}',
        '{"type":"finding","time":"2026-01-05T10:00:00.000Z","stage":"commit","check":"SIM-1","file":"a.ts"}',
      ].join("\n"),
    );
    expect(formatSummary(summarize(records)).split("\n").slice(6)).toEqual([
      "         1       1       1       0      0   -        0   -       0       0  design-doctrine",
      "         1       1       1       0      0   -        0   -       0       0    SIM-1 No dead code",
    ]);
  });

  test("counts the disputes waived and upheld per check, from the settlements a person or the judge made", async () => {
    const dir = makeDir("zita-log-");
    const time = new Date("2026-01-05T10:00:00.000Z");
    await logSettlement(dir, PROVENANCE, { id: "aaaa1111", check: "DAT-6", state: "waived", settledBy: "person", reason: "parsed upstream", title: "DAT-6 No blind casts", file: "a.ts" }, time);
    await logSettlement(dir, PROVENANCE, { id: "bbbb2222", check: "DAT-6", state: "upheld", settledBy: "person", reason: "parse it", title: "DAT-6 No blind casts" }, time);
    await logSettlement(dir, PROVENANCE, { id: "cccc3333", check: "DAT-6", state: "waived", settledBy: "judge", reason: "fine here", title: "DAT-6 No blind casts" }, time);
    const { records, unreadable } = parseLog(readFileSync(join(dir, FINDINGS_LOG), "utf8"));
    expect(unreadable).toBe(0);
    const [skill] = summarize(records).skills;
    expect(skill).toMatchObject({ skill: "choose-the-right-state", waived: 2, upheld: 1 });
    expect(skill!.checks).toEqual([expect.objectContaining({ check: "DAT-6", fired: 0, decided: 0, waived: 2, upheld: 1 })]);
    expect(formatSummary(summarize(records)).split("\n").at(-1)).toBe(
      "         0       0       0       0      0   -        0   -       2       1    DAT-6 No blind casts",
    );
  });

  test("says so when there is nothing to show", () => {
    expect(formatSummary(summarize([]))).toBe("The findings log has nothing.");
    expect(formatSummary(summarize([], "2026-01-05"))).toBe("The findings log has nothing since 2026-01-05.");
  });

  test("reads back what the log writer writes", async () => {
    const dir = makeDir("zita-log-");
    const time = new Date("2026-01-05T10:00:00.000Z");
    const run = { ran: ["TST-8"], roleNotMapped: [], unavailable: [], findings: [{ check: "TST-8", blocking: false, message: "cannot fail", file: "a.test.ts", subject: named("no test runs this file") }] };
    await logRun(dir, PROVENANCE, { stage: "turn-end", size: { files: 1, lines: 3 }, run, outcome: "recorded" }, time);
    await logDecision(dir, PROVENANCE, { stage: "edit", check: "TST-8", source: "reviewer", by: "tests", blocking: false, decision: "reject", reason: "it can", title: "TST-8 cannot fail" }, time);
    const { records, unreadable } = parseLog(readFileSync(join(dir, FINDINGS_LOG), "utf8"));
    expect(unreadable).toBe(0);
    expect(records.map((record) => record.type)).toEqual(["run", "finding", "decision"]);
    expect(await summarizeLog(dir, null)).toContain("TST-8 New lines are covered");
  });

  test("takes a start date only as a real day", () => {
    expect(readSince([])).toBeNull();
    expect(readSince(["2026-01-05"])).toBe("2026-01-05");
    expect(readSince(["--since=2026-01-05"])).toBe("2026-01-05");
    expect(readSince(["2026-02-30"])).toBeUndefined();
    expect(readSince(["yesterday"])).toBeUndefined();
    expect(readSince(["2026-01-05", "2026-01-06"])).toBeUndefined();
    expect(isDay("2026-1-5")).toBe(false);
  });
});

describe("zita findings", () => {
  const run = (cwd: string, home: string, ...args: string[]) =>
    spawnSync(process.execPath, [CLI, "findings", ...args], { cwd, encoding: "utf8", env: { ...process.env, ZITA_HOME: home } });

  /** A repo whose checkout's findings log is the fixture. */
  const repoWithLog = () => {
    const root = makeRepo();
    const home = makeDir("zita-home-");
    const dir = repoHome(root, { ZITA_HOME: home });
    mkdirSync(dir, { recursive: true });
    copyFileSync(FIXTURE, join(dir, FINDINGS_LOG));
    return { root, home, log: join(dir, FINDINGS_LOG) };
  };

  test("prints the summary of the current repo's log, from a start date, and leaves the log as it was", () => {
    const { root, home, log } = repoWithLog();
    const before = readFileSync(log);
    const all = run(root, home);
    expect(all.status).toBe(0);
    expect(all.stdout).toContain("Findings: 2 runs (1 turn-end, 1 push) and 7 decisions, 2026-01-05 to 2026-01-06.");
    expect(all.stdout).toContain("TST-8 New lines are covered");

    const since = run(root, home, "--since=2026-01-06");
    expect(since.status).toBe(0);
    expect(since.stdout).toContain("Findings since 2026-01-06: 1 run (1 push) and 4 decisions");
    expect(since.stdout).not.toContain("TST-8");
    expect(readFileSync(log)).toEqual(before);
  });

  test("refuses a start date that is not a day, and a folder outside any git repo", () => {
    const { root, home } = repoWithLog();
    const bad = run(root, home, "--since=last-week");
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("The start date must be a day, YYYY-MM-DD.");
    const outside = run(makeDir("zita-nogit-"), home);
    expect(outside.status).toBe(1);
    expect(outside.stderr).toContain("is not inside a git repo");
  });

  test("reads a log whose old lines say nothing of where they come from beside new lines that do", async () => {
    const { root, home, log } = repoWithLog();
    const time = new Date("2026-01-07T10:00:00.000Z");
    const checked = { ran: ["DAT-6"], roleNotMapped: [], unavailable: [], findings: [{ check: "DAT-6", blocking: true, message: "cast", file: "b.ts", subject: named("a cast") }] };
    await logRun(dirname(log), PROVENANCE, { stage: "turn-end", size: { files: 1, lines: 1 }, run: checked, outcome: "sent-back" }, time);
    await logDecision(dirname(log), PROVENANCE, { stage: "edit", check: "DAT-6", blocking: true, decision: "dispute", reason: "parsed upstream", title: "DAT-6 cast" }, time);

    const result = run(root, home);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Findings: 3 runs (2 turn-end, 1 push) and 8 decisions, 2026-01-05 to 2026-01-07.");
    // Only the fixture's one broken line is left out.
    expect(result.stdout).toContain("1 line of the log could not be read and was left out.");
  });

  test("says the log has nothing in a repo with no log yet", () => {
    const result = run(makeRepo(), makeDir("zita-home-"));
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("The findings log has nothing.");
  });
});
