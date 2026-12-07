import { readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { closedList, parseClosed } from "../src/closed-paths.ts";
import { zitaWith } from "../src/index.ts";
import { allApplied, listFiles, loadExtension, makeContext, makeDir, makeRepo, write, writeRoles, writeZitaHooks } from "./helpers.ts";

/** zita with no reviewer, so a session start runs none. */
const zita = zitaWith({ reviewers: [] });

beforeEach(() => {
  vi.stubEnv("ZITA_HOME", makeDir("zita-home-"));
  vi.stubEnv("TYPESAFE_API_KEY", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** A context that can start and end a session: what the reviewers read at session start, besides what `makeContext` gives. */
function sessionContext(cwd: string) {
  const base = makeContext(cwd);
  return {
    ...base,
    mode: "rpc",
    model: { provider: "fake", id: "model" },
    modelRegistry: { streamSimple: () => undefined },
    sessionManager: {
      ...base.sessionManager,
      getHeader: () => ({ id: "session-1" }),
      getEntries: () => [],
      getBranch: () => [],
      getLeafId: () => null,
    },
    ui: { ...base.ui, setWidget: () => undefined, custom: () => Promise.resolve() },
  };
}

/** The repo's own rules a zita session closes: a plain glob, a folder, and two the refusal names a zita skill for. */
const CLOSED = [
  "docs/rules/backend.md",
  "docs/rules/learnings/**",
  { path: "docs/rules/testing.md", skill: "testing" },
  { path: ".claude/skills/rules-retrospective/**", skill: "skills-retrospective" },
];

/** A repo with zita on, its own agent rules, and `closed` as given in `.zita/zita.json` (left out when null). */
function repoWithRules(closed: unknown = CLOSED): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", JSON.stringify(closed === null ? { version: 1 } : { version: 1, closed }));
  write(root, "CLAUDE.md", "Read docs/rules/backend.md before any backend change.\n");
  write(root, "docs/rules/backend.md", "# Backend rules\n");
  write(root, "docs/rules/testing.md", "# Testing rules\n");
  write(root, "docs/rules/artifacts.md", "# Artifacts\n");
  write(root, "docs/rules/learnings/README.md", "# Learnings\n");
  write(root, "docs/rules/learnings/one.md", "a learning\n");
  write(root, ".claude/skills/rules-retrospective/SKILL.md", "---\nname: rules-retrospective\n---\n");
  write(root, "src/app.ts", "export {};\n");
  return root;
}

const call = (toolName: string, input: Record<string, unknown>) => ({ type: "tool_call", toolCallId: `call-${toolName}`, toolName, input });

/** The four calls the ticket names on one closed file: a read, an edit, a grep and a bash `cat`. */
const callsOn = (file: string) => [
  call("read", { path: file }),
  call("edit", { path: file, edits: [{ oldText: "#", newText: "##" }] }),
  call("grep", { pattern: "rules", path: file }),
  call("bash", { command: `cat ${file} | head` }),
];

type Result = { block?: boolean; reason?: string } | undefined;

const PLAIN_REFUSAL = [
  'Refused: "docs/rules/backend.md" is closed in zita sessions: this repo replaced it with zita\'s skills.',
  "Follow the zita skills you were given instead.",
  "Do not look for another way to read it.",
].join("\n");

describe("the paths a repo closes are refused to the agent", () => {
  test("a read, an edit, a grep and a bash cat of a closed file are refused with the message", async () => {
    const root = repoWithRules();
    const { emit } = loadExtension(zita);
    const ctx = makeContext(root);
    for (const event of callsOn("docs/rules/backend.md")) {
      expect((await emit("tool_call", event, ctx)) as Result, event.toolName).toEqual({ block: true, reason: PLAIN_REFUSAL });
    }
    expect(ctx.notifications).toEqual([]);
  });

  test("files outside the list pass", async () => {
    const root = repoWithRules();
    const { emit } = loadExtension(zita);
    const ctx = makeContext(root);
    for (const file of ["docs/rules/artifacts.md", "CLAUDE.md", "src/app.ts"]) {
      for (const event of callsOn(file)) expect(await emit("tool_call", event, ctx), `${event.toolName} ${file}`).toBeUndefined();
    }
    expect(await emit("tool_call", call("bash", { command: "npm test" }), ctx)).toBeUndefined();
  });

  test("the refusal names the zita skill to load instead, and never tells the agent to load one only a person starts", async () => {
    const root = repoWithRules();
    const { emit } = loadExtension(zita);
    const ctx = makeContext(root);
    const testing = (await emit("tool_call", call("read", { path: "docs/rules/testing.md" }), ctx)) as Result;
    expect(testing?.reason).toBe(
      [
        'Refused: "docs/rules/testing.md" is closed in zita sessions: this repo replaced it with zita\'s skills.',
        "Load zita's skill testing and follow it instead.",
        "Do not look for another way to read it.",
      ].join("\n"),
    );
    const retro = (await emit("tool_call", call("read", { path: ".claude/skills/rules-retrospective/SKILL.md" }), ctx)) as Result;
    expect(retro?.reason).toContain("zita's skill skills-retrospective replaces it, and only a person starts that one.");
    expect(retro?.reason).toContain("Follow the zita skills you were given instead.");
    expect(retro?.reason).not.toContain("Load zita's skill");
  });

  test("globs, a closed folder, another case, a cd, a working directory below and a link are refused", async () => {
    const root = repoWithRules();
    symlinkSync(join(root, "docs/rules/backend.md"), join(root, "backend-link.md"));
    const { emit } = loadExtension(zita);
    const ctx = makeContext(join(root, "src"));
    for (const event of [
      call("read", { path: "../docs/rules/learnings/one.md" }),
      call("ls", { path: "../docs/rules/learnings" }),
      call("find", { pattern: "*.md", path: "../docs/rules/learnings/**" }),
      call("read", { path: "../DOCS/rules/backend.md" }),
      call("bash", { command: "cd .. && sed -n 1,5p docs/rules/testing.md" }),
      call("bash", { command: "ls ../.claude/skills/rules-retrospective" }),
      call("read", { path: "../backend-link.md" }),
    ]) {
      expect(((await emit("tool_call", event, ctx)) as Result)?.block, JSON.stringify(event.input)).toBe(true);
    }
  });

  test("a wildcard in a command that reaches a closed file is refused; one that does not passes", async () => {
    const { emit } = loadExtension(zita);
    const listed = makeContext(repoWithRules());
    for (const command of ["cat docs/rules/*", "head docs/*/backend.md", "cat **/*.md", "ls docs/rules/learnings/*.md"]) {
      expect(((await emit("tool_call", call("bash", { command }), listed)) as Result)?.block, command).toBe(true);
    }
    for (const command of ["ls src/*.ts", "ls docs/*", "rg -n x -g '*.ts'"]) {
      expect(await emit("tool_call", call("bash", { command }), listed), command).toBeUndefined();
    }
    const globbed = makeContext(repoWithRules(["docs/rules/*.md"]));
    for (const command of ["cat docs/rules/*.md", "cat docs/rules/b*.md", "cat docs/rules/*"]) {
      expect(((await emit("tool_call", call("bash", { command }), globbed)) as Result)?.block, command).toBe(true);
    }
  });

  test("a closed folder that is a link is closed where it really is too", async () => {
    const root = repoWithRules(["docs/linked/**"]);
    write(root, "real/rules.md", "# rules\n");
    symlinkSync(join(root, "real"), join(root, "docs/linked"));
    const { emit } = loadExtension(zita);
    const ctx = makeContext(root);
    for (const path of ["docs/linked/rules.md", "real/rules.md"]) {
      expect(((await emit("tool_call", call("read", { path }), ctx)) as Result)?.block, path).toBe(true);
    }
  });

  test("with no list, or with zita off, nothing beyond .zita/ is refused", async () => {
    const { emit } = loadExtension(zita);
    const noList = repoWithRules(null);
    expect(await emit("tool_call", call("read", { path: "docs/rules/backend.md" }), makeContext(noList))).toBeUndefined();
    const off = repoWithRules();
    write(off, ".zita/zita.json", '{"version":2,"closed":["docs/rules/backend.md"]}');
    expect(await emit("tool_call", call("read", { path: "docs/rules/backend.md" }), makeContext(off))).toBeUndefined();
  });

  test("the repo's files are not changed", async () => {
    const root = repoWithRules();
    const before = listFiles(root);
    const { emit } = loadExtension(zita);
    const ctx = sessionContext(root);
    await emit("session_start", { type: "session_start" }, ctx);
    await emit("before_agent_start", { type: "before_agent_start", systemPrompt: "", systemPromptOptions: { sections: {} } }, ctx);
    for (const event of callsOn("docs/rules/backend.md")) await emit("tool_call", event, ctx);
    await emit("session_shutdown", { type: "session_shutdown" }, ctx);
    expect(listFiles(root)).toEqual(before);
    expect(readFileSync(join(root, "CLAUDE.md"), "utf8")).toBe("Read docs/rules/backend.md before any backend change.\n");
  });
});

describe("the closed paths open and close with .zita/", () => {
  test("after /zita unlock the calls pass; after /zita lock they are refused again", async () => {
    const root = repoWithRules();
    const { emit, commands } = loadExtension(zita);
    const ctx = makeContext(root);
    await commands.get("zita")!("unlock", ctx);
    for (const event of callsOn("docs/rules/backend.md")) expect(await emit("tool_call", event, ctx), event.toolName).toBeUndefined();
    await commands.get("zita")!("lock", ctx);
    for (const event of callsOn("docs/rules/backend.md")) expect(((await emit("tool_call", event, ctx)) as Result)?.block, event.toolName).toBe(true);
  });

  test("an /zita align-harness run opens them, and they close when the session ends", async () => {
    const root = repoWithRules();
    const { emit, commands } = loadExtension(zita);
    const ctx = makeContext(root);
    await commands.get("zita")!("align-harness", ctx);
    for (const event of callsOn("docs/rules/testing.md")) expect(await emit("tool_call", event, ctx), event.toolName).toBeUndefined();
    await emit("session_shutdown", { type: "session_shutdown", reason: "new" }, ctx);
    expect(((await emit("tool_call", callsOn("docs/rules/testing.md")[0], ctx)) as Result)?.block).toBe(true);
  });
});

describe("the agent is told at session start", () => {
  const start = async (root: string, unlock = false) => {
    const { emit, commands } = loadExtension(zita);
    const ctx = sessionContext(root);
    await emit("session_start", { type: "session_start" }, ctx);
    if (unlock) await commands.get("zita")!("unlock", ctx);
    const sections: Record<string, string> = {};
    const result = await emit("before_agent_start", { type: "before_agent_start", messageType: "user", prompt: "hi", systemPrompt: "base", systemPromptOptions: { sections } }, ctx);
    await emit("session_shutdown", { type: "session_shutdown" }, ctx);
    return { sections, result, ctx };
  };

  test("its context holds one line naming the closed paths, that zita's skills replace them, and that the instruction file may point there", async () => {
    const { sections, result } = await start(repoWithRules());
    expect(result).toBeUndefined();
    expect(sections).toEqual({
      zita_closed_paths:
        "This repo closes these paths to zita sessions: docs/rules/backend.md, docs/rules/learnings/**, docs/rules/testing.md, .claude/skills/rules-retrospective/**. " +
        "zita's skills replace them, and zita refuses tool calls on them. " +
        "The repo's instruction file may still tell you to read them: do not; follow zita's skills instead.",
    });
  });

  test("with no list, or while .zita/ is open, it holds nothing", async () => {
    expect((await start(repoWithRules(null))).sections).toEqual({});
    expect((await start(repoWithRules([]))).sections).toEqual({});
    expect((await start(repoWithRules(), true)).sections).toEqual({});
  });

  test("a host without prompt sections gets the line at the end of the prompt", async () => {
    const { emit } = loadExtension(zita);
    const result = (await emit("before_agent_start", { type: "before_agent_start", systemPrompt: "base" }, makeContext(repoWithRules()))) as { systemPrompt: string };
    expect(result.systemPrompt).toMatch(/^base\n\nThis repo closes these paths to zita sessions: docs\/rules\/backend\.md, /);
  });
});

describe("an invalid closed entry is flagged and ignored", () => {
  test("each kind of bad entry is flagged; the good ones stay", () => {
    const { paths, flags } = parseClosed([
      "docs/rules/*.md",
      "../outside.md",
      "/abs/path.md",
      "",
      7,
      { path: "docs/a.md", skill: "no-such-skill" },
      { path: "docs/b.md", skil: "testing" },
      { skill: "testing" },
      "docs/[unclosed",
    ]);
    expect(paths).toEqual([
      { glob: "docs/rules/*.md", replacedBy: null },
      { glob: "docs/a.md", replacedBy: null },
      { glob: "docs/b.md", replacedBy: null },
    ]);
    expect(flags.map((flag) => flag.where)).toEqual([
      "closed[1]",
      "closed[2]",
      "closed[3]",
      "closed[4]",
      "closed[5].skill",
      "closed[6]",
      "closed[7].path",
      "closed[8]",
    ]);
    expect(flags[0]!.problem).toMatch(/^"\.\.\/outside\.md" is not a path or glob relative to the folder holding \.zita\/.*; ignored$/);
    expect(flags[4]!.problem).toBe('"no-such-skill" is not a zita skill; docs/a.md stays closed, and its refusal names no skill');
    expect(flags[5]!.problem).toBe("has unknown key skil, ignored; docs/b.md stays closed");
  });

  test("a closed value that is not a list is flagged, and closes nothing", () => {
    expect(parseClosed({ "docs/rules": true })).toEqual({ paths: [], flags: [{ where: "closed", problem: "is not a list; ignored, so nothing beyond .zita/ is closed" }] });
    expect(parseClosed(undefined)).toEqual({ paths: [], flags: [] });
  });

  test("zita stays on: the good entries are refused, and the developer is warned once at session start", async () => {
    const root = repoWithRules(["docs/rules/backend.md", "../x.md"]);
    const { emit } = loadExtension(zita);
    const ctx = sessionContext(root);
    await emit("session_start", { type: "session_start" }, ctx);
    await emit("session_shutdown", { type: "session_shutdown" }, ctx);
    const warnings = ctx.notifications.filter((notice) => notice.message.includes('in "closed"'));
    expect(warnings).toEqual([
      {
        message: `zita: ${join(root, ".zita/zita.json")}: 1 flagged in "closed": an invalid entry is ignored, an unknown key or skill is dropped and its path stays closed. /zita status lists them.`,
        level: "warning",
      },
    ]);
    expect(((await emit("tool_call", call("read", { path: "docs/rules/backend.md" }), ctx)) as Result)?.block).toBe(true);
    expect(closedList(join(root, ".zita"), { closed: ["docs/rules/backend.md", "../x.md"] }).paths).toHaveLength(1);
  });
});

describe("/zita status", () => {
  const status = async (root: string) => {
    write(root, ".zita/checks.json", JSON.stringify({ checks: allApplied() }));
    writeRoles(root);
    writeZitaHooks(root);
    const { commands } = loadExtension(zita);
    const ctx = makeContext(root);
    await commands.get("zita")!("status", ctx);
    return ctx.notifications[0]!;
  };

  test("lists each closed path with how many files it matches and the skill that replaces it", async () => {
    const root = repoWithRules([...CLOSED, "docs/old/**", "../x.md"]);
    const { message, level } = await status(root);
    const lines = message.split("\n");
    const start = lines.indexOf(`Closed to the agent in zita sessions, besides .zita/ (opened with it), from ${join(root, ".zita/zita.json")}:`);
    expect(start).toBeGreaterThan(-1);
    expect(lines.slice(start + 1, start + 7)).toEqual([
      "- docs/rules/backend.md: 1 file",
      "- docs/rules/learnings/**: 2 files",
      "- docs/rules/testing.md: 1 file, replaced by skill testing",
      "- .claude/skills/rules-retrospective/**: 1 file, replaced by skill skills-retrospective (only a person starts it)",
      "- ! docs/old/**: no file matches",
      '- ! closed[5] "../x.md" is not a path or glob relative to the folder holding .zita/, or { "path": <that>, "skill": <a zita skill> }; ignored',
    ]);
    expect(level).toBe("warning");
  });

  test("with no list, says only .zita/ is closed", async () => {
    const root = repoWithRules(null);
    const { message } = await status(root);
    expect(message).toContain(`Closed to the agent: .zita/ only. ${join(root, ".zita/zita.json")} lists no other path under "closed".`);
  });
});
