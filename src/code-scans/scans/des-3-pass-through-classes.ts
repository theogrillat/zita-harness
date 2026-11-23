import { type MethodDeclaration, Node } from "ts-morph";
import { type CodeScan, findingAt, productionFiles } from "../code.ts";
import { scopeOf } from "../scope.ts";

const FORWARD_TO_A_FIELD = /^(return\s+)?(await\s+)?this\.\w+\.\w+\([^()]*\);?$/;

/** A method whose whole body hands its arguments to a field. */
function onlyForwards(method: MethodDeclaration): boolean {
  const body = method.getBody();
  const statements = Node.isBlock(body) ? body.getStatements() : [];
  const [only] = statements;
  return statements.length === 1 && only !== undefined && FORWARD_TO_A_FIELD.test(only.getText());
}

/** DES-3 at class level: a class where half the methods or more (by default) only forward. */
export const passThroughClassesScan: CodeScan = {
  id: "DES-3",
  roles: [],
  blocking: true,
  run(code, repo, limits) {
    const scope = scopeOf("DES-3", code, repo);
    return productionFiles(code)
      .filter(scope.judges)
      .flatMap((file) => file.getClasses())
      .filter(scope.reports)
      .flatMap((classDeclaration) => {
        const methods = classDeclaration.getMethods().filter((method) => !method.isStatic() && method.getBody() !== undefined);
        const forwarding = methods.filter(onlyForwards);
        return methods.length >= limits["forwarding-class-methods-min"] && forwarding.length / methods.length >= limits["forwarding-methods-share-min"]
          ? [
              findingAt(code, classDeclaration, {
                blocking: true,
                message: `${String(forwarding.length)} of this class's ${String(methods.length)} methods only forward to a field (${forwarding.map((method) => method.getName()).join(", ")}). It adds a layer and hides nothing: let callers use the field's owner, or move real behaviour in`,
                fix: "deep-modules › Depth",
              }),
            ]
          : [];
      });
  },
};
