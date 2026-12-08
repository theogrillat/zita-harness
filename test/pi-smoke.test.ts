import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, test } from "vitest";
import { SKILLS } from "../src/skills.ts";
import { REVIEWER_CORES } from "../src/reviewer-cores.ts";
import { allApplied, listFiles, makeDir, makeRepo, write, writeAllApplied, writeRoles, writeZitaHooks } from "./helpers.ts";

/**
 * Smoke test against a real pi: the built package is installed with `pi install`
 * into a throwaway agent dir, then pi runs in RPC mode and is sent `/zita`.
 * The user's own pi settings are never touched.
 */

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** pi's own CLI, from the dev dependency: `<pkg>/dist/index.js` → `<pkg>/dist/bundle/cli.js`. */
const PI_CLI = join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle/cli.js");
/** pi's arguments for the scripted model, which makes the tool calls in `ZITA_TEST_TOOL_CALLS`. */
const SCRIPTED_MODEL = ["-e", join(PACKAGE_ROOT, "test/fixtures/scripted-model.ts"), "--provider", "zita-test", "--model", "scripted"];

let agentDir: string;
let home: string;
/** A throwaway HOME too, so the user's own skills (`~/.agents/skills`) are not loaded. */
const env = () => {
  const { ZITA_HOME: _ignored, ...rest } = process.env;
  return { ...rest, HOME: home, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" };
};

beforeAll(() => {
  agentDir = makeDir("zita-agent-");
  home = makeDir("zita-home-");
  execFileSync(process.execPath, [PI_CLI, "install", PACKAGE_ROOT], { env: env(), stdio: "pipe" });
});

/** One JSONL record pi writes to stdout in RPC mode (only the fields these tests read). */
interface RpcRecord {
  id?: string;
  type: string;
  method?: string;
  /** The notification text, or the message a `message_*` event carries. */
  message?: string | { role?: string; content?: string | { type: string; text?: string }[] };
  notifyType?: string;
  data?: {
    commands?: { name: string; source?: string; description?: string; sourceInfo?: { path?: string; baseDir?: string } }[];
    disposition?: string;
  };
  toolName?: string;
  result?: { content?: { type: string; text?: string }[] };
  isError?: boolean;
}

/**
 * Sends commands to `pi --mode rpc` in `cwd`, one at a time, and returns every
 * stdout record. A prompt that starts the agent is waited out (`agent_settled`)
 * before the next command is sent. `settles: true` marks a command, such as an
 * extension command that sends a message, whose run starts after its response.
 */
async function rpc(
  cwd: string,
  commands: { id: string; type: string; message?: string; settles?: boolean }[],
  options: { args?: string[]; env?: Record<string, string> } = {},
): Promise<RpcRecord[]> {
  // zita's hooks are in place, so the notice about missing hooks stays out of these tests (`hooks-notice.test.ts`).
  writeZitaHooks(cwd);
  const child = spawn(process.execPath, [PI_CLI, "--mode", "rpc", "--no-session", ...(options.args ?? [])], {
    cwd,
    env: { ...env(), ...options.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const records: RpcRecord[] = [];
  const queue = [...commands];
  let pending = queue.length;
  let waitingForSettle = false;
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));

  await new Promise<void>((done, fail) => {
    let buffer = "";
    const timer = setTimeout(() => {
      child.kill();
      fail(new Error(`pi did not answer in time.\nstderr:\n${stderr}`));
    }, 45_000);
    child.on("error", fail);
    child.on("exit", (code) => {
      if (pending > 0) fail(new Error(`pi exited with ${code}.\nstderr:\n${stderr}`));
    });
    let current: (typeof commands)[number] | undefined;
    const sendNext = () => {
      current = queue.shift();
      if (current) {
        const { settles: _settles, ...command } = current;
        child.stdin.write(`${JSON.stringify(command)}\n`);
      }
    };
    const finishOne = () => {
      pending--;
      if (pending > 0) return sendNext();
      clearTimeout(timer);
      done();
    };
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        const record = JSON.parse(line) as RpcRecord;
        records.push(record);
        if (record.type === "response" && record.id) {
          if (record.data?.disposition === "started" || current?.settles === true) waitingForSettle = true;
          else finishOne();
        } else if (record.type === "agent_settled" && waitingForSettle) {
          waitingForSettle = false;
          finishOne();
        }
      }
    });
    sendNext();
  });
  child.stdin.end();
  await new Promise((done) => (child.exitCode === null ? child.on("exit", done) : done(undefined)));
  return records;
}

