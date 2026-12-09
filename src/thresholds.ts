/**
 * The numbers the checks judge by. Each one has a name that says what it
 * measures, and a default in zita. A repo overrides any of them in
 * `.zita/thresholds.json`; `/zita status` shows each override next to the
 * default, so a lowered bar is visible.
 *
 * A check reads its numbers from here and holds none of its own, except
 * the few a skill states as its rule ("extract on the second caller",
 * "shared on the third use"): zita's target does not bend, so a repo cannot
 * move those, and they stay constants in their check.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { describeDuration } from "./progress.ts";

/** The overrides' file name inside a repo's `.zita/`. */
export const THRESHOLDS_FILE = "thresholds.json";

/**
 * `count`: a whole number, `min` or more. `share`: a fraction, 0 to 1.
 * `seconds`: a time limit on one run of a repo's command, a whole number of
 * seconds, `min` or more. A time limit says whether a command ran, never what
 * a check finds, so it is no part of a check's fingerprint.
 */
export type ThresholdKind = "count" | "share" | "seconds";

export interface ThresholdDefinition {
  /** What it measures, as a name: `<what>-<min|max>` when it is a bound. */
  name: string;
  /** The check IDs that read it; `lint` for the linter's time limit, which holds any check a lint rule of the repo's linter maps to. */
  checks: readonly string[] | "lint";
  default: number;
  kind: ThresholdKind;
  /** The smallest count that makes sense. Not set for a share. */
  min?: number;
  /** What it measures, in a sentence. */
  measures: string;
}

