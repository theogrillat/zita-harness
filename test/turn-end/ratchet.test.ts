/**
 * Check seam: the baseline sorts a run's findings into old, new and drift, on
 * a fake repo with a fake baseline and a fake run on the base commit.
 */
import { describe, expect, test } from "vitest";
import type { Baseline, BaselineEntry } from "../../src/baseline.ts";
import { flaggedCode, measured, named, subjectKey, type CheckFinding, type Subject } from "../../src/turn-end/findings.ts";
import { describeNoBaseline, describeSorted, sortByBaseline, withoutBaseline, type AskedFiles, type AtBase, type BaseFinding } from "../../src/turn-end/ratchet.ts";
import { CHECK_FAILED, type CheckRun } from "../../src/turn-end/run.ts";
import { fakeRepo } from "./fake-repo.ts";

const CURRENT = "f".repeat(16);
const fingerprint = () => CURRENT;

const entry = (file: string, subject: Subject, count = 1, reason?: string): BaselineEntry => ({
  file,
  subjectHash: subjectKey(subject),
  count,
  ...(reason === undefined ? {} : { reason }),
  text: "shown to a person",
});

/** A valid baseline with these entries per check, each check recorded with its current definition. */
function baselineOf(checks: Record<string, BaselineEntry[]>, fingerprints: Record<string, string> = {}): Baseline {
  return {
    version: 1,
    checks: Object.fromEntries(Object.entries(checks).map(([check, entries]) => [check, { commit: null, fingerprint: fingerprints[check] ?? CURRENT, entries }])),
  };
}

/** A blind cast a rule flags: its subject is the cast, not its line. */
const cast = (file: string, code: string, line: number): CheckFinding => ({
  check: "DAT-6",
  blocking: true,
  source: "rule",
  by: "no-blind-casts",
  file,
  line,
  subject: flaggedCode(code),
  message: `No blind casts (\`${code}\`)`,
});

const runOf = (...findings: CheckFinding[]): CheckRun => ({ ran: [...new Set(findings.map((finding) => finding.check))], roleNotMapped: [], unavailable: [], findings });

const atBaseOf = (subject: Subject, file: string, count = 1): BaseFinding => ({
  file,
  subjectHash: subjectKey(subject),
  count,
  ...(subject.kind === "measure" ? { measure: { name: subject.name, value: subject.value } } : {}),
});

/** A fake run on the base commit: what each check finds there, and which checks were asked for. */
function baseRun(found: Record<string, AtBase | BaseFinding[]> = {}) {
  const asked: string[] = [];
  const files: AskedFiles[] = [];
  const atBase = (checks: readonly string[], about: AskedFiles = new Map()) => {
    asked.push(...checks);
    files.push(about);
    return Promise.resolve(
      new Map(
        checks.map((check) => {
          const there = found[check] ?? [];
          return [check, Array.isArray(there) ? ({ kind: "ran", findings: there } as const) : (there as AtBase)];
        }),
      ),
    );
  };
  return { asked, files, atBase };
}

const sorted = (run: CheckRun) => {
  if (run.baseline?.kind !== "sorted") throw new Error("the run was not sorted");
  return run.baseline;
};

const OLD = "export const a = input as Order;\n";

describe("a finding that matches an entry holding at the base commit", () => {
  test("is old: it leaves the run, and is counted", async () => {
    const repo = fakeRepo({ base: { "src/orders.ts": OLD }, head: { "src/orders.ts": `${OLD}export const b = 1;\n` } });
    const base = baseRun();

    const run = await sortByBaseline(runOf(cast("src/orders.ts", "input as Order", 1)), {
      baseline: baselineOf({ "DAT-6": [entry("src/orders.ts", flaggedCode("input as Order"))] }),
      fingerprint,
      repo,
      atBase: base.atBase,
    });

    expect(run.findings).toEqual([]);
    expect(sorted(run).counts).toEqual([{ check: "DAT-6", old: 1, new: 0, drift: 0 }]);
    expect(sorted(run).shown).toEqual([]);
    // The text check is enough: nothing runs on the base commit.
    expect(base.asked).toEqual([]);
  });

  test("stays old when lines are inserted above it or it is reindented", async () => {
    const repo = fakeRepo({ base: { "src/orders.ts": OLD }, head: { "src/orders.ts": "// a note\nexport const a =\n    input   as   Order;\n" } });

    const run = await sortByBaseline(runOf(cast("src/orders.ts", "input   as   Order", 3)), {
      baseline: baselineOf({ "DAT-6": [entry("src/orders.ts", flaggedCode("input as Order"))] }),
      fingerprint,
      repo,
      atBase: baseRun().atBase,
    });

    expect(run.findings).toEqual([]);
  });
});

