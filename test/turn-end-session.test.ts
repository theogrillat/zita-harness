/**
 * Session seam: the turn-end checks driven through pi's events against a
 * temporary git repo with a `.zita/`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import zita from "../src/index.ts";
import { repoHome } from "../src/home.ts";
import { FINDINGS_LOG } from "../src/turn-end/log.ts";
import { CODE_SCANS } from "../src/code-scans/run.ts";
import { JUDGED_CHECKS } from "../src/judged/run.ts";
import { checkChange } from "../src/turn-end/check-change.ts";
import { checksOf, GIT_CHECKS } from "../src/turn-end/run.ts";
import { allApplied, makeDir, makeRepo, write, writeAllApplied, writeRoles, writeVitestTests } from "./helpers.ts";

/** The outside model service is a fake that is never reachable. */
vi.mock("@typesafe-ai/sdk", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  TypeSafeClient: class {
    readonly systemOne = () => Promise.reject(new Error("offline in tests"));
  },
}));

/** Set to make the TST-9 check crash. */
const crash = vi.hoisted(() => ({ on: false }));
vi.mock("../src/turn-end/checks/tst-9-domain-has-unit-tests.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/turn-end/checks/tst-9-domain-has-unit-tests.ts")>();
  return {
    domainHasUnitTestsCheck: {
      ...real.domainHasUnitTestsCheck,
      run: (...args: Parameters<typeof real.domainHasUnitTestsCheck.run>) => {
        if (crash.on) throw new Error("cannot parse src/clock.ts");
        return real.domainHasUnitTestsCheck.run(...args);
      },
    },
  };
});

type Handler = (event: unknown, ctx: unknown) => unknown;
interface Tool {
  name: string;
  execute: (id: string, params: { findingId: string; decision: "accept" | "reject" | "dispute"; reason: string }) => Promise<{ details: { saved: boolean } }>;
}
interface Message {
  customType: string;
  content: string;
  display?: boolean;
  details?: unknown;
}
interface Settle {
  entries: Message[];
  continue: boolean;
}

/** Every session a test opens; each is shut down after the test, which closes its log. */
const open: { emit: (name: string, event?: unknown) => Promise<unknown> }[] = [];

function session(cwd: string) {
  const handlers = new Map<string, Handler[]>();
  const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
  const tools: Tool[] = [];
  let activeTools = ["read", "write", "edit", "bash"];
  const entries: unknown[] = [];
  const sent: Message[] = [];
  const notifications: { message: string; level: string }[] = [];
  const api = {
    on: (name: string, handler: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
    registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => commands.set(name, options),
    registerTool: (tool: Tool) => {
      tools.push(tool);
      activeTools = [...activeTools, tool.name];
    },
    registerShortcut: () => undefined,
    registerMessageRenderer: () => undefined,
    getActiveTools: () => activeTools,
    setActiveTools: (names: string[]) => {
      activeTools = names;
    },
    sendMessage: (message: Message) => {
      sent.push(message);
      entries.push({ type: "custom_message", ...message });
    },
    appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
  };
  zita(api as never);
  const ctx = {
    cwd,
    hasUI: true,
    mode: "rpc",
    model: { provider: "fake", id: "model" },
    modelRegistry: { streamSimple: () => undefined },
    isIdle: () => false,
    sessionManager: {
      getHeader: () => ({ id: "session-1" }),
      getSessionId: () => "session-1",
      getEntries: () => entries,
      getBranch: () => entries,
      getLeafId: () => null,
    },
    ui: {
      notify: (message: string, level: string) => notifications.push({ message, level }),
      setWidget: () => undefined,
      custom: () => Promise.resolve(),
    },
  };
  const emit = async (name: string, event: unknown = {}) => {
    let result: unknown;
    for (const handler of handlers.get(name) ?? []) result = (await handler(event, ctx)) ?? result;
    return result;
  };
  open.push({ emit });
  return {
    emit,
    /** The agent stops: pi's last actionable boundary before the run settles. */
    stop: () =>
      emit("agent_before_settle", { type: "agent_before_settle", outcome: "completed", entries: [], continue: false, context: {} }) as Promise<
        Settle | undefined
      >,
    command: (args: string) => commands.get("zita")!.handler(args, ctx),
    tools,
    sent,
    notifications,
  };
}

const gitIn = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
function commitAll(root: string): void {
  gitIn(root, "add", "-A");
  gitIn(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
}

/** A repo with `.zita/` committed, every check applied, and domain code under `src/`. */
function repoWithZita(): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}');
  writeAllApplied(root);
  writeRoles(root);
  write(root, "src/start.ts", "export const start = 1;\n");
  commitAll(root);
  return root;
}

