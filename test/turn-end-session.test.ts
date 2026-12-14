/**
 * Session seam: the turn-end checks driven through pi's events against a
 * temporary git repo with a `.zita/`.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import zita from "../src/index.ts";
import { repoHome } from "../src/home.ts";
import { baseRunFile, baseRunsHome } from "../src/turn-end/base-run.ts";
import { FINDINGS_LOG } from "../src/turn-end/log.ts";
import { CODE_SCANS } from "../src/code-scans/run.ts";
import { JUDGED_CHECKS } from "../src/judged/run.ts";
import { checkChange } from "../src/turn-end/check-change.ts";
import { checksOf, GIT_CHECKS } from "../src/turn-end/run.ts";
import { takeRunSlot } from "../src/run-slots.ts";
import { allApplied, makeDir, makeRepo, NO_LOCKFILES_STACK, noModel, write, writeAllApplied, writeRoles, writeTypeScript, writeVitestTests } from "./helpers.ts";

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
  const statuses: { key: string; text: string | undefined }[] = [];
  const api = {
    on: (name: string, handler: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
    registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) => commands.set(name, options),
    registerTool: (tool: Tool) => {
      tools.push(tool);
      activeTools = [...activeTools, tool.name];
    },
    registerShortcut: () => undefined,
    registerMessageRenderer: () => undefined,
    registerEntryRenderer: () => undefined,
    registerToolRenderer: () => undefined,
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
      setStatus: (key: string, text: string | undefined) => statuses.push({ key, text }),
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
    statuses,
  };
}

const gitIn = (root: string, ...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
function commitAll(root: string): void {
  gitIn(root, "add", "-A");
  gitIn(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
}

/** A repo with `.zita/` committed, every check applied (TST-9 blocking), a stack that says it has no lockfile, and domain code under `src/`. */
function repoWithZita(): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}');
  // TST-9 blocks: these tests are about a turn sent back.
  write(root, ".zita/checks.json", JSON.stringify({ checks: { ...allApplied(), "TST-9": { status: "applied", blocking: true } } }));
  writeRoles(root);
  write(root, ".zita/stack.json", NO_LOCKFILES_STACK);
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

/** pi's CLI as the reviewers and judges launch it; a test with a fake judge points it at its script. */
let argv1: string | undefined;
beforeEach(() => {
  vi.stubEnv("ZITA_HOME", makeDir("zita-home-"));
  vi.stubEnv("TYPESAFE_API_KEY", "");
  crash.on = false;
  argv1 = process.argv[1];
  process.argv[1] = noModel();
});
afterEach(async () => {
  for (const pi of open.splice(0)) await pi.emit("session_shutdown", { type: "session_shutdown" });
  vi.unstubAllEnvs();
  process.argv[1] = argv1!;
});

/** The decision cards a session showed. */
const decisionCards = (pi: ReturnType<typeof session>) => pi.sent.filter((sent) => sent.customType === "zita-decision").map((card) => card.details);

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

/** A TypeScript repo, committed, where only `applied` are applied (those in `blocking` blocking), with `files` (paths from the root) and `config` as `zita.json`. */
function typeScriptRepo(applied: readonly string[], files: Record<string, string>, config: unknown = { version: 1 }, blocking: readonly string[] = []): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", JSON.stringify(config));
  write(root, ".zita/checks.json", JSON.stringify({ checks: Object.fromEntries(applied.map((id) => [id, blocking.includes(id) ? { status: "applied", blocking: true } : { status: "applied" }])) }));
  writeRoles(root);
  writeTypeScript(root);
  write(root, "tsconfig.json", JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }));
  for (const [path, content] of Object.entries(files)) write(root, path, content);
  commitAll(root);
  return root;
}

/** A TypeScript repo where only SIM-6 is applied, with an existing function a new one may repeat. */
const repoForJudge = () =>
  typeScriptRepo(["SIM-6"], { "src/time.ts": "export function elapsedLabel(seconds: number): string {\n  return `${String(seconds)} s`;\n}\n" });

const NEW_FUNCTION = "export function formatElapsed(seconds: number): string {\n  return `${String(seconds)} s`;\n}\n";

