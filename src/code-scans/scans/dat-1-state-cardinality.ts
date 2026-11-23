import { Node, SyntaxKind, type Type } from "ts-morph";
import { type Code, type CodeScan, findingAt, productionFiles } from "../code.ts";
import { scopeOf } from "../scope.ts";

/** A state with more combinations than this is reported. */
const MAX_COMBINATIONS = 4;
const MAX_DEPTH = 4;
const BOOLEAN_VALUES = 2;

/**
 * How many combinations the finite parts of a type can take. A boolean has two
 * values, a union has the sum of its members, an object the product of its
 * properties. Open parts (a string, a number, a list, a function) count as
 * one: they hold data, not modes.
 */
function combinations(type: Type, node: Node, depth = 0): number {
  if (depth > MAX_DEPTH) return 1;
  if (type.isBoolean()) return BOOLEAN_VALUES;
  if (type.isUnion()) return type.getUnionTypes().reduce((sum, member) => sum + combinations(member, node, depth + 1), 0);
  if (type.isObject() && !type.isArray() && type.getCallSignatures().length === 0) {
    return type.getProperties().reduce((product, property) => product * combinations(property.getTypeAtLocation(node), node, depth + 1), 1);
  }
  return 1;
}

/** The type of the state one of the repo's state calls holds, or null for any other call. */
function stateType(code: Code, call: Node): Type | null {
  if (!Node.isCallExpression(call) || !code.settings.stateCalls.includes(call.getExpression().getText())) return null;
  const [typeArgument] = call.getTypeArguments();
  if (typeArgument !== undefined) return typeArgument.getType();
  const [initialValue] = call.getArguments();
  return initialValue === undefined ? null : initialValue.getType();
}

export const stateCardinalityScan: CodeScan = {
  id: "DAT-1",
  roles: [],
  blocking: false,
  run(code, repo) {
    const scope = scopeOf("DAT-1", code, repo);
    return productionFiles(code)
      .filter(scope.judges)
      .flatMap((file) => [...file.getDescendantsOfKind(SyntaxKind.CallExpression), ...file.getInterfaces(), ...file.getTypeAliases()])
      .flatMap((site) => {
        const type = Node.isCallExpression(site) ? stateType(code, site) : site.getType();
        const count = type === null ? 1 : combinations(type, site);
        return count > MAX_COMBINATIONS && scope.reports(site)
          ? [
              findingAt(code, site, {
                blocking: false,
                message: `this type allows ${String(count)} combinations of its flags, options and modes. List the ones that are legal and make it a union of exactly those`,
                fix: "choose-the-right-state › Only legal states",
              }),
            ]
          : [];
      });
  },
};