interface LogRecord {
  type: string;
  outcome?: string;
  unjudged?: unknown;
  ran?: string[];
  unavailable?: { check: string; reason: string }[];
  check?: string;
  blocking?: boolean;
}
function logOf(root: string): LogRecord[] {
  const file = join(repoHome(root), FINDINGS_LOG);
  return existsSync(file)
    ? readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as LogRecord)
    : [];
}
const runs = (root: string) => logOf(root).filter((record) => record.type === "run");

beforeEach(() => {
  vi.stubEnv("ZITA_HOME", makeDir("zita-home-"));
  vi.stubEnv("TYPESAFE_API_KEY", "");
  crash.on = false;
});
afterEach(async () => {
  for (const pi of open.splice(0)) await pi.emit("session_shutdown", { type: "session_shutdown" });
  vi.unstubAllEnvs();
});

/**
 * A fake judge: pi's CLI as the judge launches it (`node <argv[1]> ... --mode json --print`).
 * It logs each question and answers with what `answer.json` holds, or fails when it holds `"fail"`.
 */
function fakeJudge(dir: string) {
  const log = join(dir, "questions.jsonl");
  const answer = join(dir, "answer.json");
  const script = write(
    dir,
    "fake-pi.mjs",
    `import { appendFileSync, readFileSync } from "node:fs";
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), input }) + "\\n");
  const text = readFileSync(${JSON.stringify(answer)}, "utf8");
  if (text.trim() === '"fail"') { process.stderr.write("model unreachable"); process.exit(1); }
  const message = { role: "assistant", provider: "fake", model: "model", stopReason: "stop", content: [{ type: "text", text }] };
  process.stdout.write(JSON.stringify({ type: "message_end", message }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "agent_end", messages: [message] }) + "\\n");
});
`,
  );
  return {
    script,
    answer: (verdict: unknown) => write(dir, "answer.json", JSON.stringify(verdict)),
    questions: () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as { args: string[]; input: string })
        : [],
  };
}

/** A TypeScript repo where only SIM-6 is applied, with an existing function a new one may repeat. */
function repoForJudge(): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}');
  write(root, ".zita/checks.json", JSON.stringify({ checks: { "SIM-6": { status: "applied" } } }));
  writeRoles(root);
  write(root, "tsconfig.json", JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }));
  write(root, "src/time.ts", "export function elapsedLabel(seconds: number): string {\n  return `${String(seconds)} s`;\n}\n");
  commitAll(root);
  return root;
}

const NEW_FUNCTION = "export function formatElapsed(seconds: number): string {\n  return `${String(seconds)} s`;\n}\n";

