import { join, posix, relative, sep } from "node:path";
import { z } from "zod";
import { named, type Found, type Off, type TurnEndCheck } from "../findings.ts";
import { readReport } from "../report.ts";
import { inScanScope, type Where } from "../toolbox.ts";
import { KNIP, locateBundled } from "../../tools.ts";
import { manifestsOf, notListed, readProjects } from "../../stack.ts";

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

/** SIM-1: files, exports and dependencies nothing uses. Every one blocks. Each file is named as knip reports it: from the folder it ran in. */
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

/**
 * The folders knip runs from, relative to the folder holding `.zita/`: the
 * folder of each npm manifest the stack lists, but those under another one's.
 * knip reads a manifest's workspaces itself, so the manifests below it belong
 * to its run. A folder can sit above the one holding `.zita/` (`..`). zita
 * looks for no manifest.
 */
function knipFolders({ stack, roles }: Pick<Where, "stack" | "roles">): string[] {
  const folders = [...new Set(manifestsOf(stack, roles).filter((manifest) => manifest.format === "npm").map((manifest) => posix.dirname(manifest.path)))];
  // Both from the folder holding `.zita/`: `folder` is under `other` when the way from one to the other never climbs.
  const under = (folder: string, other: string) => {
    const way = posix.relative(posix.join(ANYWHERE, other), posix.join(ANYWHERE, folder));
    return way !== "" && way !== ".." && !way.startsWith("../");
  };
  return folders.filter((folder) => !folders.some((other) => under(folder, other)));
}

/** A folder deep enough that a path which climbs out of the one holding `.zita/` stays under the root: only how two paths sit to each other is read. */
const ANYWHERE = `/${"_/".repeat(64)}`;

/**
 * Why knip has no folder to run from: a project the stack reads, or every
 * project, does not list its manifests, or none lists an npm one. Null when
 * one does: knip then runs from it, whatever the other projects list.
 */
function noManifest(where: Pick<Where, "stack" | "roles">): Off | null {
  if (knipFolders(where).length > 0) return null;
  return (
    notListed(where.stack, "manifests", readProjects(where.stack, where.roles)) ?? {
      tag: "no npm manifest listed",
      reason: "no npm manifest listed in .zita/stack.json (projects.<p>.manifests): knip reads the code from one",
    }
  );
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
      // knip names each file from the folder it ran in: the findings name it from the folder holding `.zita/`.
      const fromBase = (file: string) => relative(tools.base, join(tools.base, folder, file)).split(sep).join("/");
      found.push(...deadCode(readKnip(run.stdout.trim() === "" ? run.stderr : run.stdout)).map((finding) => (finding.file === undefined ? finding : { ...finding, file: fromBase(finding.file) })));
    }
    return inScanScope(found, repo);
  },
};
