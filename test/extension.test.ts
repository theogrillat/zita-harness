import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { repoHome, zitaHome } from "../src/home.ts";
import zita from "../src/index.ts";
import { listFiles, loadExtension, makeContext, makeDir, makeRepo, write } from "./helpers.ts";

const PARADIGM = readFileSync(
  fileURLToPath(new URL("../paradigms/choose-the-right-state.md", import.meta.url)),
  "utf8",
).trim();

/** Every test gets its own zita home, so nothing lands in the user's. */
let home: string;
const savedHome = process.env["ZITA_HOME"];
beforeEach(() => {
  home = makeDir("zita-home-");
  process.env["ZITA_HOME"] = home;
});
afterEach(() => {
  if (savedHome === undefined) delete process.env["ZITA_HOME"];
  else process.env["ZITA_HOME"] = savedHome;
});

/** Skills pi already loaded before zita's: a name and the `SKILL.md` it came from. */
type Installed = { name: string; path: string }[];
const loadZita = (skills: Installed = []) => loadExtension(zita, { skills });

async function runZita(cwd: string, skills: Installed = []) {
  const { commands } = loadZita(skills);
  const ctx = makeContext(cwd);
  await commands.get("zita")!("", ctx);
  expect(ctx.notifications).toHaveLength(1);
  const { message, level } = ctx.notifications[0]!;
  return { message, level, first: message.split("\n")[0] };
}

/** Fires `resources_discover` the way pi does at session start, and returns what zita hands back and shows. */
async function discover(cwd: string, reason: "startup" | "reload" = "startup", skills: Installed = []) {
  const { emit } = loadZita(skills);
  const ctx = makeContext(cwd);
  const result = (await emit("resources_discover", { type: "resources_discover", cwd, reason }, ctx)) as
    | { skillPaths?: string[] }
    | undefined;
  return { skillPaths: result?.skillPaths, notifications: ctx.notifications };
}

/** The one skill zita serves for `cwd`: its file, frontmatter and body. */
async function servedSkill(cwd: string) {
  const { skillPaths } = await discover(cwd);
  expect(skillPaths).toHaveLength(1);
  const file = skillPaths![0]!;
  const { frontmatter, body } = parseFrontmatter<{ name: string; description: string }>(readFileSync(file, "utf8"));
  return { file, frontmatter, body };
}

function activeRepo(): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}\n');
  return root;
}

const shadowWarning = (by: string) =>
  `zita: skill choose-the-right-state is shadowed by ${by}. pi loads that one instead of zita's; remove it to get zita's.`;

