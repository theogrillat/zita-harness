import { copyFile, mkdir, mkdtemp } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { z } from "zod";
import { flaggedCode, named, subjectKey, type Found, type TurnEndCheck } from "../findings.ts";
import type { Repo } from "../repo.ts";
import { readReport, readReportFile } from "../report.ts";
import type { Stage } from "../run.ts";
import type { Toolbox } from "../toolbox.ts";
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
/** What gitleaks writes: each secret it found, with its file relative to the folder it scanned from. */
export type LeakReport = z.infer<typeof ReportSchema>;

export function readLeaks(text: string): LeakReport {
  return readReport("gitleaks", text, ReportSchema);
}

/** The stages PRD-13 runs at: the turn end reads the changed files, the commit what is staged. */
type SecretStage = Extract<Stage, "turn-end" | "commit">;

/** What a secret's finding says it is, at each stage. */
const FOUND_IN: Record<SecretStage, string> = {
  "turn-end": "a changed file holds a secret",
  commit: "a secret is about to be committed",
};

/**
 * PRD-13: one finding per secret gitleaks found. `scanned` is the folder its
 * paths are relative to; they become relative to `base`, the folder holding
 * `.zita/`. gitleaks scans files side by side: the findings are sorted by
 * file and line, so the same change reads the same.
 */
export function leakFindings(report: LeakReport, scanned: string, base: string, stage: SecretStage): Found[] {
  const found = report.map((leak) => ({
    // The rule and the redacted match, hashed as code; the rule alone when gitleaks gives no match.
    subject: leak.Match === undefined ? named(leak.RuleID) : named(leak.RuleID, subjectKey(flaggedCode(leak.Match))),
    message: `${FOUND_IN[stage]} (${leak.RuleID}: ${leak.Description}). Take it out, read it from the environment, and replace the real one if it was ever pushed`,
    file: relative(base, resolve(scanned, leak.File)),
    line: leak.StartLine,
    fix: "outside-services › Secrets stay secret",
  }));
  return found.toSorted((one, other) => one.file.localeCompare(other.file) || one.line - other.line);
}

/** The flags every gitleaks run takes: secrets redacted, a JSON report to `reportFile`, and never a failing exit for a leak. */
const reportFlags = (reportFile: string): string[] => [
  "--redact",
  "--no-banner",
  "--log-level=error",
  "--exit-code=0",
  "--report-format=json",
  `--report-path=${reportFile}`,
];

/** What gitleaks finds on the staged changes, read from the git root. */
async function stagedLeaks(gitleaks: string, tools: Toolbox): Promise<Found[]> {
  const reportFile = join(tools.scratch, "gitleaks.json");
  const run = await tools.exec(gitleaks, ["git", "--pre-commit", "--staged", ...reportFlags(reportFile)], tools.gitRoot);
  const report = await readReportFile("gitleaks", reportFile, ReportSchema, run.error ?? (run.stderr || run.stdout));
  return leakFindings(report, tools.gitRoot, tools.base, "commit");
}

/**
 * What gitleaks finds in the changed files as they are now, staged or not.
 * gitleaks scans one folder: the changed files are copied, at their paths
 * from the folder holding `.zita/`, into a folder of the run's scratch, and
 * that folder is scanned. A deleted file has nothing left to scan.
 */
async function changedFileLeaks(gitleaks: string, repo: Repo, tools: Toolbox): Promise<Found[]> {
  const present = repo.changedFiles.filter((file) => file.kind !== "deleted").map((file) => file.path);
  if (present.length === 0) return [];
  const copy = await mkdtemp(join(tools.scratch, "changed-"));
  await Promise.all(
    present.map(async (path) => {
      await mkdir(dirname(join(copy, path)), { recursive: true });
      await copyFile(join(tools.base, path), join(copy, path));
    }),
  );
  const reportFile = join(tools.scratch, "gitleaks-changed.json");
  const run = await tools.exec(gitleaks, ["dir", ".", ...reportFlags(reportFile)], copy);
  const report = await readReportFile("gitleaks", reportFile, ReportSchema, run.error ?? (run.stderr || run.stdout));
  return leakFindings(report, copy, copy, "turn-end");
}

/**
 * gitleaks at turn end, on the changed files as they are now, and at commit,
 * on what is staged. The push does not run it.
 * gitleaks must be on the machine; without it the check is off and says so.
 */
export const stagedSecretsCheck: TurnEndCheck = {
  id: "PRD-13",
  roles: [],
  stages: ["turn-end", "commit"],
  unavailable: async (where) => ((await GITLEAKS.locate(where.env)) === null ? missingMachineTool(GITLEAKS, where.env) : null),
  async run(repo, _layout, tools) {
    const gitleaks = await GITLEAKS.locate(tools.env);
    if (gitleaks === null) throw new Error(missingMachineTool(GITLEAKS, tools.env));
    switch (tools.stage) {
      case "turn-end":
        return changedFileLeaks(gitleaks, repo, tools);
      case "commit":
        return stagedLeaks(gitleaks, tools);
      case "push":
        throw new Error("PRD-13 does not run at push");
    }
  },
};
