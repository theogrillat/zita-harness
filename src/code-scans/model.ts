/**
 * The code as the language-neutral scans read it: syntax only, no resolved
 * names or types. A reader fills it from one language (`read-typescript.ts`,
 * `read-python.ts`), so a scan ported onto it reads every language zita has a
 * reader for, and a threshold or a fix lands once for all of them.
 *
 * It holds what the ported scans read, and grows with the next scan ported.
 */
import { flaggedCode, type Found, type Subject } from "../turn-end/findings.ts";
import type { Code } from "./code.ts";

export type Language = "typescript" | "python";

/** One judged file. */
export interface ModelFile {
  /** Relative to the role map's base. */
  path: string;
  language: Language;
  /** The line its code starts on, after any leading comments: where a finding on the whole file is placed. */
  line: number;
  /** Its text, one entry per line: line 1 first. What a finding on a line flags. */
  lines: readonly string[];
  /** One path through the whole file, plus one for each place it can branch. */
  complexity: number;
  imports: readonly Import[];
  /** Every function, method and anonymous function, nested ones included, in the order they are written. */
  functions: readonly ModelFunction[];
  /** The test cases the file defines, in the language's test idiom. */
  tests: readonly TestCase[];
  /** Every assertion the file makes. */
  assertions: readonly Assertion[];
}

/** One name an import brings into a file. */
export interface Import {
  /** The name the file uses it by. */
  name: string;
  /**
   * `name`: one thing out of a module (`import { x }`, `from m import x`);
   * `default`: a module's default export; `module`: a whole module
   * (`import * as m`, `import m`).
   */
  kind: "name" | "default" | "module";
  /** Whether it is imported for types only, and so is not there when the code runs. */
  typeOnly: boolean;
}

export interface ModelFunction {
  /** Its own name, or the name it is assigned to. Null when it has none. */
  name: string | null;
  line: number;
  /** One path through it, plus one for each place it can branch, nested functions included. */
  complexity: number;
  /** Every name written in it, as text. */
  names: readonly string[];
  /** Where and how it is declared, when the file declares it at its top level, by definition or by assignment. */
  topLevel: { line: number; text: string } | null;
}

export interface TestCase {
  /** The first and last line of the whole test. */
  line: number;
  endLine: number;
  /** The statements of its body. */
  statements: number;
  /** The index of the first statement that makes an assertion. Null when none does. */
  firstAssertion: number | null;
}

export interface Assertion {
  line: number;
  /**
   * What it checks: the calls a fake recorded, the result of a call made in
   * the assertion itself, or a value the test holds or read back.
   */
  on: "calls made" | "result of a call" | "value";
}

/** The production files among the judged code: every file that does not play `test`. */
export function productionModel(code: Code): ModelFile[] {
  return code.model.filter((file) => !code.layout.plays(file.path, "test"));
}

/** The test files among the judged code. */
export function testModel(code: Code): ModelFile[] {
  return code.model.filter((file) => code.layout.plays(file.path, "test"));
}

/** The text of a line of a file; empty past its end. */
export function lineIn(file: ModelFile, line: number): string {
  return file.lines[line - 1] ?? "";
}

/** A finding placed on a line of a file. Its subject is that line's code unless the finding gives its own, such as a measure. */
export function findingIn(file: ModelFile, line: number, finding: Omit<Found, "file" | "line" | "subject"> & { subject?: Subject }): Found {
  return { subject: flaggedCode(lineIn(file, line)), ...finding, file: file.path, line };
}
