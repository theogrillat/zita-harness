import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import zita, { CLOSED_MESSAGE, OPENED_MESSAGE } from "../src/index.ts";
import { loadExtension, makeContext, makeDir, makeRepo, write } from "./helpers.ts";

/** A repo with a valid `.zita/` holding one rules file. */
function zitaRepo(): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}\n');
  write(root, ".zita/rules/no-any.json", "{}\n");
  write(root, "src/app.ts", "export {};\n");
  return root;
}

const call = (toolName: string, input: Record<string, unknown>) => ({
  type: "tool_call",
  toolCallId: `call-${toolName}`,
  toolName,
  input,
});

/** The three calls the ticket names: a read, an edit and a shell command, each naming `.zita/`. */
const callsNamingZita = [
  call("read", { path: ".zita/rules/no-any.json" }),
  call("edit", { path: ".zita/zita.json", edits: [{ oldText: "1", newText: "2" }] }),
  call("bash", { command: "cat .zita/rules/no-any.json | head" }),
];

type Result = { block?: boolean; reason?: string } | undefined;

describe("the agent is kept out of .zita/", () => {
  test("a read, an edit and a shell command naming .zita/ are refused with zita's message", async () => {
    const root = zitaRepo();
    const { emit } = loadExtension(zita);
    const ctx = makeContext(root);

    for (const event of callsNamingZita) {
      const result = (await emit("tool_call", event, ctx)) as Result;
      expect(result?.block, event.toolName).toBe(true);
      expect(result?.reason).toMatch(/^Refused: ".zita\/.*" is inside \.zita\/, which zita keeps closed to the agent\./);
      expect(result?.reason).toContain("load the skill the finding names and follow it");
      expect(result?.reason).toContain("If a finding looks wrong, dispute it and say why.");
    }
    expect((await emit("tool_call", callsNamingZita[0], ctx)) as Result).toEqual({
      block: true,
      reason: [
        'Refused: ".zita/rules/no-any.json" is inside .zita/, which zita keeps closed to the agent.',
        "Work from the skills, not from the checks: load the skill the finding names and follow it.",
        "If a finding looks wrong, dispute it and say why.",
        "Do not look for another way into .zita/.",
      ].join("\n"),
    });
    expect(ctx.notifications).toEqual([]);
  });

  test("calls that do not name .zita/ pass", async () => {
    const root = zitaRepo();
    const { emit } = loadExtension(zita);
    const ctx = makeContext(root);

    for (const event of [
      call("read", { path: "src/app.ts" }),
      call("bash", { command: "npm test && git status" }),
      call("grep", { pattern: "zita", path: "src" }),
      call("find", { pattern: "*.ts", path: "**/*.ts" }),
    ]) {
      expect(await emit("tool_call", event, ctx), event.toolName).toBeUndefined();
    }
  });

  test("the guard covers every tool, globs, a cd, nested .zita/ and a link into it", async () => {
    const root = zitaRepo();
    write(root, "packages/app/.zita/zita.json", '{"version":1}');
    symlinkSync(join(root, ".zita/rules"), join(root, "rules-link"));
    const { emit } = loadExtension(zita);
    const sub = join(root, "src");
    const ctx = makeContext(sub);

    for (const event of [
      call("some_extension_tool", { filePath: "../.zita/zita.json" }),
      call("write", { path: join(root, ".zita/new.json"), content: "{}" }),
      call("ls", { path: "..", paths: ["../.zita"] }),
      call("find", { pattern: "x", path: "../.zita/**/*.json" }),
      call("bash", { command: `cd ${root} && ls .zita` }),
      call("bash", { command: "cd .. && git show HEAD:.zita/zita.json" }),
      call("codemode", { code: 'return await tools.read({ path: "../.zita/zita.json" })' }),
      call("read", { path: "../packages/app/.zita/zita.json" }),
      call("read", { path: "../.ZITA/zita.json" }),
      call("read", { path: "../rules-link/no-any.json" }),
      call("subagents", { tasks: [{ cwd: join(root, ".zita") }] }),
    ]) {
      const result = (await emit("tool_call", event, ctx)) as Result;
      expect(result?.block, JSON.stringify(event.input)).toBe(true);
    }
  });

  test("with no .zita/ in the repo nothing is refused", async () => {
    const root = makeRepo();
    const { emit } = loadExtension(zita);
    expect(await emit("tool_call", call("read", { path: ".zita/zita.json" }), makeContext(root))).toBeUndefined();
  });

  test("an invalid .zita/ is still closed", async () => {
    const root = makeRepo();
    mkdirSync(join(root, ".zita"));
    write(root, ".zita/rules.json", "{}");
    const { emit } = loadExtension(zita);
    const result = (await emit("tool_call", call("read", { path: ".zita/rules.json" }), makeContext(root))) as Result;
    expect(result?.block).toBe(true);
  });

  test("known limit: a search over the whole repo is not refused", async () => {
    const root = zitaRepo();
    const { emit } = loadExtension(zita);
    expect(await emit("tool_call", call("bash", { command: "rg -n any ." }), makeContext(root))).toBeUndefined();
  });
});