describe("the judged checks at turn end", () => {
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
    expect(decisionCards(pi)).toEqual([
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

const CAST_RULE = `id: no-blind-casts
check: DAT-6
roles: [domain]
language: TypeScript
message: A cast tells the compiler to stop checking. Parse or narrow the value instead.
rule:
  kind: as_expression
fixtures:
  invalid:
    - const user = input as User;
  valid:
    - const user = parse(input);
`;

describe("the judge settles disputes at turn end", () => {
  /** A TypeScript repo where only `applied` are applied, and blocking: a dispute is of a blocking finding. With the cast rule. */
  const repoFor = (applied: string[], config?: unknown) =>
    typeScriptRepo(applied, { ".zita/rules/casts.yml": CAST_RULE, "src/start.ts": "export const start = 1;\n" }, config ?? { version: 1 }, applied);

  /** The agent is sent back with the blocking finding of `check` and disputes it. */
  async function disputed(pi: ReturnType<typeof session>, check: string, reason: string): Promise<void> {
    const first = await pi.stop();
    expect(first?.continue).toBe(true);
    const line = first!.entries[0]!.content.split("\n").find((each) => each.includes(` ${check} · `))!;
    const id = /^- ([0-9a-f]{16}) /.exec(line)![1]!;
    expect((await pi.tools[0]!.execute("c", { findingId: id, decision: "dispute", reason })).details.saved).toBe(true);
  }

  const disputesOf = (root: string) =>
    readFileSync(join(repoHome(root), "disputes.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { check: string; state: string; settledBy?: string; settledReason?: string });
  const blockingAt = async (root: string, stage: "commit" | "push") =>
    (await checkChange(root, join(root, ".zita"), stage, { stateDir: repoHome(root) }))!.run.findings.filter((finding) => finding.blocking);

  test("a waived rule dispute blocks nowhere: not the turn end, the commit or the push; the verdict shows as a card", async () => {
    const root = repoFor(["DAT-6"]);
    const judge = fakeJudge(makeDir("judge-"));
    judge.answer({ wrong: true, reason: "input is parsed by parseUser two lines above; the cast only renames the type." });
    process.argv[1] = judge.script;
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/user.ts", "export const user = input as User;\n");
    await disputed(pi, "DAT-6", "input is already parsed by the caller");

    // The agent stops again: the judge waives the dispute, and the turn ends.
    expect(await pi.stop()).toBeUndefined();
    expect(judge.questions()).toHaveLength(1);
    const [question] = judge.questions();
    // zita's strong default model, no tools, no session.
    expect(question!.args).toEqual(expect.arrayContaining(["--model", "anthropic/claude-opus-5-5:medium", "--no-tools", "--no-session"]));
    // It reads the check, the finding, the flagged code, the skill and the agent's reason.
    expect(question!.input).toContain("DAT-6 No blind casts: A value's type is proven by parsing or narrowing, never asserted.");
    expect(question!.input).toContain("DAT-6 · No blind casts");
    expect(question!.input).toContain("    1 > export const user = input as User;");
    expect(question!.input).toMatch(/<guidance>\n[^<]*Only legal states/);
    expect(question!.input).toContain("<agent-reason>\ninput is already parsed by the caller\n</agent-reason>");
    expect(disputesOf(root)).toEqual([expect.objectContaining({ check: "DAT-6", state: "waived", settledBy: "judge" })]);
    expect(decisionCards(pi).at(-1)).toMatchObject({ decision: "judge-waived", file: "src/user.ts", line: 1, reviewer: "turn-end judge", reason: expect.stringContaining("parseUser") });
    const card = pi.sent.filter((sent) => sent.customType === "zita-decision").at(-1)!.content;
    expect(card).toContain("Waived by the judge on");
    expect(card).not.toContain("Open until");
    expect(pi.notifications.at(-1)!.message).toContain("zita: waived disputes, notes only (1)");
    expect(pi.notifications.at(-1)!.message).toContain("Waived by the judge on");

    // Neither the commit nor the push is stopped by it.
    expect(await blockingAt(root, "commit")).toEqual([]);
    expect(await blockingAt(root, "push")).toEqual([]);
    // The settlement went to the findings log.
    expect(logOf(root).filter((record) => record.type === "settlement")).toEqual([expect.objectContaining({ check: "DAT-6", state: "waived", settledBy: "judge" })]);
  });

  test("an upheld dispute sends the agent back once more, with the judge's reason; the repo's judge model is used", async () => {
    const root = repoFor(["DAT-6"], { version: 1, judge: { model: "current" } });
    const judge = fakeJudge(makeDir("judge-"));
    judge.answer({ wrong: false, reason: "input comes straight from the request and nothing parses it." });
    process.argv[1] = judge.script;
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/user.ts", "export const user = input as User;\n");
    await disputed(pi, "DAT-6", "input is already parsed by the caller");

    const back = await pi.stop();
    expect(back?.continue).toBe(true);
    const content = back!.entries[0]!.content;
    expect(content).toContain("src/user.ts:1 DAT-6 · No blind casts");
    expect(content).toContain("Upheld by the judge on");
    expect(content).toContain("input comes straight from the request and nothing parses it.");
    expect(judge.questions()[0]!.args).toEqual(expect.arrayContaining(["--model", "fake/model"]));
    expect(decisionCards(pi).at(-1)).toMatchObject({ decision: "judge-upheld", reason: "input comes straight from the request and nothing parses it." });
    expect(disputesOf(root)).toEqual([expect.objectContaining({ state: "upheld", settledBy: "judge" })]);
    // It cannot be disputed again, and it blocks the commit.
    const id = /^- ([0-9a-f]{16}) /m.exec(content)![1]!;
    expect((await pi.tools[0]!.execute("c", { findingId: id, decision: "dispute", reason: "still parsed" })).details.saved).toBe(false);
    expect((await blockingAt(root, "commit")).map((finding) => finding.check)).toEqual(["DAT-6"]);
    // Once: unchanged, the next stop ends the turn, and the judge is not asked again.
    expect(await pi.stop()).toBeUndefined();
    expect(judge.questions()).toHaveLength(1);
  });

  test("a disputed type error is never put to the judge and stays open", async () => {
    const root = repoFor(["BLD-1"]);
    const judge = fakeJudge(makeDir("judge-"));
    judge.answer({ wrong: true, reason: "never asked" });
    process.argv[1] = judge.script;
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/count.ts", 'export const count: number = "one";\n');
    await disputed(pi, "BLD-1", "the compiler is wrong here");

    expect(await pi.stop()).toBeUndefined();
    expect(judge.questions()).toEqual([]);
    expect(disputesOf(root)).toEqual([expect.objectContaining({ check: "BLD-1", state: "open" })]);
    expect(pi.notifications.at(-1)!.message).toContain("zita: open disputes wait for a person (1)");
    expect(decisionCards(pi).filter((card) => (card as { decision: string }).decision.startsWith("judge-"))).toEqual([]);

    // A person upholds it: with nothing changed, the agent is sent back once more with it.
    const id = /disputed by the agent \(dispute ([0-9a-f]{8})\)/.exec(pi.notifications.at(-1)!.message)![1]!;
    await pi.command(`disputes uphold ${id} the compiler is right`);
    const back = await pi.stop();
    expect(back?.continue).toBe(true);
    expect(back!.entries[0]!.content).toContain("Upheld by the person on");
    expect(judge.questions()).toEqual([]);
  });

  test("a stack written during the session is read at turn end: the type check does not go on with the one the session started with", async () => {
    const root = repoFor(["BLD-1"]);
    const stack = readFileSync(join(root, ".zita/stack.json"), "utf8");
    rmSync(join(root, ".zita/stack.json"));
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/count.ts", 'export const count: number = "one";\n');
    // No stack yet: the type check has no project to read, and nothing blocks.
    expect(await pi.stop()).toBeUndefined();

    write(root, ".zita/stack.json", stack);
    write(root, "src/count.ts", 'export const count: number = "two";\n');
    const back = await pi.stop();
    expect(back?.continue).toBe(true);
    expect(back!.entries[0]!.content).toContain("src/count.ts:1 BLD-1 · No type errors: TS2322");
  });

  test("a judge that cannot answer leaves the dispute open, and the developer is told", async () => {
    const root = repoFor(["DAT-6"]);
    const judge = fakeJudge(makeDir("judge-"));
    judge.answer("fail");
    process.argv[1] = judge.script;
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/user.ts", "export const user = input as User;\n");
    await disputed(pi, "DAT-6", "input is already parsed by the caller");

    expect(await pi.stop()).toBeUndefined();
    const warning = pi.notifications.find((note) => note.message.startsWith("zita: the judge could not settle"));
    expect(warning).toMatchObject({ level: "warning", message: expect.stringContaining("1 dispute; each stays open and waits for a person") });
    expect(warning!.message).toContain("DAT-6 · No blind casts");
    expect(warning!.message).toContain("model unreachable");
    expect(disputesOf(root)).toEqual([expect.objectContaining({ state: "open" })]);
    // Open: a note at commit, it stops the push.
    expect(await blockingAt(root, "commit")).toEqual([]);
    expect((await blockingAt(root, "push")).map((finding) => finding.check)).toEqual(["DAT-6"]);

    // The judge is back: it is asked on the next stop.
    judge.answer({ wrong: true, reason: "parsed above" });
    expect(await pi.stop()).toBeUndefined();
    expect(disputesOf(root)).toEqual([expect.objectContaining({ state: "waived", settledBy: "judge" })]);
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
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/clock.ts" } })).toMatchObject({ block: true });
    const decide = pi.tools[0]!;
    // The non-blocking finding is accepted or rejected; the blocking one is fixed or disputed, never rejected.
    expect((await decide.execute("c", { findingId: sizeId, decision: "dispute", reason: "small change" })).details.saved).toBe(false);
    expect((await decide.execute("c", { findingId: sizeId, decision: "reject", reason: "small change" })).details.saved).toBe(true);
    expect((await decide.execute("c", { findingId: testId, decision: "reject", reason: "tick is wired, not a rule" })).details.saved).toBe(false);
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/clock.ts" } })).toMatchObject({ block: true });
    expect((await decide.execute("c", { findingId: testId, decision: "dispute", reason: "tick is wired, not a rule" })).details.saved).toBe(true);
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/clock.ts" } })).toBeUndefined();
    // Each decision is the same card as a per-edit finding's.
    const cards = pi.sent.filter((sent) => sent.customType === "zita-decision");
    expect(cards).toHaveLength(2);
    // A turn-end finding has no card of its own, so its decision is shown as one.
    expect(cards.map((card) => card.display)).toEqual([true, true]);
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

  test("with no override, a non-blocking finding sends the agent back once to accept or reject it; once decided, it ends the turn, and the decisions are in the findings log", async () => {
    const root = repoWithZita();
    writeAllApplied(root);
    commitAll(root);
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/clock.ts", "export function tick() {}\n");

    const first = await pi.stop();
    expect(first?.continue).toBe(true);
    const content = first!.entries[0]!.content;
    expect(content).toContain("src/clock.ts:1 TST-9 · domain function tick has no unit test beside it");
    expect(content).toContain("Non-blocking: accept or reject it. → functional-core › Values in, values out");
    expect(content).toContain("zita_decide(findingId, decision, reason)");
    // The change's size comes along, to be decided too.
    expect(content).toContain("(the change) CTX-1 · 1 lines changed in 1 files");
    expect(pi.notifications.at(-1)).toMatchObject({ level: "info", message: expect.stringContaining("1 non-blocking findings. The agent is sent back once") });

    // Every other tool call is refused until each is decided; a non-blocking finding is accepted or rejected, never disputed.
    const idOf = (text: string) => /^- ([0-9a-f]{16}) /.exec(content.split("\n").find((line) => line.includes(text))!)![1]!;
    const decide = pi.tools[0]!;
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/clock.ts" } })).toMatchObject({ block: true });
    expect((await decide.execute("c", { findingId: idOf("TST-9"), decision: "dispute", reason: "tick is wired" })).details.saved).toBe(false);
    expect((await decide.execute("c", { findingId: idOf("TST-9"), decision: "accept", reason: "I will add the test" })).details.saved).toBe(true);
    expect((await decide.execute("c", { findingId: idOf("CTX-1"), decision: "reject", reason: "one line" })).details.saved).toBe(true);
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/clock.ts" } })).toBeUndefined();

    // Decided, the same findings end the turn: on the same change, and after an edit that leaves them as they were.
    expect(await pi.stop()).toBeUndefined();
    write(root, "src/other.ts", "export const other = 1;\n");
    expect(await pi.stop()).toBeUndefined();
    expect(runs(root).map((run) => run.outcome)).toEqual(["sent-back", "recorded", "recorded"]);
    expect(logOf(root)).toContainEqual(expect.objectContaining({ type: "finding", check: "TST-9", blocking: false }));
    expect(logOf(root).filter((record) => record.type === "decision")).toEqual([
      expect.objectContaining({ stage: "turn-end", check: "TST-9", blocking: false, decision: "accept", reason: "I will add the test", file: "src/clock.ts" }),
      expect.objectContaining({ stage: "turn-end", check: "CTX-1", blocking: false, decision: "reject", reason: "one line" }),
    ]);

    // A reload keeps the decisions: the same change ends the turn, and nothing says the reviews are off.
    await pi.emit("session_start", { type: "session_start", reason: "reload" });
    expect(await pi.stop()).toBeUndefined();
    expect(pi.notifications.map((note) => note.message).join("\n")).not.toContain("reviews are off");
    // What is decided is kept for the session: a new session asks once more.
    const next = session(root);
    await next.emit("session_start", { type: "session_start", reason: "startup" });
    expect((await next.stop())?.continue).toBe(true);
  });

  test("with the reviews toggled off, a stop that changed nothing does not say the agent was sent back", async () => {
    const root = repoWithZita();
    writeAllApplied(root);
    commitAll(root);
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    await pi.command("toggle");
    write(root, "src/clock.ts", "export function tick() {}\n");

    expect(await pi.stop()).toBeUndefined();
    expect(await pi.stop()).toBeUndefined();
    expect(pi.notifications.at(-1)!.message).toContain("The reviews are off, so the agent was not sent back");
    expect(runs(root).map((run) => run.outcome)).toEqual(["recorded", "recorded"]);
  });

  test("an agent that stops again without deciding is not sent back a second time: the turn ends and the developer sees what is left", async () => {
    const root = repoWithZita();
    writeAllApplied(root);
    commitAll(root);
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/clock.ts", "export function tick() {}\n");

    expect((await pi.stop())?.continue).toBe(true);
    expect(await pi.stop()).toBeUndefined();
    expect(pi.notifications.at(-1)).toMatchObject({ level: "warning", message: expect.stringContaining("left standing") });
    expect(pi.notifications.at(-1)!.message).toContain("TST-9 · domain function tick has no unit test beside it");
    expect(runs(root).map((run) => run.outcome)).toEqual(["sent-back", "left-standing"]);
  });

  test("the change's size alone does not send the agent back", async () => {
    const root = repoWithZita();
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "CTX-1": { status: "applied" } } }));
    commitAll(root);
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/clock.ts", "export function tick() {}\n");

    expect(await pi.stop()).toBeUndefined();
    expect(runs(root).map((run) => run.outcome)).toEqual(["recorded"]);
    expect(logOf(root)).toContainEqual(expect.objectContaining({ type: "finding", check: "CTX-1" }));
  });

  describe("the history checks ride along, as the change's size does", () => {
    const HOT = "src/router.ts";
    const BRANCHY = "export function route(a: number): number {\n  if (a > 1) { return 1; }\n  return a > 3 ? 3 : 4;\n}\n";
    /** A repo where `applied` are applied (those in `blocking` blocking) and `src/router.ts` is a hotspot: complex, and changed in 3 commits, as many as DES-22 asks for here. */
    function repoWithHotspot(applied: readonly string[], blocking: readonly string[] = []): string {
      const root = typeScriptRepo(applied, { [HOT]: BRANCHY, ".zita/thresholds.json": JSON.stringify({ thresholds: { "hotspot-changes-min": 3 } }) }, { version: 1 }, blocking);
      for (const step of [1, 2]) {
        write(root, HOT, `${BRANCHY}// step ${String(step)}\n`);
        commitAll(root);
      }
      return root;
    }
    /** The change makes the hotspot longer with a new function. */
    const growHotspot = (root: string) => write(root, HOT, `${BRANCHY}// step 2\nexport function reroute(): number {\n  return 2;\n}\n`);

    test("a history finding alone does not send the agent back: it is logged and the turn ends", async () => {
      const root = repoWithHotspot(["DES-22"]);
      const pi = session(root);
      await pi.emit("session_start", { type: "session_start", reason: "startup" });
      growHotspot(root);

      expect(await pi.stop()).toBeUndefined();
      expect(runs(root).map((run) => run.outcome)).toEqual(["recorded"]);
      expect(logOf(root)).toContainEqual(expect.objectContaining({ type: "finding", check: "DES-22", blocking: false }));
    });

    test("beside a finding that sends the agent back, the undecided history finding is put to it too", async () => {
      const root = repoWithHotspot(["DES-22", "TST-9"], ["TST-9"]);
      const pi = session(root);
      await pi.emit("session_start", { type: "session_start", reason: "startup" });
      growHotspot(root);

      const first = await pi.stop();
      expect(first?.continue).toBe(true);
      const content = first!.entries[0]!.content;
      expect(content).toContain("TST-9 · domain function reroute has no unit test beside it");
      expect(content).toContain(`${HOT} DES-22 · hotspot #1: changed 3 times`);
      expect(content).toContain("Non-blocking: accept or reject it. → deep-modules › One job");
      // It rides along: what sent the agent back is the blocking findings alone.
      expect(pi.notifications.at(-1)).toMatchObject({ level: "info", message: expect.stringMatching(/found 2 blocking problems\. The agent is sent back once/) });
    });

    test("a history check the repo marks blocking sends the agent back on its own", async () => {
      const root = repoWithHotspot(["DES-22"], ["DES-22"]);
      const pi = session(root);
      await pi.emit("session_start", { type: "session_start", reason: "startup" });
      growHotspot(root);

      const first = await pi.stop();
      expect(first?.continue).toBe(true);
      expect(first!.entries[0]!.content).toContain(`${HOT} DES-22 · hotspot #1: changed 3 times`);
      expect(runs(root).map((run) => run.outcome)).toEqual(["sent-back"]);
    });
  });

  test("a finding the agent decided per edit is not put to it again at turn end", async () => {
    const root = typeScriptRepo(["DAT-6"], { ".zita/rules/casts.yml": CAST_RULE, "src/start.ts": "export const start = 1;\n" });
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/user.ts", "export const user = input as User;\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });
    // The rule's finding reaches the agent per edit, and it rejects it.
    const findings = async () => {
      for (let tries = 0; tries < 100; tries += 1) {
        await pi.emit("turn_end", { type: "turn_end" });
        const sent = pi.sent.find((message) => message.customType === "zita-findings");
        if (sent !== undefined) return sent.content;
        await new Promise((done) => setTimeout(done, 50));
      }
      throw new Error("the rule's finding never reached the agent");
    };
    const content = await findings();
    expect(content).toContain("DAT-6");
    const id = /^- ([0-9a-f]+) /m.exec(content)![1]!;
    expect((await pi.tools[0]!.execute("c", { findingId: id, decision: "reject", reason: "input is parsed by the caller" })).details.saved).toBe(true);

    // At turn end the rule runs again and finds the same cast: it was decided, so the turn ends.
    expect(await pi.stop()).toBeUndefined();
    expect(logOf(root)).toContainEqual(expect.objectContaining({ type: "finding", check: "DAT-6", blocking: false }));
    expect(runs(root).map((run) => run.outcome)).toEqual(["recorded"]);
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
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "BLD-2": { status: "applied" }, "TST-8": { status: "applied", blocking: true }, "TST-19": { status: "applied" } } }));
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
    // pigen's stack: every project is TypeScript, and names the configs it is read with.
    write(root, ".zita/stack.json", readFileSync(join(import.meta.dirname, "fixtures", "pigen", ".zita", "stack.json"), "utf8"));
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
    // pigen's empty files install no vitest, which the tests and TST-1 need; the secrets scan runs where this machine has gitleaks.
    expect(run!.unavailable!.map((off) => off.check).filter((check) => check !== "PRD-13")).toEqual(["BLD-2", "TST-8", "TST-19", "PRD-17", "TST-1"]);
    // BLD-1 is the type check, run again at the gate: the stack names each project's config.
    expect(run!.ran!.at(-1)).toBe("BLD-1");
    // The secrets scan, TST-1 and the history gates run at turn end; the other gates at push only.
    expect([...run!.ran!, ...run!.unavailable!.map((off) => off.check)].toSorted()).toEqual(
      [...checksOf("turn-end").map((check) => check.id), ...parsed, "BLD-1"].toSorted(),
    );
    expect(run!.ran).toEqual(expect.arrayContaining(["FEA-5", "DES-15", "DES-22", "DES-23"]));
    expect(run!.ran).not.toContain("FEA-4");
    expect(result?.continue).toBe(true);
    expect(result!.entries[0]!.content).toContain("apps/server/src/common/utils.ts DES-20 · a file with this name collects unrelated functions");
  });
});

