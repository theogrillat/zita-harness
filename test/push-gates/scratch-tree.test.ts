/**
 * The copy of the working tree the gates work on, made from temporary git
 * repos: the files git does not ignore, copied, and the folders
 * `.zita/stack.json` says packages are installed in, linked. zita names no
 * folder, package store or tool: the rules below read only what is on disk.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { withScratchTree } from "../../src/gates/scratch-tree.ts";
import { parseStack } from "../../src/stack.ts";
import { makeDir, write } from "../helpers.ts";
import { mapOf } from "../turn-end/fake-repo.ts";
import { fakeTools } from "../turn-end/fake-tools.ts";

/** A link at `path` under `root`, written as `target`. */
function link(root: string, path: string, target: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  symlinkSync(target, join(root, path));
}

/** A git repo with `.zita/` in `inside`, whose projects `web` and `api` list `installed`, each from its root. */
function repo(installed: { web?: string[]; api?: string[] }, inside = "") {
  const gitRoot = makeDir();
  execFileSync("git", ["-C", gitRoot, "init", "-q"]);
  const base = join(gitRoot, inside);
  const roles = { ...mapOf([{ name: "web", root: "web", roles: {} }, { name: "api", root: "api", roles: {} }]), base };
  const stack = parseStack(JSON.stringify({ version: 1, projects: { web: { installed: installed.web }, api: { installed: installed.api } } }), roles);
  write(gitRoot, ".gitignore", "node_modules\n.venv\n");
  write(base, "web/src/app.ts", "export const app = 1;\n");
  write(base, "packages/ui/index.ts", "export const ui = 1;\n");
  write(base, "api/app/main.py", "print(1)\n");
  return { gitRoot, base, tools: () => fakeTools({ roles, stack, base, gitRoot }) };
}

const isLink = (path: string) => lstatSync(path).isSymbolicLink();

