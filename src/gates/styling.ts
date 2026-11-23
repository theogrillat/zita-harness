import { Node, type SourceFile } from "ts-morph";

/** JSX attributes whose value is how a thing looks, not what it does. */
const STYLING_ATTRIBUTES = new Set(["className", "style"]);
const STYLE_TYPE = /\bCSSProperties\b/;

function isStyleType(type: Node | undefined): boolean {
  return type !== undefined && STYLE_TYPE.test(type.getText());
}

/** A node whose whole value is styling: a class name, or a style object. */
function isStyling(node: Node, classNameCalls: ReadonlySet<string>): boolean {
  if (Node.isJsxAttribute(node)) return STYLING_ATTRIBUTES.has(node.getNameNode().getText());
  if (Node.isCallExpression(node)) return classNameCalls.has(node.getExpression().getText());
  if (Node.isFunctionDeclaration(node) || Node.isFunctionExpression(node) || Node.isArrowFunction(node) || Node.isMethodDeclaration(node))
    return isStyleType(node.getReturnTypeNode());
  if (Node.isVariableDeclaration(node)) return isStyleType(node.getTypeNode());
  return false;
}

/**
 * Whether the code at a line and column (both starting at 1) only says how
 * something looks: it sits in a `className` or `style` attribute, in a call
 * the repo names as building a class name (`classNameCalls` in `zita.json`),
 * or in code typed `CSSProperties`. A test that would notice a change there
 * has to read classes or styles, which tests do not do.
 */
export function isStylingAt(file: SourceFile, line: number, column: number, classNameCalls: ReadonlySet<string>): boolean {
  const position = file.compilerNode.getPositionOfLineAndCharacter(line - 1, column - 1);
  const node = file.getDescendantAtPos(position);
  return node !== undefined && [node, ...node.getAncestors()].some((at) => isStyling(at, classNameCalls));
}