describe("the judged checks at turn end", () => {
  let argv1: string | undefined;
  beforeEach(() => {
    argv1 = process.argv[1];
  });
  afterEach(() => {
    process.argv[1] = argv1!;
  });

  test("a model's verdict is put to the agent once to accept or reject; the question is not asked again, and a rejection stands", async () => {
    const root = repoForJudge();
    const judge = fakeJudge(makeDir("judge-"));
    judge.answer({ violation: true, reason: "formatElapsed does what elapsedLabel does." });
    process.argv[1] = judge.script;
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/clock.ts", NEW_FUNCTION);

    // A non-blocking verdict still sends the agent back, once, to decide.
    const first = await pi.stop();
    expect(first?.continue).toBe(true);
    const content = first!.entries[0]!.content;
    expect(content).toContain(
      "src/clock.ts:1 SIM-6 · formatElapsed is new, and elapsedLabel in src/time.ts has a similar name. formatElapsed does what elapsedLabel does.",
    );
    expect(content).toContain("Non-blocking, judged by a model, which can be wrong: accept it and fix it, or reject it with your reason. A rejection stands. → design-doctrine › Reuse before you write");
    // The judge ran on the session's model, through pi's CLI, with the question and the code.
    expect(judge.questions()).toHaveLength(1);
    expect(judge.questions()[0]!.args).toEqual(expect.arrayContaining(["--model", "fake/model", "--no-tools", "--print"]));
    expect(judge.questions()[0]!.input).toContain("<criterion>\nReuse what exists.");
    expect(judge.questions()[0]!.input).toContain("New function, in src/clock.ts:\nexport function formatElapsed");

    // A judged finding cannot be disputed: it is accepted or rejected, and the rejection is saved.
    const id = /^- ([0-9a-f]{16}) /m.exec(content)![1]!;
    const decide = pi.tools[0]!;
    expect((await decide.execute("c", { findingId: id, decision: "dispute", reason: "different" })).details.saved).toBe(false);
    expect((await decide.execute("c", { findingId: id, decision: "reject", reason: "formatElapsed is for the chat, elapsedLabel for logs" })).details.saved).toBe(true);
    expect(pi.sent.filter((sent) => sent.customType === "zita-decision").map((card) => card.details)).toEqual([
      expect.objectContaining({ decision: "reject", reviewer: "turn-end check", file: "src/clock.ts" }),
    ]);

    // It stops again: the verdict is known, so it is only recorded and nothing is asked.
    expect(await pi.stop()).toBeUndefined();
    // An unrelated edit makes a new change, but the same question is still not asked or put to the agent.
    write(root, "src/other.ts", "export const other = 1;\n");
    expect(await pi.stop()).toBeUndefined();
    // A new session on the same machine reuses the verdict too.
    const next = session(root);
    await next.emit("session_start", { type: "session_start", reason: "startup" });
    expect(await next.stop()).toBeUndefined();
    expect(judge.questions()).toHaveLength(1);
    expect(runs(root).map((run) => run.outcome)).toEqual(["sent-back", "recorded", "recorded", "recorded"]);
    expect(logOf(root).filter((record) => record.type === "finding").map((record) => record.check)).toEqual(["SIM-6", "SIM-6", "SIM-6", "SIM-6"]);

    // A change to the code in the question asks it again.
    write(root, "src/clock.ts", NEW_FUNCTION.replace("s`", "sec`"));
    expect((await next.stop())?.continue).toBe(true);
    expect(judge.questions()).toHaveLength(2);
  });

  test("a verdict that finds nothing is recorded as clean, and not asked again", async () => {
    const root = repoForJudge();
    const judge = fakeJudge(makeDir("judge-"));
    judge.answer({ violation: false, reason: "Different jobs." });
    process.argv[1] = judge.script;
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/clock.ts", NEW_FUNCTION);

    expect(await pi.stop()).toBeUndefined();
    expect(await pi.stop()).toBeUndefined();
    expect(judge.questions()).toHaveLength(1);
    expect(runs(root).map((run) => run.outcome)).toEqual(["clean", "clean"]);
  });

  test("a judge that fails is reported to the developer and does not block; the question waits for a later run", async () => {
    const root = repoForJudge();
    const judge = fakeJudge(makeDir("judge-"));
    judge.answer("fail");
    process.argv[1] = judge.script;
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/clock.ts", NEW_FUNCTION);

    expect(await pi.stop()).toBeUndefined();
    expect(pi.notifications.at(-1)).toMatchObject({
      level: "warning",
      message: expect.stringContaining("SIM-6: 1 candidate not judged, because the judge could not answer: model unreachable"),
    });
    expect(logOf(root)).toEqual([
      expect.objectContaining({ type: "run", outcome: "clean", unjudged: [{ check: "SIM-6", candidates: 1, reason: "the judge could not answer: model unreachable" }] }),
    ]);

    // The judge is back: the question is asked on the next stop.
    judge.answer({ violation: true, reason: "Same job." });
    expect((await pi.stop())?.continue).toBe(true);
    expect(judge.questions()).toHaveLength(2);
  });

  test("the judged checks run at turn end only: a commit or a push asks nothing", async () => {
    const root = repoForJudge();
    const judge = fakeJudge(makeDir("judge-"));
    judge.answer({ violation: true, reason: "Same job." });
    write(root, "src/clock.ts", NEW_FUNCTION);
    const court = { judge: { ask: () => Promise.reject(new Error("asked")) }, judgements: { get: () => null, set: () => undefined } };

    for (const stage of ["commit", "push"] as const) {
      expect(await checkChange(root, join(root, ".zita"), stage, { stateDir: makeDir("state-"), court })).toBeNull();
    }
    const atTurnEnd = await checkChange(root, join(root, ".zita"), "turn-end", { stateDir: makeDir("state-"), court });
    expect(atTurnEnd?.run.ran).toEqual(["SIM-6"]);
    expect(atTurnEnd?.run.unjudged).toEqual([{ check: "SIM-6", candidates: 1, reason: "the judge could not answer: asked" }]);
  });
});

