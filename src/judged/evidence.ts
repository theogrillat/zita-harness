import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Node, SourceFile } from "ts-morph";
import type { Code } from "../code-scans/code.ts";
import type { Repo } from "../turn-end/repo.ts";

/** Enough to judge a function or a small file, without paying for a large one. */
const MAX_CHARACTERS = 6000;

/** `text`, cut off when it is very long. */
function cutOff(text: string): string {
  return text.length > MAX_CHARACTERS ? `${text.slice(0, MAX_CHARACTERS)}\n… (cut off)` : text;
}

/** The text of a piece of code under a heading, cut off when it is very long. */
export function excerpt(heading: string, code: Node): string {
  return excerptOf(heading, code.getText());
}

/** Text of code under a heading, cut off when it is very long. */
export function excerptOf(heading: string, text: string): string {
  return `${heading}:\n${cutOff(text)}`;
}

/** The production files the change touched: added or modified, not tests. */
export function changedProductionFiles(code: Code, repo: Repo): SourceFile[] {
  const changed = new Set(repo.changedFiles.filter((file) => file.kind !== "deleted").map((file) => file.path));
  return code.files.filter((file) => {
    const path = code.pathOf(file);
    return changed.has(path) && !code.layout.plays(path, "test");
  });
}

const PARADIGMS_DIR = fileURLToPath(new URL("../../paradigms/", import.meta.url));

/** The paradigms that teach how product code is written. Tests, reviews and retrospectives are left out. */
const CODE_SKILLS = [
  "design-doctrine",
  "deep-modules",
  "feature-slices",
  "functional-core",
  "outside-services",
  "server-use-case",
  "frontend-dialect",
  "choose-the-right-state",
] as const;

/** Headings every paradigm has that hold no approach of their own. */
const NOT_AN_APPROACH = /^(Gotchas|Red flags|Quick reference|Provenance)\b/;

/**
 * What a finding's fix points to, as zita's paradigm says it: the section for
 * `skill › Section`, the whole paradigm for a skill alone, cut off when very
 * long. Null when it names no paradigm or section zita has.
 */
export function paradigmText(fix: string): string | null {
  const [skill = "", section] = fix.split(" › ").map((part) => part.trim());
  if (!/^[a-z-]+$/.test(skill)) return null;
  let text: string;
  try {
    text = readFileSync(`${PARADIGMS_DIR}${skill}.md`, "utf8");
  } catch {
    return null;
  }
  if (section !== undefined) {
    const headings = headingsOf(text);
    const start = headings.find((heading) => heading.title === section);
    if (start === undefined) return null;
    text = text.slice(start.index, headings.find((heading) => heading.index > start.index)?.index);
  }
  return cutOff(text.trim());
}

/** A paradigm's `## ` headings, trimmed, with where each starts. */
function headingsOf(text: string): { title: string; index: number }[] {
  return [...text.matchAll(/^## (.+)$/gm)].map((match) => ({ title: (match[1] ?? "").trim(), index: match.index }));
}

let sections: string[] | null = null;

/**
 * Every section of the code paradigms, as `skill › Section`. A check whose
 * findings vary gives these to its judge, which names the one that fixes the
 * finding.
 */
export function codeSections(): readonly string[] {
  sections ??= CODE_SKILLS.flatMap((skill) =>
    headingsOf(readFileSync(`${PARADIGMS_DIR}${skill}.md`, "utf8"))
      .map(({ title }) => title)
      .filter((heading) => !NOT_AN_APPROACH.test(heading))
      .map((heading) => `${skill} › ${heading}`),
  );
  return sections;
}
