import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

/** A throwaway directory, resolved through symlinks (macOS /var → /private/var). */
export function makeDir(prefix = "zita-"): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

/** A throwaway git repository with no commits. */
export function makeRepo(): string {
  const root = makeDir();
  execFileSync("git", ["-C", root, "init", "-q"], { stdio: "ignore" });
  return root;
}

export function write(root: string, path: string, content: string): string {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

/** Every file under `root` with its modification time, `.git/` excluded. */
export function listFiles(root: string): Record<string, number> {
  const files: Record<string, number> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== ".git") walk(path);
      } else files[relative(root, path)] = statSync(path).mtimeMs;
    }
  };
  walk(root);
  return files;
}