describe("the developer opens and closes .zita/ for the session", () => {
  test("after /zita unlock the calls pass; after /zita lock they are refused again", async () => {
    const root = zitaRepo();
    const { emit, commands } = loadExtension(zita);
    const ctx = makeContext(root);

    await commands.get("zita")!("unlock", ctx);
    expect(ctx.notifications).toEqual([{ message: OPENED_MESSAGE, level: "warning" }]);
    for (const event of callsNamingZita) expect(await emit("tool_call", event, ctx), event.toolName).toBeUndefined();

    await commands.get("zita")!("lock", ctx);
    expect(ctx.notifications[1]).toEqual({ message: CLOSED_MESSAGE, level: "info" });
    for (const event of callsNamingZita) expect(((await emit("tool_call", event, ctx)) as Result)?.block).toBe(true);
  });

  test("the unlock message says not to go on to product work in this session", () => {
    expect(OPENED_MESSAGE).toContain("for this session");
    expect(OPENED_MESSAGE).toContain("Start a new session for product work");
  });

  test("an unlock holds for its own session only, and ends with it", async () => {
    const root = zitaRepo();
    const { emit, commands } = loadExtension(zita);
    const first = makeContext(root, "first");
    const second = makeContext(root, "second");
    const read = callsNamingZita[0];

    await commands.get("zita")!("unlock", first);
    expect(await emit("tool_call", read, first)).toBeUndefined();
    expect(((await emit("tool_call", read, second)) as Result)?.block).toBe(true);

    await emit("session_shutdown", { type: "session_shutdown", reason: "new" }, first);
    expect(((await emit("tool_call", read, first)) as Result)?.block).toBe(true);
  });

  test("an unknown argument opens nothing and shows the usage", async () => {
    const root = zitaRepo();
    const { emit, commands } = loadExtension(zita);
    const ctx = makeContext(root);
    await commands.get("zita")!("open", ctx);
    expect(ctx.notifications).toEqual([
      { message: 'Unknown /zita argument "open". Usage: /zita [status | zones | zone | unlock | lock | align-harness | onboarding | findings | report | disputes | baseline | toggle | clear | feed | stats]', level: "error" },
    ]);
    expect(((await emit("tool_call", callsNamingZita[0], ctx)) as Result)?.block).toBe(true);
  });
});

describe("/zita align-harness", () => {
  test("opens .zita/ for the session and starts the skill", async () => {
    const root = zitaRepo();
    const { emit, commands, sent } = loadExtension(zita);
    const ctx = makeContext(root);

    await commands.get("zita")!("align-harness", ctx);
    expect(ctx.notifications).toEqual([{ message: OPENED_MESSAGE, level: "warning" }]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.content).toMatch(/^<skill name="align-harness" location="[^"]+\/skills\/align-harness\/SKILL\.md">\n/);
    expect(sent[0]!.options).toBeUndefined();
    for (const event of callsNamingZita) expect(await emit("tool_call", event, ctx), event.toolName).toBeUndefined();
  });

  test("passes its arguments to the skill, and queues it while the agent is busy", async () => {
    const root = zitaRepo();
    const { commands, sent } = loadExtension(zita);
    await commands.get("zita")!("align-harness  role map", makeContext(root, "s", false));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.content).toContain("</skill>\n\nStart the alignment of this repo. The developer adds: role map\n");
    expect(sent[0]!.options).toEqual({ deliverAs: "followUp" });
  });

  test("outside a git repo, opens nothing and starts nothing", async () => {
    const dir = makeDir();
    const { emit, commands, sent } = loadExtension(zita);
    const ctx = makeContext(dir);
    await commands.get("zita")!("align-harness", ctx);
    expect(sent).toEqual([]);
    expect(ctx.notifications).toEqual([
      { message: `align-harness was not started: ${dir} is not inside a git repo, so there is nowhere to put .zita/.`, level: "error" },
    ]);
    write(dir, ".zita/zita.json", '{"version":1}');
    expect(((await emit("tool_call", callsNamingZita[1], ctx)) as Result)?.block).toBe(true);
  });
});

test("nothing the agent can call opens .zita/", async () => {
  const root = zitaRepo();
  const { calls, emit } = loadExtension(zita);
  const ctx = makeContext(root);

  // zita gives the agent no tool, and no event the agent can cause opens it.
  // (A tool renderer only draws tool results.)
  expect(calls.some((name) => name.startsWith("registerTool") && name !== "registerToolRenderer")).toBe(false);
  for (const attempt of [
    call("bash", { command: "pi /zita unlock" }),
    call("bash", { command: "echo /zita unlock" }),
    call("write", { path: "notes.md", content: "/zita unlock" }),
  ]) {
    await emit("tool_call", attempt, ctx);
  }
  await emit("input", { type: "input", text: "/zita unlock", source: "extension" }, ctx);
  for (const event of callsNamingZita) expect(((await emit("tool_call", event, ctx)) as Result)?.block).toBe(true);
});