test("registers the skill hook, /zita and its guard, and gives the agent no tool until a session has a valid .zita/", () => {
  const { calls } = loadZita();
  expect(calls.slice(0, 3)).toEqual(["on:resources_discover", "on:tool_call", "on:session_shutdown"]);
  expect(calls.filter((call) => call.startsWith("registerCommand"))).toEqual(["registerCommand:zita"]);
  expect(calls).not.toContain("registerTool");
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
    const { first, level } = await runZita(root);
    expect(level).toBe("info");
    expect(first).toBe(`zita is active: using ${join(root, ".zita")}`);
    expect(listFiles(root)).toEqual(before);
  });

  test("finds .zita/ above the working directory; the nearest wins", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, "packages/app/.zita/zita.json", '{"version":1}');
    const deep = join(root, "packages/app/src/lib");
    mkdirSync(deep, { recursive: true });
    expect((await runZita(deep)).first).toBe(`zita is active: using ${join(root, "packages/app/.zita")}`);

    const other = join(root, "packages/other");
    mkdirSync(other, { recursive: true });
    expect((await runZita(other)).first).toBe(`zita is active: using ${join(root, ".zita")}`);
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
    expect((await runZita(root)).first).toBe(`zita is active: using ${join(root, ".zita")}`);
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

  test("says when a skill is served as the paradigm alone", async () => {
    const root = activeRepo();
    const { message } = await runZita(root);
    expect(message.split("\n")[1]).toBe(
      `skill choose-the-right-state: paradigm only, no applied part at ${join(root, ".zita/skills/choose-the-right-state.md")}`,
    );
  });

  test("says when a skill carries the repo's applied part", async () => {
    const root = activeRepo();
    write(root, ".zita/skills/choose-the-right-state.md", "Use the store.\n");
    const { message } = await runZita(root);
    expect(message.split("\n")[1]).toBe(
      `skill choose-the-right-state: paradigm, then the applied part from ${join(root, ".zita/skills/choose-the-right-state.md")}`,
    );
  });

  test("warns when a skill of the same name shadows zita's", async () => {
    const root = activeRepo();
    const by = "/repo/.agents/skills/choose-the-right-state/SKILL.md";
    const { message, level } = await runZita(root, [{ name: "choose-the-right-state", path: by }]);
    expect(level).toBe("warning");
    expect(message.split("\n")[2]).toBe(shadowWarning(by));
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

describe("served skill", () => {
  test("is not offered when zita is off", async () => {
    expect((await discover(makeRepo())).skillPaths).toBeUndefined();
    const invalid = makeRepo();
    write(invalid, ".zita/zita.json", "{}");
    expect((await discover(invalid)).skillPaths).toBeUndefined();
    expect(listFiles(home)).toEqual({});
  });

  test("is the paradigm, then 'In this codebase', then the applied part, and no file appears in the repo", async () => {
    const root = activeRepo();
    write(root, ".zita/skills/choose-the-right-state.md", "Server data goes through the query cache.\n\nURL state is a search param.\n");
    const before = listFiles(root);

    const { file, frontmatter, body } = await servedSkill(root);

    expect(file.startsWith(join(repoHome(root), "skills"))).toBe(true);
    expect(frontmatter.name).toBe("choose-the-right-state");
    expect(frontmatter.description).toMatch(/^Use when deciding where a piece of state lives/);
    const paradigmAt = body.indexOf(PARADIGM);
    const headingAt = body.indexOf("\n## In this codebase\n");
    const appliedAt = body.indexOf("Server data goes through the query cache.\n\nURL state is a search param.");
    expect(paradigmAt).toBeGreaterThanOrEqual(0);
    expect(headingAt).toBeGreaterThan(paradigmAt + PARADIGM.length - 1);
    expect(appliedAt).toBeGreaterThan(headingAt);
    expect(body.slice(headingAt, appliedAt)).toContain("If this part and the paradigm disagree, the paradigm wins.");
    expect(listFiles(root)).toEqual(before);
  });

  test("with no applied file, is the paradigm alone", async () => {
    const root = activeRepo();
    const { body } = await servedSkill(root);
    expect(body.trim()).toBe(PARADIGM);
    expect(body).not.toContain("In this codebase");
  });

  test("adds the repo's trigger words to zita's description", async () => {
    const root = activeRepo();
    write(root, ".zita/skills/choose-the-right-state.md", "---\ntriggers: atoms, search params\n---\nUse atoms.\n");
    const { frontmatter, body } = await servedSkill(root);
    expect(frontmatter.description).toMatch(/^Use when deciding where a piece of state lives.* In this codebase, also: atoms, search params$/);
    expect(body).not.toContain("triggers:");
    expect(body.trim().endsWith("Use atoms.")).toBe(true);
  });

  test.each([
    ["an unknown frontmatter key", "---\nname: mine\n---\nText\n", 'Unrecognized key: "name"'],
    ["no text", "---\ntriggers: atoms\n---\n\n", "has no text after its frontmatter"],
    ["too many triggers", `---\ntriggers: ${"x".repeat(1024)}\n---\nText\n`, "longer than 1024 characters"],
  ])("with %s in the applied file, is the paradigm alone and /zita names the problem", async (_case, content, problem) => {
    const root = activeRepo();
    write(root, ".zita/skills/choose-the-right-state.md", content);
    expect((await servedSkill(root)).body.trim()).toBe(PARADIGM);
    const line = (await runZita(root)).message.split("\n")[1];
    expect(line).toContain(`skill choose-the-right-state: paradigm only, ${join(root, ".zita/skills/choose-the-right-state.md")} is invalid: `);
    expect(line).toContain(problem);
  });

  test("changes after a reload when the applied file changes", async () => {
    const root = activeRepo();
    write(root, ".zita/skills/choose-the-right-state.md", "First version.\n");
    expect((await servedSkill(root)).body).toContain("First version.");

    write(root, ".zita/skills/choose-the-right-state.md", "Second version.\n");
    const { skillPaths } = await discover(root, "reload");
    const text = readFileSync(skillPaths![0]!, "utf8");
    expect(text).toContain("Second version.");
    expect(text).not.toContain("First version.");
  });

  test("is kept apart for each repo", async () => {
    const a = activeRepo();
    const b = activeRepo();
    write(a, ".zita/skills/choose-the-right-state.md", "Repo A.\n");
    write(b, ".zita/skills/choose-the-right-state.md", "Repo B.\n");
    const servedA = await servedSkill(a);
    const servedB = await servedSkill(b);
    expect(servedA.file).not.toBe(servedB.file);
    expect(readFileSync(servedA.file, "utf8")).toContain("Repo A.");
    expect(readFileSync(servedB.file, "utf8")).toContain("Repo B.");
  });

  test("is still offered, with a warning, when a skill of the same name shadows it", async () => {
    const root = activeRepo();
    const by = "/home/me/.agents/skills/choose-the-right-state/SKILL.md";
    const { skillPaths, notifications } = await discover(root, "startup", [{ name: "choose-the-right-state", path: by }]);
    expect(skillPaths).toHaveLength(1);
    expect(notifications).toEqual([{ level: "warning", message: shadowWarning(by) }]);
  });

  test("warns of nothing when zita's own skill is the one pi loaded", async () => {
    const root = activeRepo();
    const { skillPaths } = await discover(root);
    const again = await discover(root, "reload", [{ name: "choose-the-right-state", path: skillPaths![0]! }]);
    expect(again.notifications).toEqual([]);
    const other = await discover(root, "startup", [{ name: "another-skill", path: "/x/SKILL.md" }]);
    expect(other.notifications).toEqual([]);
  });
});

describe("zita home", () => {
  test("is $ZITA_HOME, else $PI_CODING_AGENT_DIR/zita, else ~/.pi/agent/zita", () => {
    expect(zitaHome({ ZITA_HOME: "/z", PI_CODING_AGENT_DIR: "/p" })).toBe("/z");
    expect(zitaHome({ PI_CODING_AGENT_DIR: "/p" })).toBe("/p/zita");
    expect(zitaHome({})).toMatch(/\/\.pi\/agent\/zita$/);
  });

  test("holds one readable folder per repo, keyed by its git root", () => {
    const dir = repoHome("/work/My Repo", { ZITA_HOME: "/z" });
    expect(dir).toMatch(/^\/z\/repos\/my-repo-[0-9a-f]{12}$/);
    expect(repoHome("/work/My Repo", { ZITA_HOME: "/z" })).toBe(dir);
    expect(repoHome("/other/My Repo", { ZITA_HOME: "/z" })).not.toBe(dir);
  });
});

describe("paradigm", () => {
  test("names no language, library or repo", () => {
    const named = [
      /\breact\b/i, /\bjsx\b/i, /\btsx?\b/i, /typescript/i, /javascript/i, /\bpython\b/i, /\bnode\b/i,
      /jotai/i, /tanstack/i, /zustand/i, /redux/i, /\bzod\b/i, /ts-pattern/i, /\bvue\b/i, /svelte/i,
      /\buse[A-Z]\w+/, /\bcontext\b/i, /\batom/i, /\bhook/i, /\bcomponent/i, /\brender/i, /\beffect\b/i,
      /pigen/i, /belidor/i, /\bhush\b/i, /\bpi\b/i, /\bzita\b/i,
    ];
    for (const pattern of named) expect(PARADIGM, String(pattern)).not.toMatch(pattern);
  });
});
