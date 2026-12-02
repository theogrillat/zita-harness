/**
 * What part of the code each scan reports on. This is the one place that says
 * it. It says what a scan reads and reports, not what blocks: old code a scan
 * reports on is recorded in `.zita/baseline.json`, and the engine sorts every
 * finding into old, new and drift after the scans ran (`turn-end/ratchet.ts`,
 * ADR decision 19). A scan that reports only on added lines has each of its
 * findings on a line the change wrote, which the sorter reads as new unless
 * the change only moved that line.
 *
 * - `changed files`: only files the change touched are judged.
 * - `added lines`: the whole code is read, and a finding is kept only when the
 *   line it names was added by the change.
 * - `all code`: the whole code is judged, whatever the change.
 */
import type { Node, SourceFile } from "ts-morph";
import type { Repo } from "../turn-end/repo.ts";
import type { Code } from "./code.ts";

export type Scope = "changed files" | "added lines" | "all code";

/** Each code scan's scope, as the harness zita came from had it. `zita baseline` reads every file as new, so it records them all whatever the scope. */
export const SCOPES = {
  "DAT-1": "changed files",
  "DES-2": "changed files",
  "DES-3": "all code",
  "DES-4": "all code",
  "DES-5": "all code",
  "DES-6": "all code",
  "DES-7": "all code",
  "DES-12": "added lines",
  "DES-14": "all code",
  "DES-18": "all code",
  "SIM-2": "all code",
  "SIM-3": "added lines",
  "SIM-8": "all code",
  "SIM-12": "all code",
  "TST-11": "changed files",
  "TST-13": "changed files",
  "TST-14": "changed files",
} as const satisfies Record<string, Scope>;

export type CodeScanId = keyof typeof SCOPES;

/** What a scan may judge and report, given its scope and the change. */
export interface InScope {
  /** Whether the scan judges this file. */
  judges(file: SourceFile): boolean;
  /** Whether a finding on this node is reported. */
  reports(node: Node): boolean;
  /** Whether the scan judges the file at this path, in any language. */
  judgesPath(path: string): boolean;
  /** Whether a finding on this line of this file is reported, in any language. */
  reportsAt(path: string, line: number): boolean;
}

export function scopeOf(id: CodeScanId, code: Code, repo: Repo): InScope {
  const scope: Scope = SCOPES[id];
  const changed = new Set(repo.changedFiles.map((file) => file.path));
  const added = new Set(repo.addedLines.map((line) => `${line.path}:${String(line.line)}`));
  const judgesPath = (path: string) => scope !== "changed files" || changed.has(path);
  const reportsAt = (path: string, line: number) => scope !== "added lines" || added.has(`${path}:${String(line)}`);
  return {
    judges: (file) => judgesPath(code.pathOf(file)),
    reports: (node) => reportsAt(code.pathOf(node), node.getStartLineNumber()),
    judgesPath,
    reportsAt,
  };
}
