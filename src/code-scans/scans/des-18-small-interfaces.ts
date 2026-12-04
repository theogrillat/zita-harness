import { Node, type ParameterDeclaration } from "ts-morph";
import { type Code, type CodeScan, findingAt, productionFiles } from "../code.ts";
import { functionsIn } from "../functions.ts";
import { scopeOf } from "../scope.ts";

/** The members of our own object type a parameter has, or none for anything else. */
function membersOf(parameter: ParameterDeclaration): string[] {
  const type = parameter.getType();
  const declaredByUs = (type.getSymbol() ?? type.getAliasSymbol())?.getDeclarations().some((declaration) => !declaration.getSourceFile().isDeclarationFile());
  return declaredByUs === true && type.isObject() && !type.isArray() ? type.getProperties().map((property) => property.getName()) : [];
}

/** The members a function reads from a parameter. Null when it also uses the whole value. */
function membersRead(code: Code, parameter: ParameterDeclaration): Set<string> | null {
  const name = parameter.getNameNode();
  if (!Node.isIdentifier(name)) return null;
  const uses = code.usesOf(name);
  const reads = uses.flatMap((use) => {
    const parent = use.getParent();
    return Node.isPropertyAccessExpression(parent) && parent.getExpression() === use ? [parent.getName()] : [];
  });
  return reads.length === uses.length ? new Set(reads) : null;
}

/** A function that asks for a large type and reads a small part of it. */
export const smallInterfacesScan: CodeScan = {
  id: "DES-18",
  roles: [],
  blocking: false,
  run(code, repo, limits) {
    const scope = scopeOf("DES-18", code, repo);
    return productionFiles(code)
      .filter(scope.judges)
      .flatMap(functionsIn)
      .flatMap((fn) => fn.getParameters())
      .filter(scope.reports)
      .flatMap((parameter) => {
        const members = membersOf(parameter);
        // Reading the uses costs far more than counting the members: only a large type needs it.
        if (members.length < limits["interface-members-min"]) return [];
        const read = membersRead(code, parameter);
        return read !== null && read.size > 0 && read.size / members.length <= limits["interface-read-share-max"]
          ? [
              findingAt(code, parameter, {
                blocking: false,
                message: `${parameter.getName()} has ${String(members.length)} members and this function reads ${String(read.size)} (${[...read].join(", ")}). Ask for just those, so callers and tests do not have to build the rest`,
                fix: "deep-modules › One job",
              }),
            ]
          : [];
      });
  },
};
