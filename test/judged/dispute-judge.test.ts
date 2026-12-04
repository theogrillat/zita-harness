/**
 * Check seam for the dispute judge: what it may settle, the question it is
 * asked, how its answer is read, and how its verdicts settle the disputes.
 */
import { describe, expect, test } from "vitest";
import { disputeJudgeModel, DISPUTE_JUDGE_MODEL, judgeDisputes, mayJudge, readDisputeVerdict } from "../../src/judged/dispute-judge.ts";
import { paradigmText } from "../../src/judged/evidence.ts";
import { ConfigSchema } from "../../src/config.ts";
import { memoryJudgements } from "../../src/judged/judgements.ts";
import type { Judge, Question } from "../../src/judged/judge.ts";
import { disputeId, keyOf, readDisputes, recordDispute, settleDispute, withDisputes } from "../../src/turn-end/disputes.ts";
import { flaggedCode, type CheckFinding } from "../../src/turn-end/findings.ts";
import { failedFinding, type CheckRun } from "../../src/turn-end/run.ts";
import { makeDir, PROVENANCE, write } from "../helpers.ts";

const cast: CheckFinding = {
  check: "DAT-6",
  blocking: true,
  message: "No blind casts: parse it",
  file: "src/user.ts",
  line: 2,
  source: "rule",
  by: "no-blind-casts",
  subject: flaggedCode("input as User"),
  fix: "choose-the-right-state › Only legal states",
};

describe("what the judge may settle", () => {
  test("never a type error, a failing test, a staged secret or a check that did not run", () => {
    expect(mayJudge(cast)).toBe(true);
    for (const check of ["BLD-1", "BLD-2", "PRD-13"]) expect(mayJudge({ ...cast, check })).toBe(false);
    expect(mayJudge(failedFinding("DAT-6", "boom"))).toBe(false);
  });

  test("zita's model unless the repo sets one; `current` is the session's", () => {
    expect(disputeJudgeModel(undefined, "fake/model")).toBe(DISPUTE_JUDGE_MODEL);
    expect(disputeJudgeModel("openai/gpt", "fake/model")).toBe("openai/gpt");
    expect(disputeJudgeModel("current", "fake/model")).toBe("fake/model");
    expect(disputeJudgeModel("current", null)).toBeNull();
  });

  test("zita.json takes a judge model; a blank one or another key is refused", () => {
    expect(ConfigSchema.safeParse({ version: 1, judge: { model: "current" } }).success).toBe(true);
    expect(ConfigSchema.safeParse({ version: 1, judge: { model: " " } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ version: 1, judge: { model: "a/b", prompt: "be kind" } }).success).toBe(false);
  });
});

