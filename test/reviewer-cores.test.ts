import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { findCheck } from "../src/checks.ts";
import { coreText, REVIEWER_CORES } from "../src/reviewer-cores.ts";
import { loadReviewers } from "../src/reviews/reviewers.ts";
import { STACK_WORDS } from "./helpers.ts";

const PIGEN_ZITA = fileURLToPath(new URL("./fixtures/pigen/.zita/", import.meta.url));
/** pigen's reviewers as they were before the split, copied from its `pair-programmer.reviewers.json`. */
const BEFORE = (
  JSON.parse(readFileSync(new URL("./fixtures/pigen-reviewers.before.json", import.meta.url), "utf8")) as {
    reviewers: { name: string; prompt: string; model: string }[];
  }
).reviewers;
const headings = (skill: string) =>
  readFileSync(new URL(`../paradigms/${skill}.md`, import.meta.url), "utf8")
    .split("\n")
    .flatMap((line) => (line.startsWith("## ") ? [line.slice(3).trim()] : []));

describe("zita's reviewers", () => {
  test("are pigen's eighteen, with the IDs and the default model each had", () => {
    expect(REVIEWER_CORES.map((core) => core.name)).toEqual(BEFORE.map((reviewer) => reviewer.name));
    for (const core of REVIEWER_CORES) {
      const before = BEFORE.find((reviewer) => reviewer.name === core.name)!;
      const ids = before.prompt.slice(0, before.prompt.indexOf("·")).match(/[A-Z]{3}-\d+/g)!;
      expect(core.checks.map((check) => check.id).toSorted(), core.name).toEqual(ids.toSorted());
      expect(core.model, core.name).toBe(before.model);
    }
  });

  test.each(REVIEWER_CORES.map((core) => core.name))("%s names no language, library or repo", (name) => {
    const core = REVIEWER_CORES.find((each) => each.name === name)!;
    const text = `${core.title}\n${core.judges}`;
    // A code span would name a construct of some language.
    expect(text).not.toContain("`");
    for (const pattern of STACK_WORDS) expect(text, String(pattern)).not.toMatch(pattern);
  });

  test.each(REVIEWER_CORES.map((core) => core.name))("%s ends each finding with its ID and a section of the skill that fixes it", (name) => {
    const core = REVIEWER_CORES.find((each) => each.name === name)!;
    const text = coreText(core);
    for (const check of core.checks) {
      const skill = findCheck(check.id)!.skill;
      expect(headings(skill), `${check.id} → ${skill}`).toContain(check.section);
      expect(text).toContain(`\`→ ${check.id} · ${skill} › ${check.section}\``);
    }
    expect(text).toContain("Start each finding title with its check ID.");
  });
});

describe("pigen's applied notes", () => {
  test("load, and give every reviewer a note", async () => {
    const reviewers = await loadReviewers(PIGEN_ZITA);
    expect(reviewers.map((reviewer) => reviewer.name)).toEqual(REVIEWER_CORES.map((core) => core.name));
    for (const reviewer of reviewers) expect(reviewer.note, reviewer.name).toMatch(/\S/);
  });

  test("hold the library words the cores dropped", async () => {
    const notes = new Map((await loadReviewers(PIGEN_ZITA)).map((reviewer) => [reviewer.name, reviewer.note ?? ""]));
    // A sample of what each prompt named before the split, now said only in pigen's note.
    const moved: Record<string, string[]> = {
      "state-home": ["useState", "query atom", "search params"],
      "type-switch": ["instanceof", "match(…).exhaustive()", "assertNever"],
      "illegal-states": ["JSON.parse", "as` casts", "`!` assertion"],
      "state-ownership": ["AbortController", "search params"],
      "declarative": ["Object.fromEntries", "Map.groupBy", "setTimeout"],
      "animation-data": ["onAnimationEnd", "onExitComplete"],
      "retry-recover": ["429", "5xx"],
      "code-entropy": ["AGENTS.md", "fetch"],
    };
    for (const [name, words] of Object.entries(moved))
      for (const word of words) expect(notes.get(name), `${name}: ${word}`).toContain(word);
  });
});
