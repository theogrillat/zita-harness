import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import zita from "../src/index.ts";
import { listFiles, makeDir, makeRepo, write } from "./helpers.ts";

type Handler = (args: string, ctx: unknown) => Promise<void>;

/**
 * Session seam: a stand-in for pi's ExtensionAPI that records every call the
 * extension makes, so a test can assert what is registered and nothing else.
 */
function loadZita() {
  const calls: string[] = [];
  const commands = new Map<string, Handler>();
  const api = new Proxy(
    {},
    {
      get: (_target, method: string) =>
        (...args: unknown[]) => {
          calls.push(method === "registerCommand" ? `registerCommand:${String(args[0])}` : method);
          if (method === "registerCommand") commands.set(args[0] as string, (args[1] as { handler: Handler }).handler);
        },
    },
  );
  zita(api as never);
  return { calls, commands };
}

async function runZita(cwd: string) {
  const { commands } = loadZita();
  const notifications: { message: string; level: string }[] = [];
  const ctx = {
    cwd,
    hasUI: true,
    ui: { notify: (message: string, level: string) => notifications.push({ message, level }) },
  };
  await commands.get("zita")!("", ctx);
  expect(notifications).toHaveLength(1);
  return notifications[0]!;
}

test("registers /zita and nothing else", () => {
  expect(loadZita().calls).toEqual(["registerCommand:zita"]);
});

describe("/zita", () => {
  test("reports off outside a git repo", async () => {
    const dir = makeDir();
    mkdirSync(join(dir, ".zita"));
    const { message, level } = await runZita(dir);
    expect(level).toBe("info");
    expect(message).toBe(`zita is off: ${dir} is not inside a git repo.`);
  });

  test("reports off in a repo with no .zita/", async () => {
    const root = makeRepo();
    const before = listFiles(root);
    const { message, level } = await runZita(root);
    expect(level).toBe("info");
    expect(message).toMatch(/^zita is off: no \.zita\/ directory/);
    expect(message).toContain(root);
    expect(listFiles(root)).toEqual(before);
  });

  test("names the .zita/ it found in a repo with a valid one", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{ "version": 1 }\n');
    const before = listFiles(root);
    const { message, level } = await runZita(root);
    expect(level).toBe("info");
    expect(message).toBe(`zita is active: using ${join(root, ".zita")}`);
    expect(listFiles(root)).toEqual(before);
  });

  test("finds .zita/ above the working directory; the nearest wins", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, "packages/app/.zita/zita.json", '{"version":1}');
    const deep = join(root, "packages/app/src/lib");
    mkdirSync(deep, { recursive: true });
    expect((await runZita(deep)).message).toBe(`zita is active: using ${join(root, "packages/app/.zita")}`);

    const other = join(root, "packages/other");
    mkdirSync(other, { recursive: true });
    expect((await runZita(other)).message).toBe(`zita is active: using ${join(root, ".zita")}`);
  });

  test("does not look above the git root", async () => {
    const outer = makeDir();
    write(outer, ".zita/zita.json", '{"version":1}');
    const root = join(outer, "repo");
    mkdirSync(join(root, ".git"), { recursive: true });
    expect((await runZita(root)).message).toMatch(/^zita is off: no \.zita\/ directory/);
  });

  test("treats a .git file (worktree or submodule) as the git root", async () => {
    const root = makeDir();
    write(root, ".git", "gitdir: /elsewhere\n");
    write(root, ".zita/zita.json", '{"version":1}');
    expect((await runZita(root)).message).toBe(`zita is active: using ${join(root, ".zita")}`);
  });

  test.each([
    ["missing", null, "missing"],
    ["not JSON", "{ version: 1", "not valid JSON"],
    ["wrong version", '{"version": 2}', "version: Invalid input: expected 1"],
    ["no version", "{}", "version:"],
    ["unknown key", '{"version": 1, "extra": true}', 'Unrecognized key: "extra"'],
    ["not an object", "[1]", "(root):"],
  ])("turns off and names the file and problem when zita.json is %s", async (_case, content, problem) => {
    const root = makeRepo();
    if (content === null) mkdirSync(join(root, ".zita"));
    else write(root, ".zita/zita.json", content);
    const { message, level } = await runZita(root);
    expect(level).toBe("error");
    expect(message).toContain(`zita is off: ${join(root, ".zita/zita.json")} is invalid: `);
    expect(message).toContain(problem);
  });

  test("prints to stdout when there is no UI", async () => {
    const { commands } = loadZita();
    const root = makeRepo();
    const written: string[] = [];
    const original = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string) => {
      written.push(chunk);
      return true;
    }) as typeof process.stdout.write;
    try {
      await commands.get("zita")!("", { cwd: root, hasUI: false });
    } finally {
      process.stdout.write = original;
    }
    expect(written.join("")).toMatch(/^zita is off: no \.zita\/ directory/);
  });
});
