import { Node, type SourceFile, SyntaxKind } from "ts-morph";
import { type Code, isShared } from "../../code-scans/code.ts";
import { changedProductionFiles, excerpt } from "../evidence.ts";
import type { Candidate, JudgedCheck } from "../judge.ts";
import { named } from "../../turn-end/findings.ts";

const MAX_WORDS_LISTED = 5;

/** The kinds of node that give a name to something of the file's own. */
const DECLARATIONS = new Set([
  SyntaxKind.VariableDeclaration,
  SyntaxKind.BindingElement,
  SyntaxKind.Parameter,
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.ClassDeclaration,
  SyntaxKind.InterfaceDeclaration,
  SyntaxKind.TypeAliasDeclaration,
  SyntaxKind.EnumDeclaration,
  SyntaxKind.EnumMember,
  SyntaxKind.PropertySignature,
  SyntaxKind.PropertyDeclaration,
  SyntaxKind.PropertyAssignment,
  SyntaxKind.ShorthandPropertyAssignment,
  SyntaxKind.MethodSignature,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.GetAccessor,
  SyntaxKind.SetAccessor,
]);

function isDeclaredName(name: Node): boolean {
  const parent = name.getParent();
  return (
    parent !== undefined &&
    DECLARATIONS.has(parent.getKind()) &&
    (Node.isNamed(parent) || Node.isNameable(parent) || Node.isPropertyNamed(parent) || Node.isBindingNamed(parent)) &&
    parent.getNameNode() === name
  );
}

function isModulePath(text: Node): boolean {
  const parent = text.getParent();
  return Node.isImportDeclaration(parent) || Node.isExportDeclaration(parent);
}

/**
 * The words a file chose itself: the names it gives its own things and the
 * texts it writes out. A name it imports and uses is someone else's word, and
 * a comment is not code.
 */
function ownWords(file: SourceFile): Node[] {
  return [
    ...file.getDescendantsOfKind(SyntaxKind.Identifier).filter(isDeclaredName),
    ...[...file.getDescendantsOfKind(SyntaxKind.StringLiteral), ...file.getDescendantsOfKind(SyntaxKind.NoSubstitutionTemplateLiteral)].filter(
      (text) => !isModulePath(text),
    ),
  ];
}

/** "session-list" also appears in code as sessionList and SessionList. */
function squashed(text: string): string {
  return text.replaceAll(/[-_]/g, "").toLowerCase();
}

/**
 * Code every feature may use: core or platform. A file that also plays a
 * feature, a registry or a feature's wire types knows its features by design.
 */
function isSharedCode(code: Code, path: string): boolean {
  return isShared(code, path) && !(["feature", "registry", "wire-types"] as const).some((role) => code.layout.plays(path, role));
}

const CRITERION = (feature: string): string =>
  `General stays general. The file shown is shared code: any feature may use it. One feature of this app is named "${feature}", and the file uses that word. It is a violation when the file knows about that feature in particular: it has a special case, an option, a name or a text that only makes sense for that one feature, so that changing or deleting the feature would force a change here. It is not a violation when the word is a general term, or the vocabulary of an outside service or library the file wraps (an SDK that has its own "${feature}", a browser API), even though a feature has the same name.`;

/**
 * DES-19: a shared file the change touched whose own words contain a
 * feature's name. Whether the word means the feature, or something general
 * that shares its name, is for the judge: a search for the word cannot tell.
 * Old shared files are left alone, as judged checks stay out of the baseline.
 */
export const featureInSharedCodeCheck: JudgedCheck = {
  id: "DES-19",
  roles: ["feature"],
  candidates(code, repo) {
    const features = code.layout.featureNames(repo.files);
    return changedProductionFiles(code, repo)
      .filter((file) => isSharedCode(code, code.pathOf(file)))
      .toSorted((first, second) => code.pathOf(first).localeCompare(code.pathOf(second)))
      .flatMap((file) => {
        const path = code.pathOf(file);
        const words = ownWords(file);
        return features.flatMap((feature): Candidate[] => {
          const hits = words.filter((word) => squashed(word.getText()).includes(squashed(feature)));
          const [first] = hits;
          if (first === undefined) return [];
          const listed = [...new Set(hits.map((hit) => hit.getText()))].slice(0, MAX_WORDS_LISTED).join(", ");
          return [
            {
              summary: `shared code names the feature "${feature}" (${listed})`,
              criterion: CRITERION(feature),
              evidence: excerpt(`Shared file, ${path}`, file),
              file: path,
              line: first.getStartLineNumber(),
              subject: named(feature),
              fix: "deep-modules › General stays general",
            },
          ];
        });
      });
  },
};
