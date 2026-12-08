import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { isIgnoreFile, scanWithMemory } from "./prd-17-memory.ts";
import { flaggedCode, named, subjectKey, type Found, type TurnEndCheck } from "../findings.ts";
import { readReport } from "../report.ts";
import { inScanScope } from "../toolbox.ts";
import { missingMachineTool, OPENGREP, OPENGREP_RULES } from "../../tools.ts";

const ReportSchema = z.looseObject({
  results: z.array(
    z.looseObject({
      check_id: z.string(),
      path: z.string(),
      start: z.looseObject({ line: z.number() }),
      extra: z.looseObject({ message: z.string(), severity: z.string(), lines: z.string().optional() }),
    }),
  ),
});
/** What opengrep prints with `--json`: each place a rule matched. */
export type SecurityReport = z.infer<typeof ReportSchema>;

export function readSecurity(text: string): SecurityReport {
  return readReport("opengrep", text, ReportSchema);
}

/**
 * The code a rule matched: as the report gives it, else the matched line read
 * from the file, else the rule's message when the file cannot be read.
 */
function matchedCode(result: SecurityReport["results"][number], read: (path: string) => string | null): string {
  return result.extra.lines ?? read(result.path)?.split("\n")[result.start.line - 1] ?? result.extra.message;
}

/**
 * PRD-17: each security rule that matched. A rule below error level is
 * minor. `read` gives a file's text, for the matched line when
 * the report leaves out the matched code.
 */
export function securityFindings(report: SecurityReport, read: (path: string) => string | null): Found[] {
  return report.results.map((result) => ({
    ...(result.extra.severity === "ERROR" ? {} : { minor: true as const }),
    // The rule and the matched code, hashed with its whitespace stripped.
    subject: named(result.check_id, subjectKey(flaggedCode(matchedCode(result, read)))),
    message: `${result.extra.message.trim()} [${result.check_id.split(".").at(-1) ?? result.check_id}]`,
    file: result.path,
    line: result.start.line,
    fix: "server-use-case › Who can reach the server",
  }));
}

/** Whether `path` sits in one of `roots`, outside `.zita/`, which the scan leaves out. */
function reached(path: string, roots: readonly string[]): boolean {
  if (path === ".zita" || path.startsWith(".zita/")) return false;
  return roots.some((root) => root === "." || path === root || path.startsWith(`${root}/`));
}

/** A folder as the disk names it, links followed; as given when it cannot be read. */
function realFolder(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return resolve(folder);
  }
}

/** A file as it stands on disk: an opengrep or rule pack that changes is a new memory. */
function stampOf(file: string): string {
  try {
    const stat = statSync(file);
    return `${String(stat.mtimeMs)}:${String(stat.size)}`;
  } catch {
    return "unread";
  }
}

/**
 * opengrep with the rule pack the machine holds, over each project's root
 * (the folder holding `.zita/` while no project is mapped). Both must be on
 * the machine: zita ships neither, the pack because of its licence. A scan of
 * a large tree takes tens of seconds, so a turn end rescans only the files
 * that changed since the last one (`prd-17-memory.ts`). It does so only when
 * `.zita/` sits at the git root: opengrep may anchor an `--include` path at
 * the git root rather than at the folder it runs in, and then a path from a
 * deeper folder would match nothing and the changed files' matches would be
 * lost without a word.
 */
export const securityCheck: TurnEndCheck = {
  id: "PRD-17",
  roles: [],
  minor: "a rule below error level",
  async unavailable(where) {
    for (const tool of [OPENGREP, OPENGREP_RULES]) if ((await tool.locate(where.env)) === null) return missingMachineTool(tool, where.env);
    return null;
  },
  async run(repo, _layout, tools) {
    const [opengrep, rules] = [await OPENGREP.locate(tools.env), await OPENGREP_RULES.locate(tools.env)];
    if (opengrep === null || rules === null) throw new Error("opengrep or its rule pack is gone");
    const roots = tools.roles.projects.length === 0 ? ["."] : tools.roles.projects.map((project) => project.root);
    const scan = async (include: readonly string[] | null) => {
      const patterns = (include ?? []).map((pattern) => `--include=${pattern}`);
      const run = await tools.exec(opengrep, ["scan", "--config", rules, "--json", "--quiet", "--disable-version-check", "--exclude=.zita", ...patterns, ...roots], tools.base);
      if (run.error !== undefined) throw new Error(`opengrep did not start: ${run.error}`);
      return readSecurity(run.stdout.trim() === "" ? run.stderr : run.stdout).results;
    };
    // An ignore file outside the roots (the repo's own `.semgrepignore`) still decides what opengrep scans.
    const watched = repo.files.filter((path) => reached(path, roots) || isIgnoreFile(path));
    const key = JSON.stringify([opengrep, stampOf(opengrep), rules, stampOf(rules), tools.base, roots]);
    const results =
      realFolder(tools.base) === realFolder(tools.gitRoot) ? await scanWithMemory(key, watched, (path) => repo.read(path), scan) : await scan(null);
    return inScanScope(securityFindings({ results }, (path) => repo.read(path)), repo);
  },
};
