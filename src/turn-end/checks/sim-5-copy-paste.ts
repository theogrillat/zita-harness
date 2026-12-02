import { join, relative } from "node:path";
import { z } from "zod";
import { flaggedCode, named, subjectKey, type Found, type TurnEndCheck } from "../findings.ts";
import type { Layout } from "../layout.ts";
import { isSourceFile, readReport, readReportFile } from "../report.ts";
import { inScanScope } from "../toolbox.ts";
import { JSCPD, locateBundled } from "../../tools.ts";

const CopySchema = z.looseObject({ name: z.string(), start: z.number() });
const ReportSchema = z.looseObject({
  duplicates: z.array(z.looseObject({ firstFile: CopySchema, secondFile: CopySchema, lines: z.number(), fragment: z.string() })),
});
/** What jscpd's JSON reporter writes: each pair of copies. */
export type CopyReport = z.infer<typeof ReportSchema>;
type Duplicate = CopyReport["duplicates"][number];

/** Across features a second copy is fine; the third is the signal to share. The skill says so: a repo cannot move it. */
const COPIES_ALLOWED_ACROSS_FEATURES = 2;

export function readCopies(text: string): CopyReport {
  return readReport("jscpd", text, ReportSchema);
}

/**
 * SIM-5: the copy rule depends on where the copies sit. Inside one feature,
 * or from shared code into a feature, the second copy is already one too
 * many. Two features may each keep their own copy, because sharing ties them
 * together; a third feature with the same code is the signal to share it.
 */
export function copyPaste(duplicates: readonly Duplicate[], layout: Layout): Found[] {
  const featureOf = (path: string) => (layout.plays(path, "feature") ? layout.placeOf(path).feature : null);
  return duplicates.flatMap((duplicate): Found[] => {
    const copies = new Set(
      duplicates.filter((other) => other.fragment === duplicate.fragment).flatMap((other) => [other.firstFile.name, other.secondFile.name]),
    );
    const first = featureOf(duplicate.firstFile.name);
    const second = featureOf(duplicate.secondFile.name);
    const acrossFeatures = first !== null && second !== null && first !== second;
    if (acrossFeatures && copies.size <= COPIES_ALLOWED_ACROSS_FEATURES) return [];
    return [
      {
        blocking: true,
        // Both files and the copied code, its whitespace stripped and hashed: not where either copy starts.
        subject: named(duplicate.firstFile.name, duplicate.secondFile.name, subjectKey(flaggedCode(duplicate.fragment))),
        message: acrossFeatures
          ? `these ${String(duplicate.lines)} lines now exist in ${String(copies.size)} features. On the third use, move them to shared code and call that`
          : `these ${String(duplicate.lines)} lines are a copy of ${duplicate.firstFile.name}:${String(duplicate.firstFile.start)}. Call the first one, or extract what both need`,
        file: duplicate.secondFile.name,
        line: duplicate.secondFile.start,
        fix: "design-doctrine › Reuse before you write",
      },
    ];
  });
}

/** The code the copy check reads: code that plays a role. Tests repeat their setup on purpose, so they are left out. */
export function copyScope(files: readonly string[], layout: Layout): string[] {
  return files.filter((path) => isSourceFile(path) && layout.playsAnyRole(path) && !layout.plays(path, "test"));
}

/** jscpd over the code that plays a role. */
export const copyPasteCheck: TurnEndCheck = {
  id: "SIM-5",
  roles: [],
  unavailable: async (where) => ((await locateBundled(JSCPD, where.packageRoot)) === null ? "jscpd is missing from zita's dependencies. Reinstall zita" : null),
  async run(repo, layout, tools) {
    const jscpd = await locateBundled(JSCPD, tools.packageRoot);
    if (jscpd === null) throw new Error("jscpd is missing from zita's dependencies");
    const files = copyScope(repo.files, layout);
    if (files.length === 0) return [];
    const output = join(tools.scratch, "jscpd");
    const run = await tools.exec(
      process.execPath,
      // Absolute paths: jscpd names files relative to the folder the files share, not to where it runs.
      [jscpd, ...files, "--absolute", "--min-tokens", String(tools.thresholds["copy-tokens-min"]), "--reporters", "json", "--output", output, "--silent"],
      tools.base,
    );
    const report = await readReportFile("jscpd", join(output, "jscpd-report.json"), ReportSchema, run.error ?? (run.stderr || run.stdout));
    const local = (copy: Duplicate["firstFile"]) => ({ ...copy, name: relative(tools.base, copy.name) });
    const duplicates = report.duplicates.map((duplicate) => ({ ...duplicate, firstFile: local(duplicate.firstFile), secondFile: local(duplicate.secondFile) }));
    return inScanScope(copyPaste(duplicates, layout), repo);
  },
};
