/**
 * Check seam: putting candidates to a fake judge, with an in-memory verdict
 * store. These carry pigen's judge tests, with zita's rule: a judged finding
 * does not block, and is put to the agent once.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { named } from "../../src/turn-end/findings.ts";
import { type CheckedCandidate, type Court, type Judge, judgeCandidates, keyOf } from "../../src/judged/judge.ts";
import { DEFAULT_THRESHOLDS } from "../../src/thresholds.ts";

/** Judges with zita's default question limit. */
const judge6 = (candidates: readonly CheckedCandidate[], court: Court) => judgeCandidates(candidates, court, DEFAULT_THRESHOLDS["judged-questions-max"]);
import { fileJudgements, memoryJudgements } from "../../src/judged/judgements.ts";
import { inputOf, readVerdict } from "../../src/judged/pi-judge.ts";

function candidate(evidence: string): CheckedCandidate {
  return {
    check: "SIM-6",
    summary: "formatElapsed is new",
    criterion: "Reuse what exists.",
    evidence,
    file: "apps/web/src/common/elapsed.ts",
    line: 3,
    subject: named("formatElapsed"),
    fix: "design-doctrine › Reuse before you write",
  };
}

/** A judge that calls a violation whenever the evidence contains the word, and counts its questions. */
function judgeThatFlags(word: string): Judge & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    ask: (question) => {
      asked.push(question.evidence);
      return Promise.resolve({ violation: question.evidence.includes(word), reason: "It repeats elapsedLabel." });
    },
  };
}

const brokenJudge: Judge = { ask: () => Promise.reject(new Error("pi exited with 1")) };

describe("judging candidates", () => {
  test("a violation is a non-blocking finding the agent decides on, with what the script found and what the judge said", async () => {
    const judged = await judge6([candidate("a copy"), candidate("something else")], { judge: judgeThatFlags("copy"), judgements: memoryJudgements() });

    expect(judged.findings).toEqual([
      {
        check: "SIM-6",
        blocking: false,
        message: "formatElapsed is new. It repeats elapsedLabel.",
        file: "apps/web/src/common/elapsed.ts",
        line: 3,
        subject: named("formatElapsed"),
        fix: "design-doctrine › Reuse before you write",
        judged: "new",
      },
    ]);
    expect(judged.asked).toBe(2);
    expect(judged.unjudged).toEqual([]);
  });

  test("a question already answered is not asked again: its verdict is only recorded", async () => {
    const judgements = memoryJudgements();
    const judge = judgeThatFlags("copy");
    await judge6([candidate("a copy")], { judge, judgements });

    const later = await judge6([candidate("a copy")], { judge: brokenJudge, judgements });
    expect(later).toMatchObject({ asked: 0, unjudged: [], findings: [{ check: "SIM-6", blocking: false, judged: "known" }] });
    expect(judge.asked).toEqual(["a copy"]);
  });

  test("the same question twice in one run is asked once", async () => {
    const judge = judgeThatFlags("copy");
    const judged = await judge6([candidate("a copy"), candidate("a copy")], { judge, judgements: memoryJudgements() });

    expect(judge.asked).toEqual(["a copy"]);
    expect(judged.findings).toHaveLength(2);
  });

  test("the question is asked again when the code changes", async () => {
    const judgements = memoryJudgements();
    const judge = judgeThatFlags("copy");
    await judge6([candidate("a copy")], { judge, judgements });
    await judge6([candidate("a copy, edited")], { judge, judgements });

    expect(judge.asked).toEqual(["a copy", "a copy, edited"]);
    expect(judgements.keys()).toEqual([keyOf(candidate("a copy")), keyOf(candidate("a copy, edited"))]);
  });

  test("a judge that cannot answer is reported, never blocks, and its questions wait for a later run", async () => {
    const judgements = memoryJudgements();
    const judged = await judge6([candidate("one"), candidate("two")], { judge: brokenJudge, judgements });

    expect(judged.findings).toEqual([]);
    expect(judged.unjudged).toEqual([{ check: "SIM-6", candidates: 2, reason: "the judge could not answer: pi exited with 1" }]);
    expect(judgements.keys()).toEqual([]);
  });

  test("names the section the judge picked, when it is one it was offered", async () => {
    const offered = { ...candidate("a copy"), sections: ["design-doctrine › Reuse before you write", "server-use-case › One action per use case"] };
    const picking = (fix: string): Judge => ({ ask: () => Promise.resolve({ violation: true, reason: "It imports its adapter.", fix }) });

    expect((await judge6([offered], { judge: picking("server-use-case › One action per use case"), judgements: memoryJudgements() })).findings).toMatchObject([
      { fix: "server-use-case › One action per use case" },
    ]);
    expect((await judge6([offered], { judge: picking("testing › Made up"), judgements: memoryJudgements() })).findings).toMatchObject([
      { fix: "design-doctrine › Reuse before you write" },
    ]);
  });

  test("asks at most six questions in one run and leaves the rest for the next", async () => {
    const judge = judgeThatFlags("copy");
    const judgements = memoryJudgements();
    const eight = ["1", "2", "3", "4", "5", "6", "7", "8"].map(candidate);

    const first = await judge6(eight, { judge, judgements });
    expect(first.asked).toBe(6);
    expect(first.unjudged).toEqual([{ check: "SIM-6", candidates: 2, reason: "a run asks at most 6 questions" }]);

    const second = await judge6(eight, { judge, judgements });
    expect(second.asked).toBe(2);
    expect(second.unjudged).toEqual([]);
    expect(judge.asked).toHaveLength(8);
  });
});

describe("verdicts on the machine", () => {
  test("are kept in a file across runs, and a broken file only means asking again", () => {
    const file = join(mkdtempSync(join(tmpdir(), "zita-judgements-")), "judgements.json");
    fileJudgements(file).set("q1", { violation: true, reason: "It repeats.", fix: "deep-modules › One job" });
    fileJudgements(file).set("q2", { violation: false, reason: "Different jobs." });

    expect(fileJudgements(file).get("q1")).toEqual({ violation: true, reason: "It repeats.", fix: "deep-modules › One job" });
    expect(fileJudgements(file).get("q2")).toEqual({ violation: false, reason: "Different jobs." });
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")) as object)).toEqual(["q1", "q2"]);

    writeFileSync(file, "not json");
    expect(fileJudgements(file).get("q1")).toBeNull();
  });
});

describe("reading the judge's answer", () => {
  test("reads a verdict with or without a code fence around it", () => {
    const verdict = { violation: true, reason: "Both format a duration." };
    expect(readVerdict('{"violation": true, "reason": "Both format a duration."}')).toEqual(verdict);
    expect(readVerdict('```json\n{"violation": true, "reason": "Both format a duration."}\n```\n')).toEqual(verdict);
  });

  test("reads the section the judge picked, when it gave one", () => {
    expect(readVerdict('{"violation": true, "reason": "It imports its adapter.", "fix": "server-use-case › One action per use case"}')).toEqual({
      violation: true,
      reason: "It imports its adapter.",
      fix: "server-use-case › One action per use case",
    });
  });

  test("fails by name on an answer that is not a verdict", () => {
    expect(() => readVerdict("I think it is probably fine.")).toThrow(/the model judge did not write the JSON report/);
  });

  test("the model reads the criterion, the sections to pick from, then the code", () => {
    expect(inputOf({ criterion: "Reuse what exists.", evidence: "New function:\nf()", sections: ["deep-modules › One job"] })).toBe(
      "<criterion>\nReuse what exists.\n</criterion>\n\n<sections>\n- deep-modules › One job\n</sections>\n\nNew function:\nf()",
    );
  });
});
