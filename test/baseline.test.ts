/**
 * `.zita/baseline.json`: its strict reader, its conflict reader, and where it
 * shows in a session (session seam): the warning at session start, `/zita
 * status` and `/zita baseline`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  baselineWarning,
  bothSidesHave,
  conflictSides,
  formatBaseline,
  readBaseline,
  type Baseline,
  type BaselineSection,
} from "../src/baseline.ts";
import zita from "../src/index.ts";
import { findingId } from "../src/turn-end/findings.ts";
import { loadExtension, makeContext, makeDir, makeRepo, write, writeRoles, writeZitaHooks } from "./helpers.ts";

const A = "aaaaaaaaaaaaaaaa";
const B = "bbbbbbbbbbbbbbbb";
const C = "cccccccccccccccc";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

const section = (entries: BaselineSection["entries"], fingerprint = "1111111111111111"): BaselineSection => ({ commit: COMMIT, fingerprint, entries });
const entry = (subjectHash: string, count = 1, file = "src/a.ts") => ({ file, subjectHash, count, text: "x as Y" });

function zitaDir(content: string | null): string {
  const root = makeDir();
  if (content !== null) write(root, ".zita/baseline.json", content);
  return join(root, ".zita");
}

describe("reading .zita/baseline.json", () => {
  test("reads back what it writes", async () => {
    const baseline: Baseline = { version: 1, checks: { "DAT-6": section([entry(B), { ...entry(A), reason: "vendor types" }]), "DES-20": section([]) } };
    const read = await readBaseline(zitaDir(formatBaseline(baseline)));
    expect(read).toMatchObject({ kind: "valid", baseline: { version: 1, checks: { "DES-20": section([]) } } });
    if (read.kind !== "valid") return;
    expect(read.baseline.checks["DAT-6"]!.entries).toEqual([{ ...entry(A), reason: "vendor types" }, entry(B)]);
  });

  test("sorts checks by prefix then number, and entries by file then hash", () => {
    const text = formatBaseline({
      version: 1,
      checks: { "SIM-10": section([]), "DAT-6": section([entry(B, 1, "src/b.ts"), entry(C), entry(A, 1, "src/b.ts")]), "SIM-4": section([]) },
    });
    expect([...text.matchAll(/"([A-Z]+-\d+)": \{/g)].map((match) => match[1])).toEqual(["DAT-6", "SIM-4", "SIM-10"]);
    expect([...text.matchAll(/"subjectHash":"(\w+)"/g)].map((match) => match[1])).toEqual([C, A, B]);
  });

  test("a missing file is no baseline, with no warning", async () => {
    const read = await readBaseline(zitaDir(null));
    expect(read.kind).toBe("missing");
    expect(baselineWarning(read)).toBeNull();
  });

  test.each([
    ["not JSON", "{ nope", /not valid JSON/],
    ["an unknown key", JSON.stringify({ version: 1, checks: {}, extra: 1 }), /extra/],
    ["another version", JSON.stringify({ version: 2, checks: {} }), /version/],
    ["an unknown check ID", JSON.stringify({ version: 1, checks: { "NOPE-1": section([]) } }), /NOPE-1 is not a zita check ID/],
    ["a line number", JSON.stringify({ version: 1, checks: { "DAT-6": section([{ ...entry(A), line: 3 } as never]) } }), /line/],
    ["a count of zero", JSON.stringify({ version: 1, checks: { "DAT-6": section([entry(A, 0)]) } }), /count/],
    ["a bad hash", JSON.stringify({ version: 1, checks: { "DAT-6": section([entry("xyz")]) } }), /subject hash/],
    ["an empty reason", JSON.stringify({ version: 1, checks: { "DAT-6": section([{ ...entry(A), reason: " " }]) } }), /reason/],
    ["two entries for one finding", JSON.stringify({ version: 1, checks: { "DAT-6": section([entry(A), entry(A, 2)]) } }), /two entries for src\/a\.ts/],
  ])("%s makes the file invalid: no baseline, one warning", async (_name, content, problem) => {
    const read = await readBaseline(zitaDir(content));
    expect(read.kind).toBe("invalid");
    if (read.kind === "invalid") expect(read.problem).toMatch(problem);
    expect(baselineWarning(read)).toMatch(/^zita: .*baseline\.json is invalid: .*\. It counts as no baseline\. `zita baseline` records it again\.$/);
  });
});

describe("a baseline with merge conflict markers", () => {
  const ours: Baseline = { version: 1, checks: { "DAT-6": section([entry(A, 3), entry(B)]), "DES-20": section([entry(C)]) } };
  const theirs: Baseline = { version: 1, checks: { "DAT-6": section([entry(A, 2), { ...entry(C), reason: "kept on purpose" }]) } };

  test("is read side by side, with a diff3 base part left out", () => {
    const text = ["a", "<<<<<<< HEAD", "ours", "||||||| base", "base", "=======", "theirs", ">>>>>>> left", "b"].join("\n");
    expect(conflictSides(text)).toEqual(["a\nours\nb", "a\ntheirs\nb"]);
    expect(conflictSides("a\nb")).toBeNull();
  });

  test("counts as no baseline until --shrink settles it", async () => {
    const [left, right] = [formatBaseline(ours), formatBaseline(theirs)];
    const read = await readBaseline(zitaDir(`<<<<<<< HEAD\n${left}=======\n${right}>>>>>>> left\n`));
    expect(read.kind).toBe("conflicted");
    expect(baselineWarning(read)).toMatch(/has merge conflict markers\. It counts as no baseline until `zita baseline --shrink` settles it/);
  });

  test("a side that is not a baseline makes it invalid", async () => {
    const read = await readBaseline(zitaDir(`<<<<<<< HEAD\n${formatBaseline(ours)}=======\n{ nope\n>>>>>>> left\n`));
    expect(read).toMatchObject({ kind: "invalid", problem: expect.stringContaining("their side is not a baseline") });
  });

  test("keeps the entries both sides have, at the lower count, with either side's reason", () => {
    expect(bothSidesHave(ours, theirs)).toEqual({ version: 1, checks: { "DAT-6": section([entry(A, 2)]) } });
    const withReason: Baseline = { version: 1, checks: { "DAT-6": section([{ ...entry(A), reason: "vendor" }]) } };
    expect(bothSidesHave(ours, withReason).checks["DAT-6"]!.entries).toEqual([{ ...entry(A), reason: "vendor" }]);
  });

  test("takes a check's fingerprint from the side that matches the check today", () => {
    const recordedAgain: Baseline = { version: 1, checks: { "DAT-6": section([entry(A)], "2222222222222222") } };
    expect(bothSidesHave(ours, recordedAgain, new Map([["DAT-6", "2222222222222222"]])).checks["DAT-6"]!.fingerprint).toBe("2222222222222222");
    expect(bothSidesHave(ours, recordedAgain).checks["DAT-6"]!.fingerprint).toBe("1111111111111111");
  });
});

const castRule = `id: no-blind-casts
check: DAT-6
roles: [domain]
language: TypeScript
message: A cast tells the compiler to stop checking.
rule:
  kind: as_expression
fixtures:
  invalid:
    - const user = input as User;
  valid:
    - const user = parse(input);
`;

/** A repo with zita on, DAT-6 applied with a cast rule, and a cast in its code. */
function activeRepo(): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}');
  write(root, ".zita/checks.json", JSON.stringify({ checks: { "DAT-6": { status: "applied" } } }));
  write(root, ".zita/rules/casts.yml", castRule);
  writeRoles(root);
  write(root, "src/orders.ts", "export const a = input as Order;\n");
  writeZitaHooks(root);
  // A check is recorded at a commit: the code must be committed.
  execFileSync("git", ["-C", root, "add", "."]);
  execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "start", "--no-verify"]);
  return root;
}

