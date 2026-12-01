/**
 * The disputes file: its states, how a person or the judge settles one, and
 * whether a finding with a dispute blocks at each stage.
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DISPUTES_FILE, disputeId, putToAgent, readDisputes, recordDispute, settleDispute, withDisputes } from "../../src/turn-end/disputes.ts";
import type { CheckFinding } from "../../src/turn-end/findings.ts";
import { FINDINGS_LOG } from "../../src/turn-end/log.ts";
import type { CheckRun, Stage } from "../../src/turn-end/run.ts";
import { makeDir } from "../helpers.ts";

const cast = { source: "rule", check: "DAT-6", file: "src/user.ts", text: "input as User" } as const;
const finding: CheckFinding = { check: "DAT-6", blocking: true, message: "No blind casts", file: "src/user.ts", line: 3, source: "rule", quote: "input as User" };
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

  test("the ID comes from the problem, not the line or the reason", async () => {
    const dir = await disputed();
    expect(disputeId((await readDisputes(dir))[0]!)).toBe(disputeId({ ...cast, text: "  input as User " }));
    expect(disputeId(cast)).not.toBe(disputeId({ ...cast, file: "src/other.ts" }));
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
    expect(await settleDispute(dir, id, { verdict: "waived", by: "judge", reason: "it is parsed" })).toMatchObject({ settled: { state: "waived", settledBy: "judge" } });
    expect([await blocksAt(dir, "turn-end"), await blocksAt(dir, "commit"), await blocksAt(dir, "push")]).toEqual([false, false, false]);

    expect(await settleDispute(dir, id, { verdict: "upheld", by: "person", reason: "parse at the edge" })).toMatchObject({
      settled: { state: "upheld", settledBy: "person", settledReason: "parse at the edge", reason: "parsed by the caller" },
    });
    expect([await blocksAt(dir, "turn-end"), await blocksAt(dir, "commit"), await blocksAt(dir, "push")]).toEqual([true, true, true]);
    expect((await withDisputes(dir, runOf([{ ...finding, blocking: false }]), "commit")).findings[0]!.blocking).toBe(true);

    const log = readFileSync(join(dir, FINDINGS_LOG), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(log).toEqual([
      expect.objectContaining({ type: "settlement", id, check: "DAT-6", state: "waived", settledBy: "judge", reason: "it is parsed", file: "src/user.ts" }),
      expect.objectContaining({ type: "settlement", id, check: "DAT-6", state: "upheld", settledBy: "person", reason: "parse at the edge" }),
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
    expect(await settleDispute(dir, "nope", { verdict: "waived", by: "person", reason: "x" })).toEqual({ problem: { kind: "unknown", id: "nope" } });
    expect(await settleDispute(dir, disputeId(cast), { verdict: "waived", by: "person", reason: "  " })).toEqual({ problem: { kind: "no-reason" } });
    expect((await readDisputes(dir))[0]!.state).toBe("open");
  });

  test("a dispute whose check did not run stays, whatever its state, and shows on no finding", async () => {
    const dir = await disputed();
    await settleDispute(dir, disputeId(cast), { verdict: "upheld", by: "person", reason: "fix it" });
    // DAT-6 is in a zone that is off: it did not run, so its dispute shows nowhere and is kept for when it runs again.
    const run = await withDisputes(dir, { ran: ["SIM-1"], roleNotMapped: [], unavailable: [], findings: [] }, "push");
    expect(run.findings).toEqual([]);
    expect(await readDisputes(dir)).toHaveLength(1);
  });
});
