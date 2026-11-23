import { type CodeScan, findingAt, productionFiles } from "../code.ts";
import { type FunctionLike, functionsIn, namedParameters, nameOf } from "../functions.ts";
import { scopeOf } from "../scope.ts";

/** Every way to pick `size` names out of a sorted list, each in the list's order. */
function groupsOf(names: readonly string[], size: number): string[][] {
  if (size === 0) return [[]];
  return names.flatMap((first, index) => groupsOf(names.slice(index + 1), size - 1).map((rest) => [first, ...rest]));
}

interface Clump {
  names: Set<string>;
  functions: FunctionLike[];
}

/**
 * Groups of `size` or more parameter names that appear together in
 * `minFunctions` or more signatures (three and three by default). Groups
 * shared by the same functions are merged, so four names travelling together
 * are one clump, not four.
 */
function dataClumps(functions: readonly FunctionLike[], size: number, minFunctions: number): Clump[] {
  const byGroup = new Map<string, FunctionLike[]>();
  for (const fn of functions) {
    for (const group of groupsOf(namedParameters(fn).toSorted(), size)) {
      const key = group.join(",");
      byGroup.set(key, [...(byGroup.get(key) ?? []), fn]);
    }
  }
  const clumps = new Map<string, Clump>();
  for (const [key, sharing] of byGroup) {
    if (sharing.length < minFunctions) continue;
    const group = sharing.map((fn) => `${fn.getSourceFile().getFilePath()}:${String(fn.getStart())}`).join(",");
    const clump = clumps.get(group) ?? { names: new Set(), functions: sharing };
    for (const name of key.split(",")) clump.names.add(name);
    clumps.set(group, clump);
  }
  return [...clumps.values()];
}

export const dataClumpsScan: CodeScan = {
  id: "SIM-8",
  roles: [],
  blocking: true,
  run(code, repo, limits) {
    const scope = scopeOf("SIM-8", code, repo);
    const functions = productionFiles(code).filter(scope.judges).flatMap(functionsIn);
    return dataClumps(functions, limits["data-clump-parameters-min"], limits["data-clump-functions-min"]).flatMap((clump) => {
      const [first] = clump.functions;
      return first === undefined || !scope.reports(first)
        ? []
        : [
            findingAt(code, first, {
              blocking: true,
              message: `parameters ${[...clump.names].join(", ")} travel together through ${String(clump.functions.length)} functions (${clump.functions.map((fn) => nameOf(fn) ?? "anonymous").join(", ")}). They are one thing: give it a type and pass that`,
              fix: "deep-modules › Honest functions",
            }),
          ];
    });
  },
};
