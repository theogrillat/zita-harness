import { type Code, type CodeScan, findingAt, isShared, productionFiles } from "../code.ts";
import { scopeOf } from "../scope.ts";

/** Shared code a feature could have kept: core or platform, and not an adapter. */
function isSharedHome(code: Code, path: string): boolean {
  return isShared(code, path) && !code.layout.plays(path, "adapter");
}

/**
 * A function this change added to shared code that only one other file calls.
 * Code is extracted on its second caller; with one, it sits far from the only
 * place that explains it.
 */
export const extractedTooEarlyScan: CodeScan = {
  id: "SIM-3",
  roles: [],
  blocking: false,
  run(code, repo, limits) {
    const scope = scopeOf("SIM-3", code, repo);
    return productionFiles(code)
      .filter((file) => scope.judges(file) && isSharedHome(code, code.pathOf(file)))
      .flatMap((file) => file.getFunctions())
      .filter((fn) => {
        const name = fn.getNameNode();
        return fn.isExported() && name !== undefined && scope.reports(name);
      })
      .flatMap((fn) => {
        const name = fn.getNameNode();
        const callers = new Set(
          (name === undefined ? [] : code.usesOf(name))
            .map((use) => code.pathOf(use))
            .filter((path) => !code.layout.plays(path, "test") && path !== code.pathOf(fn)),
        );
        const min = limits["shared-function-callers-min"];
        const names = [...callers].join(", ");
        return callers.size > 0 && callers.size < min
          ? [
              findingAt(code, fn, {
                blocking: false,
                message:
                  callers.size === 1
                    ? `${fn.getName() ?? "this function"} is new shared code with one caller, ${names}. Keep it beside that caller until a second one needs it`
                    : `${fn.getName() ?? "this function"} is new shared code with ${String(callers.size)} callers, ${names}, and this repo shares code on its caller number ${String(min)}. Keep it beside them until then`,
                fix: "design-doctrine › Reuse before you write",
              }),
            ]
          : [];
      });
  },
};
