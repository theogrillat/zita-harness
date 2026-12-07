import { type BindingElement, Node, type ParameterDeclaration } from "ts-morph";
import { type CodeScan, findingAt, namesWithin, productionFiles } from "../code.ts";
import { calledFunction, type FunctionLike, functionNamed, functionsIn, isFunctionLike, nameOf } from "../functions.ts";
import { scopeOf } from "../scope.ts";

type Binding = ParameterDeclaration | BindingElement;

/** The plain names a function receives: its parameters, and the properties it destructures from one. */
function bindingsOf(fn: FunctionLike): Binding[] {
  return fn
    .getParameters()
    .flatMap((parameter): Binding[] => {
      const name = parameter.getNameNode();
      return Node.isObjectBindingPattern(name) ? name.getElements() : [parameter];
    })
    .filter((binding) => Node.isIdentifier(binding.getNameNode()));
}

/** The property a destructured binding reads: `{ id: sessionId }` reads id. */
function propertyOf(binding: Binding): string {
  return Node.isBindingElement(binding) ? (binding.getPropertyNameNode()?.getText() ?? binding.getName()) : binding.getName();
}

/** The binding that receives a value passed as a call argument or a JSX prop. */
function receiverOf(use: Node): Binding | null {
  const parent = use.getParent();
  if (Node.isCallExpression(parent)) {
    const index = parent.getArguments().indexOf(use);
    const parameter = calledFunction(parent)?.getParameters()[index];
    return parameter !== undefined && Node.isIdentifier(parameter.getNameNode()) ? parameter : null;
  }
  const attribute = parent?.getParent();
  if (Node.isJsxExpression(parent) && Node.isJsxAttribute(attribute)) {
    const element = attribute.getParent().getParent();
    const component = Node.isJsxOpeningElement(element) || Node.isJsxSelfClosingElement(element) ? functionNamed(element.getTagNameNode()) : null;
    const prop = attribute.getNameNode().getText();
    return component === null ? null : (bindingsOf(component).find((binding) => propertyOf(binding) === prop) ?? null);
  }
  return null;
}

/**
 * Every place a function reads one of its bindings. Asking the compiler for
 * references would also return the property the binding was destructured
 * from, so this looks for the name inside the function that owns it.
 */
function usesOf(binding: Binding): Node[] {
  const name = binding.getNameNode();
  const owner = binding.getFirstAncestor(isFunctionLike);
  if (owner === undefined) return [];
  return namesWithin(owner, name.getText()).filter(
    (identifier) =>
      identifier !== name &&
      (Node.isShorthandPropertyAssignment(identifier.getParent()) || identifier.getSymbol()?.getDeclarations().includes(binding) === true),
  );
}

/** Where each binding asked about goes: chains that meet follow the same receivers. Keyed by the binding's node, so it goes with its program. */
const handedOn = new WeakMap<Binding, Binding | null>();

/** Where a binding goes when its one and only use is to be handed on. */
function handedTo(binding: Binding): Binding | null {
  const known = handedOn.get(binding);
  if (known !== undefined) return known;
  const uses = usesOf(binding);
  const [onlyUse] = uses;
  const receiver = uses.length === 1 && onlyUse !== undefined ? receiverOf(onlyUse) : null;
  handedOn.set(binding, receiver);
  return receiver;
}

/** The functions a value passes through untouched, starting at a binding: `maxChain` at most. */
function chainFrom(binding: Binding, maxChain: number): Binding[] {
  const chain: Binding[] = [];
  let next: Binding | null = binding;
  while (next !== null && chain.length < maxChain && !chain.includes(next)) {
    const receiver = handedTo(next);
    if (receiver === null) break;
    chain.push(next);
    next = receiver;
  }
  return chain;
}

function ownerName(binding: Binding): string {
  const owner = binding.getFirstAncestor(isFunctionLike);
  return owner === undefined ? "anonymous" : (nameOf(owner) ?? "anonymous");
}

/** A binding as one value that holds across programs: a file read by two programs has two copies of it. */
function placeOf(binding: Binding): string {
  return `${binding.getSourceFile().getFilePath()}:${String(binding.getStart())}`;
}

export const passThroughValuesScan: CodeScan = {
  id: "DES-4",
  roles: [],
  blocking: true,
  run(code, repo, limits) {
    const scope = scopeOf("DES-4", code, repo);
    const chains = productionFiles(code)
      .filter(scope.judges)
      .flatMap(functionsIn)
      .flatMap(bindingsOf)
      .map((binding) => chainFrom(binding, limits["pass-through-chain-max"]))
      .filter((chain) => chain.length > 0 && chain.length >= limits["pass-through-functions-min"]);
    const continued = new Set(chains.flatMap((chain) => chain.slice(1).map(placeOf)));
    return chains.flatMap((chain) => {
      const [start] = chain;
      return start === undefined || continued.has(placeOf(start)) || !scope.reports(start)
        ? []
        : [
            findingAt(code, start, {
              blocking: true,
              message: `${start.getName()} is handed on unchanged through ${String(chain.length)} functions (${chain.map(ownerName).join(" → ")}) that never use it. Each one must know about a value it does not need: read it where it is used, from shared state or a dependency, or pass down the result instead`,
              fix: "deep-modules › Pull complexity down",
            }),
          ];
    });
  },
};