/** How a base-run status line ends: the time its step has run. */
const TIME = / · (\d+ min( \d+ s)?|\d+ s)$/;

describe("the run on the base commit at turn end, outside pi's main thread", () => {
  /**
   * A stand-in for mypy, as a type command: it reports `x: int = "..."` lines.
   * On the copy of the base commit it first logs its parent process (the run's
   * own) and waits until the test lets it go, so a test can look at pi while
   * the run is inside a step.
   */
  const GATED = write(
    makeDir("gated-mypy-"),
    "mypy.mjs",
    `import { appendFileSync, existsSync, readFileSync } from "node:fs";
const [log, release, ...args] = process.argv.slice(2);
const report = () => {
  let errors = 0;
  for (const file of args.filter((arg) => arg.endsWith(".py")))
    readFileSync(file, "utf8").split("\\n").forEach((text, index) => {
      if (!/: int = "/.test(text)) return;
      errors += 1;
      console.log(JSON.stringify({ file, line: index + 1, column: 0, message: "Incompatible types in assignment", hint: null, code: "assignment", severity: "error" }));
    });
  process.exit(errors > 0 ? 1 : 0);
};
if (!process.cwd().includes("base-tree-")) report();
else {
  appendFileSync(log, String(process.ppid) + "\\n");
  const wait = setInterval(() => {
    if (!existsSync(release)) return;
    clearInterval(wait);
    report();
  }, 20);
}
`,
  );
  const CLOCK = "def tick() -> int:\n    return 1\n";
  const BROKEN = 'def tick() -> int:\n    return 1\n\n\nlimit: int = "ten"\n';
  const baseLines = (pi: ReturnType<typeof session>) => pi.statuses.filter((status) => status.key === "zita-base-run").map((status) => status.text);

  /**
   * A Python repo where only BLD-1 is applied, its type command the gated
   * stand-in, a baseline recorded with none, then a teammate's type error
   * merged without zita and a change to that file in the working tree: the
   * turn end asks the base commit whether the error was there.
   */
  async function driftRepo() {
    const gate = makeDir("gate-");
    const runs = join(gate, "runs.log");
    const release = join(gate, "release");
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "BLD-1": { status: "applied", blocking: true } } }));
    writeRoles(root, [{ name: "api", root: "api", roles: { domain: { include: ["app/**/*.py"] } } }]);
    const command = [process.execPath, GATED, runs, release, "-O", "json", "{files}"];
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { api: { language: "python", types: { checker: "mypy", command } } } }));
    write(root, "api/app/clock.py", CLOCK);
    commitAll(root);
    const recorder = session(root);
    await recorder.emit("session_start", { type: "session_start", reason: "startup" });
    await recorder.command("baseline");
    commitAll(root);
    write(root, "api/app/clock.py", BROKEN);
    commitAll(root);
    write(root, "api/app/clock.py", `${BROKEN}\n\ndef tock() -> int:\n    return 2\n`);
    const started = async () => {
      const pi = session(root);
      await pi.emit("session_start", { type: "session_start", reason: "startup" });
      return pi;
    };
    /** The run's processes that reached the type command on the copy, one line each. */
    const reached = () => (existsSync(runs) ? readFileSync(runs, "utf8").trim().split("\n").filter((line) => line !== "") : []);
    return { root, started, reached, release: () => write(gate, "release", ""), base: gitIn(root, "rev-parse", "--short=7", "HEAD") };
  }

  test("pi stays free while a step runs: the status line's time moves on inside the step, and a command still answers", { timeout: 60_000 }, async () => {
    const repo = await driftRepo();
    const pi = await repo.started();

    const stopped = pi.stop();
    await vi.waitFor(() => expect(repo.reached()).toHaveLength(1), { timeout: 30_000, interval: 50 });
    // The run is not in pi's process: the step was started by a process of its own.
    expect(Number(repo.reached()[0])).not.toBe(process.pid);

    // Inside the step, the line changes as time passes: pi's own clock, not the run's next step.
    const why = `zita: first check of base ${repo.base}, may take minutes`;
    await vi.waitFor(() => expect(baseLines(pi)).toContain(`${why} · step 2/2: the type command of api · 1 s`), { timeout: 5000, interval: 50 });
    expect(baseLines(pi)).toContain(`${why} · step 2/2: the type command of api · 0 s`);
    // The developer can still run a command, and it answers before the run ends.
    const told = pi.notifications.length;
    await pi.command("zones");
    expect(pi.notifications.length).toBeGreaterThan(told);
    expect(repo.reached()).toHaveLength(1);

    repo.release();
    expect(await stopped).toBeUndefined();
    expect(pi.notifications.at(-1)!.message).toContain("zita: drift, never blocking (1 finding).");
    expect(baseLines(pi).at(-1)).toBeUndefined();
  });

  test("with one run slot on the host, a turn end that asks the base commit still ends: it gives its slot back before the base run takes one", { timeout: 60_000 }, async () => {
    write(process.env["ZITA_HOME"]!, "host.json", JSON.stringify({ runSlots: 1 }));
    const repo = await driftRepo();
    repo.release();
    const pi = await repo.started();

    expect(await pi.stop()).toBeUndefined();

    expect(repo.reached()).toHaveLength(1);
    expect(pi.notifications.at(-1)!.message).toContain("zita: drift, never blocking (1 finding).");
  });

  test("two sessions that need the same run run it once: the second waits, says so, and uses what the first kept", { timeout: 60_000 }, async () => {
    const repo = await driftRepo();
    const first = await repo.started();
    const second = await repo.started();

    const firstStopped = first.stop();
    await vi.waitFor(() => expect(repo.reached()).toHaveLength(1), { timeout: 30_000, interval: 50 });
    const secondStopped = second.stop();
    await vi.waitFor(() => expect(baseLines(second)).toContain(`zita: waiting for another session's base run of base ${repo.base} · 0 s`), { timeout: 10_000, interval: 50 });
    await vi.waitFor(() => expect(baseLines(second)).toContain(`zita: waiting for another session's base run of base ${repo.base} · 1 s`), { timeout: 5000, interval: 50 });

    repo.release();
    expect(await firstStopped).toBeUndefined();
    expect(await secondStopped).toBeUndefined();

    expect(repo.reached()).toHaveLength(1);
    for (const pi of [first, second]) {
      expect(pi.notifications.at(-1)!.message).toContain("zita: drift, never blocking (1 finding).");
      expect(baseLines(pi).at(-1)).toBeUndefined();
    }
    // The second never ran it: it only waited.
    expect(baseLines(second).filter((line) => line?.includes("first check of base"))).toEqual([]);
  });

  test("a session that waited runs what is still missing itself, when the run it waited for did not answer", { timeout: 60_000 }, async () => {
    const repo = await driftRepo();
    const first = await repo.started();
    const second = await repo.started();

    const firstStopped = first.stop();
    await vi.waitFor(() => expect(repo.reached()).toHaveLength(1), { timeout: 30_000, interval: 50 });
    const secondStopped = second.stop();
    await vi.waitFor(() => expect(baseLines(second).some((line) => line?.startsWith("zita: waiting for another session's base run"))).toBe(true), { timeout: 10_000, interval: 50 });
    process.kill(Number(repo.reached()[0]), "SIGKILL");
    expect((await firstStopped)?.continue).toBe(true);

    // The second takes the lock, finds nothing kept, and runs it.
    await vi.waitFor(() => expect(repo.reached()).toHaveLength(2), { timeout: 30_000, interval: 50 });
    repo.release();
    expect(await secondStopped).toBeUndefined();

    expect(second.notifications.at(-1)!.message).toContain("zita: drift, never blocking (1 finding).");
    expect(baseLines(second).some((line) => line?.startsWith(`zita: first check of base ${repo.base}`))).toBe(true);
    expect(baseLines(second).at(-1)).toBeUndefined();
  });

  test("a lock left by a process that is gone, or by another process with the same ID, does not hold the next turn end", { timeout: 60_000 }, async () => {
    const repo = await driftRepo();
    repo.release();
    const keptIn = baseRunsHome(repo.root, join(repo.root, ".zita"));
    const commit = gitIn(repo.root, "rev-parse", "HEAD");
    const lock = join(keptIn, `base-run.${commit}.lock`);
    const gone = spawnSync(process.execPath, ["-e", ""]).pid!;
    const pi = await repo.started();

    for (const owner of [{ pid: gone, started: "Mon Jan  1 00:00:00 2024", token: "gone" }, { pid: process.pid, started: "Mon Jan  1 00:00:00 2024", token: "reused" }]) {
      rmSync(join(keptIn, baseRunFile(commit)), { force: true });
      write(keptIn, `base-run.${commit}.lock`, JSON.stringify(owner));
      // A turn that changed no file runs nothing again: each stop here follows a change.
      write(repo.root, "notes.md", `${owner.token}\n`);

      expect(await pi.stop()).toBeUndefined();

      expect(pi.notifications.at(-1)!.message).toContain("zita: drift, never blocking (1 finding).");
      expect(baseLines(pi).filter((line) => line?.startsWith("zita: waiting"))).toEqual([]);
      expect(existsSync(lock)).toBe(false);
    }
    expect(repo.reached()).toHaveLength(2);
  });

  test("a run that crashes counts as not run on the base commit, never as clean: what the baseline does not hold is new", { timeout: 60_000 }, async () => {
    const repo = await driftRepo();
    const pi = await repo.started();

    const stopped = pi.stop();
    await vi.waitFor(() => expect(repo.reached()).toHaveLength(1), { timeout: 30_000, interval: 50 });
    process.kill(Number(repo.reached()[0]), "SIGKILL");
    const result = await stopped;
    repo.release();

    expect(result?.continue).toBe(true);
    expect(pi.notifications.map((notice) => notice.message).join("\n")).toContain("could not run on the base commit");
    expect(runs(repo.root).at(-1)).toMatchObject({ outcome: "sent-back", baseline: { baseRunFailed: [{ check: "BLD-1", reason: expect.stringContaining("signal SIGKILL") }] } });
    expect(baseLines(pi).at(-1)).toBeUndefined();
    // Nothing was kept, and the lock is free: the next turn end runs it again.
    const keptIn = baseRunsHome(repo.root, join(repo.root, ".zita"));
    expect(existsSync(join(keptIn, baseRunFile(gitIn(repo.root, "rev-parse", "HEAD"))))).toBe(false);
    expect(readdirSync(keptIn).filter((name) => name.endsWith(".lock"))).toEqual([]);
  });
});