describe("a finding the change made", () => {
  test("is new and keeps blocking: a second cast in a file with a baselined one", async () => {
    const repo = fakeRepo({ base: { "src/orders.ts": OLD }, head: { "src/orders.ts": `${OLD}export const b = other as Item;\n` } });
    const base = baseRun();
    const fresh = cast("src/orders.ts", "other as Item", 2);

    const run = await sortByBaseline(runOf(cast("src/orders.ts", "input as Order", 1), fresh), {
      baseline: baselineOf({ "DAT-6": [entry("src/orders.ts", flaggedCode("input as Order"))] }),
      fingerprint,
      repo,
      atBase: base.atBase,
    });

    expect(run.findings).toEqual([fresh]);
    expect(sorted(run).counts).toEqual([{ check: "DAT-6", old: 1, new: 1, drift: 0 }]);
    // Code that is not in the file at the base commit cannot be drift.
    expect(base.asked).toEqual([]);
  });

  test("the same cast written a second time is new, the first one stays old", async () => {
    const repo = fakeRepo({ base: { "src/orders.ts": OLD }, head: { "src/orders.ts": `${OLD}export const b = 1;\nexport const c = input as Order;\n` } });
    const base = baseRun();
    const second = cast("src/orders.ts", "input as Order", 3);

    const run = await sortByBaseline(runOf(cast("src/orders.ts", "input as Order", 1), second), {
      baseline: baselineOf({ "DAT-6": [entry("src/orders.ts", flaggedCode("input as Order"))] }),
      fingerprint,
      repo,
      atBase: base.atBase,
    });

    expect(run.findings).toEqual([second]);
    expect(base.asked).toEqual([]);
  });

  test("moved to another file, or rewritten, it is new", async () => {
    const repo = fakeRepo({
      base: { "src/orders.ts": OLD, "src/items.ts": "export const i = raw as Item;\n" },
      head: { "src/moved.ts": OLD, "src/items.ts": "export const i = (raw) as Item;\n" },
    });
    const moved = cast("src/moved.ts", "input as Order", 1);
    const rewritten = cast("src/items.ts", "(raw) as Item", 1);

    const run = await sortByBaseline(runOf(moved, rewritten), {
      baseline: baselineOf({ "DAT-6": [entry("src/orders.ts", flaggedCode("input as Order")), entry("src/items.ts", flaggedCode("raw as Item"))] }),
      fingerprint,
      repo,
      atBase: baseRun().atBase,
    });

    expect(run.findings).toEqual([moved, rewritten]);
  });

  test("fixed on the default branch and brought back, it is new: its entry no longer holds at the base commit", async () => {
    const repo = fakeRepo({ base: { "src/orders.ts": "export const a = parse(input);\n" }, head: { "src/orders.ts": OLD } });
    const back = cast("src/orders.ts", "input as Order", 1);

    const run = await sortByBaseline(runOf(back), {
      baseline: baselineOf({ "DAT-6": [entry("src/orders.ts", flaggedCode("input as Order"))] }),
      fingerprint,
      repo,
      atBase: baseRun().atBase,
    });

    expect(run.findings).toEqual([back]);
  });

  test("a line moved inside its file stays old", async () => {
    const repo = fakeRepo({ base: { "src/orders.ts": `${OLD}export const b = 1;\n` }, head: { "src/orders.ts": `export const b = 1;\n${OLD}` } });
    // git reports the moved line as removed above and added below.
    const moved = { ...repo, addedLines: [{ path: "src/orders.ts", line: 2, text: OLD.trim() }], removedLines: [{ path: "src/orders.ts", line: 1, text: OLD.trim() }] };

    const run = await sortByBaseline(runOf(cast("src/orders.ts", "input as Order", 2)), {
      baseline: baselineOf({ "DAT-6": [entry("src/orders.ts", flaggedCode("input as Order"))] }),
      fingerprint,
      repo: moved,
      atBase: baseRun().atBase,
    });

    expect(run.findings).toEqual([]);
  });
});