describe("in a session", () => {
  beforeEach(() => {
    vi.stubEnv("ZITA_HOME", makeDir("zita-home-"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("/zita baseline writes the file, even where pi's shell would be refused", async () => {
    // pi sets this in its own process too: the slash command is typed by the developer, so it is not refused.
    vi.stubEnv("PI_CODING_AGENT", "true");
    const root = activeRepo();
    const { commands } = loadExtension(zita);
    const ctx = makeContext(root);
    await commands.get("zita")!("baseline", ctx);
    expect(ctx.notifications.at(-1)).toMatchObject({ level: "info", message: expect.stringContaining("- DAT-6 No blind casts: 1 finding in 1 file") });
    expect(JSON.parse(readFileSync(join(root, ".zita/baseline.json"), "utf8"))).toMatchObject({ checks: { "DAT-6": { entries: [{ file: "src/orders.ts", count: 1 }] } } });

    await commands.get("zita")!("baseline --add abcd1234", ctx);
    expect(ctx.notifications.at(-1)).toEqual({ level: "error", message: "--add needs a reason: `--add <id> --reason <text>`." });
  });

  /** A context a session can start in: the reviewers start with it. */
  function sessionContext(root: string) {
    const base = makeContext(root);
    return {
      ...base,
      mode: "rpc",
      model: { provider: "fake", id: "model" },
      modelRegistry: { streamSimple: () => undefined },
      ui: { ...base.ui, setWidget: () => undefined, custom: () => Promise.resolve() },
      sessionManager: { getSessionId: () => "s", getEntries: () => [], getBranch: () => [], getHeader: () => ({ id: "s" }), getLeafId: () => null },
    };
  }

  test("an invalid file warns once at session start and never turns zita off", async () => {
    const root = activeRepo();
    write(root, ".zita/baseline.json", "{ nope");
    const pi = loadExtension(zita);
    const ctx = sessionContext(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    const warnings = ctx.notifications.filter((note) => note.message.includes("baseline.json"));
    expect(warnings).toEqual([{ level: "warning", message: expect.stringMatching(/baseline\.json is invalid: not valid JSON.*It counts as no baseline/) }]);
    await pi.commands.get("zita")!("", ctx);
    expect(ctx.notifications.at(-1)!.message).toContain("zita is active");
  });

  test("a session that starts with stale checks says how many on start and in the status line, until the baseline is recorded again", async () => {
    const root = activeRepo();
    const pi = loadExtension(zita);
    const ctx = sessionContext(root);
    await pi.commands.get("zita")!("baseline", ctx);

    // Recorded as defined today: nothing new is shown.
    await pi.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    expect(ctx.notifications.filter((note) => note.message.includes("stale"))).toEqual([]);
    expect(ctx.statuses.filter((status) => status.text !== undefined && status.text.includes("stale"))).toEqual([]);

    // A changed rule changes the check's definition: DAT-6 is stale. Each session starts in a fresh pi.
    write(root, ".zita/rules/casts.yml", castRule.replace("kind: as_expression", "kind: as_expression\n  not:\n    pattern: $V as const"));
    const next = loadExtension(zita);
    await next.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    expect(ctx.notifications.filter((note) => note.message.includes("stale"))).toEqual([
      {
        level: "warning",
        message: "zita: 1 check is stale in the baseline: run `zita baseline`. Its definition changed since it was recorded, so its findings never block until then. `/zita status` lists it.",
      },
    ]);
    expect(ctx.statuses.at(-1)).toEqual({ key: "zita-stale", text: "zita: 1 check is stale in the baseline: run `zita baseline`" });

    // Recorded again: the status line clears.
    await next.commands.get("zita")!("baseline", ctx);
    expect(ctx.statuses.at(-1)).toEqual({ key: "zita-stale", text: undefined });
  });

  test("/zita status shows each check's count, the reasons a person gave, a stale check and an unrecorded one, and what each does at the gates", async () => {
    const root = activeRepo();
    const { commands } = loadExtension(zita);
    const ctx = makeContext(root);
    await commands.get("zita")!("status", ctx);
    expect(ctx.notifications.at(-1)!.message).toContain("Baseline: none. `zita baseline` records what is wrong today");
    expect(ctx.notifications.at(-1)!.message).toContain("Until then every finding counts as new at the gates.");

    await commands.get("zita")!("baseline", ctx);
    const recorded = JSON.parse(readFileSync(join(root, ".zita/baseline.json"), "utf8")) as Baseline;
    const added = { ...recorded.checks["DAT-6"]!.entries[0]!, reason: "the vendor types it as any" };
    write(root, ".zita/baseline.json", formatBaseline({ version: 1, checks: { "DAT-6": { ...recorded.checks["DAT-6"]!, entries: [added] } } }));
    await commands.get("zita")!("status", ctx);
    const status = ctx.notifications.at(-1)!.message;
    expect(status).toContain("(1 check). At the gates a finding it holds stays quiet, one the change made is flagged, and one that reached the default branch since (drift) is shown and never blocks:");
    expect(status).toContain("- DAT-6 No blind casts: 1 finding in 1 file\n");
    expect(status).not.toContain("Not recorded (");
    expect(status).not.toContain("Stale (");
    expect(status).toContain(`    added ${findingId({ check: "DAT-6", ...added })} (src/orders.ts): “the vendor types it as any”`);

    // A changed rule changes the check's definition: it is stale until recorded again.
    write(root, ".zita/rules/casts.yml", castRule.replace("kind: as_expression", "kind: as_expression\n  not:\n    pattern: $V as const"));
    await commands.get("zita")!("status", ctx);
    expect(ctx.notifications.at(-1)!.message).toContain(
      "stale: its definition changed since it was recorded, `zita baseline --check DAT-6` records it again; until then its findings are shown and never block",
    );
    expect(ctx.notifications.at(-1)!.message).toContain(
      "Stale (1 applied check): their definition changed since they were recorded, so their findings are shown and never block until `zita baseline` records them again:\n- DAT-6 No blind casts",
    );

    // A check applied after the recording has no section: it never blocks until it is recorded. A check a baseline leaves out is not listed.
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "DAT-6": { status: "applied" }, "DES-20": { status: "applied" }, "CTX-1": { status: "applied" } } }));
    await commands.get("zita")!("status", ctx);
    expect(ctx.notifications.at(-1)!.message).toContain(
      "Not recorded (1 applied check): their findings are shown and never block until `zita baseline --check <ID>` records them:\n- DES-20 Names that say what it does",
    );

    // An invalid file is no baseline.
    write(root, ".zita/baseline.json", "{ nope");
    await commands.get("zita")!("status", ctx);
    expect(ctx.notifications.at(-1)!.message).toMatch(/Baseline: .*baseline\.json is invalid: .*It counts as no baseline\. `zita baseline` records it again\. Until then every finding counts as new at the gates\./);
  });
});
