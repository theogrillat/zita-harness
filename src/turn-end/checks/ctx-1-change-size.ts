import { measured, type GitCheck } from "../findings.ts";
import type { Repo } from "../repo.ts";

/** Lockfiles a package manager writes. They are not written by hand, so they are not size. */
const LOCKFILES = new Set([
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "deno.lock",
  "Cargo.lock",
  "poetry.lock",
  "uv.lock",
  "Pipfile.lock",
  "Gemfile.lock",
  "composer.lock",
  "go.sum",
]);
/** Generated files, named `<name>.gen.<ext>` or `<name>.generated.<ext>`. */
const GENERATED = /\.(gen|generated)\.[^/]+$/;

function countsTowardSize(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return !LOCKFILES.has(name) && !GENERATED.test(name);
}

/** The ruler the other numbers are measured with. */
export function changeSize(repo: Repo): { files: number; lines: number } {
  const counted = repo.changedFiles.filter((file) => countsTowardSize(file.path));
  return {
    files: counted.length,
    lines: counted.reduce((sum, file) => sum + file.added + file.deleted, 0),
  };
}

export const changeSizeCheck: GitCheck = {
  id: "CTX-1",
  roles: [],
  run(repo) {
    const size = changeSize(repo);
    return [{ blocking: false, subject: measured("change", size.lines), message: `${String(size.lines)} lines changed in ${String(size.files)} files` }];
  },
};