describe("a finding that is in neither", () => {
  test("is drift when the base commit already has it: shown, never blocking, out of the run", async () => {
    // A teammate merged the second cast after the baseline was recorded.
    const both = `${OLD}export const b = other as Item;\n`;
    const repo = fakeRepo({ base: { "src/orders.ts": both }, head: { "src/orders.ts": `${both}export const c = 1;\n` } });
    const base = baseRun({ "DAT-6": [atBaseOf(flaggedCode("input as Order"), "src/orders.ts"), atBaseOf(flaggedCode("other as Item"), "src/orders.ts")] });
    const merged = cast("src/orders.ts", "other as Item", 2);

    const run = await sortByBaseline(runOf(cast("src/orders.ts", "input as Order", 1), merged), {
      baseline: baselineOf({ "DAT-6": [entry("src/orders.ts", flaggedCode("input as Order"))] }),
      fingerprint,
      repo,
      atBase: base.atBase,
    });

    expect(run.findings).toEqual([]);
    expect(sorted(run).shown).toEqual([{ why: "drift", finding: { ...merged, blocking: false } }]);
    expect(sorted(run).counts).toEqual([{ check: "DAT-6", old: 1, new: 0, drift: 1 }]);
    expect(base.asked).toEqual(["DAT-6"]);
    // It is told the files of the findings it is asked about.
    expect(base.files).toEqual([new Map([["DAT-6", ["src/orders.ts"]]])]);
  });

  test("is new when the base commit does not have it, though its code is in the file there", async () => {
    // A type error on a line the change did not touch: the change broke it from elsewhere.
    const repo = fakeRepo({ base: { "src/orders.ts": OLD, "src/types.ts": "export type Order = { id: string };\n" }, head: { "src/orders.ts": OLD, "src/types.ts": "export type Order = { id: number };\n" } });
    const broken: CheckFinding = { check: "BLD-1", blocking: true, source: "types", by: "type check", file: "src/orders.ts", line: 1, subject: flaggedCode("a"), message: "No type errors: TS2322" };
    const base = baseRun({ "BLD-1": [] });

    const run = await sortByBaseline(runOf(broken), { baseline: baselineOf({ "BLD-1": [] }), fingerprint, repo, atBase: base.atBase });

    expect(run.findings).toEqual([broken]);
    expect(base.asked).toEqual(["BLD-1"]);
  });

  test("is new, with the reason, when its check could not run on the base commit; what the baseline holds stays old", async () => {
    const both = `${OLD}export const b = other as Item;\n`;
    const repo = fakeRepo({ base: { "src/orders.ts": both }, head: { "src/orders.ts": `${both}export const c = 1;\n` } });
    const base = baseRun({ "DAT-6": { kind: "failed", reason: "the copy of the base commit could not be made" } });
    const unknown = cast("src/orders.ts", "other as Item", 2);

    const run = await sortByBaseline(runOf(cast("src/orders.ts", "input as Order", 1), unknown), {
      baseline: baselineOf({ "DAT-6": [entry("src/orders.ts", flaggedCode("input as Order"))] }),
      fingerprint,
      repo,
      atBase: base.atBase,
    });

    expect(run.findings).toEqual([unknown]);
    expect(sorted(run).baseRunFailed).toEqual([{ check: "DAT-6", reason: "the copy of the base commit could not be made" }]);
    expect(sorted(run).counts).toEqual([{ check: "DAT-6", old: 1, new: 1, drift: 0 }]);
  });
});

