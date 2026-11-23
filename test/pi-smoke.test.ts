import { execFileSync, spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, test } from "vitest";
import { makeDir, makeRepo, write } from "./helpers.ts";

/**
 * Smoke test against a real pi: the built package is installed with `pi install`
 * into a throwaway agent dir, then pi runs in RPC mode and is sent `/zita`.
 * The user's own pi settings are never touched.
 */

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** pi's own CLI, from the dev dependency: `<pkg>/dist/index.js` → `<pkg>/dist/bundle/cli.js`. */
const PI_CLI = join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle/cli.js");

let agentDir: string;
const env = () => ({ ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" });

beforeAll(() => {
  agentDir = makeDir("zita-agent-");
  execFileSync(process.execPath, [PI_CLI, "install", PACKAGE_ROOT], { env: env(), stdio: "pipe" });
});

/** One JSONL record pi writes to stdout in RPC mode (only the fields these tests read). */
interface RpcRecord {
  id?: string;
  type: string;
  method?: string;
  message?: string;
  notifyType?: string;
  data?: { commands?: { name: string; sourceInfo?: { baseDir?: string } }[] };
}

/** Sends commands to `pi --mode rpc` in `cwd` and returns every stdout record up to the last response. */
async function rpc(cwd: string, commands: { id: string; type: string; message?: string }[]): Promise<RpcRecord[]> {
  const child = spawn(process.execPath, [PI_CLI, "--mode", "rpc", "--no-session"], {
    cwd,
    env: env(),
    stdio: ["pipe", "pipe", "pipe"],
  });
  const records: RpcRecord[] = [];
  const pending = new Set(commands.map((command) => command.id));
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
      if (pending.size > 0) fail(new Error(`pi exited with ${code}.\nstderr:\n${stderr}`));
    });
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        const record = JSON.parse(line) as RpcRecord;
        records.push(record);
        if (record.type === "response" && record.id) pending.delete(record.id);
        if (pending.size === 0) {
          clearTimeout(timer);
          done();
        }
      }
    });
    for (const command of commands) child.stdin.write(`${JSON.stringify(command)}\n`);
  });
  child.stdin.end();
  await new Promise((done) => (child.exitCode === null ? child.on("exit", done) : done(undefined)));
  return records;
}

/** The notifications pi forwarded, as `[level, message]` pairs. */
const notifications = (records: RpcRecord[]) =>
  records
    .filter((r) => r.type === "extension_ui_request" && r.method === "notify")
    .map((r) => [r.notifyType, r.message]);

test("installing the package makes /zita available, and it is the only thing zita adds", async () => {
  const root = makeRepo();
  const records = await rpc(root, [{ id: "commands", type: "get_commands" }]);
  const response = records.find((r) => r.id === "commands");
  const fromZita = response?.data?.commands?.filter((c) => c.sourceInfo?.baseDir === PACKAGE_ROOT) ?? [];
  expect(fromZita.map((c) => c.name)).toEqual(["zita"]);
  expect(notifications(records)).toEqual([]);
});

test("/zita in a real pi session reports off without .zita/ and names it when present", async () => {
  const off = makeRepo();
  const offRecords = await rpc(off, [{ id: "zita", type: "prompt", message: "/zita" }]);
  expect(notifications(offRecords)).toEqual([
    ["info", `zita is off: no .zita/ directory between ${off} and the git root ${off}.`],
  ]);

  const on = makeRepo();
  write(on, ".zita/zita.json", '{"version":1}\n');
  const onRecords = await rpc(on, [{ id: "zita", type: "prompt", message: "/zita" }]);
  expect(notifications(onRecords)).toEqual([["info", `zita is active: using ${join(on, ".zita")}`]]);
  expect(onRecords.find((r) => r.id === "zita")).toMatchObject({ success: true, data: { disposition: "handled" } });
});
