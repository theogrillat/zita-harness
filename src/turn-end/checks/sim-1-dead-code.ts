import { join, posix } from "node:path";
import { z } from "zod";
import { named, type Found, type Off, type TurnEndCheck } from "../findings.ts";
import { readReport } from "../report.ts";
import { inScanScope, type Where } from "../toolbox.ts";
import { KNIP, locateBundled } from "../../tools.ts";
import { manifestsOf, settingOff } from "../../stack.ts";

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
  { key: "unlisted", say: (name: string) => `${name} is imported but missing from this workspace's manifest` },
  { key: "exports", say: (name: string) => `export ${name} is used nowhere else. Drop the export, or delete the code` },
  { key: "types", say: (name: string) => `exported type ${name} is used nowhere else. Drop the export, or delete it` },
] as const;

export function readKnip(text: string): KnipReport {
  return readReport("knip", text, KnipSchema);
}

/**
 * SIM-1: files, exports and dependencies nothing uses. Every one blocks.
 * `folder` is where knip ran, from the folder holding `.zita/`: it reports
 * each file from there.
 */
export function deadCode(report: KnipReport, folder = "."): Found[] {
  return report.issues.flatMap((issue: Issue) =>
    KINDS.flatMap(({ key, say }) =>
      issue[key].map((item) => ({
        blocking: true,
        subject: named(key, item.name),
        message: say(item.name),
        file: posix.join(folder, issue.file),
        ...(item.line === undefined ? {} : { line: item.line }),
        fix: FIX,
      })),
    ),
  );
}

/**
 * The folders knip runs from, relative to the folder holding `.zita/`: the
 * folder of each npm manifest the stack lists, but those under another one's.
 * knip reads a manifest's workspaces itself, so the manifests below it belong
 * to its run. zita looks for no manifest.
 */
function knipFolders({ stack, roles }: Pick<Where, "stack" | "roles">): string[] {
  const folders = [...new Set(manifestsOf(stack, roles).filter((manifest) => manifest.format === "npm").map((manifest) => posix.dirname(manifest.path)))];
  const under = (folder: string, other: string) => other === "." || folder.startsWith(`${other}/`);
  return folders.filter((folder) => !folders.some((other) => other !== folder && under(folder, other)));
}

/** Why knip has no folder to run from: no project lists its manifests, or none lists an npm one. Null when one does. */
function noManifest(where: Pick<Where, "stack" | "roles">): Off | null {
  if (knipFolders(where).length > 0) return null;
  if (![...where.stack.projects.values()].some((project) => project.manifests !== null)) return settingOff(where.stack, "projects.<p>.manifests");
  return { tag: "no npm manifest listed", reason: "no npm manifest listed in .zita/stack.json (projects.<p>.manifests): knip reads the code from one" };
}

/** knip over the code each listed npm manifest covers, with the repo's own knip config when it has one. */
export const deadCodeCheck: TurnEndCheck = {
  id: "SIM-1",
  roles: [],
  async unavailable(where) {
    if ((await locateBundled(KNIP, where.packageRoot)) === null) return "knip is missing from zita's dependencies. Reinstall zita";
    return noManifest(where);
  },
  async run(repo, _layout, tools) {
    const knip = await locateBundled(KNIP, tools.packageRoot);
    if (knip === null) throw new Error("knip is missing from zita's dependencies");
    const found: Found[] = [];
    for (const folder of knipFolders(tools)) {
      const run = await tools.exec(process.execPath, [knip, "--reporter", "json", "--no-exit-code", "--no-progress"], join(tools.base, folder));
      if (run.error !== undefined) throw new Error(`knip did not start: ${run.error}`);
      found.push(...deadCode(readKnip(run.stdout.trim() === "" ? run.stderr : run.stdout), folder));
    }
    return inScanScope(found, repo);
  },
};