const DEFINITIONS = [
  {
    name: "state-combinations-max",
    checks: ["DAT-1"],
    default: 4,
    kind: "count",
    min: 1,
    measures: "the most combinations of flags, options and modes a state type may allow",
  },
  {
    name: "state-type-depth-max",
    checks: ["DAT-1"],
    default: 4,
    kind: "count",
    min: 0,
    measures: "how deep into nested types the combinations are counted",
  },
  {
    name: "forwarding-methods-share-min",
    checks: ["DES-3"],
    default: 0.5,
    kind: "share",
    measures: "the share of a class's methods that only forward to a field, from which the class is reported",
  },
  {
    name: "pass-through-functions-min",
    checks: ["DES-4"],
    default: 3,
    kind: "count",
    min: 1,
    measures: "the functions a value is handed on through, unused, before it is reported",
  },
  {
    name: "pass-through-chain-max",
    checks: ["DES-4"],
    default: 12,
    kind: "count",
    min: 1,
    measures: "the most functions followed along one chain of hand-ons",
  },
  {
    name: "layer-shared-parameters-min",
    checks: ["DES-5"],
    default: 2,
    kind: "count",
    min: 1,
    measures: "the fewest parameters a function shares with one it calls in another folder before it is judged",
  },
  {
    name: "layer-shared-parameters-share-min",
    checks: ["DES-5"],
    default: 0.8,
    kind: "share",
    measures: "the share of a function's parameters that repeat those of the function it calls, from which it is reported",
  },
  {
    name: "common-case-callers-min",
    checks: ["DES-6"],
    default: 5,
    kind: "count",
    min: 1,
    measures: "the fewest callers a function has before their arguments are compared",
  },
  {
    name: "common-case-literal-share-min",
    checks: ["DES-6"],
    default: 0.9,
    kind: "share",
    measures: "the share of callers passing the same literal for a parameter, from which it should be the default",
  },
  {
    name: "repeated-guard-callers-min",
    checks: ["DES-7"],
    default: 3,
    kind: "count",
    min: 1,
    measures: "the callers that write the same guard around a function before it is reported",
  },
  {
    name: "guarding-try-statements-max",
    checks: ["DES-7"],
    default: 2,
    kind: "count",
    min: 1,
    measures: "the most statements in a try block that exists for the one call inside it",
  },
  {
    name: "format-literal-length-min",
    checks: ["DES-12"],
    default: 6,
    kind: "count",
    min: 1,
    measures: "the shortest string that is read as a key, a path or a format",
  },
  {
    name: "interface-members-min",
    checks: ["DES-18"],
    default: 4,
    kind: "count",
    min: 1,
    measures: "the fewest members a parameter's type has before it counts as large",
  },
  {
    name: "interface-read-share-max",
    checks: ["DES-18"],
    default: 0.34,
    kind: "share",
    measures: "the share of a large parameter's members a function reads, up to which it is reported",
  },
  {
    name: "data-clump-parameters-min",
    checks: ["SIM-8"],
    default: 3,
    kind: "count",
    min: 2,
    measures: "the fewest parameter names that travel together to make a clump",
  },
  {
    name: "data-clump-functions-min",
    checks: ["SIM-8"],
    default: 3,
    kind: "count",
    min: 2,
    measures: "the functions whose signatures share the same names before they are a clump",
  },
  {
    name: "feature-envy-reads-min",
    checks: ["SIM-12"],
    default: 3,
    kind: "count",
    min: 1,
    measures: "the reads of another object's members below which a method is just using it",
  },
  {
    name: "complex-function-complexity-min",
    checks: ["TST-11"],
    default: 5,
    kind: "count",
    min: 1,
    measures: "the complexity from which a function decides a lot",
  },
  {
    name: "complex-function-imports-min",
    checks: ["TST-11"],
    default: 3,
    kind: "count",
    min: 1,
    measures: "the imports a function calls on from which it coordinates a lot",
  },
  {
    name: "test-lines-max",
    checks: ["TST-13"],
    default: 30,
    kind: "count",
    min: 1,
    measures: "the most lines a test may take",
  },
  {
    name: "test-setup-statements-max",
    checks: ["TST-13"],
    default: 8,
    kind: "count",
    min: 0,
    measures: "the most statements a test may run before its first assertion",
  },
  {
    name: "copy-tokens-min",
    checks: ["SIM-5"],
    default: 60,
    kind: "count",
    min: 1,
    measures: "the smallest copy that counts, in tokens",
  },
  {
    name: "planted-bugs-caught-share-min",
    checks: ["TST-7"],
    default: 0.8,
    kind: "share",
    measures: "the share of bugs planted in the new lines that the tests must catch for the push to go on",
  },
  {
    name: "flaky-test-reruns",
    checks: ["TST-21"],
    default: 3,
    kind: "count",
    min: 2,
    measures: "how many times the test files where a test failed are rerun to find one that passes and fails on the same code",
  },
  {
    name: "history-commits-max",
    checks: ["FEA-5", "DES-15", "DES-22", "DES-23"],
    default: 500,
    kind: "count",
    min: 1,
    measures: "the most commits of history the history gates read",
  },
  {
    name: "coupled-commits-min",
    checks: ["FEA-5"],
    default: 4,
    kind: "count",
    min: 1,
    measures: "the commits two files share before their changing together is more than a coincidence",
  },
  {
    name: "coupled-commits-share-min",
    checks: ["FEA-5"],
    default: 0.7,
    kind: "share",
    measures: "the share of a file's commits that also changed the other file, from which they usually change together",
  },
  {
    name: "commit-files-max",
    checks: ["FEA-5"],
    default: 30,
    kind: "count",
    min: 1,
    measures: "the most files a commit may touch and still say which files change together; a wider one is a rename or a reformat",
  },
  {
    name: "hotspots-ranked",
    checks: ["DES-22"],
    default: 10,
    kind: "count",
    min: 1,
    measures: "how many of the worst hotspots a change may not make longer",
  },
  {
    name: "hotspot-changes-min",
    checks: ["DES-22"],
    default: 5,
    kind: "count",
    min: 1,
    measures: "the commits a file needs before it is hot, however complex it is",
  },
  {
    name: "young-code-days",
    checks: ["DES-23"],
    default: 14,
    kind: "count",
    min: 1,
    measures: "the age in days under which shared code that is rewritten was not settled",
  },
  {
    name: "redone-lines-min",
    checks: ["DES-23"],
    default: 5,
    kind: "count",
    min: 1,
    measures: "the young lines a change rewrites before it is a redo, not a fix",
  },
  {
    name: "judged-questions-max",
    checks: ["SIM-6", "DES-13", "FEA-11", "DES-19"],
    default: 6,
    kind: "count",
    min: 0,
    measures: "the most new questions one turn-end run puts to the model; the rest wait for the next run",
  },
  {
    name: "reuse-name-similarity-min",
    checks: ["SIM-6"],
    default: 0.33,
    kind: "share",
    measures: "the share of meaningful words two function names must have in common before the model is asked whether the new one repeats the old",
  },
  {
    name: "layer-calling-functions-share-min",
    checks: ["DES-13"],
    default: 0.5,
    kind: "share",
    measures: "the share of a new file's exported functions that call into an existing module before the model is asked whether it is a second path",
  },
  {
    name: "one-way-siblings-max",
    checks: ["FEA-11"],
    default: 2,
    kind: "count",
    min: 1,
    measures: "the most files from other features shown to the model beside a changed feature file",
  },
  {
    name: "test-command-seconds-max",
    checks: ["BLD-2", "TST-8", "TST-19", "TST-21"],
    default: 1800,
    kind: "seconds",
    min: 1,
    measures: "the longest one run of a project's test command may take before it is stopped and its checks did not run",
  },
  {
    name: "type-command-seconds-max",
    checks: ["BLD-1"],
    default: 600,
    kind: "seconds",
    min: 1,
    measures: "the longest one run of a project's type command may take before it is stopped and the type check did not run",
  },
  {
    name: "lint-command-seconds-max",
    checks: "lint",
    default: 60,
    kind: "seconds",
    min: 1,
    measures: "the longest one run of the repo's linter on a file may take before it is stopped and its lint rules did not run",
  },
] as const satisfies readonly ThresholdDefinition[];

