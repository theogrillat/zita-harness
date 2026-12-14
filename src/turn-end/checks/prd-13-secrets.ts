import { copyFile, lstat, mkdir, mkdtemp } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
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
/** What gitleaks writes: each secret it found, with its file relative to the git root. */
export type LeakReport = z.infer<typeof ReportSchema>;

export function readLeaks(text: string): LeakReport {
  return readReport("gitleaks", text, ReportSchema);
}

/** The stages PRD-13 runs at: the turn end reads the changed files, the commit what is staged. */
const SECRET_STAGES = ["turn-end", "commit"] as const satisfies readonly Stage[];

/**
 * PRD-13: one finding per secret gitleaks found, said as `found` ("a changed
 * file holds a secret"). Paths become relative to `base`. gitleaks scans
 * files side by side: the findings are sorted by file and line, so the same
 * change reads the same.
 */
export function leakFindings(report: LeakReport, gitRoot: string, base: string, found: string): Found[] {
  return report
    .map((leak) => ({
      // The rule and the redacted match, hashed as code; the rule alone when gitleaks gives no match.
      subject: leak.Match === undefined ? named(leak.RuleID) : named(leak.RuleID, subjectKey(flaggedCode(leak.Match))),
      message: `${found} (${leak.RuleID}: ${leak.Description}). Take it out, read it from the environment, and replace the real one if it was ever pushed`,
      file: relative(base, join(gitRoot, leak.File)),
      line: leak.StartLine,
      fix: "outside-services › Secrets stay secret",
    }))
    .toSorted((one, other) => one.file.localeCompare(other.file) || one.line - other.line);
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

/** Runs gitleaks with `args` from `cwd`, and reads its report. */
async function gitleaksReport(gitleaks: string, args: readonly string[], cwd: string, tools: Toolbox, name: string): Promise<LeakReport> {
  const reportFile = join(tools.scratch, `${name}.json`);
  const run = await tools.exec(gitleaks, [...args, ...reportFlags(reportFile)], cwd);
  return readReportFile("gitleaks", reportFile, ReportSchema, run.error ?? (run.stderr || run.stdout));
}

/** Whether `path` is a file of its own: not a link, a folder (such as a submodule) or a file gone since the change was read. */
async function isPlainFile(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * What gitleaks finds in the changed files as they are now, staged or not.
 * gitleaks scans one folder: the changed files are copied, at their paths
 * from the git root, into a folder of the run's scratch, and that folder is
 * scanned. Only plain files are copied: a deleted file has nothing left to
 * scan, and a link is not followed, as at commit. The scan reads the repo's
 * own gitleaks config and ignore file at the git root, as the commit's does.
 */
async function changedFileLeaks(gitleaks: string, repo: Repo, tools: Toolbox): Promise<LeakReport> {
  const fromRoot = (path: string) => relative(tools.gitRoot, join(tools.base, path));
  const present = repo.changedFiles.filter((file) => file.kind !== "deleted").map((file) => fromRoot(file.path));
  const plain = (await Promise.all(present.map(async (path) => ((await isPlainFile(join(tools.gitRoot, path))) ? [path] : [])))).flat();
  if (plain.length === 0) return [];
  const copy = await mkdtemp(join(tools.scratch, "changed-"));
  await Promise.all(
    plain.map(async (path) => {
      await mkdir(dirname(join(copy, path)), { recursive: true });
      await copyFile(join(tools.gitRoot, path), join(copy, path));
    }),
  );
  const config = join(tools.gitRoot, ".gitleaks.toml");
  const settings = [...(existsSync(config) ? [`--config=${config}`] : []), `--gitleaks-ignore-path=${tools.gitRoot}`];
  return gitleaksReport(gitleaks, ["dir", ".", ...settings], copy, tools, "gitleaks-changed");
}

/**
 * gitleaks at turn end, on the changed files as they are now, and at commit,
 * on what is staged. The push does not run it. gitleaks must be on the
 * machine; without it the check is off and says so.
 */
export const secretsCheck: TurnEndCheck = {
  id: "PRD-13",
  roles: [],
  stages: SECRET_STAGES,
  unavailable: async (where) => ((await GITLEAKS.locate(where.env)) === null ? missingMachineTool(GITLEAKS, where.env) : null),
  async run(repo, _layout, tools) {
    const gitleaks = await GITLEAKS.locate(tools.env);
    if (gitleaks === null) throw new Error(missingMachineTool(GITLEAKS, tools.env));
    switch (tools.stage) {
      case "turn-end":
        return leakFindings(await changedFileLeaks(gitleaks, repo, tools), tools.gitRoot, tools.base, "a changed file holds a secret");
      case "commit": {
        const staged = await gitleaksReport(gitleaks, ["git", "--pre-commit", "--staged"], tools.gitRoot, tools, "gitleaks");
        return leakFindings(staged, tools.gitRoot, tools.base, "a secret is about to be committed");
      }
      case "push":
        throw new Error("PRD-13 does not run at push");
    }
  },
};