describe("an entry a person added, with its reason", () => {
  test("holds though its code is not at the base commit yet", async () => {
    const repo = fakeRepo({ base: { "src/orders.ts": "export const z = 1;\n" }, head: { "src/orders.ts": `export const z = 1;\n${OLD}` } });
    const base = baseRun();

    const run = await sortByBaseline(runOf(cast("src/orders.ts", "input as Order", 2)), {
      baseline: baselineOf({ "DAT-6": [entry("src/orders.ts", flaggedCode("input as Order"), 1, "the vendor types it as any")] }),
      fingerprint,
      repo,
      atBase: base.atBase,
    });

    expect(run.findings).toEqual([]);
    expect(sorted(run).counts).toEqual([{ check: "DAT-6", old: 1, new: 0, drift: 0 }]);
    expect(base.asked).toEqual([]);
  });

  test("covers its count and no more", async () => {
    const repo = fakeRepo({ base: { "src/orders.ts": "export const z = 1;\n" }, head: { "src/orders.ts": `export const z = 1;\n${OLD}${OLD}` } });
    const second = cast("src/orders.ts", "input as Order", 3);

    const run = await sortByBaseline(runOf(cast("src/orders.ts", "input as Order", 2), second), {
      baseline: baselineOf({ "DAT-6": [entry("src/orders.ts", flaggedCode("input as Order"), 1, "the vendor types it as any")] }),
      fingerprint,
      repo,
      atBase: baseRun().atBase,
    });

    expect(run.findings).toEqual([second]);
  });
});

describe("a check the baseline cannot sort", () => {
  const repo = fakeRepo({ base: { "src/orders.ts": OLD }, head: { "src/orders.ts": `${OLD}export const b = other as Item;\n` } });
  const findings = [cast("src/orders.ts", "input as Order", 1), cast("src/orders.ts", "other as Item", 2)];

  test("stale, its definition changed: every finding is shown and none blocks", async () => {
    const base = baseRun();

    const run = await sortByBaseline(runOf(...findings), {
      baseline: baselineOf({ "DAT-6": [entry("src/orders.ts", flaggedCode("input as Order"))] }, { "DAT-6": "0".repeat(16) }),
      fingerprint,
      repo,
      atBase: base.atBase,
    });

    expect(run.findings).toEqual([]);
    expect(sorted(run).shown).toEqual(findings.map((finding) => ({ why: "stale", finding: { ...finding, blocking: false } })));
    expect(sorted(run).counts).toEqual([]);
    expect(base.asked).toEqual([]);
    expect(describeSorted(run.baseline)).toEqual(["zita: 2 findings of 1 stale check in the baseline (DAT-6) never block: run `zita baseline` to record it again."]);
  });

  test("several stale checks are told as one line, whatever the number of findings", async () => {
    const vague: CheckFinding = { check: "DES-20", blocking: true, file: "src/utils.ts", subject: named("utils.ts"), message: "a file with this name collects unrelated functions" };
    const old = { "DAT-6": "0".repeat(16), "DES-20": "0".repeat(16) };

    const run = await sortByBaseline(runOf(...findings, vague), { baseline: baselineOf({ "DAT-6": [], "DES-20": [] }, old), fingerprint, repo, atBase: baseRun().atBase });

    expect(run.findings).toEqual([]);
    const one = await sortByBaseline(runOf(vague), { baseline: baselineOf({ "DES-20": [] }, old), fingerprint, repo, atBase: baseRun().atBase });
    expect(describeSorted(one.baseline)).toEqual(["zita: 1 finding of 1 stale check in the baseline (DES-20) never blocks: run `zita baseline` to record it again."]);
    expect(describeSorted(run.baseline)).toEqual(["zita: 3 findings of 2 stale checks in the baseline (DAT-6, DES-20) never block: run `zita baseline` to record them again."]);
  });

  test("with no section in the baseline: every finding is shown and none blocks", async () => {
    const run = await sortByBaseline(runOf(...findings), { baseline: baselineOf({ "DES-20": [] }), fingerprint, repo, atBase: baseRun().atBase });

    expect(run.findings).toEqual([]);
    expect(sorted(run).shown).toEqual(findings.map((finding) => ({ why: "not-recorded", finding: { ...finding, blocking: false } })));
  });

  test.each([
    ["missing", { kind: "missing", file: "/repo/.zita/baseline.json" }],
    ["invalid", { kind: "invalid", file: "/repo/.zita/baseline.json", problem: "not valid JSON" }],
    ["conflicted", { kind: "conflicted", file: "/repo/.zita/baseline.json", sides: [{ version: 1, checks: {} }, { version: 1, checks: {} }] }],
  ] as const)("with a %s baseline nothing is sorted: every finding counts as new, and a person is told why", (kind, read) => {
    const run = withoutBaseline(runOf(...findings), read);

    expect(run.findings).toEqual(findings);
    expect(run.baseline).toEqual({ kind: "none", read });
    expect(describeSorted(run.baseline)).toEqual([]);
    const why = { missing: "there is no /repo/.zita/baseline.json", invalid: "/repo/.zita/baseline.json is invalid (not valid JSON)", conflicted: "/repo/.zita/baseline.json has merge conflict markers" }[kind];
    const fix = kind === "conflicted" ? "`zita baseline --shrink` settles it." : "`zita baseline` records what is already wrong.";
    expect(describeNoBaseline(run.baseline)).toBe(`No baseline: ${why}, so every finding counts as new. ${fix}`);
  });
});

