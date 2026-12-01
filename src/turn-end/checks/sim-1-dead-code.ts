import { access } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { named, type Found, type TurnEndCheck } from "../findings.ts";
import { readReport } from "../report.ts";
import { inScanScope } from "../toolbox.ts";
import { KNIP, locateBundled } from "../../tools.ts";

const Named = z.array(z.looseObject({ name: z.string(), line: z.number().optional() }));

const KnipSchema = z.looseObject({
  issues: z.array(
    z.looseObject({
      file: z.string(),
      files: Named.default([]),
      dependencies: Named.default([]),
      devDependencies: Named.default([]),
      unlisted: Named.default([]),
      exports: Named.default([]),
      types: Named.default([]),
    }),
  ),
});
/** What knip's JSON reporter prints: per file, each kind of thing nothing uses. */
export type KnipReport = z.infer<typeof KnipSchema>;
type Issue = KnipReport["issues"][number];

const FIX = "design-doctrine › Build for today";

/** What each kind of issue means, in the words the agent should act on. */
const KINDS = [
  { key: "files", say: () => "nothing imports this file. Delete it, or wire it in" },
  { key: "dependencies", say: (name: string) => `dependency ${name} is installed but never imported. Remove it` },
  { key: "devDependencies", say: (name: string) => `dev dependency ${name} is installed but never used. Remove it` },
  { key: "unlisted", say: (name: string) => `${name} is imported but missing from this workspace's package.json` },
  { key: "exports", say: (name: string) => `export ${name} is used nowhere else. Drop the export, or delete the code` },
  { key: "types", say: (name: string) => `exported type ${name} is used nowhere else. Drop the export, or delete it` },
] as const;

export function readKnip(text: string): KnipReport {
  return readReport("knip", text, KnipSchema);
}

/** SIM-1: files, exports and dependencies nothing uses. Every one blocks. */
export function deadCode(report: KnipReport): Found[] {
  return report.issues.flatMap((issue: Issue) =>
    KINDS.flatMap(({ key, say }) =>
      issue[key].map((item) => ({
        blocking: true,
        subject: named(key, item.name),
        message: say(item.name),
        file: issue.file,
        ...(item.line === undefined ? {} : { line: item.line }),
        fix: FIX,
      })),
    ),
  );
}

/** knip over the repo, from the folder holding `.zita/`, with the repo's own knip config when it has one. */
export const deadCodeCheck: TurnEndCheck = {
  id: "SIM-1",
  roles: [],
  async unavailable(where) {
    if ((await locateBundled(KNIP, where.packageRoot)) === null) return "knip is missing from zita's dependencies. Reinstall zita";
    try {
      await access(join(where.base, "package.json"));
      return null;
    } catch {
      return `there is no package.json in ${where.base}, and knip reads the code from it`;
    }
  },
  async run(repo, _layout, tools) {
    const knip = await locateBundled(KNIP, tools.packageRoot);
    if (knip === null) throw new Error("knip is missing from zita's dependencies");
    const run = await tools.exec(process.execPath, [knip, "--reporter", "json", "--no-exit-code", "--no-progress"], tools.base);
    if (run.error !== undefined) throw new Error(`knip did not start: ${run.error}`);
    return inScanScope(deadCode(readKnip(run.stdout.trim() === "" ? run.stderr : run.stdout)), repo);
  },
};
