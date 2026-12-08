/**
 * What a run of the checks reads besides the change: the repo's `.zita/`
 * and zita itself. A run is reused only while both are the same.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PACKAGE_ROOT } from "./tools.ts";

/** Every file under `dir`, by its path from `dir`, sorted, with what it holds; none when `dir` cannot be read. */
async function filesUnder(dir: string): Promise<[path: string, content: string][]> {
  let paths: string[];
  try {
    paths = await readdir(dir, { recursive: true, encoding: "utf8" });
  } catch {
    return [];
  }
  const files = await Promise.all(
    paths.toSorted().map(async (path): Promise<[string, string] | null> => {
      try {
        return [path, createHash("sha256").update(await readFile(join(dir, path))).digest("hex")];
      } catch {
        // A folder, or a file gone since it was listed.
        return null;
      }
    }),
  );
  return files.filter((file) => file !== null);
}

/** zita's version: the one its package names, and its code as it is installed, so a build that changed nothing in the version still counts. */
async function readZitaVersion(): Promise<string> {
  let version = "unknown";
  try {
    const manifest: unknown = JSON.parse(await readFile(join(PACKAGE_ROOT, "package.json"), "utf8"));
    if (typeof manifest === "object" && manifest !== null && "version" in manifest && typeof manifest.version === "string") version = manifest.version;
  } catch {
    // No package file: the code alone says which zita this is.
  }
  const code = await filesUnder(dirname(fileURLToPath(import.meta.url)));
  return `${version}+${createHash("sha256").update(JSON.stringify(code)).digest("hex")}`;
}

let zitaVersion: Promise<string> | null = null;

/**
 * One value for what the checks read besides the change: every file of the
 * repo's `.zita/` (the role map, the stack, the statuses and overrides, the
 * thresholds, the baseline, the rules and lint rules) and zita's version.
 * Any change to one of them changes it.
 */
export async function checksKey(zitaDir: string): Promise<string> {
  zitaVersion ??= readZitaVersion();
  const [version, settings] = await Promise.all([zitaVersion, filesUnder(zitaDir)]);
  return createHash("sha256").update(JSON.stringify([version, settings])).digest("hex");
}