export type ThresholdName = (typeof DEFINITIONS)[number]["name"];

/** Every threshold zita defines, in zita's order. */
export const THRESHOLDS: readonly (ThresholdDefinition & { name: ThresholdName })[] = DEFINITIONS;

/** The value of every threshold a check reads. */
export type Thresholds = Readonly<Record<ThresholdName, number>>;

/** zita's defaults: what a check reads when the repo overrides nothing. */
export const DEFAULT_THRESHOLDS: Thresholds = Object.fromEntries(THRESHOLDS.map((threshold) => [threshold.name, threshold.default])) as Record<
  ThresholdName,
  number
>;

function isThresholdName(name: string): name is ThresholdName {
  return THRESHOLDS.some((threshold) => threshold.name === name);
}

/** The time limits on the repo's commands. */
export type TimeLimitName = Extract<(typeof DEFINITIONS)[number], { kind: "seconds" }>["name"];

/** What a value of this threshold must be. */
export function expectedValue(threshold: ThresholdDefinition): string {
  switch (threshold.kind) {
    case "share":
      return "a number from 0 to 1";
    case "count":
      return `a whole number, ${String(threshold.min ?? 0)} or more`;
    case "seconds":
      return `a whole number of seconds, ${String(threshold.min ?? 0)} or more`;
  }
}

/** The checks that read a threshold, as the status shows them. */
export const readBy = (threshold: ThresholdDefinition): string => (threshold.checks === "lint" ? "lint" : threshold.checks.join(", "));

/** One run of a repo's command may take this long, in milliseconds. */
export const timeLimitMs = (thresholds: Thresholds, name: TimeLimitName): number => thresholds[name] * 1000;

/** Why a repo's command did not run: it passed its time limit `name`, and it and what it started were stopped. `command` names it and its project. */
export function passedTimeLimit(command: string, name: TimeLimitName, thresholds: Thresholds): string {
  return `${command} ran past its time limit of ${describeDuration(timeLimitMs(thresholds, name))}, and it and what it started were stopped. If it needs longer, raise ${name} in .zita/${THRESHOLDS_FILE}`;
}

function accepts(threshold: ThresholdDefinition, value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  switch (threshold.kind) {
    case "share":
      return value >= 0 && value <= 1;
    case "count":
    case "seconds":
      return Number.isInteger(value) && value >= (threshold.min ?? 0);
  }
}

/** One threshold the repo sets, with zita's default beside it. */
export interface ThresholdOverride {
  threshold: ThresholdDefinition & { name: ThresholdName };
  value: number;
}

/** Something wrong with an override. None turns zita off: that override is ignored, the others apply. */
export type ThresholdFlag = { kind: "unknown"; name: string } | { kind: "bad-value"; name: ThresholdName; value: unknown; expected: string };

/** The repo's thresholds file, read and judged against zita's thresholds. */
export interface ThresholdSet {
  file: string;
  /** Why the file gave no overrides: `missing`, or why it is invalid. `null` when it was read. */
  problem: string | null;
  /** What the checks read: zita's defaults, with the repo's valid overrides. */
  values: Thresholds;
  /** The valid overrides, in zita's order. */
  overrides: ThresholdOverride[];
  flags: ThresholdFlag[];
}

const FileSchema = z.strictObject({
  thresholds: z.record(z.string(), z.unknown()),
});

