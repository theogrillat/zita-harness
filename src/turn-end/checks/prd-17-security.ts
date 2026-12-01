import { z } from "zod";
import { named, type Found, type TurnEndCheck } from "../findings.ts";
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

/** PRD-17: each security rule that matched. An error-level rule blocks; the others are reported. */
export function securityFindings(report: SecurityReport): Found[] {
  return report.results.map((result) => ({
    blocking: result.extra.severity === "ERROR",
    // The rule and the matched code, its whitespace stripped.
    subject: named(result.check_id, (result.extra.lines ?? "").replaceAll(/\s+/gu, "")),
    message: `${result.extra.message.trim()} [${result.check_id.split(".").at(-1) ?? result.check_id}]`,
    file: result.path,
    line: result.start.line,
    fix: "server-use-case › Who can reach the server",
  }));
}

/**
 * opengrep with the rule pack the machine holds, over each project's root
 * (the folder holding `.zita/` while no project is mapped). Both must be on
 * the machine: zita ships neither, the pack because of its licence.
 */
export const securityCheck: TurnEndCheck = {
  id: "PRD-17",
  roles: [],
  async unavailable(where) {
    for (const tool of [OPENGREP, OPENGREP_RULES]) if ((await tool.locate(where.env)) === null) return missingMachineTool(tool);
    return null;
  },
  async run(repo, _layout, tools) {
    const [opengrep, rules] = [await OPENGREP.locate(tools.env), await OPENGREP_RULES.locate(tools.env)];
    if (opengrep === null || rules === null) throw new Error("opengrep or its rule pack is gone");
    const roots = tools.roles.projects.length === 0 ? ["."] : tools.roles.projects.map((project) => project.root);
    const run = await tools.exec(
      opengrep,
      ["scan", "--config", rules, "--json", "--quiet", "--disable-version-check", "--exclude=.zita", ...roots],
      tools.base,
    );
    if (run.error !== undefined) throw new Error(`opengrep did not start: ${run.error}`);
    return inScanScope(securityFindings(readSecurity(run.stdout.trim() === "" ? run.stderr : run.stdout)), repo);
  },
};