/** rpc options for a scripted model that makes `calls` on each prompt; zita comes from the installed package. */
const scripted = (calls: { name: string; arguments: Record<string, unknown> }[]) => ({
  args: SCRIPTED_MODEL,
  env: { ZITA_TEST_TOOL_CALLS: JSON.stringify(calls) },
});

/** The notifications pi forwarded, as `[level, message]` pairs. */
const notifications = (records: RpcRecord[]) =>
  records
    .filter((r) => r.type === "extension_ui_request" && r.method === "notify")
    .flatMap((r) => (typeof r.message === "string" ? [[r.notifyType, r.message]] : []));

test("installing the package makes /zita available, and it is the only thing zita adds", async () => {
  const root = makeRepo();
  const records = await rpc(root, [{ id: "commands", type: "get_commands" }]);
  const response = records.find((r) => r.id === "commands");
  const fromZita = response?.data?.commands?.filter((c) => c.sourceInfo?.baseDir === PACKAGE_ROOT) ?? [];
  expect(fromZita.map((c) => c.name)).toEqual(["zita"]);
  expect(notifications(records)).toEqual([]);
});

test("a real pi session warns once at start about an invalid .zita/, and says nothing with a valid one", async () => {
  const invalid = makeRepo();
  write(invalid, ".zita/zita.json", '{"version":2}\n');
  const invalidRecords = await rpc(invalid, [{ id: "commands", type: "get_commands" }]);
  expect(notifications(invalidRecords)).toEqual([
    ["warning", `zita is off: ${join(invalid, ".zita/zita.json")} is invalid: version: Invalid input: expected 1`],
  ]);

  const valid = makeRepo();
  write(valid, ".zita/zita.json", '{"version":1}\n');
  writeAllApplied(valid);
  const validRecords = await rpc(valid, [{ id: "commands", type: "get_commands" }]);
  expect(notifications(validRecords)).toEqual([]);
});

test("/zita in a real pi session reports off without .zita/ and names it when present", async () => {
  const off = makeRepo();
  const offRecords = await rpc(off, [{ id: "zita", type: "prompt", message: "/zita" }]);
  expect(notifications(offRecords)).toEqual([
    ["info", `zita is off: no .zita/ directory between ${off} and the git root ${off}.`],
  ]);

  const on = makeRepo();
  write(on, ".zita/zita.json", '{"version":1}\n');
  writeAllApplied(on);
  const onRecords = await rpc(on, [{ id: "zita", type: "prompt", message: "/zita" }]);
  expect(notifications(onRecords)).toEqual([
    [
      "info",
      [
        `zita is active: using ${join(on, ".zita")}`,
        ...SKILLS.map(
          (skill) => `skill ${skill.name}: paradigm only, no applied part at ${join(on, ".zita/skills", `${skill.name}.md`)}`,
        ),
      ].join("\n"),
    ],
  ]);
  expect(onRecords.find((r) => r.id === "zita")).toMatchObject({ success: true, data: { disposition: "handled" } });
});

test("in a real pi session, the served skill is available and holds the paradigm, then the applied part", async () => {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}\n');
  writeAllApplied(root);
  write(root, ".zita/skills/choose-the-right-state.md", "---\ntriggers: atoms\n---\nApplied text for the smoke test.\n");
  const before = listFiles(root);
  const records = await rpc(root, [{ id: "commands", type: "get_commands" }]);
  const skill = records
    .find((r) => r.id === "commands")
    ?.data?.commands?.find((c) => c.name === "skill:choose-the-right-state");

  expect(skill?.source).toBe("skill");
  expect(skill?.description).toMatch(/In this codebase, also: atoms$/);
  const file = skill?.sourceInfo?.path ?? "";
  expect(file.startsWith(join(agentDir, "zita", "repos"))).toBe(true);
  const text = readFileSync(file, "utf8");
  expect(text.indexOf("# Choose the Right State")).toBeLessThan(text.indexOf("## In this codebase"));
  expect(text.indexOf("## In this codebase")).toBeLessThan(text.indexOf("Applied text for the smoke test."));
  expect(notifications(records)).toEqual([]);
  expect(listFiles(root)).toEqual(before);
});