function judge(file: string, problem: string | null, entries: Record<string, unknown>): ThresholdSet {
  const flags: ThresholdFlag[] = [];
  for (const name of Object.keys(entries)) if (!isThresholdName(name)) flags.push({ kind: "unknown", name });
  const overrides = THRESHOLDS.flatMap((threshold): ThresholdOverride[] => {
    if (!Object.hasOwn(entries, threshold.name)) return [];
    const value = entries[threshold.name];
    if (accepts(threshold, value)) return [{ threshold, value }];
    flags.push({ kind: "bad-value", name: threshold.name, value, expected: expectedValue(threshold) });
    return [];
  });
  const values = { ...DEFAULT_THRESHOLDS, ...Object.fromEntries(overrides.map((override) => [override.threshold.name, override.value])) };
  return { file, problem, values, overrides, flags };
}

/** The thresholds of a repo that overrides none. */
export function defaultThresholds(zitaDir: string): ThresholdSet {
  return judge(join(zitaDir, THRESHOLDS_FILE), "missing", {});
}

/** Reads `<zitaDir>/thresholds.json` and judges it. Never throws: a bad file leaves every threshold at its default. */
export async function readThresholds(zitaDir: string): Promise<ThresholdSet> {
  const file = join(zitaDir, THRESHOLDS_FILE);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return judge(file, code === "ENOENT" ? "missing" : `cannot be read (${code ?? String(error)})`, {});
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return judge(file, `not valid JSON: ${(error as Error).message}`, {});
  }
  const parsed = FileSchema.safeParse(data);
  if (!parsed.success) {
    const problem = parsed.error.issues.map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "(root)"}: ${issue.message}`).join("; ");
    return judge(file, problem, {});
  }
  return judge(file, null, parsed.data.thresholds);
}

/** The text of one flag. */
export function describeThresholdFlag(flag: ThresholdFlag): string {
  switch (flag.kind) {
    case "unknown":
      return `${flag.name} is not a zita threshold; its override is ignored.`;
    case "bad-value":
      return `${flag.name} is set to ${JSON.stringify(flag.value) ?? String(flag.value)}, not ${flag.expected}; its override is ignored and zita's default holds.`;
  }
}

/** The one warning at session start when the file is invalid or has flags, or `null`. */
export function thresholdsWarning(set: ThresholdSet): string | null {
  if (set.problem !== null && set.problem !== "missing") {
    return `zita: ${set.file} is invalid: ${set.problem}. Every threshold keeps zita's default. /zita status shows the thresholds.`;
  }
  if (set.flags.length === 0) return null;
  const unknown = set.flags.filter((flag) => flag.kind === "unknown").length;
  const bad = set.flags.length - unknown;
  const parts = [
    ...(unknown > 0 ? [`${String(unknown)} unknown threshold${unknown === 1 ? "" : "s"}`] : []),
    ...(bad > 0 ? [`${String(bad)} value${bad === 1 ? "" : "s"} out of range`] : []),
  ];
  return `zita: ${set.file}: ${parts.join(", ")}; ${set.flags.length === 1 ? "that override is" : "those overrides are"} ignored. /zita status lists them.`;
}

/** A number as the status prints it: a share as a percentage too. */
export function showValue(threshold: ThresholdDefinition, value: number): string {
  switch (threshold.kind) {
    case "share":
      return `${String(value)} (${String(Math.round(value * 100))}%)`;
    case "count":
      return String(value);
    case "seconds":
      return `${String(value)} s`;
  }
}

/**
 * The lines `/zita status` shows for the thresholds: the overrides only, each
 * beside zita's default, then every flag.
 */
export function describeThresholds(set: ThresholdSet): string[] {
  const lines: string[] = [];
  if (set.problem !== null && set.problem !== "missing") lines.push(`${set.file} is invalid: ${set.problem}. Every threshold keeps zita's default.`);
  else if (set.overrides.length === 0) lines.push(`Thresholds: none overridden; every check uses zita's defaults (${String(THRESHOLDS.length)} thresholds).`);
  else {
    lines.push(`Thresholds overridden in ${set.file} (${String(set.overrides.length)} of ${String(THRESHOLDS.length)}):`);
    for (const { threshold, value } of set.overrides) {
      const beside = value === threshold.default ? "same as zita's default" : `zita's default ${showValue(threshold, threshold.default)}`;
      lines.push(`- ${threshold.name} (${readBy(threshold)}): ${showValue(threshold, value)}, ${beside}. Measures ${threshold.measures}.`);
    }
  }
  if (set.flags.length > 0) {
    lines.push(`Flagged thresholds (${String(set.flags.length)}):`);
    for (const flag of set.flags) lines.push(`- ${describeThresholdFlag(flag)}`);
  }
  return lines;
}