describe("findings a baseline never records", () => {
  test("stay in the run as they are, with or without a section: a check that did not run, a check of the change alone, a judged verdict, new statements no test runs", async () => {
    const repo = fakeRepo({ base: { "src/orders.ts": OLD }, head: { "src/orders.ts": `${OLD}export const b = 1;\n` } });
    const kept: CheckFinding[] = [
      { check: "DAT-6", blocking: true, source: "rule", message: `${CHECK_FAILED}: the rule crashed`, subject: named(CHECK_FAILED) },
      { check: "CTX-1", blocking: false, message: "1 lines changed in 1 files", subject: measured("change", 1) },
      { check: "SIM-6", blocking: false, judged: "new", message: "does what parse already does", file: "src/orders.ts", subject: named("a", "src/parse.ts", "parse") },
      { check: "TST-8", blocking: true, message: "2 new statements are not run by any test", file: "src/orders.ts", subject: measured("new statements not run", 2) },
      { check: "TST-1", blocking: true, message: "this test fails once the private names are renamed", file: "src/orders.test.ts", subject: named("orders total") },
    ];

    const run = await sortByBaseline(runOf(...kept), {
      baseline: baselineOf({ "TST-8": [entry("src/orders.ts", measured("new statements not run", 2))] }),
      fingerprint,
      repo,
      atBase: baseRun().atBase,
    });

    expect(run.findings).toEqual(kept);
    expect(sorted(run)).toEqual({ kind: "sorted", counts: [], shown: [], baseRunFailed: [] });
  });

  test("a rule's finding under the ID of a check of the change alone is sorted like any rule's", async () => {
    const repo = fakeRepo({ base: { "src/a.test.ts": "test.skip('x', () => {});\n" }, head: { "src/a.test.ts": "test.skip('x', () => {});\n// more\n" } });
    const skipped: CheckFinding = { check: "TST-6", blocking: true, source: "lint", by: "noSkippedTests", file: "src/a.test.ts", line: 1, subject: flaggedCode("test.skip"), message: "skipped" };

    const run = await sortByBaseline(runOf(skipped), { baseline: baselineOf({ "TST-6": [entry("src/a.test.ts", flaggedCode("test.skip"))] }), fingerprint, repo, atBase: baseRun().atBase });

    expect(run.findings).toEqual([]);
  });
});