describe("the copy of the working tree", () => {
  test("holds the folders the stack lists as installed, linked and not copied; a folder it does not list is not there, whatever its name", async () => {
    const { base, tools } = repo({ api: [".venv"] });
    write(base, "api/.venv/lib/site/pytest.py", "run = 1\n");
    write(base, "web/node_modules/left-pad/index.js", "module.exports = 1;\n");

    await withScratchTree(tools(), (tree) => {
      expect(readFileSync(join(tree.base, "api/app/main.py"), "utf8")).toBe("print(1)\n");
      // The package's files are the working tree's own: nothing was copied.
      expect(realpathSync(join(tree.base, "api/.venv/lib/site/pytest.py"))).toBe(join(base, "api/.venv/lib/site/pytest.py"));
      expect(isLink(join(tree.base, "api/.venv/lib"))).toBe(true);
      expect(existsSync(join(tree.base, "web/node_modules"))).toBe(false);
      return Promise.resolve();
    });
  });

  test("a link is copied as written, so a link to a package of the repo lands on the copy of that package, at any depth that holds links", async () => {
    const { base, tools } = repo({ web: ["node_modules"] });
    write(base, "web/node_modules/zod/index.js", "module.exports = 1;\n");
    link(base, "web/node_modules/ui", "../../packages/ui");
    link(base, "web/node_modules/@scope/ui", "../../../packages/ui");
    write(base, "web/node_modules/@scope/real/index.js", "module.exports = 2;\n");
    write(base, "web/node_modules/@types/node/index.d.ts", "export {};\n");

    await withScratchTree(tools(), (tree) => {
      const installed = join(tree.base, "web/node_modules");
      expect(readlinkSync(join(installed, "ui"))).toBe("../../packages/ui");
      expect(realpathSync(join(installed, "ui"))).toBe(join(tree.base, "packages/ui"));
      // A folder that holds links is made again, entry by entry.
      expect(isLink(join(installed, "@scope"))).toBe(false);
      expect(realpathSync(join(installed, "@scope/ui"))).toBe(join(tree.base, "packages/ui"));
      expect(realpathSync(join(installed, "@scope/real"))).toBe(join(base, "web/node_modules/@scope/real"));
      // A folder that holds none is linked whole.
      expect(readlinkSync(join(installed, "@types"))).toBe(join(base, "web/node_modules/@types"));
      expect(readlinkSync(join(installed, "zod"))).toBe(join(base, "web/node_modules/zod"));
      return Promise.resolve();
    });
  });

  test("at the top of an installed folder, an entry whose name starts with a dot is left out, unless it holds links or programs, or a link points into it", async () => {
    const { base, tools } = repo({ web: ["node_modules"] });
    // A tool's cache: the copy must not share it.
    write(base, "web/node_modules/.cache/state.json", "{}\n");
    write(base, "web/node_modules/.lock-state", "x\n");
    // A folder of links to the packages' programs.
    write(base, "web/node_modules/tool/run.js", "run();\n");
    link(base, "web/node_modules/.programs/tool", "../tool/run.js");
    // A folder of programs that start the packages, written as files.
    chmodSync(write(base, "web/node_modules/.shims/tool", "#!/bin/sh\n"), 0o755);
    // A store the packages are linked from.
    write(base, "web/node_modules/.store/zod@3/index.js", "module.exports = 1;\n");
    link(base, "web/node_modules/zod", ".store/zod@3");
    write(base, "web/node_modules/.store2/types@1/index.d.ts", "export {};\n");
    link(base, "web/node_modules/@types/node", "../.store2/types@1");

    await withScratchTree(tools(), (tree) => {
      const installed = join(tree.base, "web/node_modules");
      expect(existsSync(join(installed, ".cache"))).toBe(false);
      expect(existsSync(join(installed, ".lock-state"))).toBe(false);
      expect(readFileSync(join(installed, ".programs/tool"), "utf8")).toBe("run();\n");
      expect(realpathSync(join(installed, ".shims/tool"))).toBe(join(base, "web/node_modules/.shims/tool"));
      expect(readFileSync(join(installed, "zod/index.js"), "utf8")).toBe("module.exports = 1;\n");
      expect(readlinkSync(join(installed, ".store"))).toBe(join(base, "web/node_modules/.store"));
      expect(readFileSync(join(installed, "@types/node/index.d.ts"), "utf8")).toBe("export {};\n");
      return Promise.resolve();
    });
  });

  test("a store that one installed folder holds is kept when only the links of another installed folder point into it", async () => {
    // The folder at the top is listed first, and holds nothing but the store and a cache.
    const { base, tools } = repo({ web: ["../node_modules", "node_modules"] });
    write(base, "node_modules/.store/zod@3/index.js", "module.exports = 1;\n");
    write(base, "node_modules/.cache/state.json", "{}\n");
    link(base, "web/node_modules/zod", "../../node_modules/.store/zod@3");

    await withScratchTree(tools(), (tree) => {
      expect(readFileSync(join(tree.base, "web/node_modules/zod/index.js"), "utf8")).toBe("module.exports = 1;\n");
      expect(readlinkSync(join(tree.base, "node_modules/.store"))).toBe(join(base, "node_modules/.store"));
      expect(existsSync(join(tree.base, "node_modules/.cache"))).toBe(false);
      return Promise.resolve();
    });
  });

  test("a virtual environment works the same way: its programs are found in the copy, beside its own marker file and its packages", async () => {
    const { base, tools } = repo({ api: [".venv"] });
    write(base, "api/.venv/pyvenv.cfg", "home = /usr/bin\n");
    write(base, "api/.venv/bin/pytest", "#!/bin/sh\n");
    link(base, "api/.venv/bin/python", "/usr/bin/env");
    link(base, "api/.venv/bin/python3", "python");
    write(base, "api/.venv/lib/python3/site-packages/pytest/__init__.py", "");
    link(base, "api/.venv/lib64", "lib");

    await withScratchTree(tools(), (tree) => {
      const venv = join(tree.base, "api/.venv");
      expect(isLink(join(venv, "bin"))).toBe(false);
      expect(readlinkSync(join(venv, "bin/python"))).toBe("/usr/bin/env");
      expect(readlinkSync(join(venv, "bin/python3"))).toBe("python");
      expect(realpathSync(join(venv, "bin/pytest"))).toBe(join(base, "api/.venv/bin/pytest"));
      expect(readFileSync(join(venv, "pyvenv.cfg"), "utf8")).toBe("home = /usr/bin\n");
      expect(existsSync(join(venv, "lib64/python3/site-packages/pytest/__init__.py"))).toBe(true);
      return Promise.resolve();
    });
  });

  test("an installed folder that is itself a link is copied as the link; one that is not on this machine, or leaves the repo, is skipped", async () => {
    const { base, gitRoot, tools } = repo({ web: ["node_modules", "missing", "../../../outside"], api: [".venv"] }, "apps");
    const elsewhere = makeDir("zita-packages-");
    write(elsewhere, "zod/index.js", "module.exports = 1;\n");
    link(base, "web/node_modules", elsewhere);
    write(base, "api/.venv/pyvenv.cfg", "home = /usr/bin\n");

    await withScratchTree(tools(), (tree) => {
      expect(tree.base).toBe(join(tree.root, "apps"));
      expect(readlinkSync(join(tree.base, "web/node_modules"))).toBe(elsewhere);
      expect(existsSync(join(tree.base, "api/.venv/pyvenv.cfg"))).toBe(true);
      expect(existsSync(join(tree.base, "web/missing"))).toBe(false);
      return Promise.resolve();
    });
    expect(existsSync(join(gitRoot, "apps/web/node_modules/zod/index.js"))).toBe(true);
  });
});
