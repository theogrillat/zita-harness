import { basename } from "node:path";
import { named, type GitCheck } from "../findings.ts";

/** A file named after nothing: its name, up to the first dot, is one of these. */
const VAGUE_FILE = /(^|\/)(utils?|helpers?|misc|shared|stuff|common)\.[^/]+$/;

/** Every file that plays a role and is named after nothing. */
export const vagueFileNamesCheck: GitCheck = {
  id: "DES-20",
  roles: [],
  run(repo, layout) {
    return repo.files
      .filter((path) => VAGUE_FILE.test(path) && layout.playsAnyRole(path))
      .map((file) => ({
        blocking: true,
        subject: named(basename(file)),
        message: "a file with this name collects unrelated functions. Name each file after the one job its code does",
        file,
        fix: "deep-modules › Names that explain",
      }));
  },
};
