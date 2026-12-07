import { join, relative } from "node:path";
import { z } from "zod";
import { flaggedCode, named, subjectKey, type Found, type TurnEndCheck } from "../findings.ts";
import { readReport, readReportFile } from "../report.ts";
import { GITLEAKS, missingMachineTool } from "../../tools.ts";

const ReportSchema = z.array(
  z.looseObject({
    RuleID: z.string(),
    Description: z.string(),
    File: z.string(),
    StartLine: z.number(),
    /** The matched text, with the secret redacted. */
    Match: z.string().optional(),
  }),
);
/** What gitleaks writes: each secret it found, with its file relative to the git root. */
export type LeakReport = z.infer<typeof ReportSchema>;

export function readLeaks(text: string): LeakReport {
  return readReport("gitleaks", text, ReportSchema);
}

/** PRD-13: one blocking finding per secret about to be committed. Paths become relative to `base`. */
export function stagedSecrets(report: LeakReport, gitRoot: string, base: string): Found[] {
  return report.map((leak) => ({
    blocking: true,
    // The rule and the redacted match, hashed as code; the rule alone when gitleaks gives no match.
    subject: leak.Match === undefined ? named(leak.RuleID) : named(leak.RuleID, subjectKey(flaggedCode(leak.Match))),
    message: `a secret is about to be committed (${leak.RuleID}: ${leak.Description}). Take it out, read it from the environment, and replace the real one if it was ever pushed`,
    file: relative(base, join(gitRoot, leak.File)),
    line: leak.StartLine,
    fix: "outside-services › Secrets stay secret",
  }));
}

/** gitleaks on what is staged, at commit only. gitleaks must be on the machine; without it the check is off and says so. */
export const stagedSecretsCheck: TurnEndCheck = {
  id: "PRD-13",
  roles: [],
  stages: ["commit"],
  unavailable: async (where) => ((await GITLEAKS.locate(where.env)) === null ? missingMachineTool(GITLEAKS, where.env) : null),
  async run(_repo, _layout, tools) {
    const gitleaks = await GITLEAKS.locate(tools.env);
    if (gitleaks === null) throw new Error(missingMachineTool(GITLEAKS, tools.env));
    const reportFile = join(tools.scratch, "gitleaks.json");
    const run = await tools.exec(
      gitleaks,
      [
        "git",
        "--pre-commit",
        "--staged",
        "--redact",
        "--no-banner",
        "--log-level=error",
        "--exit-code=0",
        "--report-format=json",
        `--report-path=${reportFile}`,
      ],
      tools.gitRoot,
    );
    const report = await readReportFile("gitleaks", reportFile, ReportSchema, run.error ?? (run.stderr || run.stdout));
    return stagedSecrets(report, tools.gitRoot, tools.base);
  },
};
