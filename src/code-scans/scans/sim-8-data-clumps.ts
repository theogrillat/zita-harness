import { type CodeScan, findingAt, productionFiles } from "../code.ts";
import { type FunctionLike, functionsIn, namedParameters, nameOf } from "../functions.ts";
import { scopeOf } from "../scope.ts";

const CLUMP_SIZE = 3;
const MIN_FUNCTIONS = 3;

/** Every way to pick CLUMP_SIZE names out of a sorted list. */
function triples(names: readonly string[]): string[][] {
  return names.flatMap((first, firstIndex) =>
    names.slice(firstIndex + 1).flatMap((second, offset) => names.slice(firstIndex + offset + CLUMP_SIZE - 1).map((third) => [first, second, third])),
  );
}

interface Clump {
  names: Set<string>;
  functions: FunctionLike[];
}

/**
 * Groups of three or more parameter names that appear together in three or
 * more signatures. Triples shared by the same functions are merged, so four
 * names travelling together are one clump, not four.
 */
function dataClumps(functions: readonly FunctionLike[]): Clump[] {
  const byTriple = new Map<string, FunctionLike[]>();
  for (const fn of functions) {
    for (const triple of triples(namedParameters(fn).toSorted())) {
      const key = triple.join(",");
      byTriple.set(key, [...(byTriple.get(key) ?? []), fn]);
    }
  }
  const clumps = new Map<string, Clump>();
  for (const [key, sharing] of byTriple) {
    if (sharing.length < MIN_FUNCTIONS) continue;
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
  run(code, repo) {
    const scope = scopeOf("SIM-8", code, repo);
    return dataClumps(productionFiles(code).filter(scope.judges).flatMap(functionsIn)).flatMap((clump) => {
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