describe("the judge's answer", () => {
  test("a wrong finding is no violation; a right one is", () => {
    expect(readDisputeVerdict('```json\n{"wrong": true, "reason": "parsed above"}\n```')).toEqual({ violation: false, reason: "parsed above" });
    expect(readDisputeVerdict('{"wrong": false, "reason": "raw input"}')).toEqual({ violation: true, reason: "raw input" });
    expect(() => readDisputeVerdict("I think it is fine")).toThrow();
  });

  test("the skill section is read from zita's paradigm, or the whole paradigm for a skill alone", () => {
    expect(paradigmText("choose-the-right-state › Only legal states")).toMatch(/^## Only legal states\n[\s\S]*cast/);
    expect(paradigmText("choose-the-right-state › Only legal states")).not.toContain("## Derive");
    expect(paradigmText("choose-the-right-state")).toContain("## Where state lives");
    expect(paradigmText("choose-the-right-state › No such section")).toBeNull();
    expect(paradigmText("../etc")).toBeNull();
  });
});

describe("settling the open disputes of a run", () => {
  /** A run with the cast finding, its dispute recorded and read back as at a gate. */
  async function disputedRun(stateDir: string, finding: CheckFinding = cast): Promise<CheckRun> {
    await recordDispute(stateDir, { ...keyOf(finding), title: finding.message, reason: "the caller parses it" });
    return withDisputes(stateDir, { ran: [finding.check], roleNotMapped: [], unavailable: [], findings: [finding, { ...finding, line: 9 }] }, "turn-end");
  }
  const judgeThat = (answer: (question: Question) => Promise<{ violation: boolean; reason: string }>) => {
    const asked: Question[] = [];
    const judge: Judge = {
      ask: (question) => {
        asked.push(question);
        return answer(question);
      },
    };
    return { judge, asked };
  };

  test("asks once per dispute with the check, the finding, the code and the reason, settles it, and reuses the verdict", async () => {
    const [stateDir, code] = [makeDir("state-"), makeDir("code-")];
    write(code, "src/user.ts", "const input = parseUser(raw);\nexport const user = input as User;\n");
    const { judge, asked } = judgeThat(() => Promise.resolve({ violation: false, reason: "parseUser checks it on line 1." }));
    const court = { judge, judgements: memoryJudgements(), model: "fake/judge" };

    const judged = await judgeDisputes(await disputedRun(stateDir), court, stateDir, code, PROVENANCE);
    // Two findings of the same problem are one dispute: one question.
    expect(asked).toHaveLength(1);
    expect(asked[0]!.evidence).toContain("DAT-6 No blind casts");
    expect(asked[0]!.evidence).toContain("Raised by: no-blind-casts");
    expect(asked[0]!.evidence).toContain("    1   const input = parseUser(raw);\n    2 > export const user = input as User;");
    expect(asked[0]!.evidence).toContain("<agent-reason>\nthe caller parses it\n</agent-reason>");
    expect(judged.judgements).toEqual([
      { finding: expect.objectContaining({ blocking: false }), dispute: expect.objectContaining({ state: "waived", reason: "the caller parses it", settledReason: "parseUser checks it on line 1." }) },
    ]);
    expect(judged.run.findings.map((finding) => [finding.blocking, finding.dispute?.state])).toEqual([
      [false, "waived"],
      [false, "waived"],
    ]);
    expect(await readDisputes(stateDir)).toEqual([expect.objectContaining({ state: "waived", settledBy: "judge" })]);

    // The same question in another checkout is not asked again.
    const other = makeDir("state-");
    await judgeDisputes(await disputedRun(other), court, other, code, PROVENANCE);
    expect(asked).toHaveLength(1);
    expect(await readDisputes(other)).toEqual([expect.objectContaining({ state: "waived", settledBy: "judge" })]);
    // Another model is asked again.
    const third = makeDir("state-");
    await judgeDisputes(await disputedRun(third), { ...court, model: "other/judge" }, third, code, PROVENANCE);
    expect(asked).toHaveLength(2);
  });

  test("a person who settles the dispute while the judge is asked keeps their settlement", async () => {
    const stateDir = makeDir("state-");
    const run = await disputedRun(stateDir);
    const { judge } = judgeThat(async () => {
      const [dispute] = await readDisputes(stateDir);
      await settleDispute(stateDir, disputeId(dispute!), { verdict: "upheld", by: "person", reason: "parse it" }, PROVENANCE);
      return { violation: false, reason: "parsed above" };
    });
    const judged = await judgeDisputes(run, { judge, judgements: memoryJudgements(), model: null }, stateDir, makeDir("code-"), PROVENANCE);
    expect(judged.judgements).toEqual([expect.objectContaining({ failed: expect.stringContaining("a person settled it") })]);
    expect(await readDisputes(stateDir)).toEqual([expect.objectContaining({ state: "upheld", settledBy: "person", settledReason: "parse it" })]);
  });

  test("a judge that cannot answer leaves the dispute open, and says why", async () => {
    const stateDir = makeDir("state-");
    const { judge } = judgeThat(() => Promise.reject(new Error("model unreachable")));
    const judged = await judgeDisputes(await disputedRun(stateDir), { judge, judgements: memoryJudgements(), model: null }, stateDir, makeDir("code-"), PROVENANCE);
    expect(judged.judgements).toEqual([expect.objectContaining({ failed: "model unreachable" })]);
    expect(judged.run.findings.every((finding) => finding.dispute?.state === "open")).toBe(true);
    expect(await readDisputes(stateDir)).toEqual([expect.objectContaining({ state: "open" })]);
  });

  test("a type error's dispute is not put to the judge", async () => {
    const stateDir = makeDir("state-");
    const { judge, asked } = judgeThat(() => Promise.resolve({ violation: false, reason: "no" }));
    const judged = await judgeDisputes(await disputedRun(stateDir, { ...cast, check: "BLD-1", source: "types" }), { judge, judgements: memoryJudgements(), model: null }, stateDir, makeDir("code-"), PROVENANCE);
    expect(asked).toEqual([]);
    expect(judged.judgements).toEqual([]);
  });
});
