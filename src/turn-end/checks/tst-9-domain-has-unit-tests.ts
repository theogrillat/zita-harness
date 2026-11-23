import type { TurnEndCheck } from "../findings.ts";

/** An exported function in JavaScript or TypeScript: `export function f` or `export const f = (`. */
const EXPORTED_FUNCTION = /^export (?:async )?function\*? ?(\w+)|^export const (\w+) = (?:async )?(?:\(|\w+ =>|function\b)/gm;

function exportedFunctions(content: string): { name: string; line: number }[] {
  return [...content.matchAll(EXPORTED_FUNCTION)].flatMap((match) => {
    const name = match[1] ?? match[2];
    return name === undefined ? [] : [{ name, line: content.slice(0, match.index).split("\n").length }];
  });
}

function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/") + 1);
}

/** Every exported domain function is named in a test in the same folder. */
export const domainHasUnitTestsCheck: TurnEndCheck = {
  id: "TST-9",
  roles: ["domain", "test"],
  run(repo, layout) {
    const tests = repo.files.filter((path) => layout.plays(path, "test"));
    return repo.files
      .filter((path) => layout.plays(path, "domain") && !layout.plays(path, "test"))
      .flatMap((path) => {
        const namesInTestsBeside = new Set(
          tests.filter((test) => folderOf(test) === folderOf(path)).flatMap((test) => repo.read(test)?.match(/\w+/g) ?? []),
        );
        const content = repo.read(path);
        if (content === null) return [];
        return exportedFunctions(content)
          .filter(({ name }) => !namesInTestsBeside.has(name))
          .map(({ name, line }) => ({
            blocking: true,
            message: `domain function ${name} has no unit test beside it. The pure core is where fast, exact tests are cheapest: cover its rules there`,
            file: path,
            line,
            fix: "functional-core › Values in, values out",
          }));
      });
  },
};
