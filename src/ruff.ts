/**
 * The Python linter: the repo's own ruff, at the command the repo names.
 *
 * zita does not bring ruff, and does not guess where it is: the repo's
 * `.zita/lint.json` names the command (a path from the repo's folder, or a
 * program on `PATH`). It runs ruff with `--isolated`, so the repo's own ruff configuration
 * (`ruff.toml`, `pyproject.toml`) changes nothing, and with exactly the codes
 * zita selects and the settings zita passes. It reads ruff's SARIF report.
 *
 * This module holds no state but a cache of each ruff's rule list, keyed by
 * the ruff that printed it.
 */
import { spawn } from "node:child_process";
import { isAbsolute, relative, resolve } from "node:path";
import { z } from "zod";
import type { LintDiagnostic } from "./biome.ts";
import { execTool, isExecutable, stopAfter, which } from "./tools.ts";
import { passedTimeLimit, timeLimitMs, type Thresholds } from "./thresholds.ts";

/** A ruff zita can run. */
export interface Ruff {
  /** The executable's path. */
  command: string;
  /** What `ruff --version` printed: `0.17.6`. */
  version: string;
}

/** One of ruff's settings, as a `--config` override: `lint.mccabe.max-complexity = 12`. */
export interface RuffSetting {
  /** The dotted key under `lint`: `lint.mccabe.max-complexity`. */
  key: string;
  /** The value, written as TOML. */
  value: string;
}

/**
 * The ruff at `command`, as the repo names it: a path (with a `/`), from
 * `root` unless absolute, or a program's name, looked up on `PATH`. It must
 * run and say its version. `null` when it is not there or is not ruff.
 */
export async function findRuff(root: string, command: string, env: NodeJS.ProcessEnv = process.env): Promise<Ruff | null> {
  const file = command.includes("/") ? (isAbsolute(command) ? command : resolve(root, command)) : await which(command, env);
  if (file === null || !(await isExecutable(file))) return null;
  const run = await execTool(file, ["--version"], root, env);
  const version = /^ruff (?<version>\S+)/.exec(run.stdout.trim())?.groups?.["version"];
  return run.status === 0 && version !== undefined ? { command: file, version } : null;
}

/** Where a rule stands in a ruff release. */
export type RuffRuleStatus = "stable" | "preview" | "deprecated" | "removed";

const catalogs = new Map<string, Promise<ReadonlyMap<string, RuffRuleStatus>>>();

/**
 * One entry of `ruff rule --all --output-format json`. ruff writes the status
 * as `{ "Stable": { "since": "0.0.271" } }`, `{ "Preview": ... }`,
 * `{ "Deprecated": ... }` or `{ "Removed": ... }`; releases before it had
 * statuses wrote `"preview": true` alone. A few entries have no code: they
 * cannot be selected, and are left out.
 */
const RuffRuleSchema = z.object({
  code: z.string().nullable(),
  status: z.record(z.string(), z.unknown()).optional(),
  preview: z.boolean().optional(),
});
const RuffRulesSchema = z.array(RuffRuleSchema);

function statusOf(rule: z.infer<typeof RuffRuleSchema>): RuffRuleStatus {
  const [name] = Object.keys(rule.status ?? {});
  switch (name?.toLowerCase()) {
    case "preview":
      return "preview";
    case "deprecated":
      return "deprecated";
    case "removed":
      return "removed";
    default:
      return rule.preview === true ? "preview" : "stable";
  }
}

/** Every rule code this ruff knows, with its status. Read once per ruff. Throws when ruff cannot list its rules. */
export function ruffRules(ruff: Ruff): Promise<ReadonlyMap<string, RuffRuleStatus>> {
  const key = `${ruff.command}@${ruff.version}`;
  let known = catalogs.get(key);
  if (known === undefined) {
    known = (async () => {
      const run = await execTool(ruff.command, ["rule", "--all", "--output-format", "json"], process.cwd());
      if (run.status !== 0) throw new Error(`ruff ${ruff.version} cannot list its rules: ${(run.error ?? run.stderr).trim().split("\n")[0] ?? ""}`);
      const listed = decode(RuffRulesSchema, run.stdout);
      if ("problem" in listed) throw new Error(`ruff ${ruff.version} listed its rules in a shape zita cannot read: ${listed.problem}`);
      return new Map(listed.value.flatMap((rule) => (rule.code === null ? [] : [[rule.code, statusOf(rule)] as const])));
    })();
    catalogs.set(key, known);
    known.catch(() => catalogs.delete(key));
  }
  return known;
}