describe("checks when a turn ends", () => {
  test("a blocking finding sends the agent back once; it must decide on each finding; an unchanged second stop ends the turn and shows what is left", async () => {
    const root = repoWithZita();
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/clock.ts", "export function tick() {}\n");

    const first = await pi.stop();
    expect(first?.continue).toBe(true);
    expect(first?.entries).toHaveLength(1);
    const [message] = first!.entries;
    expect(message).toMatchObject({ type: "custom_message", customType: "zita-findings", display: false });
    expect(message!.content).toContain("src/clock.ts:1 TST-9 · domain function tick has no unit test beside it");
    expect(message!.content).toContain("Blocking: fix it, or dispute it with the reason it is wrong. → functional-core › Values in, values out");
    // The non-blocking findings come along, to be decided too.
    expect(message!.content).toContain("(the change) CTX-1 · 1 lines changed in 1 files");
    expect(message!.content).toContain("zita_decide(findingId, decision, reason)");
    expect(pi.notifications.at(-1)).toMatchObject({ level: "info", message: expect.stringContaining("sent back once") });

    // Every other tool call is refused until each finding is decided.
    const ids = [...message!.content.matchAll(/^- ([0-9a-f]{16}) /gm)].map((match) => match[1]!);
    expect(ids).toHaveLength(2);
    const idOf = (text: string) => /^- ([0-9a-f]{16}) (.*)$/m.exec(message!.content.split("\n").find((line) => line.includes(text))!)![1]!;
    const [sizeId, testId] = [idOf("CTX-1"), idOf("TST-9")];
    expect(await pi.emit("tool_call", { toolName: "read", input: { path: "src/clock.ts" } })).toMatchObject({ block: true });
    const decide = pi.tools[0]!;
    // The non-blocking finding is accepted or rejected; the blocking one is fixed or disputed, never rejected.
    expect((await decide.execute("c", { findingId: sizeId, decision: "dispute", reason: "small change" })).details.saved).toBe(false);
    expect((await decide.execute("c", { findingId: sizeId, decision: "reject", reason: "small change" })).details.saved).toBe(true);
    expect((await decide.execute("c", { findingId: testId, decision: "reject", reason: "tick is wired, not a rule" })).details.saved).toBe(false);
    expect(await pi.emit("tool_call", { toolName: "read", input: { path: "src/clock.ts" } })).toMatchObject({ block: true });
    expect((await decide.execute("c", { findingId: testId, decision: "dispute", reason: "tick is wired, not a rule" })).details.saved).toBe(true);
    expect(await pi.emit("tool_call", { toolName: "read", input: { path: "src/clock.ts" } })).toBeUndefined();
    // Each decision is the same card as a per-edit finding's.
    const cards = pi.sent.filter((sent) => sent.customType === "zita-decision");
    expect(cards).toHaveLength(2);
    expect(cards.map((card) => card.details)).toEqual([
      expect.objectContaining({ title: "CTX-1 · 1 lines changed in 1 files", file: "", line: 0, decision: "reject", reviewer: "turn-end check" }),
      expect.objectContaining({ file: "src/clock.ts", line: 1, decision: "dispute", reviewer: "turn-end check" }),
    ]);

    // It stops again having changed nothing: the open dispute is not put to the agent again; the developer sees it waits for a person.
    expect(await pi.stop()).toBeUndefined();
    expect(pi.notifications.at(-1)!.message).toContain("zita: open disputes wait for a person (1). The agent is not sent back with them");
    expect(pi.notifications.at(-1)!.message).toContain("- TST-9 · domain function tick has no unit test beside it");
    expect(pi.notifications.at(-1)!.message).toMatch(/disputed by the agent \(dispute [0-9a-f]{8}\): “tick is wired, not a rule”\. Open until a person settles it/);

    // Each run is in the findings log, on the machine, not in the repo.
    expect(runs(root).map((run) => run.outcome)).toEqual(["sent-back", "recorded"]);
    expect(logOf(root).filter((record) => record.type === "finding").map((record) => record.check)).toEqual(["CTX-1", "TST-9", "CTX-1", "TST-9"]);
    expect(existsSync(join(root, FINDINGS_LOG))).toBe(false);
  });

  test("the repo's blocking override applies to turn-end findings: a softened check is accepted or rejected", async () => {
    const root = repoWithZita();
    write(root, ".zita/checks.json", JSON.stringify({ checks: { ...allApplied(), "CTX-1": { status: "applied", blocking: true }, "TST-9": { status: "applied", blocking: false } } }));
    commitAll(root);
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/clock.ts", "export function tick() {}\n");

    // CTX-1 now blocks, so the turn is sent back; TST-9 no longer does.
    const first = await pi.stop();
    expect(first?.continue).toBe(true);
    const content = first!.entries[0]!.content;
    const line = (text: string) => content.split("\n").findIndex((candidate) => candidate.includes(text));
    const idOf = (text: string) => /^- ([0-9a-f]{16}) /.exec(content.split("\n")[line(text)]!)![1]!;
    expect(content.split("\n")[line("TST-9") + 1]).toContain("Non-blocking: accept or reject it.");
    expect(content.split("\n")[line("CTX-1") + 1]).toContain("Blocking: fix it, or dispute it");
    const decide = pi.tools[0]!;
    expect((await decide.execute("c", { findingId: idOf("TST-9"), decision: "reject", reason: "tick is wired" })).details.saved).toBe(true);
    expect((await decide.execute("c", { findingId: idOf("CTX-1"), decision: "reject", reason: "small" })).details.saved).toBe(false);
  });

  test("an edit after the send-back is a new change: it is checked again, and sent back again if a blocking finding stays", async () => {
    const root = repoWithZita();
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/clock.ts", "export function tick() {}\n");
    expect((await pi.stop())?.continue).toBe(true);

    write(root, "src/clock.ts", "export function tick() {}\nexport function tock() {}\n");
    const again = await pi.stop();
    expect(again?.continue).toBe(true);
    expect(again!.entries[0]!.content).toContain("TST-9 · domain function tock");

    write(root, "src/clock.test.ts", "expect(tick()).toBe(tock());\n");
    expect(await pi.stop()).toBeUndefined();
    expect(runs(root).map((run) => run.outcome)).toEqual(["sent-back", "sent-back", "recorded"]);
  });

  test("only checks whose ID is applied run", async () => {
    const root = repoWithZita();
    write(root, ".zita/checks.json", JSON.stringify({ checks: { ...allApplied(), "TST-9": { status: "pending", reason: "no tests yet" } } }));
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/clock.ts", "export function tick() {}\n");

    expect(await pi.stop()).toBeUndefined();
    expect(runs(root)).toHaveLength(1);
    expect(runs(root)[0]!.ran).not.toContain("TST-9");
  });

  test("a check that crashes blocks and says it did not run", async () => {
    const root = repoWithZita();
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/clock.ts", "export const ok = 1;\n");
    crash.on = true;

    const result = await pi.stop();
    expect(result?.continue).toBe(true);
    expect(result!.entries[0]!.content).toContain("TST-9 · the check itself failed, so it did not run: cannot parse src/clock.ts");
    expect(logOf(root)).toContainEqual(expect.objectContaining({ type: "finding", check: "TST-9", blocking: true }));
  });

  test("with no change, nothing runs and nothing is logged", async () => {
    const root = repoWithZita();
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });

    expect(await pi.stop()).toBeUndefined();
    expect(logOf(root)).toEqual([]);
  });

  test("an aborted run is not checked", async () => {
    const root = repoWithZita();
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/clock.ts", "export function tick() {}\n");

    expect(await pi.emit("agent_before_settle", { type: "agent_before_settle", outcome: "aborted", entries: [], continue: false })).toBeUndefined();
    expect(logOf(root)).toEqual([]);
  });

  test("with the reviews toggled off, the agent is not sent back, and the developer sees the findings", async () => {
    const root = repoWithZita();
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    await pi.command("toggle");
    write(root, "src/clock.ts", "export function tick() {}\n");

    expect(await pi.stop()).toBeUndefined();
    expect(pi.notifications.at(-1)).toMatchObject({ level: "warning", message: expect.stringContaining("TST-9 · domain function tick") });
    expect(runs(root).map((run) => run.outcome)).toEqual(["recorded"]);
  });

  test("without .zita/ nothing runs", async () => {
    const root = makeRepo();
    write(root, "src/utils.ts", "export function tick() {}\n");
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });

    expect(await pi.stop()).toBeUndefined();
    expect(pi.notifications).toEqual([]);
  });

  test("the tests the change affects run with the repo's own vitest, and a new line no test runs is sent back", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "BLD-2": { status: "applied" }, "TST-8": { status: "applied" }, "TST-19": { status: "applied" } } }));
    writeRoles(root);
    writeVitestTests(root);
    write(root, ".gitignore", "node_modules\n");
    write(root, "package.json", JSON.stringify({ type: "module", devDependencies: { vitest: "*", "@vitest/coverage-v8": "*" } }));
    write(root, "src/clock.ts", "export function tick(): number {\n  return 1;\n}\n");
    write(root, "src/clock.test.ts", 'import { expect, test } from "vitest";\nimport { tick } from "./clock.ts";\n\ntest("ticks", () => {\n  expect(tick()).toBe(1);\n});\n');
    commitAll(root);
    // zita's own install stands in for the repo's.
    symlinkSync(join(import.meta.dirname, "..", "node_modules"), join(root, "node_modules"));
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/clock.ts", "export function tick(): number {\n  return 1;\n}\n\nexport function tock(): number {\n  return 2;\n}\n");

    const result = await pi.stop();
    expect(result?.continue).toBe(true);
    expect(result!.entries[0]!.content).toContain("src/clock.ts TST-8 · 1 new statements are not run by any test (lines 6)");
    expect(result!.entries[0]!.content).toMatch(/TST-19 · 1 tests ran in \d+ ms; slowest: ticks/);
    expect(runs(root)[0]!.ran).toEqual(["BLD-2", "TST-8", "TST-19"]);
  });

  test("ending a turn in pigen runs the git checks, every tool check it can, the code scans and the type check, from zita alone", async () => {
    const root = makeRepo();
    const files = readFileSync(join(import.meta.dirname, "fixtures", "pigen-files.txt"), "utf8").trim().split("\n");
    // pigen without its hook file: zita runs the checks itself.
    for (const file of files.filter((file) => file !== ".agents/hooks/turn-end.sh")) write(root, file, "\n");
    write(root, ".zita/zita.json", '{"version":1}');
    writeAllApplied(root);
    write(root, ".zita/roles.json", readFileSync(join(import.meta.dirname, "fixtures", "pigen", ".zita", "roles.json"), "utf8"));
    commitAll(root);
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "apps/server/src/common/utils.ts", "export const now = 1;\n");

    const result = await pi.stop();
    expect(runs(root)).toHaveLength(1);
    const [run] = runs(root);
    expect(run!.ran!.slice(0, GIT_CHECKS.length)).toEqual(GIT_CHECKS.map((check) => check.id));
    // The code scans run after the git and tool checks, then the judged checks, and the type check last.
    const parsed = [...CODE_SCANS, ...JUDGED_CHECKS].map((check) => check.id);
    expect(run!.ran!.slice(-parsed.length - 1, -1)).toEqual(parsed);
    // pigen's empty files install no vitest; the secrets scan runs at commit only.
    expect(run!.unavailable!.map((off) => off.check)).toEqual(["BLD-2", "TST-8", "TST-19", "PRD-17"]);
    // BLD-1 is the type check, run again at the gate: the tree has tsconfig files.
    expect(run!.ran!.at(-1)).toBe("BLD-1");
    // The secrets scan runs at commit only, and the gates at push only.
    expect([...run!.ran!, ...run!.unavailable!.map((off) => off.check)].toSorted()).toEqual(
      [...checksOf("turn-end").map((check) => check.id), ...parsed, "BLD-1"].toSorted(),
    );
    expect(run!.ran).not.toContain("PRD-13");
    expect(run!.ran).not.toContain("FEA-4");
    expect(result?.continue).toBe(true);
    expect(result!.entries[0]!.content).toContain("apps/server/src/common/utils.ts DES-20 · a file with this name collects unrelated functions");
  });
});