describe("a measure", () => {
  const complexity = (value: number): CheckFinding => ({ check: "TST-11", blocking: true, file: "src/price.ts", line: 4, subject: measured("total", value), message: `complexity ${String(value)}` });
  const repo = fakeRepo({ base: { "src/price.ts": "export function total() {}\n" }, head: { "src/price.ts": "export function total() { return 1; }\n" } });
  const sortWith = (now: number, recorded: number | null, there: number | null) => {
    const base = baseRun({ "TST-11": there === null ? [] : [atBaseOf(measured("total", there), "src/price.ts")] });
    return sortByBaseline(runOf(complexity(now)), {
      baseline: baselineOf({ "TST-11": recorded === null ? [] : [entry("src/price.ts", measured("total", recorded))] }),
      fingerprint,
      repo,
      atBase: base.atBase,
    });
  };

  test("as bad as at the base commit, and recorded: old", async () => {
    const run = await sortWith(30, 30, 30);
    expect(run.findings).toEqual([]);
    expect(sorted(run).counts).toEqual([{ check: "TST-11", old: 1, new: 0, drift: 0 }]);
  });

  test("worse than at the base commit: new", async () => {
    expect((await sortWith(35, 30, 30)).findings).toEqual([complexity(35)]);
  });

  test("better than at the base commit, which the baseline recorded: old", async () => {
    expect((await sortWith(25, 30, 30)).findings).toEqual([]);
    expect(sorted(await sortWith(25, 30, 30)).shown).toEqual([]);
  });

  test("not flagged at the base commit: new, though the baseline recorded that value", async () => {
    // Fixed on the default branch, and brought back.
    expect((await sortWith(30, 30, null)).findings).toEqual([complexity(30)]);
  });

  test("the default branch made it worse than the baseline, and the change left it there: drift, never new", async () => {
    const run = await sortWith(40, 30, 40);
    expect(run.findings).toEqual([]);
    expect(sorted(run).shown).toEqual([{ why: "drift", finding: { ...complexity(40), blocking: false } }]);
  });

  test("the default branch made it worse, and the change improved it some: drift", async () => {
    const run = await sortWith(35, 30, 40);
    expect(run.findings).toEqual([]);
    expect(sorted(run).shown.map((shown) => shown.why)).toEqual(["drift"]);
  });

  test("back at the baseline's value after the default branch made it worse: old", async () => {
    expect(sorted(await sortWith(30, 30, 40)).counts).toEqual([{ check: "TST-11", old: 1, new: 0, drift: 0 }]);
  });

  test("worse than a base commit the baseline never saw: new", async () => {
    expect((await sortWith(45, 30, 40)).findings).toEqual([complexity(45)]);
  });

  test("in a file the change added: new, and nothing runs on the base commit", async () => {
    const added = fakeRepo({ base: {}, head: { "src/price.ts": "export function total() {}\n" } });
    const base = baseRun();
    const run = await sortByBaseline(runOf(complexity(30)), { baseline: baselineOf({ "TST-11": [] }), fingerprint, repo: added, atBase: base.atBase });
    expect(run.findings).toEqual([complexity(30)]);
    expect(base.asked).toEqual([]);
  });

  test("when the base commit could not be measured: old if the baseline holds this value, else new", async () => {
    const failed = { "TST-11": { kind: "failed", reason: "no dependencies there" } } as const;
    const held = await sortByBaseline(runOf(complexity(30)), { baseline: baselineOf({ "TST-11": [entry("src/price.ts", measured("total", 30))] }), fingerprint, repo, atBase: baseRun(failed).atBase });
    const other = await sortByBaseline(runOf(complexity(31)), { baseline: baselineOf({ "TST-11": [entry("src/price.ts", measured("total", 30))] }), fingerprint, repo, atBase: baseRun(failed).atBase });
    expect(held.findings).toEqual([]);
    expect(other.findings).toEqual([complexity(31)]);
    expect(sorted(other).baseRunFailed).toEqual([{ check: "TST-11", reason: "no dependencies there" }]);
  });
});

