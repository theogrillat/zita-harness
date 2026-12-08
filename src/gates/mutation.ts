/**
 * Mutation testing: Stryker plants bugs in the changed shared code, on a copy
 * of the tree, and the repo's own vitest says which ones a test notices.
 * TST-7 reads the bugs planted in the lines the change added; DES-1 reads how
 * many bugs the tests catch through a module's interface. One run serves both.
 */
import { writeFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import type { SourceFile } from "ts-morph";
import { z } from "zod";
import { type Code, isJudged, isShared, productionFiles } from "../code-scans/code.ts";
import { interfaceCost, totalCost } from "../code-scans/scans/des-2-interface-cost.ts";
import { measured, type Found, type Off, type TurnEndCheck } from "../turn-end/findings.ts";
import { readReportFile } from "../turn-end/report.ts";
import type { Repo } from "../turn-end/repo.ts";
import type { Toolbox, Where } from "../turn-end/toolbox.ts";
import { linesUnreachableByDesign } from "../turn-end/unreachable.ts";
import { locateBundled, STRYKER } from "../tools.ts";
import { noRunner, oneAtATime, PUSH, workingCode } from "./common.ts";
import { withScratchTree } from "./scratch-tree.ts";
import { isStylingAt } from "./styling.ts";

const ReportSchema = z.looseObject({
  files: z.record(
    z.string(),
    z.looseObject({
      mutants: z.array(
        z.looseObject({
          mutatorName: z.string(),
          replacement: z.string().optional(),
          status: z.string(),
          location: z.looseObject({ start: z.looseObject({ line: z.number(), column: z.number() }) }),
        }),
      ),
    }),
  ),
});
/** Stryker's report: per file, each bug it planted and whether a test noticed. */
export type MutationReport = z.infer<typeof ReportSchema>;
type Mutant = MutationReport["files"][string]["mutants"][number];

/** A test failed, or hung, because of the planted bug. */
const CAUGHT = new Set(["Killed", "Timeout"]);
/** Every test still passed, or none ran the line at all. */
const MISSED = new Set(["Survived", "NoCoverage"]);

const MAX_LISTED = 5;
const PERCENT = 100;

function describeMutant(mutant: Mutant): string {
  const replacement = mutant.replacement === undefined ? "" : ` → \`${mutant.replacement}\``;
  return `line ${String(mutant.location.start.line)} ${mutant.mutatorName}${replacement}`;
}

/**
 * The report without the bugs planted in styling: a class name or a style
 * value. A test that noticed one would have to read classes or styles, which
 * tests do not do (TST-17), so they would count against every change.
 */
export function withoutStyling(report: MutationReport, fileAt: (path: string) => SourceFile | undefined, classNameCalls: ReadonlySet<string>): MutationReport {
  return {
    ...report,
    files: Object.fromEntries(
      Object.entries(report.files).map(([path, file]) => {
        const source = fileAt(path);
        return [
          path,
          {
            ...file,
            mutants: file.mutants.filter(
              (mutant) => source === undefined || !isStylingAt(source, mutant.location.start.line, mutant.location.start.column, classNameCalls),
            ),
          },
        ];
      }),
    ),
  };
}

/**
 * TST-7: would a bug make a test fail? For each file, the bugs planted in the
 * lines the change added that no test noticed. Fewer caught than `minScore`:
 * the tests are too weak to push. A few missed among many caught is minor.
 */
export function missedBugs(report: MutationReport, addedLines: ReadonlyMap<string, ReadonlySet<number>>, minScore: number): Found[] {
  return Object.entries(report.files).flatMap(([path, file]): Found[] => {
    const planted = file.mutants.filter((mutant) => addedLines.get(path)?.has(mutant.location.start.line) === true);
    const missed = planted.filter((mutant) => MISSED.has(mutant.status));
    const caught = planted.filter((mutant) => CAUGHT.has(mutant.status));
    if (missed.length === 0) return [];
    const score = caught.length / (caught.length + missed.length);
    const listed = missed.slice(0, MAX_LISTED).map(describeMutant).join("; ");
    return [
      {
        ...(score < minScore ? {} : { minor: true as const }),
        subject: measured(path, missed.length),
        message: `${String(missed.length)} of the ${String(caught.length + missed.length)} bugs planted in the new lines break no test (${String(Math.round(score * PERCENT))}% caught, ${String(Math.round(minScore * PERCENT))}% needed): ${listed}. Add the case whose expected value each one changes`,
        file: path,
        fix: "testing › A test must be able to fail",
      },
    ];
  });
}

/**
 * DES-1: how much a module does for what it asks. The planted bugs that tests
 * catch through the module's interface, divided by the cost of that interface.
 */
export function depths(report: MutationReport, interfaceCosts: ReadonlyMap<string, number>): Found[] {
  return Object.entries(report.files).flatMap(([path, file]): Found[] => {
    const cost = interfaceCosts.get(path) ?? 0;
    const caught = file.mutants.filter((mutant) => CAUGHT.has(mutant.status)).length;
    if (cost === 0) return [];
    // The depth to one decimal: the value shown and the value measured.
    const depth = (caught / cost).toFixed(1);
    return [
      {
        subject: measured(path, Number(depth)),
        message: `depth ${depth}: tests catch ${String(caught)} planted bugs through an interface that costs ${String(cost)}`,
        file: path,
        fix: "deep-modules › Depth",
      },
    ];
  });
}

/**
 * The files worth planting bugs in: changed core and platform code that a
 * test can run. Adapters are the seam tests replace with a fake; tests and
 * registries are not shared code.
 */
export function mutationTargets(code: Code, repo: Repo): SourceFile[] {
  const changed = new Set(repo.changedFiles.filter((file) => file.kind !== "deleted").map((file) => file.path));
  return productionFiles(code).filter((file) => {
    const path = code.pathOf(file);
    return changed.has(path) && isJudged(code.layout, path) && isShared(code, path) && !code.layout.plays(path, "adapter");
  });
}

/** Stryker's report with its paths made relative to the folder holding `.zita/`. */
function relativePaths(report: MutationReport, base: string): MutationReport {
  return {
    ...report,
    files: Object.fromEntries(Object.entries(report.files).map(([path, file]) => [(isAbsolute(path) ? relative(base, path) : path).split("\\").join("/"), file])),
  };
}

const NO_REPORT = "stryker wrote no report";

/**
 * Plants the bugs in a copy of the tree, in place, from scratch on every run.
 * Stryker's own sandbox links node_modules back to the real tree, so an app
 * there would import the real, unchanged packages and never see a bug
 * planted in one. zita's settings are used, never a Stryker config in the repo.
 */
async function plantBugs(tools: Toolbox, targets: readonly string[]): Promise<MutationReport> {
  const stryker = await locateBundled(STRYKER, tools.packageRoot);
  if (stryker === null) throw new Error("stryker is missing from zita's dependencies");
  const reportFile = join(tools.scratch, "mutation.json");
  const configFile = join(tools.scratch, "stryker.config.json");
  return withScratchTree(tools, async (tree) => {
    await writeFile(
      configFile,
      JSON.stringify({
        testRunner: "vitest",
        coverageAnalysis: "perTest",
        reporters: ["json"],
        jsonReporter: { fileName: reportFile },
        mutate: targets,
        inPlace: true,
        incremental: false,
        allowEmpty: true,
        tempDirName: ".zita-stryker-tmp",
        logLevel: "error",
        fileLogLevel: "off",
      }),
    );
    const run = await tools.progress.step(`stryker, on ${String(targets.length)} file${targets.length === 1 ? "" : "s"}`, () => tools.exec(process.execPath, [stryker, "run", configFile], tree.base));
    if (run.error !== undefined) throw new Error(`stryker did not start: ${run.error}`);
    try {
      return relativePaths(await readReportFile("stryker", reportFile, ReportSchema, run.stderr || run.stdout), tree.base);
    } catch (error) {
      // With allowEmpty, a clean exit and no report means no test reaches the changed files: there is nothing planted to judge.
      if (run.status === 0 && error instanceof Error && error.message.startsWith(NO_REPORT)) return { files: {} };
      throw error;
    }
  }, "TST-7 and DES-1");
}

interface MutationRun {
  code: Code;
  targets: SourceFile[];
  report: MutationReport;
}

/** One mutation run per check run, shared by TST-7 and DES-1. Null when the change touches no shared code. */
function mutation(repo: Repo, tools: Toolbox): Promise<MutationRun | null> {
  return tools.once("gates:mutation", async () => {
    const code = await workingCode(repo, tools);
    const targets = mutationTargets(code, repo);
    if (targets.length === 0) return null;
    const paths = targets.map((file) => code.pathOf(file));
    const report = await oneAtATime(tools, "TST-7 and DES-1", () => plantBugs(tools, paths));
    return { code, targets, report };
  });
}

/** The lines each target added, without the ones that cannot run by design. */
function addedLinesOf(code: Code, targets: readonly SourceFile[], repo: Repo): Map<string, Set<number>> {
  return new Map(
    targets.map((file) => {
      const path = code.pathOf(file);
      // A bug planted where the code cannot run breaks no test, whatever the tests.
      const unreachable = linesUnreachableByDesign(path, file.getFullText());
      return [path, new Set(repo.addedLines.filter((added) => added.path === path && !unreachable.has(added.line)).map((added) => added.line))];
    }),
  );
}

async function unavailable(where: Where): Promise<string | Off | null> {
  if ((await locateBundled(STRYKER, where.packageRoot)) === null) return "stryker is missing from zita's dependencies. Reinstall zita";
  return noRunner(where);
}

export const plantedBugsCheck: TurnEndCheck = {
  id: "TST-7",
  roles: [],
  stages: PUSH,
  minor: "a file whose tests catch enough of the planted bugs",
  unavailable,
  async run(repo, _layout, tools) {
    const run = await mutation(repo, tools);
    if (run === null) return [];
    const byPath = new Map(run.targets.map((file) => [run.code.pathOf(file), file]));
    const scored = withoutStyling(run.report, (path) => byPath.get(path), new Set(tools.settings.classNameCalls));
    return missedBugs(scored, addedLinesOf(run.code, run.targets, repo), tools.thresholds["planted-bugs-caught-share-min"]);
  },
};

export const depthCheck: TurnEndCheck = {
  id: "DES-1",
  roles: [],
  stages: PUSH,
  unavailable,
  async run(repo, _layout, tools) {
    const run = await mutation(repo, tools);
    if (run === null) return [];
    return depths(run.report, new Map(run.targets.map((file) => [run.code.pathOf(file), totalCost(interfaceCost(file))])));
  },
};
