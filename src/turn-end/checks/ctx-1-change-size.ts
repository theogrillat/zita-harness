import { measured, type StackCheck } from "../findings.ts";
import type { Repo } from "../repo.ts";
import { isLockfile, settingOff, type Stack } from "../../stack.ts";

/**
 * The ruler the other numbers are measured with. The lockfiles
 * `.zita/stack.json` lists are left out: a package manager writes them, so
 * they are not size. Generated and built files never reach the change: the
 * role map's `unread` list leaves them out.
 */
export function changeSize(repo: Repo, stack: Stack): { files: number; lines: number } {
  const counted = repo.changedFiles.filter((file) => !isLockfile(stack, file.path));
  return {
    files: counted.length,
    lines: counted.reduce((sum, file) => sum + file.added + file.deleted, 0),
  };
}

/** Off while `files.lockfiles` is not set: zita knows no lockfile by its name, and an empty list says the repo has none. */
export const changeSizeCheck: StackCheck = {
  id: "CTX-1",
  roles: [],
  unavailable({ stack }) {
    return Promise.resolve(stack.files.lockfiles === null ? settingOff(stack, "files.lockfiles") : null);
  },
  run(repo, _layout, { stack }) {
    const size = changeSize(repo, stack);
    return [{ blocking: false, subject: measured("change", size.lines), message: `${String(size.lines)} lines changed in ${String(size.files)} files` }];
  },
};
