import { Node, SyntaxKind, type Type } from "ts-morph";
import type { Layout } from "../../turn-end/layout.ts";
import { type Code, type CodeScan, findingAt, productionFiles } from "../code.ts";
import { isInMatchPattern } from "../functions.ts";
import { scopeOf } from "../scope.ts";

/** Looks like a key, a path, a code or a format: no spaces, a separator inside, and `minLength` characters or more. */
function keyLike(minLength: number): RegExp {
  return new RegExp(`^(?=.*[_./:-])[A-Za-z0-9_./:@-]{${String(minLength)},}$`);
}

/** Strings that are not data: import paths, class names, and the keys of an object. */
function isIncidental(code: Code, literal: Node): boolean {
  const parent = literal.getParent();
  const call = literal.getFirstAncestorByKind(SyntaxKind.CallExpression);
  return (
    Node.isImportDeclaration(parent) ||
    Node.isExportDeclaration(parent) ||
    (Node.isPropertyAssignment(parent) && parent.getNameNode() === literal) ||
    literal.getFirstAncestorByKind(SyntaxKind.JsxAttribute) !== undefined ||
    (call !== undefined && code.settings.classNameCalls.includes(call.getExpression().getText()))
  );
}

/** A type that only admits the values written in it: a literal, or a union of them. */
function isClosedSet(type: Type): boolean {
  const members = type.isUnion() ? type.getUnionTypes() : [type];
  return members.every((member) => member.isLiteral() || member.isUndefined() || member.isNull());
}

const EQUALITY = new Set([SyntaxKind.EqualsEqualsEqualsToken, SyntaxKind.ExclamationEqualsEqualsToken]);

/** The type a literal is held to: what it is assigned to, switched on or compared with. */
function typeItIsHeldTo(literal: Node): Type | undefined {
  const parent = literal.getParent();
  if (Node.isCaseClause(parent)) return parent.getFirstAncestorByKind(SyntaxKind.SwitchStatement)?.getExpression().getType();
  if (Node.isBinaryExpression(parent) && EQUALITY.has(parent.getOperatorToken().getKind())) {
    const other = parent.getLeft() === literal ? parent.getRight() : parent.getLeft();
    return other.getType();
  }
  return Node.isExpression(literal) ? literal.getContextualType() : undefined;
}

/**
 * A string the compiler already checks: one written in a type, or a value held
 * to a closed set of literals. Its spelling cannot drift from the other side,
 * because the build fails when it does, so it has no second home to give up.
 */
function isCheckedByTheCompiler(code: Code, literal: Node): boolean {
  if (Node.isLiteralTypeNode(literal.getParent()) || isInMatchPattern(literal, new Set(code.settings.matchCalls))) return true;
  const type = typeItIsHeldTo(literal);
  return type !== undefined && isClosedSet(type);
}

/**
 * The zone a file is in, as one comparable value: each feature is its own
 * zone; otherwise the project's registry, core or platform code.
 */
function zoneKey(layout: Layout, path: string): string {
  const place = layout.placeOf(path);
  if (place.roles.has("feature") && place.feature !== null) return `feature:${place.project ?? ""}:${place.feature}`;
  const zone = (["registry", "core", "platform"] as const).find((role) => place.roles.has(role)) ?? "other";
  return `${zone}:${place.project ?? ""}`;
}

/**
 * A key, path or format written out in two zones. Each side has to know the
 * same spelling, and nothing fails when one of them changes it. Only a
 * literal on a line this change added is reported, once per spelling: a pair
 * nobody touched is not the change's to fix.
 */
export const oneHomePerFormatScan: CodeScan = {
  id: "DES-12",
  roles: [],
  blocking: true,
  run(code, repo, limits) {
    const scope = scopeOf("DES-12", code, repo);
    const keyLikeText = keyLike(limits["format-literal-length-min"]);
    const literals = productionFiles(code)
      .filter(scope.judges)
      .toSorted((first, second) => code.pathOf(first).localeCompare(code.pathOf(second)))
      .flatMap((file) => [...file.getDescendantsOfKind(SyntaxKind.StringLiteral), ...file.getDescendantsOfKind(SyntaxKind.NoSubstitutionTemplateLiteral)])
      .filter((literal) => keyLikeText.test(literal.getLiteralText()) && !isIncidental(code, literal) && !isCheckedByTheCompiler(code, literal));
    const bySpelling = Map.groupBy(literals, (literal) => literal.getLiteralText());
    const zoneOf = (literal: Node): string => zoneKey(code.layout, code.pathOf(literal));
    return [...bySpelling].flatMap(([text, written]) => {
      const reported = written.find((literal) => scope.reports(literal) && written.some((other) => zoneOf(other) !== zoneOf(literal)));
      const elsewhere = written.find((other) => reported !== undefined && zoneOf(other) !== zoneOf(reported));
      return reported === undefined || elsewhere === undefined
        ? []
        : [
            findingAt(code, reported, {
              blocking: true,
              message: `"${text}" is also written out in ${code.pathOf(elsewhere)}:${String(elsewhere.getStartLineNumber())}. A key or format has one home: export it once, from the wire types when both sides of the wire use it, and import it here`,
              fix: "deep-modules › Pull complexity down",
            }),
          ];
    });
  },
};