describe("with a baseline, at turn end", () => {
  const castRule = (matcher = "kind: as_expression") => `id: no-blind-casts
check: DAT-6
roles: [domain]
language: TypeScript
message: A cast tells the compiler to stop checking. Parse or narrow the value instead.
rule:
  ${matcher}
fixtures:
  invalid:
    - const user = input as User;
  valid:
    - const user = parse(input);
`;
  const OLD = "export const a = input as Order;\n";

  /** A committed repo with `checks` applied and blocking, a cast rule and one old cast, and a session started in it. */
  async function castRepo(checks: readonly string[] = ["DAT-6"]) {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, ".zita/checks.json", JSON.stringify({ checks: Object.fromEntries(checks.map((id) => [id, { status: "applied", blocking: true }])) }));
    write(root, ".zita/rules/casts.yml", castRule());
    writeRoles(root);
    write(root, "src/orders.ts", OLD);
    commitAll(root);
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    return { root, pi };
  }

  /** A repo with a cast rule and one old cast, and a session in which the developer recorded and committed the baseline. */
  async function recorded() {
    const { root, pi } = await castRepo();
    await pi.command("baseline");
    expect(pi.notifications.at(-1)!.message).toContain("- DAT-6 No blind casts: 1 finding in 1 file");
    commitAll(root);
    return { root, pi };
  }

  test("/zita baseline shows the developer each step as it starts and ends, and gives the agent nothing", async () => {
    const { pi } = await castRepo(["DAT-6", "DES-20"]);
    const told = pi.notifications.length;

    await pi.command("baseline");

    const shown = pi.notifications.slice(told).map((notice) => notice.message);
    expect(shown.slice(1, -1)).toEqual([
      "zita baseline: started DES-20 Names that say what it does",
      expect.stringMatching(/^zita baseline: finished DES-20 Names that say what it does in [\d.]+ s: 0 findings$/),
      "zita baseline: started the rules",
      expect.stringMatching(/^zita baseline: finished the rules in [\d.]+ s: 1 finding$/),
    ]);
    expect(shown.at(-1)).toContain("- DAT-6 No blind casts: 1 finding in 1 file");
    // The status line is left clear, and the agent is given nothing.
    expect(pi.statuses.at(-1)?.text).toBeUndefined();
    expect(pi.sent).toEqual([]);

    await pi.command("baseline --quiet");
    expect(pi.notifications.slice(told + shown.length).map((notice) => notice.message).filter((message) => message.startsWith("zita baseline:"))).toEqual([]);
  });

  test("an old finding is not sent back: the turn ends, and the log counts it without listing it", async () => {
    const { root, pi } = await recorded();
    const told = pi.notifications.length;
    write(root, "src/orders.ts", `${OLD}export const b = 1;\n`);

    expect(await pi.stop()).toBeUndefined();

    // Nothing is said of it either: it stays quiet.
    expect(pi.notifications.slice(told)).toEqual([]);
    expect(runs(root).at(-1)).toMatchObject({ outcome: "clean", findings: 0, baseline: { state: "used", counts: [{ check: "DAT-6", old: 1, new: 0, drift: 0 }] } });
    expect(logOf(root).filter((record) => record.type === "finding")).toEqual([]);
  });

  test("only the finding the change made is put to the agent to decide", async () => {
    const { root, pi } = await recorded();
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\n`);

    const result = await pi.stop();

    expect(result?.continue).toBe(true);
    const content = result!.entries[0]!.content;
    expect(content).toContain("src/orders.ts:2 DAT-6 · No blind casts");
    expect(content).toContain("`other as Item`");
    expect(content).not.toContain("input as Order");
    // One finding to decide: the old one needs no zita_decide.
    expect([...content.matchAll(/^- ([0-9a-f]{16}) /gm)]).toHaveLength(1);
    expect(runs(root).at(-1)).toMatchObject({ outcome: "sent-back", findings: 1, baseline: { counts: [{ check: "DAT-6", old: 1, new: 1, drift: 0 }] } });
  });

  test("a stale check's findings go to the developer as one count, never to the agent, and do not block", async () => {
    const { root, pi } = await recorded();
    write(root, ".zita/rules/casts.yml", castRule("any:\n    - kind: as_expression\n    - kind: satisfies_expression"));
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\n`);

    expect(await pi.stop()).toBeUndefined();

    const shown = pi.notifications.at(-1)!;
    expect(shown.level).toBe("info");
    expect(shown.message).toBe("zita: 2 findings of 1 stale check in the baseline (DAT-6) never block: run `zita baseline` to record it again.");
    expect(runs(root).at(-1)).toMatchObject({ outcome: "clean", findings: 0, baseline: { stale: ["DAT-6"] } });
  });

  test("drift and an unrecorded check's findings go to the developer, never to the agent, and do not send it back", { timeout: 30_000 }, async () => {
    const { root, pi } = await recorded();
    // A teammate merged a cast without zita, and a check was applied after the recording.
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\n`);
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "DAT-6": { status: "applied" }, "DES-20": { status: "applied" } } }));
    commitAll(root);
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\nexport const c = 1;\n`);
    write(root, "src/utils.ts", "export const u = 1;\n");

    expect(await pi.stop()).toBeUndefined();

    const shown = pi.notifications.at(-1)!;
    expect(shown.level).toBe("info");
    expect(shown.message).toContain("zita: drift, never blocking (1 finding).");
    expect(shown.message).toContain("`other as Item`");
    expect(shown.message).toContain("zita: not recorded in the baseline, never blocking (1 finding: DES-20).");
    expect(shown.message).not.toContain("input as Order");
    expect(pi.sent).toEqual([]);
    expect(runs(root).at(-1)).toMatchObject({ outcome: "clean", findings: 0, baseline: { counts: [{ check: "DAT-6", old: 1, new: 0, drift: 1 }], notRecorded: ["DES-20"], baseRunFailed: [] } });
  });

  test("a turn end that misses the base-run cache shows on the status line which base commit zita checks, why, and each step; it is cleared after, and a turn end answered from what was kept shows nothing", { timeout: 30_000 }, async () => {
    const { root, pi } = await recorded();
    // A teammate merged a cast without zita: the baseline does not hold it, so the base commit is asked.
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\n`);
    commitAll(root);
    const base = gitIn(root, "rev-parse", "--short=7", "HEAD");
    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\nexport const c = 1;\n`);
    // The time each line ends with moves on with the clock; the steps are what this test reads.
    const baseRun = () =>
      pi.statuses
        .filter((status) => status.key === "zita-base-run")
        .map((status) => status.text?.replace(TIME, ""))
        // A line that only moved its time on is the same step.
        .filter((text, index, all) => index === 0 || text !== all[index - 1]);

    expect(await pi.stop()).toBeUndefined();

    const why = `zita: first check of base ${base}, may take minutes`;
    expect(baseRun()).toEqual([`${why} · step 1/2: the copy of the base commit`, `${why} · step 2/2: the rules`, undefined]);
    // Status line only: no notice per step.
    expect(pi.notifications.filter((notice) => notice.message.includes("step "))).toEqual([]);
    expect(pi.notifications.at(-1)!.message).toContain("zita: drift, never blocking (1 finding).");

    write(root, "src/orders.ts", `${OLD}export const b = other as Item;\nexport const c = 2;\n`);
    expect(await pi.stop()).toBeUndefined();

    expect(baseRun()).toHaveLength(3);
    expect(pi.notifications.at(-1)!.message).toContain("zita: drift, never blocking (1 finding).");
  });

  test("with no baseline every finding counts as new, and the developer is told so beside what blocks", async () => {
    const { root, pi } = await recorded();
    gitIn(root, "rm", "-q", ".zita/baseline.json");
    write(root, "src/orders.ts", `${OLD}export const b = 1;\n`);

    const result = await pi.stop();

    expect(result?.continue).toBe(true);
    expect(result!.entries[0]!.content).toContain("`input as Order`");
    expect(pi.notifications.at(-1)!.message).toContain("The agent is sent back once to decide on each.\nNo baseline: there is no ");
    expect(pi.notifications.at(-1)!.message).toContain("so every finding counts as new. `zita baseline` records what is already wrong.");
  });
});

