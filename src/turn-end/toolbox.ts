import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Found } from "./findings.ts";
import type { Repo } from "./repo.ts";
import { execTool, PACKAGE_ROOT, type ToolRun } from "../tools.ts";
import type { RoleMap } from "../roles.ts";
import { codeSettings, type CodeSettings } from "../config.ts";
import type { Stack } from "../stack.ts";
import type { Stage } from "./run.ts";
import { DEFAULT_THRESHOLDS, type Thresholds } from "../thresholds.ts";
import { SILENT, type Progress } from "../progress.ts";

/** Where the checks run: what a check reads to know whether it can run here. */
export interface Where {
  /** The folder holding `.zita/`: the base of every path a check reports. */
  base: string;
  gitRoot: string;
  roles: RoleMap;
  /** The check IDs the repo marks `applied`. */
  applied: ReadonlySet<string>;
  /** The repo's stack, from `.zita/stack.json`: its test commands, among others. */
  stack: Stack;
  env: NodeJS.ProcessEnv;
  /** Where zita's own dependencies are looked for. */
  packageRoot: string;
}

/** What a tool-backed check uses to run its tool. Tests hand a check a fake one. */
export interface Toolbox extends Where {
  /** The stage the checks run at. */
  stage: Stage;
  /** A folder of zita's, outside the repo, for the reports tools write. Emptied after the run. */
  scratch: string;
  /** The repo's library names, from `zita.json`: what the checks that parse the code need to know. */
  settings: CodeSettings;
  /** The numbers the checks judge by: zita's defaults with the repo's overrides. */
  thresholds: Thresholds;
  /** Runs a program and waits for it. With `timeoutMs`, one still running then is stopped with what it started, and `timedOut` is set. */
  exec(file: string, args: readonly string[], cwd: string, timeoutMs?: number): Promise<ToolRun>;
  /** What the run says of its steps while it works: `zita baseline`'s, and `zita check --timings`'s; silent at the gates otherwise. */
  progress: Progress;
  /** Runs `make` once per run and key: checks that read one tool's report share it. */
  once<T>(key: string, make: () => Promise<T>): Promise<T>;
  /**
   * The files whose tests the stage's test run runs, by each project's related
   * command, in place of the change's: the run on the base commit gives those
   * of the change's findings. A project without a related command runs its
   * full suite still. Not set: the change's files.
   */
  testFiles?: readonly string[] | undefined;
}

/**
 * Whether the checks that scan the code (dead code, the import graph,
 * copy-paste, security) report over the whole tree or only on the files the
 * change touched. The whole tree: a change can break a wall, or leave code
 * unused, in a file it did not touch. What they find in old code does not
 * block: `.zita/baseline.json` records it, and the engine sorts every finding
 * into old, new and drift after the checks ran (`ratchet.ts`, ADR decision
 * 19). This scope says what a check reads, never what blocks.
 */
export const SCAN_SCOPE: "tree" | "change" = "tree";

/** A scan's findings, kept to the scope above. */
export function inScanScope(found: readonly Found[], repo: Repo, scope: "tree" | "change" = SCAN_SCOPE): Found[] {
  if (scope === "tree") return [...found];
  const changed = new Set(repo.changedFiles.map((file) => file.path));
  return found.filter((finding) => finding.file !== undefined && changed.has(finding.file));
}

/** Runs `use` with a real toolbox whose scratch folder lives in `stateDir`, and removes that folder after. */
export async function withToolbox<T>(
  where: Omit<Where, "env" | "packageRoot"> & {
    stage: Stage;
    stateDir: string;
    env?: NodeJS.ProcessEnv;
    settings?: CodeSettings;
    thresholds?: Thresholds;
    progress?: Progress;
    testFiles?: readonly string[] | undefined;
  },
  use: (tools: Toolbox) => Promise<T>,
): Promise<T> {
  const { stateDir, env = process.env, settings = codeSettings(null), thresholds = DEFAULT_THRESHOLDS, progress = SILENT, ...rest } = where;
  await mkdir(stateDir, { recursive: true });
  const scratch = await mkdtemp(join(stateDir, "run-"));
  const shared = new Map<string, Promise<unknown>>();
  const tools: Toolbox = {
    ...rest,
    env,
    packageRoot: PACKAGE_ROOT,
    scratch,
    settings,
    thresholds,
    progress,
    exec: (file, args, cwd, timeoutMs) => execTool(file, args, cwd, env, timeoutMs),
    once: <V>(key: string, make: () => Promise<V>) => {
      if (!shared.has(key)) shared.set(key, make());
      return shared.get(key) as Promise<V>;
    },
  };
  try {
    return await use(tools);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