/** Why `code` cannot run in this ruff, or `null` when it can: a stable rule ruff knows. */
export function ruffCodeProblem(code: string, ruff: Ruff, rules: ReadonlyMap<string, RuffRuleStatus>): string | null {
  const status = rules.get(code);
  if (status === undefined) {
    const prefix = [...rules.keys()].some((known) => known.startsWith(code));
    return prefix
      ? `${code} is a prefix of ruff's codes, not one rule: map each rule by its own code, such as S113`
      : `ruff ${ruff.version} has no rule ${code}`;
  }
  if (status === "preview") return `${code} is a preview rule in ruff ${ruff.version}; zita runs stable rules only`;
  if (status === "removed") return `ruff ${ruff.version} removed ${code}`;
  return null;
}

/** The `lint` settings that would change which rules run, or where: ruff takes only the mapped codes, everywhere. */
const SELECTING = new Set([
  "select",
  "extend-select",
  "ignore",
  "extend-ignore",
  "per-file-ignores",
  "extend-per-file-ignores",
  "fixable",
  "extend-fixable",
  "unfixable",
  "extend-unfixable",
  "extend-safe-fixes",
  "extend-unsafe-fixes",
  "preview",
  "explicit-preview-rules",
  "exclude",
]);

const BARE_KEY = /^[A-Za-z0-9_-]+$/;
const tomlKey = (key: string) => (BARE_KEY.test(key) ? key : JSON.stringify(key));

function tomlValue(value: unknown): string | null {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
  if (Array.isArray(value)) {
    const items = value.map(tomlValue);
    return items.every((item) => item !== null) ? `[${items.join(", ")}]` : null;
  }
  return null;
}

/**
 * A ruff entry's `options` as `--config` overrides: ruff's own `[lint]`
 * settings, written as in its TOML, nested objects for its sections
 * (`{ "mccabe": { "max-complexity": 12 } }`). Settings that pick rules or
 * files, and values TOML cannot hold here, are a problem.
 */
export function ruffSettings(options: Readonly<Record<string, unknown>> | undefined): { settings: RuffSetting[] } | { problem: string } {
  const settings: RuffSetting[] = [];
  const walk = (path: readonly string[], value: unknown): string | null => {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      const entries = Object.entries(value);
      if (entries.length === 0) return `${["lint", ...path].join(".")} is empty`;
      for (const [key, inner] of entries) {
        if (path.length === 0 && SELECTING.has(key)) return `lint.${key} picks which rules or files ruff reads; zita runs exactly the mapped codes`;
        const problem = walk([...path, key], inner);
        if (problem !== null) return problem;
      }
      return null;
    }
    const written = tomlValue(value);
    if (written === null) return `lint.${path.join(".")}: ${JSON.stringify(value) ?? String(value)} is not a value ruff's settings take`;
    settings.push({ key: ["lint", ...path].map(tomlKey).join("."), value: written });
    return null;
  };
  const problem = options === undefined ? null : walk([], options);
  return problem === null ? { settings } : { problem };
}

/** The `ruff check` arguments that run exactly `codes` with `settings`, on a file read from stdin as `path`, reporting SARIF. */
export function ruffArguments(codes: readonly string[], settings: readonly RuffSetting[], path: string): string[] {
  return [
    "check",
    "--isolated",
    "--no-cache",
    "--select",
    codes.join(","),
    ...settings.flatMap((setting) => ["--config", `${setting.key} = ${setting.value}`]),
    "--output-format",
    "sarif",
    "--stdin-filename",
    path,
    "-",
  ];
}

/** Runs ruff with `args` and `input` on stdin. With `timeoutMs`, a ruff still running then is stopped with what it started, and `timedOut` is set. */
function runRuff(ruff: Ruff, args: readonly string[], input: string, cwd: string, timeoutMs?: number): Promise<{ status: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((done, fail) => {
    const child = spawn(ruff.command, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
    const limit = stopAfter(child, timeoutMs);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", (error) => {
      limit.clear();
      fail(error);
    });
    child.on("close", (status) => {
      limit.clear();
      done({ status, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), timedOut: limit.passed() });
    });
    // A ruff that exits early closes stdin; the exit status says why.
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
}

/** What ruff says is wrong with its arguments: the reason under its usage error, without its tips. */
function ruffError(stderr: string): string {
  const lines = stderr.split("\n").map((line) => line.trim());
  const parse = lines.findIndex((line) => line.startsWith("Could not parse"));
  const reason = parse === -1 ? undefined : lines.slice(parse + 1).find((line) => line !== "");
  return reason ?? lines.find((line) => line !== "")?.replace(/^error: /, "") ?? "ruff refused them";
}

