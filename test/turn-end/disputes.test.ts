/**
 * The disputes file: its states, how a person or the judge settles one, and
 * whether a finding with a dispute blocks at each stage.
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DISPUTES_FILE, disputeId, putToAgent, readDisputes, recordDispute, settleDispute, withDisputes } from "../../src/turn-end/disputes.ts";
import { flaggedCode, measured, named, subjectKey, type CheckFinding } from "../../src/turn-end/findings.ts";
import { FINDINGS_LOG } from "../../src/turn-end/log.ts";
import type { CheckRun, Stage } from "../../src/turn-end/run.ts";
import { makeDir, PROVENANCE } from "../helpers.ts";

const cast = { source: "rule", check: "DAT-6", file: "src/user.ts", subjectHash: subjectKey(flaggedCode("input as User")), text: "input as User" } as const;
const finding: CheckFinding = { check: "DAT-6", blocking: true, message: "No blind casts", file: "src/user.ts", line: 3, source: "rule", subject: flaggedCode("input as User") };
const runOf = (findings: CheckFinding[]): CheckRun => ({ ran: ["DAT-6"], roleNotMapped: [], unavailable: [], findings });

async function disputed(): Promise<string> {
  const dir = makeDir("zita-disputes-");
  await recordDispute(dir, { ...cast, title: "DAT-6 No blind casts", reason: "parsed by the caller" });
  return dir;
}

const blocksAt = async (dir: string, stage: Stage) => (await withDisputes(dir, runOf([finding]), stage)).findings[0]!.blocking;

describe("the disputes file", () => {
  test("a line written before disputes had a state reads as open", async () => {
    const dir = makeDir("zita-disputes-");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, DISPUTES_FILE), `${JSON.stringify({ time: "2026-01-05T10:00:00.000Z", ...cast, title: "t", reason: "old" })}\n`);
    expect(await readDisputes(dir)).toEqual([expect.objectContaining({ state: "open", reason: "old" })]);
  });

  test("a new dispute of the same problem replaces the earlier one: one dispute per problem", async () => {
    const dir = await disputed();
    await recordDispute(dir, { ...cast, title: "DAT-6 No blind casts", reason: "the caller parses it, see load.ts" });
    expect((await readDisputes(dir)).map((dispute) => dispute.reason)).toEqual(["the caller parses it, see load.ts"]);
  });

  test("disputes made at once are all kept", async () => {
    const dir = makeDir("zita-disputes-");
    await Promise.all(Array.from({ length: 20 }, (_, index) => recordDispute(dir, { ...cast, file: `src/user-${String(index)}.ts`, title: "t", reason: "r" })));
    expect(await readDisputes(dir)).toHaveLength(20);
  });

  test("the ID comes from the problem, not the line or the reason", async () => {
    const dir = await disputed();
    expect(disputeId((await readDisputes(dir))[0]!)).toBe(disputeId({ ...cast, subjectHash: subjectKey(flaggedCode("  input  as User ")) }));
    expect(disputeId(cast)).not.toBe(disputeId({ ...cast, file: "src/other.ts" }));
  });

  test("a line written before findings had a subject is read with its text as the flagged code", async () => {
    const dir = makeDir("zita-disputes-");
    mkdirSync(dir, { recursive: true });
    const { subjectHash: _hash, ...old } = cast;
    appendFileSync(join(dir, DISPUTES_FILE), `${JSON.stringify({ time: "2026-01-05T10:00:00.000Z", ...old, title: "t", reason: "old", state: "open" })}\n`);
    expect((await withDisputes(dir, runOf([{ ...finding, line: 40 }]), "commit")).findings[0]!.dispute).toMatchObject({ state: "open", reason: "old" });
  });
});

describe("a finding's identity", () => {
  test("a finding moved down by inserted lines, or reindented, keeps its dispute", async () => {
    const dir = await disputed();
    const moved = { ...finding, line: 12, subject: flaggedCode("input  as\tUser") };
    expect((await withDisputes(dir, runOf([moved]), "commit")).findings[0]!.dispute).toMatchObject({ state: "open" });
  });

  test("a finding on other code, or in another file, is another problem", async () => {
    const dir = await disputed();
    const other = await withDisputes(dir, runOf([{ ...finding, subject: flaggedCode("input as Admin") }, { ...finding, file: "src/admin.ts" }]), "commit");
    expect(other.findings.map((found) => found.dispute)).toEqual([undefined, undefined]);
  });

  test("a rule and lint flagging the same code under the same check are one problem", async () => {
    const dir = await disputed();
    expect((await withDisputes(dir, runOf([{ ...finding, source: "lint" }]), "commit")).findings[0]!.dispute).toBeDefined();
  });

  test("the kinds of subject never share a key", () => {
    expect(new Set([subjectKey(flaggedCode("a")), subjectKey(named("a")), subjectKey(measured("a", 1)), subjectKey(measured("a", 2))]).size).toBe(4);
  });
});

describe("a finding with a dispute", () => {
  test("open: a note at turn end and commit, it stops the push", async () => {
    const dir = await disputed();
    expect([await blocksAt(dir, "turn-end"), await blocksAt(dir, "commit"), await blocksAt(dir, "push")]).toEqual([false, false, true]);
  });

  test("an open dispute of a finding that does not block stays a note at push", async () => {
    const dir = await disputed();
    expect((await withDisputes(dir, runOf([{ ...finding, blocking: false }]), "push")).findings[0]!.blocking).toBe(false);
  });

  test("upheld blocks everywhere; waived nowhere; a person can reverse the judge, and each settlement is logged", async () => {
    const dir = await disputed();
    const id = disputeId(cast);
    expect(await settleDispute(dir, id, { verdict: "waived", by: "judge", reason: "it is parsed" }, PROVENANCE)).toMatchObject({ settled: { state: "waived", settledBy: "judge" } });
    expect([await blocksAt(dir, "turn-end"), await blocksAt(dir, "commit"), await blocksAt(dir, "push")]).toEqual([false, false, false]);

    expect(await settleDispute(dir, id, { verdict: "upheld", by: "person", reason: "parse at the edge" }, PROVENANCE)).toMatchObject({
      settled: { state: "upheld", settledBy: "person", settledReason: "parse at the edge", reason: "parsed by the caller" },
    });
    expect([await blocksAt(dir, "turn-end"), await blocksAt(dir, "commit"), await blocksAt(dir, "push")]).toEqual([true, true, true]);
    expect((await withDisputes(dir, runOf([{ ...finding, blocking: false }]), "commit")).findings[0]!.blocking).toBe(true);

    const log = readFileSync(join(dir, FINDINGS_LOG), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(log).toEqual([
      expect.objectContaining({ type: "settlement", ...PROVENANCE, id, check: "DAT-6", state: "waived", settledBy: "judge", reason: "it is parsed", file: "src/user.ts" }),
      expect.objectContaining({ type: "settlement", ...PROVENANCE, id, check: "DAT-6", state: "upheld", settledBy: "person", reason: "parse at the edge" }),
    ]);
  });

  test("is put to the agent after an edit unless waived, and at turn end only when upheld", () => {
    expect((["open", "upheld", "waived"] as const).map((state) => [putToAgent(state, "edit"), putToAgent(state, "turn-end")])).toEqual([
      [true, false],
      [true, true],
      [false, false],
    ]);
  });

  test("a settlement needs a known ID and a reason", async () => {
    const dir = await disputed();
    expect(await settleDispute(dir, "nope", { verdict: "waived", by: "person", reason: "x" }, PROVENANCE)).toEqual({ problem: { kind: "unknown", id: "nope" } });
    expect(await settleDispute(dir, disputeId(cast), { verdict: "waived", by: "person", reason: "  " }, PROVENANCE)).toEqual({ problem: { kind: "no-reason" } });
    expect((await readDisputes(dir))[0]!.state).toBe("open");
  });

  test("a dispute whose check did not run stays, whatever its state, and shows on no finding", async () => {
    const dir = await disputed();
    await settleDispute(dir, disputeId(cast), { verdict: "upheld", by: "person", reason: "fix it" }, PROVENANCE);
    // DAT-6 is in a zone that is off: it did not run, so its dispute shows nowhere and is kept for when it runs again.
    const run = await withDisputes(dir, { ran: ["SIM-1"], roleNotMapped: [], unavailable: [], findings: [] }, "push");
    expect(run.findings).toEqual([]);
    expect(await readDisputes(dir)).toHaveLength(1);
  });
});
