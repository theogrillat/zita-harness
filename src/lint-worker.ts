/**
 * The per-edit lint worker: one Biome project for one repo, kept off pi's
 * main thread, because scanning a repo's files takes seconds on a large one.
 *
 * It reads the repo's source files (TypeScript and JavaScript, `package.json`
 * and `tsconfig` files, nothing else) into Biome's in-memory file system once,
 * then, before each lint, takes in the files that changed on disk since,
 * unless it serves one run at a gate, which reads the files once. The repo's
 * own lint configuration is never among them.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { BiomeProject, type EnabledRule, type LintDiagnostic } from "./biome.ts";

/** What the worker is started with. */
export interface LintWorkerData {
  /** The real path of the folder holding `.zita/`: the project's root. */
  root: string;
  rules: readonly EnabledRule[];
  /** When it looks at the files on disk: before each lint (per edit), or once, for one run at a gate. */
  reads: DiskReads;
}

/**
 * When a lint engine looks at the repo's files on disk. Per edit, before each
 * lint, as the agent changes them. A gate's run lints a change that does not
 * move while it runs: it lists and reads them once. Listing them again for
 * each file is a `git ls-files` per file, which on a whole repo costs minutes.
 */
export type DiskReads = "before each lint" | "once";

/** A request: lint `path` (absolute) as `source`. */
export interface LintRequest {
  id: number;
  path: string;
  source: string;
}

export type LintReply = { id: number; diagnostics: LintDiagnostic[] } | { id: number; error: string };

/** Files Biome reads to follow imports and types. */
const PROJECT_FILE = /(\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$)|((^|\/)package\.json$)|((^|\/)tsconfig[^/]*\.json$)/;
/** Biome's own limit on a file it reads. */
const MAX_FILE_BYTES = 1024 * 1024;

/** The project files git tracks or would track under `root`, `.zita/` left out, as absolute paths. */
function projectFiles(root: string): string[] {
  let listed: string;
  try {
    listed = execFileSync("git", ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      maxBuffer: 64 * 1024 * 1024,
      encoding: "utf8",
    });
  } catch {
    return [];
  }
  return [...new Set(listed.split("\0"))]
    .filter((file) => file !== "" && !file.startsWith(".zita/") && PROJECT_FILE.test(file))
    .map((file) => join(root, file));
}

/** A file's identity on disk, to tell whether it changed: size and modification time. */
function stamp(path: string): string | null {
  try {
    const info = statSync(path);
    return info.isFile() && info.size <= MAX_FILE_BYTES ? `${String(info.size)}:${String(info.mtimeMs)}` : null;
  } catch {
    return null;
  }
}

function read(path: string): Buffer | null {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}

const { root, rules, reads } = workerData as LintWorkerData;
const seen = new Map<string, string>();

function* initial(): Generator<[string, Uint8Array]> {
  for (const path of projectFiles(root)) {
    const mark = stamp(path);
    const content = mark === null ? null : read(path);
    if (mark === null || content === null) continue;
    seen.set(path, mark);
    yield [path, content];
  }
}

let project: BiomeProject | undefined;

/** Takes in every project file added, changed or removed on disk since the last look. */
function resync(current: BiomeProject): void {
  const now = new Set(projectFiles(root));
  for (const path of seen.keys()) {
    if (!now.has(path)) {
      seen.delete(path);
      current.update(path, null);
    }
  }
  for (const path of now) {
    const mark = stamp(path);
    if (mark === seen.get(path)) continue;
    const content = mark === null ? null : read(path);
    if (mark === null || content === null) {
      if (seen.delete(path)) current.update(path, null);
      continue;
    }
    seen.set(path, mark);
    current.update(path, content);
  }
}

parentPort?.on("message", (request: LintRequest) => {
  let reply: LintReply;
  try {
    if (project === undefined) project = new BiomeProject(root, rules, initial());
    else if (reads === "before each lint") resync(project);
    reply = { id: request.id, diagnostics: project.lint(request.path, Buffer.from(request.source, "utf8")) };
  } catch (error) {
    reply = { id: request.id, error: error instanceof Error ? error.message : String(error) };
  }
  parentPort?.postMessage(reply);
});