/** Why ruff does not take `settings` for `code`, or `null` when it does: ruff checks them itself, on an empty file. */
export async function ruffSettingsProblem(ruff: Ruff, code: string, settings: readonly RuffSetting[], cwd: string): Promise<string | null> {
  if (settings.length === 0) return null;
  const run = await runRuff(ruff, ruffArguments([code], settings, "zita-check.py"), "", cwd);
  return run.status === 0 || run.status === 1 ? null : ruffError(run.stderr);
}

/** The time limit on one run of the repo's linter. */
const LINT_LIMIT = "lint-command-seconds-max";

/**
 * Lints `source` as `path` (absolute) with exactly `codes` and `settings`,
 * through `ruff check --isolated`. With `thresholds`, a ruff that runs past
 * its time limit is stopped. Throws when ruff fails or is stopped.
 */
export async function lintPython(
  ruff: Ruff,
  codes: readonly string[],
  settings: readonly RuffSetting[],
  path: string,
  source: string,
  cwd: string,
  thresholds: Thresholds | null = null,
): Promise<LintDiagnostic[]> {
  const run = await runRuff(ruff, ruffArguments(codes, settings, path), source, cwd, thresholds === null ? undefined : timeLimitMs(thresholds, LINT_LIMIT));
  if (run.timedOut && thresholds !== null) throw new Error(passedTimeLimit(`ruff ${ruff.version}, the linter lint.json names, on ${relative(cwd, path)}`, LINT_LIMIT, thresholds));
  if (run.status !== 0 && run.status !== 1) throw new Error(`ruff ${ruff.version} failed (exit code ${String(run.status)}): ${ruffError(run.stderr)}`);
  return readSarif(run.stdout, source);
}

const MAX_QUOTE = 240;

/** `text` read as JSON through `schema`, or why it cannot be. */
function decode<T>(schema: z.ZodType<T>, text: string): { value: T } | { problem: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { problem: "not JSON" };
  }
  const parsed = schema.safeParse(data);
  return parsed.success ? { value: parsed.data } : { problem: parsed.error.issues[0]?.message ?? "wrong shape" };
}

const Position = z.number().int().min(1);
/** What zita reads of a SARIF 2.1 report: per result, its rule, message and first location's region. */
const SarifSchema = z.object({
  runs: z.array(
    z.object({
      results: z
        .array(
          z.object({
            ruleId: z.string().nullish(),
            message: z.object({ text: z.string().optional() }).optional(),
            locations: z
              .array(
                z.object({
                  physicalLocation: z
                    .object({
                      region: z
                        .object({ startLine: Position.optional(), startColumn: Position.optional(), endLine: Position.optional(), endColumn: Position.optional() })
                        .optional(),
                    })
                    .optional(),
                }),
              )
              .optional(),
          }),
        )
        .optional(),
    }),
  ),
});

/** The text of the span on its first line, columns 1-based in characters; the whole line when the span is empty there. */
function quoteOf(source: string, line: number, startColumn: number, endLine: number, endColumn: number): string {
  const text = Array.from(source.split("\n")[line - 1] ?? "");
  const stop = endLine === line ? endColumn - 1 : text.length;
  const span = text
    .slice(Math.max(0, startColumn - 1), Math.max(startColumn - 1, stop))
    .join("")
    .trim();
  return (span.length > 0 ? span : text.join("").trim()).slice(0, MAX_QUOTE);
}

/**
 * A SARIF 2.1 report as lint diagnostics on the file `source`: each result's
 * rule ID, its first location's line, the flagged code and the message. A
 * result with no rule or no line (a syntax error ruff reports) is left out.
 * Throws when the report is not SARIF.
 */
export function readSarif(report: string, source: string): LintDiagnostic[] {
  const parsed = decode(SarifSchema, report);
  if ("problem" in parsed) throw new Error(`the linter's report is not SARIF: ${parsed.problem}`);
  return parsed.value.runs.flatMap((run) =>
    (run.results ?? []).flatMap((result) => {
      const region = result.locations?.[0]?.physicalLocation?.region;
      const line = region?.startLine;
      if (typeof result.ruleId !== "string" || line === undefined) return [];
      const quote = quoteOf(source, line, region?.startColumn ?? 1, region?.endLine ?? line, region?.endColumn ?? 1);
      return [{ rule: result.ruleId, line, quote, message: result.message?.text ?? result.ruleId }];
    }),
  );
}