describe("the host's run queue at turn end", () => {
  /** A stand-in for mypy, as a type command: it logs each run, then finds nothing. */
  const LOGGED = write(
    makeDir("logged-mypy-"),
    "mypy.mjs",
    `import { appendFileSync } from "node:fs";
appendFileSync(process.argv[2], "ran\\n");
`,
  );

  /** A Python repo where only BLD-1 is applied, its type command the logged stand-in with a limit of `limit` seconds, and a session started in it. */
  async function pythonRepo(limit = 600) {
    const runs = join(makeDir("runs-"), "runs.log");
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "BLD-1": { status: "applied", blocking: true } } }));
    write(root, ".zita/thresholds.json", JSON.stringify({ thresholds: { "type-command-seconds-max": limit } }));
    writeRoles(root, [{ name: "api", root: "api", roles: { domain: { include: ["app/**/*.py"] } } }]);
    const command = [process.execPath, LOGGED, runs, "-O", "json", "{files}"];
    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { api: { language: "python", types: { checker: "mypy", command } } } }));
    write(root, "api/app/clock.py", "def tick() -> int:\n    return 1\n");
    commitAll(root);
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    const ran = () => (existsSync(runs) ? readFileSync(runs, "utf8").trim().split("\n").length : 0);
    const queueLines = () => pi.statuses.filter((status) => status.key === "zita-run-queue").map((status) => status.text);
    return { root, pi, ran, queueLines };
  }

  /** Every slot of the host held by this test's process, as other runs would hold them. */
  const holdAll = async () => [await takeRunSlot(() => undefined), await takeRunSlot(() => undefined)];

  test("with every slot held, the turn end waits before it starts any tool, says its place in the queue, and runs once a slot frees; the wait does not count in a time limit", { timeout: 60_000 }, async () => {
    const { root, pi, ran, queueLines } = await pythonRepo(2);
    const [first, second] = await holdAll();
    write(root, "api/app/clock.py", "def tick() -> int:\n    return 2\n");

    const stopped = pi.stop();
    await vi.waitFor(() => expect(queueLines()).toEqual(["zita: turn-end checks waiting for a free run slot on this machine, position 1 in the queue"]), { timeout: 10_000, interval: 50 });
    // Longer than the type command's limit of 2 s: had the limit started with the wait, it would have run out.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(ran()).toBe(0);
    expect(runs(root)).toEqual([]);

    await first!.release();
    expect(await stopped).toBeUndefined();
    expect(ran()).toBe(1);
    expect(runs(root).at(-1)).toMatchObject({ outcome: "clean", ran: ["BLD-1"] });
    expect(queueLines().at(-1)).toBeUndefined();
    await second!.release();
  });

  test("a turn end that waits does not ask the repo's linter anything: ruff starts only once the run has its slot", { timeout: 60_000 }, async () => {
    const { root, pi, queueLines } = await pythonRepo();
    const asked = join(makeDir("ruff-"), "asked.log");
    chmodSync(write(root, ".venv/bin/ruff", `#!/bin/sh\necho "$*" >> "${asked}"\necho "ruff 0.0.1"\n`), 0o755);
    write(root, ".zita/lint.json", JSON.stringify({ rules: { S113: { linter: "ruff", check: "BLD-1" } }, ruff: { command: ".venv/bin/ruff" } }));
    commitAll(root);
    const held = await holdAll();
    write(root, "api/app/clock.py", "def tick() -> int:\n    return 2\n");

    const stopped = pi.stop();
    await vi.waitFor(() => expect(queueLines()).toHaveLength(1), { timeout: 10_000, interval: 50 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(existsSync(asked)).toBe(false);

    await held[0]!.release();
    await stopped;
    expect(readFileSync(asked, "utf8")).toContain("--version");
    await held[1]!.release();
  });

  test("a turn end whose session ends while it waits leaves the queue and runs nothing", { timeout: 60_000 }, async () => {
    const { root, pi, ran, queueLines } = await pythonRepo();
    const held = await holdAll();
    write(root, "api/app/clock.py", "def tick() -> int:\n    return 2\n");

    const stopped = pi.stop();
    await vi.waitFor(() => expect(queueLines()).toHaveLength(1), { timeout: 10_000, interval: 50 });
    await pi.emit("session_shutdown", { type: "session_shutdown" });

    expect(await stopped).toBeUndefined();
    expect(ran()).toBe(0);
    expect(runs(root)).toEqual([]);
    // It left the queue: a run that comes now is first in line.
    const next: number[] = [];
    const waiting = takeRunSlot((position) => next.push(position));
    await vi.waitFor(() => expect(next).toEqual([1]));
    for (const slot of held) await slot!.release();
    await (await waiting).release();
  });

  test("a turn end with no change does not wait, though every slot is held", { timeout: 60_000 }, async () => {
    const { root, pi, ran, queueLines } = await pythonRepo();
    // Nothing changed since the base commit.
    const held = await holdAll();
    expect(await pi.stop()).toBeUndefined();
    for (const slot of held) await slot!.release();

    // A change, checked; then a turn that changed nothing more.
    write(root, "api/app/clock.py", "def tick() -> int:\n    return 2\n");
    expect(await pi.stop()).toBeUndefined();
    expect(ran()).toBe(1);
    const again = await holdAll();
    expect(await pi.stop()).toBeUndefined();
    for (const slot of again) await slot!.release();

    expect(ran()).toBe(1);
    expect(queueLines()).toEqual([]);
  });
});