describe("a whole-repo finding", () => {
  const unused = (file: string, name: string): CheckFinding => ({ check: "SIM-1", blocking: true, file, subject: named("exports", name), message: `export ${name} is used nowhere else` });
  const wall = (file: string, to: string): CheckFinding => ({ check: "FEA-1", blocking: true, file, subject: named(file, to), message: `imports ${to}` });

  test("is old when its entry's file and name are still there at the base commit", async () => {
    const repo = fakeRepo({ base: { "src/a.ts": "export const legacy = 1;\n" }, head: { "src/a.ts": "export const legacy = 1;\nexport const used = 2;\n" } });
    const base = baseRun();

    const run = await sortByBaseline(runOf(unused("src/a.ts", "legacy")), { baseline: baselineOf({ "SIM-1": [entry("src/a.ts", named("exports", "legacy"))] }), fingerprint, repo, atBase: base.atBase });

    expect(run.findings).toEqual([]);
    expect(base.asked).toEqual([]);
  });

  test("is new in a file the change added, and nothing runs on the base commit", async () => {
    const repo = fakeRepo({ base: {}, head: { "src/a.ts": "export const fresh = 1;\n" } });
    const base = baseRun();

    const run = await sortByBaseline(runOf(unused("src/a.ts", "fresh")), { baseline: baselineOf({ "SIM-1": [] }), fingerprint, repo, atBase: base.atBase });

    expect(run.findings).toEqual([unused("src/a.ts", "fresh")]);
    expect(base.asked).toEqual([]);
  });

  test("is new when what it names does not exist at the base commit: an import of a file the change added", async () => {
    const repo = fakeRepo({ base: { "src/a.ts": "export const a = 1;\n" }, head: { "src/a.ts": "import './b';\nexport const a = 1;\n", "src/b.ts": "export const b = 1;\n" } });
    const base = baseRun();

    const run = await sortByBaseline(runOf(wall("src/a.ts", "src/b.ts")), { baseline: baselineOf({ "FEA-1": [] }), fingerprint, repo, atBase: base.atBase });

    expect(run.findings).toEqual([wall("src/a.ts", "src/b.ts")]);
    expect(base.asked).toEqual([]);
  });

  test("not in the baseline, in a file that was already there: the run on the base commit tells drift from new", async () => {
    const repo = fakeRepo({ base: { "src/a.ts": "export const merged = 1;\n" }, head: { "src/a.ts": "export const merged = 1;\nexport const fresh = 2;\n" } });
    const base = baseRun({ "SIM-1": [atBaseOf(named("exports", "merged"), "src/a.ts")] });

    const run = await sortByBaseline(runOf(unused("src/a.ts", "merged"), unused("src/a.ts", "fresh")), { baseline: baselineOf({ "SIM-1": [] }), fingerprint, repo, atBase: base.atBase });

    expect(run.findings).toEqual([unused("src/a.ts", "fresh")]);
    expect(sorted(run).shown).toEqual([{ why: "drift", finding: { ...unused("src/a.ts", "merged"), blocking: false } }]);
    expect(sorted(run).counts).toEqual([{ check: "SIM-1", old: 0, new: 1, drift: 1 }]);
  });

  test("a name its entry recorded, gone from the file at the base commit and written again: the run on the base commit says it is new", async () => {
    const repo = fakeRepo({ base: { "src/a.ts": "export const kept = 1;\n" }, head: { "src/a.ts": "export const kept = 1;\nexport const legacy = 2;\n" } });
    const base = baseRun({ "SIM-1": [] });

    const run = await sortByBaseline(runOf(unused("src/a.ts", "legacy")), { baseline: baselineOf({ "SIM-1": [entry("src/a.ts", named("exports", "legacy"))] }), fingerprint, repo, atBase: base.atBase });

    expect(run.findings).toEqual([unused("src/a.ts", "legacy")]);
    expect(base.asked).toEqual(["SIM-1"]);
  });
});

