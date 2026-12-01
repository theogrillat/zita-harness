import type { CodeScan } from "../code.ts";
import { findingIn, lineIn, type ModelFile, type ModelFunction, productionModel } from "../model.ts";
import { measured } from "../../turn-end/findings.ts";
import { scopeOf } from "../scope.ts";

/** The imported names a function uses at run time: the other code it has to coordinate. */
function collaborators(file: ModelFile, fn: ModelFunction): Set<string> {
  const imported = new Set(file.imports.filter((found) => found.kind === "name" && !found.typeOnly).map((found) => found.name));
  return new Set(fn.names.filter((name) => imported.has(name)));
}

/**
 * Changed functions that both decide a lot and coordinate a lot. Code like
 * that needs many fakes to test and still leaves branches unreached.
 */
export const tooComplexToTestScan: CodeScan = {
  id: "TST-11",
  roles: [],
  blocking: false,
  run(code, repo, limits) {
    const scope = scopeOf("TST-11", code, repo);
    return productionModel(code)
      .filter((file) => scope.judgesPath(file.path))
      .flatMap((file) =>
        file.functions
          .filter((fn) => scope.reportsAt(file.path, fn.line))
          .flatMap((fn) => {
            const others = collaborators(file, fn);
            return fn.complexity >= limits["complex-function-complexity-min"] && others.size >= limits["complex-function-imports-min"]
              ? [
                  findingIn(file, fn.line, {
                    blocking: false,
                    subject: measured(fn.name ?? lineIn(file, fn.line), fn.complexity),
                    message: `${fn.name ?? "this function"} has complexity ${String(fn.complexity)} and works with ${String(others.size)} imports (${[...others].join(", ")}). It decides and coordinates at once: move the decisions into a pure domain function and leave the calls here`,
                    fix: "functional-core › Values in, values out",
                  }),
                ]
              : [];
          }),
      );
  },
};
