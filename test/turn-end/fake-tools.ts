import { codeSettings, type CodeSettings } from "../../src/config.ts";
import { emptyStack, type Stack } from "../../src/stack.ts";
import type { Stage } from "../../src/turn-end/run.ts";
import type { RoleMap } from "../../src/roles.ts";
import { DEFAULT_THRESHOLDS, type Thresholds } from "../../src/thresholds.ts";
import { SILENT } from "../../src/progress.ts";
import type { Toolbox } from "../../src/turn-end/toolbox.ts";
import type { ToolRun } from "../../src/tools.ts";
import { makeDir } from "../helpers.ts";

/** One call a check made to a program. */
export interface ToolCall {
  file: string;
  args: readonly string[];
  cwd: string;
}

/**
 * Check seam: a toolbox whose programs are fakes. `exec` answers each call,
 * and may write the report a real tool would write; by default every program
 * prints nothing. `env` is the machine the checks look for their tools on:
 * an empty PATH unless a test gives one.
 */
export function fakeTools(
  options: {
    roles: RoleMap;
    applied?: Iterable<string>;
    base?: string;
    gitRoot?: string;
    env?: NodeJS.ProcessEnv;
    packageRoot?: string;
    settings?: CodeSettings;
    stack?: Stack;
    stage?: Stage;
    thresholds?: Thresholds;
    exec?: (call: ToolCall, scratch: string) => Partial<ToolRun> | void;
  },
): Toolbox & { calls: ToolCall[] } {
  const scratch = makeDir("zita-scratch-");
  const calls: ToolCall[] = [];
  const shared = new Map<string, Promise<unknown>>();
  return {
    base: options.base ?? options.roles.base,
    gitRoot: options.gitRoot ?? options.base ?? options.roles.base,
    roles: options.roles,
    applied: new Set(options.applied ?? []),
    stack: options.stack ?? emptyStack("/no-zita"),
    stage: options.stage ?? "turn-end",
    env: options.env ?? { PATH: "", HOME: makeDir("zita-no-home-"), ZITA_HOME: makeDir("zita-no-zita-home-") },
    packageRoot: options.packageRoot ?? makeDir("zita-no-package-"),
    scratch,
    settings: options.settings ?? codeSettings(null),
    thresholds: options.thresholds ?? DEFAULT_THRESHOLDS,
    progress: SILENT,
    calls,
    exec: (file, args, cwd) => {
      const call = { file, args, cwd };
      calls.push(call);
      return Promise.resolve({ status: 0, stdout: "", stderr: "", ...(options.exec?.(call, scratch) ?? {}) });
    },
    once: <T>(key: string, make: () => Promise<T>) => {
      if (!shared.has(key)) shared.set(key, make());
      return shared.get(key) as Promise<T>;
    },
  };
}
