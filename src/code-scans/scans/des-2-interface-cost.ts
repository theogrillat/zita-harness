import { Node, type Project, type SourceFile } from "ts-morph";
import { measured } from "../../turn-end/findings.ts";
import type { Repo } from "../../turn-end/repo.ts";
import { type CodeScan, findingAt, isShared, productionFiles, scratchProgram } from "../code.ts";
import { scopeOf } from "../scope.ts";

export interface Cost {
  exports: number;
  parameters: number;
  flags: number;
}

/**
 * What a caller has to learn to use a module: each export, each parameter of
 * an exported function, and each boolean among them, which is a hidden mode.
 */
export function interfaceCost(file: SourceFile): Cost {
  const exported = [...file.getExportedDeclarations().values()].flat();
  const parameters = exported.filter((declaration) => Node.isFunctionDeclaration(declaration)).flatMap((declaration) => declaration.getParameters());
  return {
    exports: exported.length,
    parameters: parameters.length,
    flags: parameters.filter((parameter) => parameter.getTypeNode()?.getText() === "boolean").length,
  };
}

export function totalCost(cost: Cost): number {
  return cost.exports + cost.parameters + cost.flags;
}

/** The cost of the same file at the base commit, or null when it is new. */
function costAtBase(repo: Repo, path: string, scratch: Project): Cost | null {
  const content = repo.readAtBase(path);
  return content === null ? null : interfaceCost(scratch.createSourceFile(`/base/${path}`, content, { overwrite: true }));
}

export const interfaceCostScan: CodeScan = {
  id: "DES-2",
  roles: [],
  blocking: false,
  run(code, repo) {
    const scope = scopeOf("DES-2", code, repo);
    // One throwaway program for the base versions: building one per file would
    // parse the TypeScript library again each time.
    const scratch = scratchProgram();
    return productionFiles(code)
      .filter((file) => scope.judges(file) && isShared(code, code.pathOf(file)))
      .flatMap((file) => {
        const cost = interfaceCost(file);
        const before = costAtBase(repo, code.pathOf(file), scratch);
        const was = before === null ? "new" : `was ${String(totalCost(before))}`;
        return totalCost(cost) === 0 || (before !== null && totalCost(before) >= totalCost(cost))
          ? []
          : [
              findingAt(code, file, {
                blocking: false,
                subject: measured(code.pathOf(file), totalCost(cost)),
                message: `interface cost ${String(totalCost(cost))} (${was}): ${String(cost.exports)} exports, ${String(cost.parameters)} parameters, ${String(cost.flags)} boolean flags. Shared code earns each one by hiding more than it asks`,
                fix: "deep-modules › Depth",
              }),
            ];
      });
  },
};