describe("a file no test runs (TST-8's finding a baseline records)", () => {
  const untested = (file: string): CheckFinding => ({ check: "TST-8", blocking: true, file, subject: named("no test runs this file"), message: "no test runs this file" });

  test("is sorted like any whole-repo finding: old when recorded and still there, new in a file the change added", async () => {
    const repo = fakeRepo({ base: { "src/old.ts": "export const a = () => 1;\n" }, head: { "src/old.ts": "export const a = () => 2;\n", "src/fresh.ts": "export const b = () => 1;\n" } });

    const run = await sortByBaseline(runOf(untested("src/old.ts"), untested("src/fresh.ts")), {
      baseline: baselineOf({ "TST-8": [entry("src/old.ts", named("no test runs this file"))] }),
      fingerprint,
      repo,
      atBase: baseRun().atBase,
    });

    expect(run.findings).toEqual([untested("src/fresh.ts")]);
    expect(sorted(run).counts).toEqual([{ check: "TST-8", old: 1, new: 1, drift: 0 }]);
  });
});

describe("what a person is told", () => {
  test("each case has its own block: ten findings listed, then how many more; a check that could not run on the base commit, with why", async () => {
    const lines = Array.from({ length: 12 }, (_, index) => `export const v${String(index)} = raw as T${String(index)};`);
    const text = `${lines.join("\n")}\n`;
    const repo = fakeRepo({ base: { "src/many.ts": text, "src/utils.ts": "export const u = 1;\n", "src/a.ts": "export const dead = 1;\n" }, head: { "src/many.ts": `${text}// touched\n`, "src/utils.ts": "export const u = 1;\n", "src/a.ts": "export const dead = 1;\n" } });
    const casts = lines.map((_, index) => cast("src/many.ts", `raw as T${String(index)}`, index + 1));
    const vague: CheckFinding = { check: "DES-20", blocking: true, file: "src/utils.ts", subject: named("utils.ts"), message: "a file with this name collects unrelated functions" };
    const dead: CheckFinding = { check: "SIM-1", blocking: true, file: "src/a.ts", subject: named("exports", "dead"), message: "export dead is used nowhere else" };
    const base = baseRun({
      "DAT-6": casts.map((finding) => atBaseOf(finding.subject, "src/many.ts")),
      "SIM-1": { kind: "failed", reason: "knip is missing from the copy" },
    });

    const run = await sortByBaseline(runOf(...casts, vague, dead), { baseline: baselineOf({ "DAT-6": [], "SIM-1": [] }), fingerprint, repo, atBase: base.atBase });

    // Nothing of the twelve casts blocks; the dead export does: its check could not run on the base commit.
    expect(run.findings).toEqual([dead]);
    const [drift, unrecorded, failed, ...rest] = describeSorted(run.baseline);
    expect(rest).toEqual([]);
    expect(drift!.split("\n")).toHaveLength(12);
    expect(drift).toMatch(/^zita: drift, never blocking \(12 findings\)\. They reached the default branch after the baseline was recorded\. Fix one, or record it with `zita baseline --add <id> --reason <text>`:\n- DAT-6 · No blind casts \(`raw as T0`\) \(src\/many\.ts:1\) \[[0-9a-f]{8}\]\n/);
    expect(drift!.split("\n").at(-1)).toBe("- and 2 more");
    expect(unrecorded).toMatch(/^zita: not recorded in the baseline, never blocking \(1 finding: DES-20\)\. The baseline has no section for the check\. `zita baseline --check <ID>` records it:\n- DES-20 · a file with this name collects unrelated functions \(src\/utils\.ts\) \[[0-9a-f]{8}\]$/);
    expect(failed).toBe(
      "zita: 1 check could not run on the base commit, so drift cannot be told from new there: what the baseline does not hold counts as new. `zita baseline --add <id> --reason <text>` records one finding:\n- SIM-1: knip is missing from the copy",
    );
    expect(describeNoBaseline(run.baseline)).toBeNull();
  });
});