test("in a real pi session, /zita align-harness creates .zita/, starts the skill and lets the agent read onboarding.md", async () => {
  const root = makeRepo();
  const records = await rpc(
    root,
    [{ id: "align", type: "prompt", message: "/zita align-harness", settles: true }],
    scripted([{ name: "read", arguments: { path: ".zita/onboarding.md" } }]),
  );
  const userMessages = records.flatMap((r) => {
    if (r.type !== "message_end" || typeof r.message !== "object" || r.message.role !== "user") return [];
    const content = r.message.content ?? "";
    return [typeof content === "string" ? content : content.map((part) => part.text ?? "").join("")];
  });
  expect(userMessages).toHaveLength(1);
  expect(userMessages[0]).toMatch(/^<skill name="align-harness" location="[^"]+\/skills\/align-harness\/SKILL\.md">/);
  expect(userMessages[0]).toContain("## Tool check");
  const read = records.find((r) => r.type === "tool_execution_end" && r.toolName === "read");
  expect(read?.isError ?? false).toBe(false);
  expect(read?.result?.content?.[0]?.text).toContain("# zita onboarding");
  expect(readFileSync(join(root, ".zita/zita.json"), "utf8")).toBe('{"version":1}\n');
});

test("in a real pi session, the agent is refused .zita/ until the developer unlocks it", async () => {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}\n');
  writeAllApplied(root);
  const calls = [
    { name: "read", arguments: { path: ".zita/zita.json" } },
    { name: "bash", arguments: { command: "cat .zita/zita.json" } },
  ];
  const go = (id: string) => ({ id, type: "prompt", message: "go" });
  const records = await rpc(
    root,
    [
      go("locked"),
      { id: "unlock", type: "prompt", message: "/zita unlock" },
      go("open"),
      { id: "lock", type: "prompt", message: "/zita lock" },
      go("closed"),
    ],
    scripted(calls),
  );
  // pi runs the read and the bash call in parallel, so their results come back in either order.
  // Group them by the prompt that ran them (each prompt settles before the next is sent) and by tool.
  const results: Record<string, Record<string, [boolean, string]>> = {};
  let prompt = "";
  for (const r of records) {
    if (r.type === "response" && r.id) prompt = r.id;
    if (r.type !== "tool_execution_end" || !r.toolName) continue;
    const byTool = results[prompt] ?? {};
    results[prompt] = byTool;
    expect(byTool[r.toolName], `${r.toolName} ran twice in "${prompt}"`).toBeUndefined();
    byTool[r.toolName] = [r.isError ?? false, r.result?.content?.[0]?.text ?? ""];
  }
  const refused = [true, expect.stringMatching(/^Refused: ".zita\/zita.json" is inside \.zita\//)];
  const opened = [false, expect.stringContaining('{"version":1}')];
  expect(results).toEqual({
    locked: { read: refused, bash: refused },
    open: { read: opened, bash: opened },
    closed: { read: refused, bash: refused },
  });
  expect(notifications(records).map(([level]) => level)).toEqual(["warning", "info"]);
});

test("in a real pi session, a turn that ends with a blocking finding is sent back once, and an unchanged second stop ends it", async () => {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}\n');
  // Every ID applied but the reviewers', so no real reviewer model is called.
  const reviewed = new Set(REVIEWER_CORES.flatMap((core) => core.checks.map((check) => check.id)));
  const checks = Object.fromEntries(
    Object.entries(allApplied()).map(([id, status]) => [id, reviewed.has(id) ? { status: "pending", reason: "no model in the smoke test" } : status]),
  );
  // TST-9 blocks, so the untested function sends the agent back.
  write(root, ".zita/checks.json", JSON.stringify({ checks: { ...checks, "TST-9": { status: "applied", blocking: true } } }));
  writeRoles(root);
  // The model writes an untested domain function, says "done"; sent back, it tries the same write again.
  const calls = [{ name: "write", arguments: { path: "src/clock.ts", content: "export function tick() {}\n" } }];
  const records = await rpc(root, [{ id: "go", type: "prompt", message: "go" }], {
    args: SCRIPTED_MODEL,
    env: { ZITA_TEST_TOOL_CALLS: JSON.stringify(calls), ZITA_HOME: makeDir("zita-state-") },
  });
  const results = records.filter((r) => r.type === "tool_execution_end").map((r) => [r.toolName, r.isError ?? false]);
  // The second write is refused: the findings must be decided first.
  expect(results).toEqual([
    ["write", false],
    ["write", true],
  ]);
  const shown = notifications(records);
  expect(shown).toHaveLength(2);
  expect(shown[0]).toEqual(["info", expect.stringContaining("The agent is sent back once to decide on each.")]);
  expect(shown[1]![0]).toBe("warning");
  expect(shown[1]![1]).toContain("left standing");
  expect(shown[1]![1]).toContain("TST-9 · domain function tick has no unit test beside it");
});
