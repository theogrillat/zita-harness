import { chmodSync, cpSync, existsSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { basename, join } from "node:path";
import type { ToolRendererResolver, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { zitaWith } from "../src/index.ts";
import { coreText, REVIEWER_CORES, type ReviewerCore } from "../src/reviewer-cores.ts";
import { repoHome } from "../src/home.ts";
import { which } from "../src/tools.ts";
import { DISPUTE_JUDGE_MODEL } from "../src/judged/dispute-judge.ts";
import { allApplied, makeDir, makeRepo, NO_LOCKFILES_STACK, noModel, until, write, writeAllApplied, writeRoles, writeTypeScript, writeZitaHooks } from "./helpers.ts";

/** The outside model service is a fake that is never reachable. */
const service = vi.hoisted(() => vi.fn(() => Promise.reject(new Error("outside model service is offline in tests"))));
vi.mock("@typesafe-ai/sdk", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  TypeSafeClient: class {
    readonly systemOne = service;
  },
}));

type Handler = (event: unknown, ctx: unknown) => unknown;
type EntryRenderer = (entry: never, options: never, theme: never) => { render: (width: number) => string[] } | undefined;
const plainTheme = { fg: (_color: string, text: string) => text, bold: (text: string) => text };
interface Tool {
  name: string;
  execute: (id: string, params: { findingId: string; decision: "accept" | "reject" | "dispute"; reason: string }) => Promise<{
    content: { text: string }[];
    details: { saved: boolean };
  }>;
}
interface Message {
  customType: string;
  content: string;
  display?: boolean;
  details?: unknown;
}
type Renderer = (
  message: unknown,
  options: { expanded: boolean; outputPad: number },
  theme: unknown,
) => { render: (width: number) => string[] } | undefined;

/**
 * A fake model: pi's CLI as the reviewers launch it (`node <argv[1]> ... --mode json --print`).
 * It records its arguments and answers with `findings` as pi's JSON event stream.
 */
function fakeModel(dir: string, findings: unknown[]): { script: string; calls: () => string[][] } {
  const log = join(dir, "calls.jsonl");
  const answer = JSON.stringify({ findings });
  const script = write(
    dir,
    "fake-pi.mjs",
    `import { appendFileSync } from "node:fs";
process.stdin.resume();
process.stdin.on("end", () => {
  appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");
  const message = { role: "assistant", provider: "fake", model: "reviewer", stopReason: "stop", content: [{ type: "text", text: ${JSON.stringify(answer)} }] };
  process.stdout.write(JSON.stringify({ type: "message_end", message }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "agent_end", messages: [message] }) + "\\n");
});
`,
  );
  const calls = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as string[])
      : [];
  return { script, calls };
}

/**
 * Emits a write of `path` and runs its per-edit checks with the clock held, so their `count`
 * findings are sent in one message. zita sends what is ready 250 ms after a finding lands; a
 * reviewer is a real process, and on a busy machine it can miss that window, which sends its
 * findings at the next turn instead. Only `setTimeout` is faked: the write's debounce and that wake.
 */
async function writeChecked(pi: ReturnType<typeof session>, path: string, count: number): Promise<void> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await pi.emit("tool_result", { toolName: "write", input: { path }, isError: false });
    // The write's 120 ms debounce, once its path is resolved.
    await until(() => expect(vi.getTimerCount()).toBe(1));
    await vi.advanceTimersByTimeAsync(120);
    const added = () =>
      pi.entries.filter((entry) => {
        const { customType, data } = entry as { customType?: string; data?: { action?: string } };
        return customType === "zita-review" && data?.action === "add";
      });
    await until(() => expect(added()).toHaveLength(count));
    await vi.advanceTimersByTimeAsync(250);
  } finally {
    vi.useRealTimers();
  }
}

/** How to shut down each session a test started. */
const started: (() => Promise<unknown>)[] = [];

/**
 * Session seam: zita loaded into a fake pi, driven by pi's events for a session in `cwd`.
 * Pass the `entries` of an earlier instance to load zita again on the same session file,
 * as a reload or a resume does. `reviewers` stands for the reviewers zita ships: none unless
 * a test says so. Every session is shut down after the test.
 */
function session(cwd: string, entries: unknown[] = [], reviewers: readonly ReviewerCore[] = []) {
  // zita's hooks are in place, so the notice about missing hooks stays out of these tests (`hooks-notice.test.ts`).
  writeZitaHooks(cwd);
  const handlers = new Map<string, Handler[]>();
  const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
  const tools: Tool[] = [];
  let activeTools = ["read", "write", "edit", "bash"];
  const sent: Message[] = [];
  const notifications: { message: string; level: string }[] = [];
  const renderers = new Map<string, Renderer>();
  const entryRenderers = new Map<string, EntryRenderer>();
  const toolRenderers: ToolRendererResolver[] = [];
  const api = {
    on: (name: string, handler: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
    registerCommand: (name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> }) =>
      commands.set(name, options),
    registerTool: (tool: Tool) => {
      tools.push(tool);
      activeTools = [...activeTools, tool.name];
    },
    registerShortcut: () => undefined,
    registerMessageRenderer: (customType: string, renderer: Renderer) => renderers.set(customType, renderer),
    registerEntryRenderer: (customType: string, renderer: EntryRenderer) => entryRenderers.set(customType, renderer),
    registerToolRenderer: (resolver: ToolRendererResolver) => toolRenderers.push(resolver),
    getActiveTools: () => activeTools,
    setActiveTools: (names: string[]) => {
      activeTools = names;
    },
    // pi stores a sent message in the session as a custom_message entry.
    sendMessage: (message: Message) => {
      sent.push(message);
      entries.push({ type: "custom_message", ...message });
    },
    appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
  };
  zitaWith({ reviewers })(api as never);
  const ctx = {
    cwd,
    hasUI: true,
    mode: "rpc",
    model: { provider: "fake", id: "reviewer" },
    modelRegistry: { streamSimple: () => undefined },
    isIdle: () => true,
    sessionManager: {
      getHeader: () => ({ id: "session-1" }),
      getSessionId: () => "session-1",
      getEntries: () => entries,
      getBranch: () => entries,
      getLeafId: () => null,
    },
    ui: {
      notify: (message: string, level: string) => notifications.push({ message, level }),
      setStatus: () => undefined,
      setWidget: () => undefined,
      custom: () => Promise.resolve(),
    },
  };
  const emit = async (name: string, event: unknown = {}) => {
    let result: unknown;
    for (const handler of handlers.get(name) ?? []) result = (await handler(event, ctx)) ?? result;
    return result;
  };
  started.push(() => emit("session_shutdown", { type: "session_shutdown" }));
  return {
    ctx,
    emit,
    command: (args: string) => commands.get("zita")!.handler(args, ctx),
    commands: () => [...commands.keys()],
    tools,
    activeTools: () => activeTools,
    sent,
    notifications,
    entries,
    /** Draws a stored transcript entry the way pi's TUI does: by its customType's renderer. */
    draw: (entry: Message, expanded = true) =>
      renderers
        .get(entry.customType)
        ?.(entry, { expanded, outputPad: 0 }, plainTheme)
        ?.render(200),
    /** What pi's TUI shows: the custom entries and the displayed custom messages, in order, each drawn by its renderer. */
    transcript: (expanded = false) =>
      (entries as { type: string; customType: string; display?: boolean }[]).flatMap((entry) => {
        if (entry.type === "custom") {
          const lines = entryRenderers.get(entry.customType)?.(entry as never, { expanded } as never, plainTheme as never)?.render(200);
          return lines === undefined ? [] : [lines];
        }
        if (entry.type === "custom_message" && entry.display === true)
          return [renderers.get(entry.customType)?.(entry, { expanded, outputPad: 0 }, plainTheme)?.render(200) ?? ["(pi's default)"]];
        return [];
      }),
    /** How pi's TUI draws a tool's result, through the tool renderers zita registered. */
    drawResult: (toolName: string, text: string, isError: boolean, expanded = false) => {
      const resolve = (index: number): ToolRenderers | undefined =>
        index < toolRenderers.length ? toolRenderers[index]!(toolName, () => resolve(index + 1)) : { renderResult: () => new Text("(the tool's own)", 0, 0) };
      return resolve(0)!
        .renderResult!({ content: [{ type: "text", text }], details: {} }, { expanded, isPartial: false }, plainTheme as never, { isError } as never)
        .render(200)
        .map((line) => line.trimEnd());
    },
  };
}

const finding = {
  line: 2,
  title: "Null dereference",
  quote: "user.name",
  evidence: "user is null when name is read.",
};
/** A reviewer core standing in for the ones zita ships. */
const nulls: ReviewerCore = {
  name: "nulls",
  title: "No null reads",
  checks: [{ id: "DAT-5", section: "Only legal states" }],
  judges: "Does this code read a property of null?",
  model: "fake/reviewer",
  roles: ["domain"],
  exceptRoles: [],
};
/** The reviewer as pi-pair-programmer wrote it, for the root file zita ignores. */
const reviewer = { name: "nulls", checks: ["DAT-5"], model: "fake/reviewer", prompt: "ROOT FILE REVIEWER", roles: ["domain"] };

let argv1: string | undefined;
beforeEach(() => {
  argv1 = process.argv[1];
  process.argv[1] = noModel();
  vi.stubEnv("ZITA_HOME", makeDir("zita-home-"));
  vi.stubEnv("TYPESAFE_API_KEY", "");
  service.mockClear();
});
afterEach(async () => {
  // Shut every session down, so each one closes its log file.
  for (const shutdown of started.splice(0)) await shutdown();
  process.argv[1] = argv1!;
  vi.unstubAllEnvs();
});

describe("reviewers from .zita/", () => {
  test("a write to a matching file runs zita's reviewer, injects its finding and holds the next tool call until it is decided", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    writeAllApplied(root);
    writeRoles(root);
    // The old root file names another reviewer: it must be ignored.
    write(root, "pair-programmer.reviewers.json", JSON.stringify({ reviewers: [reviewer] }));
    const model = fakeModel(makeDir("zita-model-"), [finding]);
    process.argv[1] = model.script;

    const pi = session(root, [], [nulls]);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([]);
    expect(pi.tools.map((tool) => tool.name)).toEqual(["zita_decide"]);

    write(root, "src/user.ts", "const user = null;\nconsole.log(user.name);\n");
    write(root, "README.md", "# not matched by the reviewer\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "README.md" }, isError: false });
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });

    await until(() => expect(pi.sent).toHaveLength(1));

    // One review, of the matching file, by zita's reviewer only.
    const calls = model.calls();
    expect(calls).toHaveLength(1);
    const args = calls[0]!;
    expect(args[args.indexOf("--model") + 1]).toBe("fake/reviewer");
    expect(args[args.indexOf("--system-prompt") + 1]).toContain(coreText(nulls));
    expect(args.join(" ")).not.toContain("ROOT FILE REVIEWER");

    // The finding is injected into the agent's context.
    const [message] = pi.sent;
    expect(message!.customType).toBe("zita-findings");
    expect(message!.content).toContain("src/user.ts:2 Null dereference");
    expect(message!.content).toContain("zita_decide(findingId, decision, reason)");
    const id = /- ([0-9a-f]+) src\/user\.ts:2/.exec(message!.content)![1]!;

    // Every other tool call is refused until the finding is decided.
    const blocked = await pi.emit("tool_call", { toolName: "edit", input: { path: "src/user.ts" } });
    expect(blocked).toMatchObject({ block: true });
    expect((blocked as { reason: string }).reason).toContain(id);
    expect(await pi.emit("tool_call", { toolName: "bash", input: { command: "ls" } })).toMatchObject({ block: true });

    const decide = pi.tools[0]!;
    expect(await pi.emit("tool_call", { toolName: decide.name, input: {} })).toBeUndefined();
    const verdict = await decide.execute("call-1", { findingId: id, decision: "reject", reason: "user is never null here" });
    expect(verdict.details.saved).toBe(true);

    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/user.ts" } })).toBeUndefined();

    // Session data lives in zita's folder for this repo, not in the repo.
    expect(readdirSync(join(repoHome(root), "logs")).length).toBeGreaterThan(0);
    expect(existsSync(join(root, "logs"))).toBe(false);
    await pi.emit("session_shutdown", { type: "session_shutdown" });
  });

  /** Starts a session in a repo with zita's `nulls` reviewer, writes a file it flags twice and waits for the findings. */
  const twoFindings = async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    writeAllApplied(root);
    writeRoles(root);
    const second = { line: 1, title: "Null assigned", quote: "null", evidence: "user starts as null." };
    const model = fakeModel(makeDir("zita-model-"), [finding, second]);
    process.argv[1] = model.script;
    const pi = session(root, [], [nulls]);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/user.ts", "const user = null;\nconsole.log(user.name);\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });
    await until(() => expect(pi.sent).toHaveLength(1));
    const ids = [...pi.sent[0]!.content.matchAll(/- ([0-9a-f]+) src\/user\.ts:(\d)/g)];
    const idAt = (line: number) => ids.find((match) => match[2] === String(line))![1]!;
    return { root, pi, idAt, decide: pi.tools[0]! };
  };
  const decisions = (pi: ReturnType<typeof session>) => (pi.entries as Message[]).filter((entry) => entry.customType === "zita-decision");

  test("each finding reaches the developer as an open card when it reaches the agent, whose message is unchanged", async () => {
    const { pi, idAt } = await twoFindings();

    // The agent gets the findings and the instructions, hidden from the transcript, as before.
    const [message] = pi.sent;
    expect(message).toMatchObject({ customType: "zita-findings", display: false });
    expect(message!.content.split("\n")).toEqual([
      "Review findings:",
      `- ${idAt(2)} src/user.ts:2 Null dereference`,
      "  user.name — user is null when name is read.",
      `- ${idAt(1)} src/user.ts:1 Null assigned`,
      "  null — user starts as null.",
      expect.stringMatching(/^Decide every finding with zita_decide\(findingId, decision, reason\) before using another tool; .* Give a concrete reason for each decision\.$/),
    ]);

    // The developer sees one card per finding, waiting for the agent; it opens on the evidence.
    expect(pi.transcript()).toEqual([
      [" ○ Null dereference ▸", "   src/user.ts:2 · nulls · waiting for the agent"],
      [" ○ Null assigned ▸", "   src/user.ts:1 · nulls · waiting for the agent"],
    ]);
    expect(pi.transcript(true)[0]).toEqual([
      " ○ Null dereference ▾",
      "   src/user.ts:2 · nulls · waiting for the agent",
      "   user.name — user is null when name is read.",
    ]);
  });

  test("a decision shows on its finding's own card; the decision is kept for the agent, not shown again, and survives a reload and a resume", async () => {
    const { root, pi, idAt, decide } = await twoFindings();
    await decide.execute("call-1", { findingId: idAt(2), decision: "reject", reason: "user is never null here" });
    expect(pi.transcript()).toEqual([
      [" ✗ Null dereference ▸", "   src/user.ts:2 · nulls · rejected"],
      [" ○ Null assigned ▸", "   src/user.ts:1 · nulls · waiting for the agent"],
    ]);
    await decide.execute("call-2", { findingId: idAt(1), decision: "accept", reason: "the default should be a guest user" });

    // The decision messages are in the session, for the agent, but hidden: the finding's card shows it.
    expect(decisions(pi).map((card) => [card.display, (card.details as { decision: string }).decision])).toEqual([
      [false, "reject"],
      [false, "accept"],
    ]);
    expect(decisions(pi)[0]!.content).toContain("**Why rejected:** user is never null here");
    const shown = pi.transcript(true);
    expect(shown).toEqual([
      [" ✗ Null dereference ▾", "   src/user.ts:2 · nulls · rejected", "   user.name — user is null when name is read.", "   “user is never null here”"],
      [" ◆ Null assigned ▾", "   src/user.ts:1 · nulls · accepted", "   null — user starts as null.", "   “the default should be a guest user”"],
    ]);
    await pi.emit("session_shutdown", { type: "session_shutdown" });

    // A reload and a resume load zita afresh on the same session: until it has read the session, a card says nothing of
    // where its finding stands; then it shows the decision the session holds.
    for (const reason of ["reload", "resume"]) {
      const again = session(root, pi.entries, [nulls]);
      expect(again.transcript().map((card) => card[1])).toEqual(["   src/user.ts:2 · nulls · …", "   src/user.ts:1 · nulls · …"]);
      await again.emit("session_start", { type: "session_start", reason });
      expect(again.transcript(true)).toEqual(shown);
      await again.emit("session_shutdown", { type: "session_shutdown" });
    }
  });

  test("a finding sent to the agent again gets no second card", async () => {
    const { root, pi } = await twoFindings();
    await pi.emit("session_shutdown", { type: "session_shutdown" });

    // After a reload, the findings still waiting are sent to the agent again when it settles.
    const again = session(root, pi.entries, [nulls]);
    await again.emit("session_start", { type: "session_start", reason: "reload" });
    await again.emit("agent_settled", {});
    expect(again.sent).toHaveLength(1);
    expect(again.sent[0]!.content).toBe(pi.sent[0]!.content);
    expect(again.transcript().map((card) => card[1])).toEqual([
      "   src/user.ts:2 · nulls · waiting for the agent",
      "   src/user.ts:1 · nulls · waiting for the agent",
    ]);
  });

  test("a tool call refused while findings wait shows the developer one short line; the agent gets the full text once, then only which findings wait, and may still read the code", async () => {
    const { pi, idAt } = await twoFindings();
    const refused = (await pi.emit("tool_call", { toolName: "edit", input: { path: "src/user.ts" } })) as { block: boolean; reason: string };
    expect(refused.block).toBe(true);
    // The agent was given both findings in full by the message that woke it: the refusal only says which ones wait.
    expect(refused.reason.split("\n").slice(0, 5)).toEqual([
      "zita is waiting for 2 findings to be decided.",
      "",
      "Review findings:",
      `- ${idAt(2)} src/user.ts:2 Null dereference`,
      `- ${idAt(1)} src/user.ts:1 Null assigned`,
    ]);
    expect(refused.reason).not.toContain("user is null when name is read");
    // Reading and searching is how a finding gets decided: those calls run. A shell command could change anything, so it waits.
    expect(await pi.emit("tool_call", { toolName: "read", input: { path: "src/user.ts" } })).toBeUndefined();
    expect(await pi.emit("tool_call", { toolName: "ffgrep", input: { pattern: "user" } })).toBeUndefined();
    expect(await pi.emit("tool_call", { toolName: "bash", input: { command: "cat src/user.ts" } })).toMatchObject({ block: true });

    // pi draws the refusal, an error result, through zita: the short line, and the whole text on expand.
    expect(pi.drawResult("read", refused.reason, true)).toEqual(["zita is waiting for 2 findings to be decided."]);
    const expanded = pi.drawResult("read", refused.reason, true, true);
    expect(expanded[0]).toBe("zita is waiting for 2 findings to be decided.");
    expect(expanded.join(" ").replace(/\s+/g, " ")).toBe(refused.reason.replace(/\s+/g, " "));
    // Any other result is drawn by the tool, as is a refusal older zita stored without the short line.
    expect(pi.drawResult("read", refused.reason, false)).toEqual(["(the tool's own)"]);
    expect(pi.drawResult("read", pi.sent[0]!.content, true)).toEqual(["(the tool's own)"]);

    await pi.tools[0]!.execute("call-1", { findingId: /- ([0-9a-f]+)/.exec(pi.sent[0]!.content)![1]!, decision: "accept", reason: "fixing it" });
    expect((await pi.emit("tool_call", { toolName: "edit", input: { path: "src/user.ts" } })) as { reason: string }).toMatchObject({
      reason: expect.stringMatching(/^zita is waiting for 1 finding to be decided\.\n\nReview findings:\n/) as unknown as string,
    });
  });

  test("several findings are decided in one call, and the agent's context holds each finding once and is not rewritten by a decision", async () => {
    const { pi, idAt, decide } = await twoFindings();
    const findings = { role: "custom", timestamp: 1, ...pi.sent[0]! };
    // The same findings sent a second time, as a message that waited for the next turn.
    const again = { ...findings, timestamp: 2 };
    const before = (await pi.emit("context", { messages: [findings, again] })) as { messages: Message[] };
    expect(before.messages).toEqual([findings]);

    const many = decide.execute as unknown as (id: string, params: unknown) => Promise<{ content: { text: string }[]; details: { saved: boolean } }>;
    const result = await many("call-1", {
      decisions: [
        { findingId: idAt(1), decision: "accept", reason: "the default should be a guest user" },
        { findingId: idAt(2), decision: "reject", reason: "user is never null here" },
      ],
    });
    expect(result.details.saved).toBe(true);
    expect(result.content[0]!.text).toBe(`Recorded accept for ${idAt(1)}.\nRecorded reject for ${idAt(2)}.`);
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/user.ts" } })).toBeUndefined();

    // What the agent was sent stays as it was sent: rewriting it would make the provider read the whole conversation anew.
    // The cards of its own decisions are the developer's: the agent has the call it made.
    const cards = decisions(pi).map((card) => ({ role: "custom", timestamp: 3, ...card }));
    expect(cards).toHaveLength(2);
    const after = (await pi.emit("context", { messages: [findings, again, ...cards] })) as { messages: Message[] };
    expect(after.messages).toEqual([findings]);
  });

  test("a card whose finding was cleared before it was decided says so; a decided one keeps its decision, after a reload too", async () => {
    const { root, pi, idAt, decide } = await twoFindings();
    await decide.execute("call-1", { findingId: idAt(2), decision: "reject", reason: "user is never null here" });
    await pi.command("clear");
    const shown = ["   src/user.ts:2 · nulls · rejected", "   src/user.ts:1 · nulls · cleared"];
    expect(pi.transcript().map((card) => card[1])).toEqual(shown);
    await pi.emit("session_shutdown", { type: "session_shutdown" });
    const again = session(root, pi.entries, [nulls]);
    await again.emit("session_start", { type: "session_start", reason: "reload" });
    expect(again.transcript().map((card) => card[1])).toEqual(shown);
  });

  test("an older session's decision cards still show; a finding it sent with no card of its own gets its decision as a card", async () => {
    const { root, pi, idAt } = await twoFindings();
    await pi.emit("session_shutdown", { type: "session_shutdown" });
    // The session as an older zita left it: the findings sent, no card of their own, and one decision shown as its card.
    const old = (pi.entries as { type: string; customType?: string }[]).filter((entry) => entry.customType !== "zita-finding");
    const details = { title: "Null dereference", file: "src/user.ts", line: 2, evidence: "user.name — user is null when name is read.", reason: "user is never null here", reviewer: "nulls" };
    old.push(
      { type: "custom", customType: "zita-review", data: { action: "decide", id: idAt(2), verdict: "reject", reason: "user is never null here" } } as never,
      { type: "custom_message", customType: "zita-decision", display: true, content: "**Rejected review · Null dereference**", details: { ...details, decision: "reject" } } as never,
      { type: "custom_message", customType: "zita-accepted", display: true, content: "**Accepted review**", details: { ...details, title: "Older card" } } as never,
    );

    const again = session(root, old, [nulls]);
    await again.emit("session_start", { type: "session_start", reason: "resume" });
    expect(again.transcript()).toEqual([
      ["✗ Null dereference ▸", "  src/user.ts:2 · nulls · rejected"],
      ["◆ Older card ▸", "  src/user.ts:2 · nulls · accepted"],
    ]);
    await again.tools[0]!.execute("call-1", { findingId: idAt(1), decision: "accept", reason: "the default should be a guest user" });
    // No reviewer ran in this session, so the card has no reviewer's name, as before.
    expect(again.transcript().at(-1)).toEqual(["◆ Null assigned ▸", "  src/user.ts:1 · accepted"]);
  });

  test("a reviewer whose IDs are all pending does not run on a matching write; one with an applied ID does", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    write(
      root,
      ".zita/checks.json",
      JSON.stringify({
        checks: {
          "DAT-5": { status: "pending", reason: "not yet" },
          "DAT-6": { status: "not-applicable", reason: "no casts here" },
          "DAT-2": { status: "applied" },
        },
      }),
    );
    writeRoles(root);
    const model = fakeModel(makeDir("zita-model-"), []);
    process.argv[1] = model.script;
    const section = "Only legal states";
    const pi = session(root, [], [
      { ...nulls, name: "off", checks: [{ id: "DAT-5", section }, { id: "DAT-6", section }], judges: "OFF REVIEWER" },
      { ...nulls, name: "on", checks: [{ id: "DAT-5", section }, { id: "DAT-2", section }], judges: "ON REVIEWER" },
    ]);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/user.ts", "const user = null;\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });

    await until(() => expect(model.calls()).toHaveLength(1));
    await new Promise((done) => setTimeout(done, 600));
    const calls = model.calls();
    expect(calls).toHaveLength(1);
    const prompt = calls[0]![calls[0]!.indexOf("--system-prompt") + 1];
    expect(prompt).toContain("ON REVIEWER");
    expect(calls.flat().join(" ")).not.toContain("OFF REVIEWER");
    await pi.emit("session_shutdown", { type: "session_shutdown" });
  });

  test("a reviewer scoped to a role runs on a file that plays it and not on one that does not", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    writeAllApplied(root);
    // Two projects, each with its own layout: actions sit in different folders.
    writeRoles(root, [
      { name: "server", root: "server", roles: { action: { include: ["features/*/actions/**"] } } },
      { name: "web", root: "web", roles: { action: { include: ["src/mutations/**"] } } },
    ]);
    const model = fakeModel(makeDir("zita-model-"), []);
    process.argv[1] = model.script;

    const pi = session(root, [], [
      { ...nulls, name: "actions", roles: ["action"], judges: "ACTION REVIEWER" },
      { ...nulls, name: "edges", roles: ["edge"], judges: "EDGE REVIEWER" },
    ]);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([]);
    write(root, "server/features/billing/domain/invoice.ts", "export const total = 1;\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "server/features/billing/domain/invoice.ts" }, isError: false });
    write(root, "web/src/mutations/pay.ts", "export const pay = 1;\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "web/src/mutations/pay.ts" }, isError: false });

    await until(() => expect(model.calls()).toHaveLength(1));
    await new Promise((done) => setTimeout(done, 600));
    const calls = model.calls();
    // Only the web action was reviewed: the server file is domain code, not an action.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.join(" ")).toContain("ACTION REVIEWER");
    // No project maps the edge role, so its reviewer is off.
    expect(calls.flat().join(" ")).not.toContain("EDGE REVIEWER");

    await pi.command("status");
    const status = pi.notifications.at(-1)!.message;
    expect(status).toContain("DAT-5");
    expect(status.split("\n").find((line) => line.startsWith("DAT-5 "))).toContain(
      "reviewer actions (does not block), reviewer edges (off: role not mapped)",
    );
    await pi.emit("session_shutdown", { type: "session_shutdown" });
  });

  test("without roles.json no role is mapped and no reviewer runs; an invalid one is named once at session start", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    writeAllApplied(root);
    const model = fakeModel(makeDir("zita-model-"), [finding]);
    process.argv[1] = model.script;

    const pi = session(root, [], [nulls]);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([]);
    write(root, "src/user.ts", "const user = null;\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });
    await new Promise((done) => setTimeout(done, 600));
    expect(model.calls()).toEqual([]);

    write(root, ".zita/roles.json", JSON.stringify({ projects: [{ name: "app", root: ".", roles: { features: { include: ["**"] } } }] }));
    const again = session(root, [], [nulls]);
    await again.emit("session_start", { type: "session_start", reason: "startup" });
    expect(again.notifications).toHaveLength(1);
    expect(again.notifications[0]!.level).toBe("warning");
    expect(again.notifications[0]!.message).toContain(`zita: ${join(root, ".zita/roles.json")} is invalid: projects.0.roles`);
  });

  test("with no reviewers.json zita's reviewers run as shipped; the repo's file sets a reviewer's note, model and roles", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    writeAllApplied(root);
    writeRoles(root);
    const model = fakeModel(makeDir("zita-model-"), []);
    process.argv[1] = model.script;
    const edit = async (pi: ReturnType<typeof session>, file: string) => {
      write(root, file, "export const user = null;\n");
      await pi.emit("tool_result", { toolName: "write", input: { path: file }, isError: false });
    };

    const shipped = session(root, [], [nulls]);
    await shipped.emit("session_start", { type: "session_start", reason: "startup" });
    await edit(shipped, "src/user.ts");
    await until(() => expect(model.calls()).toHaveLength(1));
    const [first] = model.calls();
    expect(first![first!.indexOf("--model") + 1]).toBe("fake/reviewer");
    expect(first![first!.indexOf("--system-prompt") + 1]).not.toContain("## In this codebase");
    await shipped.emit("session_shutdown", { type: "session_shutdown" });

    // The repo moves the reviewer to its tests, on another model, with a note.
    write(
      root,
      ".zita/reviewers.json",
      JSON.stringify({ reviewers: { nulls: { note: "NULLS NOTE", model: "other/model", roles: ["test"] } } }),
    );
    const overridden = session(root, [], [nulls]);
    await overridden.emit("session_start", { type: "session_start", reason: "startup" });
    expect(overridden.notifications).toEqual([]);
    await edit(overridden, "src/user.ts");
    await edit(overridden, "src/user.test.ts");
    await until(() => expect(model.calls()).toHaveLength(2));
    await new Promise((done) => setTimeout(done, 600));
    const calls = model.calls();
    expect(calls).toHaveLength(2);
    const second = calls[1]!;
    // Only the test file was reviewed: src/user.ts is domain code, which the reviewer no longer reads.
    expect(second[second.indexOf("--model") + 1]).toBe("other/model");
    expect(second[second.indexOf("--system-prompt") + 1]).toContain("## In this codebase\n\nHow the criterion above shows up in this repo. If this note and the criterion disagree, the criterion wins.\n\nNULLS NOTE");

    // A reviewer zita does not ship is refused, with the file named once at session start.
    write(root, ".zita/reviewers.json", JSON.stringify({ reviewers: { mine: { note: "x" } } }));
    const refused = session(root, [], [nulls]);
    await refused.emit("session_start", { type: "session_start", reason: "startup" });
    await until(() => expect(refused.notifications).toHaveLength(1));
    expect(refused.notifications[0]!.message).toContain(`${join(root, ".zita/reviewers.json")}: reviewers`);
  });

  test("with no .zita/ the reviewers stay silent and add no tool", async () => {
    const root = makeRepo();
    write(root, "pair-programmer.reviewers.json", JSON.stringify({ reviewers: [reviewer] }));
    const model = fakeModel(makeDir("zita-model-"), [finding]);
    process.argv[1] = model.script;

    const pi = session(root, [], [nulls]);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/user.ts", "const user = null;\nconsole.log(user.name);\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });
    await new Promise((done) => setTimeout(done, 600));

    expect(pi.notifications).toEqual([]);
    expect(pi.tools).toEqual([]);
    expect(model.calls()).toEqual([]);
    expect(pi.sent).toEqual([]);
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/user.ts" } })).toBeUndefined();
  });

  test.each([
    ["zita.json is invalid", '{"version":2}', null, ".zita/zita.json is invalid: version:"],
    ["reviewers.json is invalid", '{"version":1}', "{ not json", ".zita/reviewers.json: invalid JSON"],
  ])("warns once at session start, naming the file and problem, when %s", async (_case, config, reviewers, problem) => {
    const root = makeRepo();
    write(root, ".zita/zita.json", config);
    writeAllApplied(root);
    if (reviewers !== null) write(root, ".zita/reviewers.json", reviewers);

    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    await until(() => expect(pi.notifications).toHaveLength(1));
    expect(pi.notifications[0]!.level).toBe("warning");
    expect(pi.notifications[0]!.message).toContain(join(root, problem.split(":")[0]!.split(" ")[0]!));
    expect(pi.notifications[0]!.message).toContain(problem);

    await pi.emit("tool_result", { toolName: "write", input: { path: "x.ts" }, isError: false });
    await pi.emit("tool_call", { toolName: "edit", input: { path: "x.ts" } });
    expect(pi.notifications).toHaveLength(1);
  });

  test("switching to a session without .zita/ stops the reviewers and removes the decision tool", async () => {
    const on = makeRepo();
    write(on, ".zita/zita.json", '{"version":1}');
    const pi = session(on);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.activeTools()).toContain("zita_decide");

    pi.ctx.cwd = makeRepo();
    await pi.emit("session_start", { type: "session_start", reason: "resume" });
    expect(pi.activeTools()).not.toContain("zita_decide");

    pi.ctx.cwd = on;
    await pi.emit("session_start", { type: "session_start", reason: "resume" });
    expect(pi.activeTools().filter((tool) => tool === "zita_decide")).toHaveLength(1);
    expect(pi.tools).toHaveLength(1);
  });
});

/** The lines of one type in the findings log of the checkout at `root`. */
const logged = (root: string, type: string): Record<string, unknown>[] => {
  const log = join(repoHome(root), "findings.jsonl");
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((record) => record["type"] === type);
};
/** The decision lines in the findings log of the checkout at `root`. */
const decisionsLogged = (root: string) => logged(root, "decision");

/** A rule for DAT-6 that flags every cast but `as const`, in domain code. */
const castRule = `id: no-blind-casts
check: DAT-6
roles: [domain]
exceptRoles: [test]
language: TypeScript
message: A cast tells the compiler to stop checking. Parse or narrow the value instead.
rule:
  kind: as_expression
  not:
    pattern: $VALUE as const
fixtures:
  invalid:
    - const user = input as User;
  valid:
    - const sizes = [1, 2] as const;
`;

/**
 * A repo with zita on, the default role map, every ID applied unless `checks`
 * says otherwise, and `files` (paths under `.zita/` to their content).
 */
const pythonRule = `id: no-typing-cast
check: DAT-6
roles: [domain]
language: Python
message: A cast tells the type checker to stop checking. Parse or narrow the value instead.
rule:
  pattern: cast($TYPE, $VALUE)
fixtures:
  invalid:
    - user = cast(User, data)
  valid:
    - user = User.model_validate(data)
`;

const ruff = await which("ruff", process.env);

const zitaRepo = (files: Record<string, string>, checks?: Record<string, unknown>) => {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}');
  write(root, ".zita/checks.json", JSON.stringify({ checks: { ...allApplied(), ...checks } }));
  writeRoles(root);
  for (const [path, content] of Object.entries(files)) write(root, `.zita/${path}`, content);
  return root;
};

/** The lines of a findings message that each present one finding. */
const findingLines = (message: Message) => message.content.split("\n").filter((line) => line.startsWith("- "));

describe("zita's reviewers in pigen", () => {
  test("the model receives the reviewer's core, then pigen's note, then what pigen's rules and lint already report for its IDs", async () => {
    const root = makeRepo();
    cpSync(join(import.meta.dirname, "fixtures", "pigen", ".zita"), join(root, ".zita"), { recursive: true });
    writeAllApplied(root);
    const notes = (JSON.parse(readFileSync(join(root, ".zita/reviewers.json"), "utf8")) as { reviewers: Record<string, { note: string }> })
      .reviewers;
    const model = fakeModel(makeDir("zita-model-"), []);
    process.argv[1] = model.script;

    const pi = session(root, [], REVIEWER_CORES);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([]);
    // Web domain code inside a feature.
    const file = "apps/web/src/features/session/domain/turns.ts";
    write(root, file, "export const turns = (count: number) => count + 1;\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: file }, isError: false });

    const promptOf = (name: string) => {
      const core = REVIEWER_CORES.find((each) => each.name === name)!;
      const args = model.calls().find((call) => call[call.indexOf("--system-prompt") + 1]!.includes(coreText(core)));
      return args?.[args.indexOf("--system-prompt") + 1];
    };
    await until(() => {
      expect(promptOf("illegal-states")).toBeDefined();
      expect(promptOf("code-entropy")).toBeDefined();
    });

    const states = promptOf("illegal-states")!;
    const core = coreText(REVIEWER_CORES.find((each) => each.name === "illegal-states")!);
    const order = [
      core,
      "## In this codebase",
      notes["illegal-states"]!.note,
      "## Already reported",
    ].map((part) => states.indexOf(part));
    expect(order.every((at) => at >= 0), String(order)).toBe(true);
    expect(order).toEqual(order.toSorted((left, right) => left - right));
    const reported = states.slice(order.at(-1));
    expect(reported).toContain("- DAT-2, rule dat-2-second-boolean-field: DAT-2: a second boolean in one type multiplies its states");
    expect(reported).toContain("- ARC-9, rule arc-9-strict-wire-schemas: ARC-9: a wire schema rejects keys it does not know.");
    // Only its own IDs: a rule of another ID is the note's business, not the generated list's.
    expect(states).not.toContain("rule dat-6-no-blind-casts");

    // Lint mapped to one of a reviewer's IDs is listed too.
    expect(promptOf("code-entropy")).toContain("- SIM-4, lint rule noTsIgnore (Biome, suspicious)");
    expect(promptOf("code-entropy")).toContain("- FEA-11, lint rule noAlert (Biome, suspicious)");
    // A reviewer pigen keeps off domain code does not read the file.
    expect(promptOf("state-home")).toBeUndefined();
  });
});

describe("rules from .zita/rules/", () => {
  /** `rules` as one rule file. */
  const repoWithRules = (rules: string, checks?: Record<string, unknown>) => zitaRepo({ "rules/casts.yml": rules }, checks);

  test("an edit that breaks a rule gives a finding with its ID and skill, held until it is decided, and shown as the same card", async () => {
    const root = repoWithRules(castRule);
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([]);

    // Neither a file outside the rule's roles nor one in its exceptRoles is checked.
    write(root, "scripts/load.ts", "export const user = input as User;\n");
    write(root, "src/user.test.ts", "export const user = input as User;\n");
    write(root, "src/user.ts", "export const sizes = [1] as const;\nexport const user = input as User;\n");
    for (const path of ["scripts/load.ts", "src/user.test.ts", "src/user.ts"])
      await pi.emit("tool_result", { toolName: "edit", input: { path }, isError: false });

    await until(() => expect(pi.sent).toHaveLength(1));
    const [message] = pi.sent;
    expect(message!.customType).toBe("zita-findings");
    const lines = findingLines(message!);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^- [0-9a-f]+ src\/user\.ts:2 DAT-6 No blind casts$/);
    expect(message!.content).toContain("input as User — A cast tells the compiler to stop checking.");
    expect(message!.content).toContain("the choose-the-right-state skill teaches the fix");
    const id = /- ([0-9a-f]+) src\/user\.ts:2/.exec(message!.content)![1]!;

    // The same gate as a reviewer's finding: every other tool call waits for a decision.
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/user.ts" } })).toMatchObject({ block: true });
    const verdict = await pi.tools[0]!.execute("call-1", { findingId: id, decision: "accept", reason: "parse it with the schema" });
    expect(verdict.details.saved).toBe(true);
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/user.ts" } })).toBeUndefined();

    const card = (pi.entries as Message[]).find((entry) => entry.customType === "zita-decision")!;
    expect(pi.draw(card)![1]).toBe("  src/user.ts:2 · no-blind-casts · accepted");
    // The developer sees it on the finding's own card.
    expect(pi.transcript().map((shown) => shown[1])).toEqual(["   src/user.ts:2 · no-blind-casts · accepted"]);
  });

  test("a rule's finding on a line the task did not change is not put to the agent; one on a line it added is", async () => {
    const root = repoWithRules(castRule);
    // Already wrong when the task starts.
    write(root, "src/user.ts", "export const user = input as User;\n");
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });

    write(root, "src/user.ts", "export const user = input as User;\nexport const admin = other as Admin;\n");
    await pi.emit("tool_result", { toolName: "edit", input: { path: "src/user.ts" }, isError: false });

    await until(() => expect(pi.sent).toHaveLength(1));
    expect(findingLines(pi.sent[0]!)).toEqual([expect.stringMatching(/^- [0-9a-f]+ src\/user\.ts:2 DAT-6 No blind casts$/)]);
  });

  test("a rule whose ID is not applied does not fire", async () => {
    const root = repoWithRules(castRule, { "DAT-6": { status: "pending", reason: "too many casts today" } });
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/user.ts", "export const user = input as User;\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });
    await new Promise((done) => setTimeout(done, 600));
    expect(pi.sent).toEqual([]);
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/user.ts" } })).toBeUndefined();
  });

  test("a rule with no ID or an unknown ID is refused at load and reported; the others still run", async () => {
    const noId = castRule.replace("id: no-blind-casts\ncheck: DAT-6\n", "id: no-id\n");
    const unknownId = castRule.replace("id: no-blind-casts\ncheck: DAT-6\n", "id: unknown-id\ncheck: XYZ-1\n");
    const root = repoWithRules([noId, unknownId, castRule].join("---\n"));
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([
      {
        level: "warning",
        message: [
          `zita: 2 rules in ${join(root, ".zita/rules")} refused; they do not run:`,
          "- no-id (casts.yml): check: the rule names no zita check ID",
          "- unknown-id (casts.yml): check: XYZ-1 is not a zita check ID",
        ].join("\n"),
      },
    ]);

    write(root, "src/user.ts", "export const user = input as User;\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });
    await until(() => expect(pi.sent).toHaveLength(1));
    expect(findingLines(pi.sent[0]!)).toHaveLength(1);

    await pi.command("status");
    const status = pi.notifications.at(-1)!;
    expect(status.level).toBe("warning");
    expect(status.message.split("\n").find((line) => line.startsWith("DAT-6 "))).toMatch(/rule no-blind-casts \(does not block\)$/);
    expect(status.message).toContain("Refused rules (2)");
    expect(status.message).toContain("- unknown-id (casts.yml): check: XYZ-1 is not a zita check ID");
  });

  test("an edit to a Python file gets the finding of a rule written for Python", async () => {
    const roles = { projects: [{ name: "api", root: ".", roles: { domain: { include: ["app/**/*.py"] } } }] };
    const root = zitaRepo({ "rules/casts.yml": pythonRule, "roles.json": JSON.stringify(roles) });
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([]);

    write(root, "app/users.py", "from typing import cast\n\nuser = cast(User, data)\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "app/users.py" }, isError: false });

    await until(() => expect(pi.sent).toHaveLength(1));
    const lines = findingLines(pi.sent[0]!);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^- [0-9a-f]+ app\/users\.py:3 DAT-6 No blind casts$/);
    expect(pi.sent[0]!.content).toContain("cast(User, data) — A cast tells the type checker to stop checking.");
  });
});

describe("lint from .zita/lint.json", () => {
  /** `lint` as the lint mapping. */
  const repoWithLint = (lint: unknown, checks?: Record<string, unknown>) => zitaRepo({ "lint.json": JSON.stringify(lint) }, checks);

  test("an edit that breaks a mapped lint rule gives a finding with its ID and skill, held until it is decided, and shown as the same card", async () => {
    const root = repoWithLint({ rules: { noConsole: { check: "PRD-14" }, noExplicitAny: { check: "ARC-7", exceptRoles: ["test"] } } });
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([]);

    // A file that plays no role, and one in a rule's exceptRoles, are not linted by it.
    write(root, "scripts/load.ts", "console.log(1);\n");
    write(root, "src/user.test.ts", "export const user: any = 1;\n");
    write(root, "src/user.ts", "export function show(name: string): void {\n  console.log(name);\n}\n");
    for (const path of ["scripts/load.ts", "src/user.test.ts", "src/user.ts"])
      await pi.emit("tool_result", { toolName: "edit", input: { path }, isError: false });

    await until(() => expect(pi.sent).toHaveLength(1));
    const [message] = pi.sent;
    expect(message!.customType).toBe("zita-findings");
    const lines = findingLines(message!);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^- [0-9a-f]+ src\/user\.ts:2 PRD-14 Structured logs$/);
    expect(message!.content).toContain("console.log — Don't use console. (lint rule noConsole; the server-use-case skill teaches the fix)");
    expect(message!.content).not.toContain("Blocking:");
    const id = /- ([0-9a-f]+) src\/user\.ts:2/.exec(message!.content)![1]!;

    // The same gate as every other finding: the next tool call waits for a decision. With no override, it is accepted or rejected, not disputed.
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/user.ts" } })).toMatchObject({ block: true });
    expect((await pi.tools[0]!.execute("call-1", { findingId: id, decision: "dispute", reason: "logs are fine" })).details.saved).toBe(false);
    expect((await pi.tools[0]!.execute("call-2", { findingId: id, decision: "reject", reason: "this module is the logger" })).details.saved).toBe(true);
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/user.ts" } })).toBeUndefined();
    const card = (pi.entries as Message[]).find((entry) => entry.customType === "zita-decision")!;
    expect(pi.draw(card)![1]).toBe("  src/user.ts:2 · noConsole · rejected");
    expect(pi.transcript().map((shown) => shown[1])).toEqual(["   src/user.ts:2 · noConsole · rejected"]);

    await pi.command("status");
    const status = pi.notifications.at(-1)!.message;
    expect(status.split("\n").find((line) => line.startsWith("PRD-14 "))).toMatch(/lint noConsole \(does not block\)$/);
    expect(status.split("\n").find((line) => line.startsWith("ARC-7 "))).toMatch(/lint noExplicitAny \(does not block\)$/);
  });

  test('marked "blocking": true, a lint finding is fixed or disputed, never rejected', async () => {
    const root = repoWithLint({ rules: { noConsole: { check: "PRD-14" } } }, { "PRD-14": { status: "applied", blocking: true } });
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/user.ts", "export function show(name: string): void {\n  console.log(name);\n}\n");
    await pi.emit("tool_result", { toolName: "edit", input: { path: "src/user.ts" }, isError: false });
    await until(() => expect(pi.sent).toHaveLength(1));
    expect(pi.sent[0]!.content).toContain("Blocking: fix it and accept it, or dispute it.");
    const id = /- ([0-9a-f]+) src\/user\.ts:2/.exec(pi.sent[0]!.content)![1]!;

    expect((await pi.tools[0]!.execute("call-1", { findingId: id, decision: "reject", reason: "logs are fine" })).details.saved).toBe(false);
    expect((await pi.tools[0]!.execute("call-2", { findingId: id, decision: "dispute", reason: "this is a script" })).details.saved).toBe(true);
    await pi.command("status");
    expect(pi.notifications.at(-1)!.message.split("\n").find((line) => line.startsWith("PRD-14 "))).toMatch(/yes \(override\) .*lint noConsole \(blocks\)$/);
  });

  test("a lint rule mapped to an ID that is not applied stays silent", async () => {
    const root = repoWithLint({ rules: { noConsole: { check: "PRD-14" } } }, { "PRD-14": { status: "pending", reason: "no logger yet" } });
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/user.ts", "console.log(1);\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });
    await new Promise((done) => setTimeout(done, 1500));
    expect(pi.sent).toEqual([]);
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/user.ts" } })).toBeUndefined();
    await pi.command("status");
    expect(pi.notifications.at(-1)!.message.split("\n").find((line) => line.startsWith("PRD-14 "))).toMatch(/off$/);
  });

  test("only the mapped rules run: the repo's own lint config is not read, and formatting gives no finding", async () => {
    const root = repoWithLint({ rules: { noConsole: { check: "PRD-14" } } });
    // The repo's own Biome config turns noConsole off and noDebugger and the formatter on. zita reads none of it.
    write(
      root,
      "biome.json",
      JSON.stringify({ formatter: { enabled: true }, linter: { rules: { suspicious: { noConsole: "off", noDebugger: "error" } } } }),
    );
    write(root, ".eslintrc.json", JSON.stringify({ rules: { "no-debugger": "error" } }));
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    // Badly formatted, a debugger statement, an any, and one console call.
    write(root, "src/user.ts", "export   function show( name:any ){\ndebugger;\n    console.log(name)\n}\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });
    await until(() => expect(pi.sent).toHaveLength(1));
    const lines = findingLines(pi.sent[0]!);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/src\/user\.ts:3 PRD-14 Structured logs$/);
  });

  test("a rule that follows imports sees the rest of the repo", async () => {
    const root = repoWithLint({ rules: { noImportCycles: { check: "ARC-2" } } });
    write(root, "src/b.ts", 'import { a } from "./a.ts";\nexport const b = () => a();\n');
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/a.ts", 'import { b } from "./b.ts";\nexport const a = () => b();\n');
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/a.ts" }, isError: false });
    await until(() => expect(pi.sent).toHaveLength(1));
    expect(findingLines(pi.sent[0]!)[0]).toMatch(/src\/a\.ts:1 ARC-2 No dependency cycles$/);
  });

  test("a mapping with an unknown rule, an unknown ID or options Biome does not take is refused and reported; the others still run", async () => {
    const root = repoWithLint({
      rules: {
        noConsole: { check: "PRD-14" },
        noSuchRule: { check: "PRD-14" },
        noExplicitAny: { check: "XYZ-1" },
        useMaxParams: { check: "SIM-7", options: { bogus: 1 } },
        "format": { check: "SIM-1" },
      },
    });
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([
      {
        level: "warning",
        message: [
          `zita: 4 lint rules in ${join(root, ".zita/lint.json")} refused; they do not run:`,
          "- noSuchRule: Biome has no lint rule named noSuchRule",
          "- noExplicitAny: check: XYZ-1 is not a zita check ID",
          '- useMaxParams: Biome does not take these options for useMaxParams: {"bogus":1}',
          "- format: Biome has no lint rule named format",
        ].join("\n"),
      },
    ]);
    write(root, "src/user.ts", "console.log(1);\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });
    await until(() => expect(pi.sent).toHaveLength(1));
    expect(findingLines(pi.sent[0]!)).toHaveLength(1);

    await pi.command("status");
    const status = pi.notifications.at(-1)!;
    expect(status.level).toBe("warning");
    expect(status.message).toContain("Refused lint rules (4)");
  });
});

describe("ruff lint from .zita/lint.json", () => {
  /** One project whose `src/` is domain code, TypeScript and Python alike. */
  const pythonRoles = [{ name: "app", root: ".", roles: { domain: { include: ["src/**"] } } }];
  const rules = { S113: { linter: "ruff", check: "PRD-1" }, noConsole: { check: "PRD-14" } };
  const request = 'import requests\n\n\ndef load(url):\n    return requests.get(url)\n';
  const PYTHON_APP = JSON.stringify({ version: 1, projects: { app: { language: "python" } } });

  test.skipIf(ruff === null)("an edit to a Python file gets the mapped ruff rule's finding, held until decided, and shown as the same card as Biome's", async () => {
    // The repo says where its ruff is; here, its virtual environment holds the machine's ruff.
    const root = zitaRepo({ "lint.json": JSON.stringify({ rules, ruff: { command: ".venv/bin/ruff" } }), "stack.json": PYTHON_APP });
    writeRoles(root, pythonRoles);
    write(root, ".venv/bin/.keep", "");
    symlinkSync(ruff!, join(root, ".venv/bin/ruff"));
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([]);

    write(root, "src/load.py", request);
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/load.py" }, isError: false });
    await until(() => expect(pi.sent).toHaveLength(1));
    const [message] = pi.sent;
    const lines = findingLines(message!);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^- [0-9a-f]+ src\/load\.py:5 PRD-1 Every call has a timeout$/);
    expect(message!.content).toContain(
      "requests.get — Probable use of `requests` call without timeout (lint rule S113; the outside-services skill teaches the fix)",
    );
    const id = /- ([0-9a-f]+) src\/load\.py:5/.exec(message!.content)![1]!;
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/load.py" } })).toMatchObject({ block: true });
    expect((await pi.tools[0]!.execute("call-1", { findingId: id, decision: "accept", reason: "add a timeout" })).details.saved).toBe(true);
    const card = (pi.entries as Message[]).find((entry) => entry.customType === "zita-decision")!;
    expect(pi.draw(card)![1]).toBe("  src/load.py:5 · S113 · accepted");
    expect(pi.transcript().map((shown) => shown[1])).toEqual(["   src/load.py:5 · S113 · accepted"]);

    await pi.command("status");
    expect(pi.notifications.at(-1)!.message.split("\n").find((line) => line.startsWith("PRD-1 "))).toMatch(/lint S113 \(blocks\)$/);
  });

  test("with no .zita/stack.json, ruff reads no project, and the session start and /zita status say what is not set", async () => {
    // A ruff that says its version and knows S113.
    const listed = JSON.stringify([{ code: "S113", status: { Stable: {} } }]);
    const root = zitaRepo({ "lint.json": JSON.stringify({ rules, ruff: { command: ".venv/bin/ruff" } }) });
    writeRoles(root, pythonRoles);
    chmodSync(write(root, ".venv/bin/ruff", `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "ruff 9.9.9"; else echo '${listed}'; fi\n`), 0o755);
    const NOT_SET = "not set in .zita/stack.json: projects.<p>.language (run the stack stage of /zita align-harness)";
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([{ level: "warning", message: `zita: ruff reads no project (${NOT_SET}): S113 is off.` }]);
    await pi.command("status");
    expect(pi.notifications.at(-1)!.message.split("\n").find((line) => line.startsWith("PRD-1 "))).toContain(`lint S113 (off: ${NOT_SET})`);
  });

  test("with ruff not set in .zita/, its rules are off with the reason, nothing is guessed, and Biome's still run", async () => {
    const root = zitaRepo({ "lint.json": JSON.stringify({ rules }) });
    writeRoles(root, pythonRoles);
    // A ruff where one is often kept is not looked for.
    if (ruff !== null) {
      write(root, ".venv/bin/.keep", "");
      symlinkSync(ruff, join(root, ".venv/bin/ruff"));
    }
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([
      { level: "warning", message: "zita: ruff is not set (not set in .zita/: ruff.command in lint.json): S113 is off." },
    ]);
    write(root, "src/load.py", request);
    write(root, "src/user.ts", "console.log(1);\n");
    for (const path of ["src/load.py", "src/user.ts"]) await pi.emit("tool_result", { toolName: "write", input: { path }, isError: false });
    await until(() => expect(pi.sent).toHaveLength(1));
    expect(findingLines(pi.sent[0]!)).toEqual([expect.stringMatching(/src\/user\.ts:1 PRD-14 /)]);
    await pi.command("status");
    expect(pi.notifications.at(-1)!.message.split("\n").find((line) => line.startsWith("PRD-1 "))).toMatch(
      /lint S113 \(off: not set in \.zita\/: ruff\.command in lint\.json\)/,
    );
  });
});

describe("blocking checks: fix or dispute", () => {
  /** A repo with zita on, every ID applied but for `checks`, and the cast rule. */
  const repo = (checks?: Record<string, unknown>) => zitaRepo({ "rules/casts.yml": castRule }, checks);

  /** Starts a session, writes a cast into domain code and waits for the rule's finding. Returns the session and the finding's ID. */
  const castFinding = async (root: string) => {
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/user.ts", "export const user = input as User;\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });
    await until(() => expect(pi.sent).toHaveLength(1));
    const id = /- ([0-9a-f]+) src\/user\.ts:1/.exec(pi.sent[0]!.content)![1]!;
    return { pi, id, decide: pi.tools[0]!, read: () => pi.emit("tool_call", { toolName: "edit", input: { path: "src/user.ts" } }) };
  };
  const cards = (pi: ReturnType<typeof session>) => (pi.entries as Message[]).filter((entry) => entry.customType === "zita-decision");

  test("a blocking finding cannot be rejected; a dispute needs a reason, shows as a card, releases the hold and leaves the finding open", async () => {
    const root = repo({ "DAT-6": { status: "applied", blocking: true } });
    const { pi, id, decide, read } = await castFinding(root);
    // The agent is told the finding blocks, and so is the developer, on its card.
    expect(pi.sent[0]!.content).toContain("Blocking: fix it and accept it, or dispute it.");
    expect(pi.transcript()).toEqual([[" ○ DAT-6 No blind casts ▸", "   src/user.ts:1 · no-blind-casts · blocking · waiting for the agent"]]);

    // A rejection is refused, says why, and the hold stays.
    const rejected = await decide.execute("call-1", { findingId: id, decision: "reject", reason: "casts are fine here" });
    expect(rejected.details.saved).toBe(false);
    expect(rejected.content[0]!.text).toContain("blocking check: it cannot be rejected");
    expect(await read()).toMatchObject({ block: true });
    expect(cards(pi)).toEqual([]);

    // A dispute with no reason is not taken.
    const blank = await decide.execute("call-2", { findingId: id, decision: "dispute", reason: "   " });
    expect(blank.details.saved).toBe(false);
    expect(await read()).toMatchObject({ block: true });

    // A dispute with a reason is recorded and shown as the same card.
    const disputed = await decide.execute("call-3", { findingId: id, decision: "dispute", reason: "input is already parsed by the caller" });
    expect(disputed.details.saved).toBe(true);
    expect(cards(pi)).toHaveLength(1);
    expect(pi.draw(cards(pi)[0]!)).toEqual([
      "⚑ DAT-6 No blind casts ▾",
      "  src/user.ts:1 · no-blind-casts · disputed",
      "  input as User — A cast tells the compiler to stop checking. Parse or narrow the value instead. (rule no-blind-casts; the choose-the-right-state skill teaches the fix)",
      "  “input is already parsed by the caller”",
    ]);
    expect(cards(pi)[0]!.content).toContain("**Why disputed:** input is already parsed by the caller");

    // The agent goes on, but the finding stays open: it cannot be decided again, and the status lists it.
    expect(await read()).toBeUndefined();
    const again = await decide.execute("call-4", { findingId: id, decision: "accept", reason: "fixing it after all" });
    expect(again.details.saved).toBe(false);
    await pi.command("status");
    const status = pi.notifications.at(-1)!.message;
    expect(status).toContain('Open disputes in this session: 1\n- src/user.ts:1 DAT-6 No blind casts: "input is already parsed by the caller"');

    // A reload keeps the dispute open and its card.
    await pi.emit("session_shutdown", { type: "session_shutdown" });
    const reloaded = session(root, pi.entries);
    await reloaded.emit("session_start", { type: "session_start", reason: "reload" });
    expect(reloaded.draw(cards(pi)[0]!)![1]).toBe("  src/user.ts:1 · no-blind-casts · disputed");
    await reloaded.command("status");
    expect(reloaded.notifications.at(-1)!.message).toContain("Open disputes in this session: 1");
  });

  test("accepting a blocking finding (I will fix it) is taken", async () => {
    const { id, decide, read } = await castFinding(repo({ "DAT-6": { status: "applied", blocking: true } }));
    expect((await decide.execute("call-1", { findingId: id, decision: "accept", reason: "parse it with the schema" })).details.saved).toBe(true);
    expect(await read()).toBeUndefined();
  });

  test("with no override, the same finding is accept-or-reject: a dispute is refused, a rejection stands", async () => {
    const root = repo();
    const { pi, id, decide, read } = await castFinding(root);
    expect(pi.sent[0]!.content).not.toContain("Blocking:");

    const disputed = await decide.execute("call-1", { findingId: id, decision: "dispute", reason: "the check is wrong" });
    expect(disputed.details.saved).toBe(false);
    expect(disputed.content[0]!.text).toContain("non-blocking check: it is accepted or rejected, not disputed");
    expect(await read()).toMatchObject({ block: true });

    const rejected = await decide.execute("call-2", { findingId: id, decision: "reject", reason: "casts are fine here" });
    expect(rejected.details.saved).toBe(true);
    expect(await read()).toBeUndefined();
    expect(pi.draw(cards(pi)[0]!)![1]).toBe("  src/user.ts:1 · no-blind-casts · rejected");

    await pi.command("status");
    const status = pi.notifications.at(-1)!.message;
    expect(status.split("\n").find((line) => line.startsWith("DAT-6 "))).toMatch(/no \(default\) .*rule no-blind-casts \(does not block\)$/);
    expect(status).toContain("Open disputes in this session: 0");
  });

  test("each decision and settlement goes to the findings log with its check, its source, its reason and where it comes from; a reviewer's counts only under an ID it covers", async () => {
    const model = fakeModel(makeDir("zita-model-"), [
      { ...finding, title: "DAT-5 Null read" },
      { ...finding, line: 1, quote: "const user", title: "FEA-1 Reaches into a feature" },
    ]);
    process.argv[1] = model.script;
    const root = repo({ "DAT-6": { status: "applied", blocking: true } });
    // A branch with one commit, a configured identity, and a remote whose URL holds a password.
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
    git("config", "user.name", "Ada Lovelace");
    git("config", "user.email", "ada@example.com");
    git("remote", "add", "origin", "https://ada:s3cret@example.com/team/app.git");
    git("checkout", "-qb", "feature/login");
    git("commit", "-q", "--allow-empty", "--no-verify", "-m", "start");
    const commit = git("rev-parse", "HEAD");
    const provenance = {
      branch: "feature/login",
      commit,
      base: commit,
      repo: { name: basename(root), url: "https://example.com/team/app.git" },
      developer: { name: "Ada Lovelace", email: "ada@example.com" },
    };
    const pi = session(root, [], [nulls]);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    // From the session's start, zita's folder for the repo names it.
    expect(JSON.parse(readFileSync(join(repoHome(root), "repo.json"), "utf8"))).toEqual({ ...provenance.repo, path: root });
    write(root, "src/user.ts", "const user = input as User;\nconsole.log(user.name);\n");
    await writeChecked(pi, "src/user.ts", 3);
    const ids = () => [...pi.sent.map((message) => message.content).join("\n").matchAll(/- ([0-9a-f]+) src\/user\.ts:\d+ (\S+)/g)];
    expect(pi.sent).toHaveLength(1);
    expect(ids()).toHaveLength(3);
    const idOf = (title: string) => ids().find((match) => match[2] === title)![1]!;
    const decide = pi.tools[0]!;
    await decide.execute("c1", { findingId: idOf("DAT-5"), decision: "reject", reason: "user is never null here" });
    await decide.execute("c2", { findingId: idOf("FEA-1"), decision: "accept", reason: "moving it" });
    // The rule's finding is titled with its ID and name.
    await decide.execute("c3", { findingId: idOf("DAT-6"), decision: "dispute", reason: "input is already parsed" });
    // A refused decision is not logged.
    await decide.execute("c4", { findingId: idOf("DAT-6"), decision: "accept", reason: "again" });

    // A person settles the dispute in the session.
    await pi.command("disputes");
    const id = /^([0-9a-f]{8}) {2}OPEN /m.exec(pi.notifications.at(-1)!.message)![1]!;
    await pi.command(`disputes waive ${id} parsed upstream`);

    expect(decisionsLogged(root)).toEqual([
      { type: "decision", time: expect.any(String), ...provenance, stage: "edit", source: "reviewer", check: "DAT-5", by: "nulls", blocking: false, decision: "reject", reason: "user is never null here", title: "DAT-5 Null read", file: "src/user.ts", line: 2 },
      // FEA-1 is not an ID the reviewer covers: it counts under no check.
      { type: "decision", time: expect.any(String), ...provenance, stage: "edit", source: "reviewer", check: null, by: "nulls", blocking: false, decision: "accept", reason: "moving it", title: "FEA-1 Reaches into a feature", file: "src/user.ts", line: 1 },
      { type: "decision", time: expect.any(String), ...provenance, stage: "edit", source: "rule", check: "DAT-6", by: "no-blind-casts", blocking: true, decision: "dispute", reason: "input is already parsed", title: "DAT-6 No blind casts", file: "src/user.ts", line: 1 },
    ]);
    expect(logged(root, "settlement")).toEqual([expect.objectContaining({ ...provenance, check: "DAT-6", state: "waived", settledBy: "person", reason: "parsed upstream" })]);
    expect(readFileSync(join(repoHome(root), "findings.jsonl"), "utf8")).not.toContain("s3cret");
  });

  test("a reviewer's finding is accepted or rejected by default, and blocks when the repo makes one of its IDs blocking", async () => {
    const model = fakeModel(makeDir("zita-model-"), [finding]);
    process.argv[1] = model.script;
    const reviewed = async (checks?: Record<string, unknown>) => {
      const root = repo(checks);
      const pi = session(root, [], [nulls]);
      await pi.emit("session_start", { type: "session_start", reason: "startup" });
      // No cast in this file: only the reviewer finds something.
      write(root, "src/user.ts", "const user = null;\nconsole.log(user.name);\n");
      await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });
      await until(() => expect(pi.sent).toHaveLength(1));
      return { decide: pi.tools[0]!, id: /- ([0-9a-f]+) src\/user\.ts:2/.exec(pi.sent[0]!.content)![1]! };
    };

    const soft = await reviewed();
    expect((await soft.decide.execute("c", { findingId: soft.id, decision: "dispute", reason: "wrong" })).details.saved).toBe(false);
    expect((await soft.decide.execute("c", { findingId: soft.id, decision: "reject", reason: "never null" })).details.saved).toBe(true);

    const hard = await reviewed({ "DAT-5": { status: "applied", blocking: true } });
    expect((await hard.decide.execute("c", { findingId: hard.id, decision: "reject", reason: "never null" })).details.saved).toBe(false);
    expect((await hard.decide.execute("c", { findingId: hard.id, decision: "dispute", reason: "never null" })).details.saved).toBe(true);
  });
});

describe("the per-edit checks run again at turn end", () => {
  /** The agent stops: pi's last actionable boundary before the run settles. */
  const stop = (pi: ReturnType<typeof session>) =>
    pi.emit("agent_before_settle", { type: "agent_before_settle", outcome: "completed", entries: [], continue: false, context: {} }) as Promise<
      { entries: Message[]; continue: boolean } | undefined
    >;
  const idOn = (pi: ReturnType<typeof session>, line: number) =>
    pi.sent.map((message) => new RegExp(`- ([0-9a-f]+) src/user\\.ts:${String(line)} `).exec(message.content)?.[1]).find((id) => id !== undefined)!;

  test("a finding disputed per edit is open at turn end: not sent back, shown to the developer; no reviewer runs there", async () => {
    const model = fakeModel(makeDir("zita-model-"), [finding]);
    process.argv[1] = model.script;
    // One of zita's shipped reviewers, on domain code, given the fake model by the repo's override.
    const root = zitaRepo({ "rules/casts.yml": castRule, "reviewers.json": JSON.stringify({ reviewers: { "illegal-states": { model: "fake/reviewer" } } }) }, { "DAT-6": { status: "applied", blocking: true } });
    const pi = session(root, [], REVIEWER_CORES.filter((core) => core.name === "illegal-states"));
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/user.ts", "export const user = input as User;\nconsole.log(user.name);\n");
    await writeChecked(pi, "src/user.ts", 2);
    expect(pi.sent).toHaveLength(1);
    expect(idOn(pi, 1) && idOn(pi, 2)).toBeTruthy();
    const decide = pi.tools[0]!;
    expect((await decide.execute("c1", { findingId: idOn(pi, 1), decision: "dispute", reason: "input is already parsed by the caller" })).details.saved).toBe(true);
    expect((await decide.execute("c2", { findingId: idOn(pi, 2), decision: "reject", reason: "user is never null" })).details.saved).toBe(true);
    expect(model.calls()).toHaveLength(1);

    // The rule runs again on the change and finds the disputed cast: an open dispute does not send the agent back again.
    expect(await stop(pi)).toBeUndefined();
    const shown = pi.notifications.at(-1)!.message;
    expect(shown).toContain("zita: open disputes wait for a person (1).");
    expect(shown).toMatch(/\(src\/user\.ts:1\) → choose-the-right-state \[[0-9a-f]{8}\]\n {2}disputed by the agent \(dispute [0-9a-f]{8}\): “input is already parsed by the caller”\. Open until a person settles it/);
    // Reviewers never run at a gate: the one new model call is the judge's, on zita's judge model.
    // Its answer here is no verdict, so the dispute stays open, and the developer is told.
    expect(model.calls()).toHaveLength(2);
    expect(model.calls()[1]).toEqual(expect.arrayContaining(["--model", DISPUTE_JUDGE_MODEL]));
    expect(pi.notifications.some((note) => note.message.startsWith("zita: the judge could not settle 1 dispute"))).toBe(true);

    // Every decision went to the findings log, and the summary reads them.
    expect(decisionsLogged(root).map(({ stage, source, check, decision, reason }) => [stage, source, check, decision, reason])).toEqual([
      ["edit", "rule", "DAT-6", "dispute", "input is already parsed by the caller"],
      // The shipped reviewer's title names no check ID: it counts under no check.
      ["edit", "reviewer", null, "reject", "user is never null"],
    ]);
    await pi.command("findings");
    const summary = pi.notifications.at(-1)!;
    expect(summary.level).toBe("info");
    expect(summary.message).toContain("Findings: 1 run (1 turn-end) and 2 decisions");
    expect(summary.message).toMatch(/ 1 100% +0 +0 +DAT-6 No blind casts\n.*disputed \d{4}-\d{2}-\d{2}: “input is already parsed by the caller”/);
  });

  test("a dispute a person upholds sends the agent back, and cannot be disputed or rejected; one a person waives is no longer put to it", async () => {
    const root = zitaRepo({ "rules/casts.yml": castRule, "stack.json": NO_LOCKFILES_STACK }, { "DAT-6": { status: "applied", blocking: true } });
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/user.ts", "export const user = input as User;\n");
    await writeChecked(pi, "src/user.ts", 1);
    const decide = pi.tools[0]!;
    expect((await decide.execute("c1", { findingId: idOn(pi, 1), decision: "dispute", reason: "input is already parsed" })).details.saved).toBe(true);
    expect(await stop(pi)).toBeUndefined();

    // A person lists the disputes and upholds this one.
    await pi.command("disputes");
    const listed = pi.notifications.at(-1)!.message;
    expect(listed).toContain("Disputes in this checkout: 1 open, 0 upheld, 0 waived.");
    const id = /^([0-9a-f]{8}) {2}OPEN {2}DAT-6 No blind casts \(src\/user\.ts\)$/m.exec(listed)![1]!;
    await pi.command(`disputes uphold ${id} parse it at the edge`);
    expect(pi.notifications.at(-1)).toMatchObject({ level: "info", message: expect.stringContaining(`Dispute ${id} (DAT-6, src/user.ts) is upheld.`) });

    // The agent stops again, having changed nothing: the upheld finding sends it back.
    const sentBack = await stop(pi);
    expect(sentBack?.continue).toBe(true);
    const message = sentBack!.entries[0]!.content;
    expect(message).toContain("src/user.ts:1 DAT-6 · No blind casts");
    expect(message).toContain("Upheld by the person on");
    const upheld = /- ([0-9a-f]+) src\/user\.ts:1 DAT-6/.exec(message)![1]!;
    const refused = await decide.execute("c2", { findingId: upheld, decision: "dispute", reason: "still parsed" });
    expect(refused.details.saved).toBe(false);
    expect(refused.content[0]!.text).toContain("the dispute was upheld");
    expect((await decide.execute("c3", { findingId: upheld, decision: "reject", reason: "still parsed" })).details.saved).toBe(false);
    expect((await decide.execute("c4", { findingId: upheld, decision: "accept", reason: "parsing it" })).details.saved).toBe(true);
    const size = /- ([0-9a-f]+) \(the change\) CTX-1/.exec(message)![1]!;
    expect((await decide.execute("c5", { findingId: size, decision: "accept", reason: "small" })).details.saved).toBe(true);

    // The person reverses it: waived, the same cast written again per edit is not put to the agent.
    await pi.command(`disputes waive ${id} the caller parses it after all`);
    // A second cast, not disputed, comes in the same write and is put to the agent alone.
    write(root, "src/user.ts", "export const user = input as User;\nexport const other = raw as Other;\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });
    let held: { reason?: string } | undefined;
    const read = async () => {
      held = (await pi.emit("tool_call", { toolName: "edit", input: { path: "src/user.ts" } })) as typeof held;
    };
    await until(() => expect(held?.reason).toContain("src/user.ts:2 DAT-6"), read);
    expect(held?.reason).not.toContain("src/user.ts:1 DAT-6");
  });
});

describe("the check manifest at session start", () => {
  const start = async (root: string) => {
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    return pi.notifications;
  };
  const manifest = (root: string) => join(root, ".zita/checks.json");

  test("warns once with the count of each kind of flag", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    const checks: Record<string, unknown> = { ...allApplied(), "FEA-5": { status: "pending" }, "XYZ-1": { status: "applied" } };
    delete checks["DAT-2"];
    write(root, ".zita/checks.json", JSON.stringify({ checks }));
    expect(await start(root)).toEqual([
      {
        message: `zita: ${manifest(root)}: 1 check ID has no status, 1 unknown ID, 1 status with no reason. /zita status lists them.`,
        level: "warning",
      },
    ]);
  });

  test("warns when checks.json is missing, and zita stays on", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([
      {
        message: `zita: ${manifest(root)} is missing: 111 check IDs have no status. /zita status lists them.`,
        level: "warning",
      },
    ]);
    expect(pi.activeTools()).toContain("zita_decide");
  });

  test("warns when checks.json is invalid, naming the file and the problem", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, ".zita/checks.json", "{ nope");
    const notifications = await start(root);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.level).toBe("warning");
    expect(notifications[0]!.message).toContain(`zita: ${manifest(root)} is invalid: not valid JSON: `);
  });

  test("says nothing when every ID has a status", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    writeAllApplied(root);
    expect(await start(root)).toEqual([]);
  });
});

describe("the threshold overrides at session start", () => {
  test("warns once about an unknown threshold or a bad value, and zita stays on", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    writeAllApplied(root);
    write(root, ".zita/thresholds.json", JSON.stringify({ thresholds: { "test-lines-max": 50, "no-such-threshold": 3 } }));
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([
      {
        message: `zita: ${join(root, ".zita/thresholds.json")}: 1 unknown threshold; that override is ignored. /zita status lists them.`,
        level: "warning",
      },
    ]);
    expect(pi.activeTools()).toContain("zita_decide");
  });

  test("says nothing about valid overrides", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    writeAllApplied(root);
    write(root, ".zita/thresholds.json", JSON.stringify({ thresholds: { "test-lines-max": 50 } }));
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([]);
  });
});

describe("/zita subcommands", () => {
  test("toggle, clear, feed and stats are under /zita and nothing else is registered", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    const pi = session(root);
    expect(pi.commands()).toEqual(["zita"]);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });

    await pi.command("toggle");
    expect(pi.notifications.at(-1)).toEqual({ message: "zita reviews off.", level: "info" });
    await pi.command("toggle");
    expect(pi.notifications.at(-1)).toEqual({ message: "zita reviews on.", level: "info" });
    await pi.command("clear");
    expect(pi.notifications.at(-1)).toEqual({ message: "zita reviews cleared.", level: "info" });
    // Outside pi's terminal UI the feed falls back to the stats view, which needs a TUI.
    await pi.command("feed");
    expect(pi.notifications.at(-1)?.message).toBe("/zita stats requires an interactive terminal (TUI).");
    await pi.command("stats");
    expect(pi.notifications.at(-1)?.message).toBe("/zita stats requires an interactive terminal (TUI).");

    await pi.command("nope");
    expect(pi.notifications.at(-1)).toMatchObject({ level: "error", message: expect.stringContaining('Unknown /zita argument "nope"') });
  });

  test("when zita is off, a subcommand says why instead of running", async () => {
    const root = makeRepo();
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    await pi.command("stats");
    expect(pi.notifications).toEqual([
      { message: `zita is off: no .zita/ directory between ${root} and the git root ${root}.`, level: "info" },
    ]);
  });
});

describe("type errors on each edit", () => {
  /**
   * A repo with zita on, every ID applied but for `checks`, the default role map and a strict TypeScript project over
   * `src/` and `scripts/`, which the stack names. `stack` is the project's entry in `.zita/stack.json`; null writes none.
   */
  const typedRepo = (
    checks?: Record<string, unknown>,
    tsconfig: unknown = { compilerOptions: { strict: true, noEmit: true, types: [] }, include: ["src", "scripts"] },
    stack: unknown = { language: "typescript", typeConfig: "tsconfig.json" },
  ) => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, ".zita/checks.json", JSON.stringify({ checks: { ...allApplied(), ...checks } }));
    writeRoles(root);
    if (stack !== null) write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { app: stack } }));
    if (tsconfig !== null) write(root, "tsconfig.json", JSON.stringify(tsconfig));
    write(root, "src/age.ts", "export function age(born: number): number {\n  return 2026 - born;\n}\n");
    return root;
  };
  const edit = (pi: ReturnType<typeof session>, path: string) => pi.emit("tool_result", { toolName: "edit", input: { path }, isError: false });
  const settle = () => new Promise((done) => setTimeout(done, 800));
  const status = async (pi: ReturnType<typeof session>) => {
    await pi.command("status");
    return pi.notifications.at(-1)!.message;
  };

  test("in the middle of a turn a type error does not hold the agent: its next edit may be the one that fixes it; it is put to the agent when it stops with the error still there", async () => {
    const root = typedRepo();
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    pi.ctx.isIdle = () => false;

    write(root, "scripts/report.ts", 'import { age } from "../src/age";\n\nexport const years: string = age(1990);\n');
    await edit(pi, "scripts/report.ts");
    await settle();
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/age.ts" } })).toBeUndefined();
    expect(pi.sent).toEqual([]);

    pi.ctx.isIdle = () => true;
    await pi.emit("agent_settled", {});
    expect(pi.sent).toHaveLength(1);
    expect(pi.sent[0]!.content).toMatch(/scripts\/report\.ts:3 BLD-1 No type errors/);
  });

  test("marked blocking, an edit that introduces a type error gives a blocking BLD-1 finding for that file; the edit that fixes it gives none", async () => {
    const root = typedRepo({ "BLD-1": { status: "applied", blocking: true } });
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([]);

    // scripts/ plays no role: the type check reads every TypeScript file all the same.
    write(root, "scripts/report.ts", 'import { age } from "../src/age";\n\nexport const years: string = age(1990);\n');
    await edit(pi, "scripts/report.ts");
    await until(() => expect(pi.sent).toHaveLength(1));
    const message = pi.sent[0]!.content;
    const lines = message.split("\n").filter((line) => line.startsWith("- "));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^- [0-9a-f]+ scripts\/report\.ts:3 BLD-1 No type errors$/);
    expect(message).toContain("TS2322: Type 'number' is not assignable to type 'string'.");
    expect(message).toContain("quality-check › Fixing, not passing");
    expect(message).toContain("Blocking: fix it and accept it, or dispute it.");
    const id = /- ([0-9a-f]+) scripts\/report\.ts:3/.exec(message)![1]!;

    // Held like any finding; it blocks, so it cannot be rejected.
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/age.ts" } })).toMatchObject({ block: true });
    const decide = pi.tools[0]!;
    expect((await decide.execute("c1", { findingId: id, decision: "reject", reason: "it is fine" })).details.saved).toBe(false);
    expect((await decide.execute("c2", { findingId: id, decision: "accept", reason: "the years are a number" })).details.saved).toBe(true);
    const card = (pi.entries as Message[]).find((entry) => entry.customType === "zita-decision")!;
    expect(pi.draw(card)![1]).toBe("  scripts/report.ts:3 · type check · accepted");
    expect(pi.transcript().map((shown) => shown[1])).toEqual(["   scripts/report.ts:3 · type check · accepted"]);

    write(root, "scripts/report.ts", 'import { age } from "../src/age";\n\nexport const years: number = age(1990);\n');
    await edit(pi, "scripts/report.ts");
    await settle();
    expect(pi.sent.filter((sent) => sent.customType === "zita-findings")).toHaveLength(1);
    expect(await pi.emit("tool_call", { toolName: "edit", input: { path: "src/age.ts" } })).toBeUndefined();
  });

  test("with no override, a type error is accepted or rejected, not disputed", async () => {
    const root = typedRepo();
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "scripts/report.ts", 'import { age } from "../src/age";\n\nexport const years: string = age(1990);\n');
    await edit(pi, "scripts/report.ts");
    await until(() => expect(pi.sent).toHaveLength(1));
    expect(pi.sent[0]!.content).not.toContain("Blocking:");
    const id = /- ([0-9a-f]+) scripts\/report\.ts:3/.exec(pi.sent[0]!.content)![1]!;

    const decide = pi.tools[0]!;
    expect((await decide.execute("c1", { findingId: id, decision: "dispute", reason: "it is fine" })).details.saved).toBe(false);
    expect((await decide.execute("c2", { findingId: id, decision: "reject", reason: "a script, never run" })).details.saved).toBe(true);
  });

  test("only errors in the edited file are reported", async () => {
    const root = typedRepo();
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/caller.ts", 'import { age } from "./age";\n\nexport const years: number = age(1990);\n');
    await edit(pi, "src/caller.ts");
    await settle();
    // The edit breaks the caller, which it did not touch: that waits for the gates.
    write(root, "src/age.ts", "export function age(born: number): string {\n  return String(2026 - born);\n}\n");
    await edit(pi, "src/age.ts");
    await settle();
    expect(pi.sent).toEqual([]);
  });

  test("the program is loaded once per project: a second edit checks it again without reloading it", async () => {
    const root = typedRepo();
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(await status(pi)).toContain("No TypeScript project loaded in this session yet");

    write(root, "src/a.ts", "export const a = 1;\n");
    await edit(pi, "src/a.ts");
    await settle();
    // A new file joins the loaded program.
    write(root, "src/b.ts", 'import { a } from "./a";\n\nexport const b: string = a;\n');
    await edit(pi, "src/b.ts");
    await until(() => expect(pi.sent).toHaveLength(1));
    expect(pi.sent[0]!.content).toMatch(/src\/b\.ts:3 BLD-1 No type errors/);

    const text = await status(pi);
    const projects = text.split("\n").filter((line) => line.startsWith("- tsconfig.json: "));
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatch(/TypeScript [\d.]+ \(zita's own: no types\.compiler set, .*\), 3 files, loaded once in [\d.]+ s, 2 checks, last [\d.]+ s$/);
    expect(text.split("\n").find((line) => line.startsWith("BLD-1 "))).toMatch(/type check \(does not block\)$/);

    // The memory is released when the session ends.
    await pi.emit("session_shutdown", { type: "session_shutdown" });
    const again = session(root, pi.entries);
    await again.emit("session_start", { type: "session_start", reason: "reload" });
    expect(await status(again)).toContain("No TypeScript project loaded in this session yet");
  });

  test("a project is checked with the TypeScript its types.compiler names, and its own settings", async () => {
    // Without strict, an implicit any is no error in this project.
    const root = typedRepo(
      undefined,
      { compilerOptions: { strict: false, noEmit: true, types: [] }, include: ["src"] },
      { language: "typescript", typeConfig: "tsconfig.json", types: { compiler: "node_modules/typescript" } },
    );
    const real = createRequire(import.meta.url).resolve("typescript");
    write(root, "node_modules/typescript/package.json", JSON.stringify({ name: "typescript", version: "5.9.9-repo", main: "index.js" }));
    write(root, "node_modules/typescript/index.js", `module.exports = { ...require(${JSON.stringify(real)}), version: "5.9.9-repo" };\n`);
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/loose.ts", "export function twice(value) {\n  return value * 2;\n}\n");
    await edit(pi, "src/loose.ts");
    await settle();
    expect(pi.sent).toEqual([]);
    const text = await status(pi);
    expect(text).toMatch(/Type check \(BLD-1\): each project is read with the configs its typeConfig names in \.zita\/stack\.json, and checked with the TypeScript its types\.compiler names, else zita's own \(TypeScript [\d.]+, .*\)\./);
    expect(text).toContain(`- tsconfig.json: TypeScript 5.9.9-repo (the project's types.compiler, ${join(root, "node_modules/typescript")}), 2 files, loaded once`);
    expect(text).toContain("- app: language typescript; typeConfig tsconfig.json; types.compiler node_modules/typescript; no tests");
  });

  test("a TypeScript in node_modules is not used unless types.compiler names it; one that does not load falls back to zita's own, and the status says so", async () => {
    const withPackage = (stack: unknown) => {
      const root = typedRepo(undefined, undefined, stack);
      write(root, "node_modules/typescript/package.json", JSON.stringify({ name: "typescript", version: "5.9.9-repo", main: "index.js" }));
      write(root, "node_modules/typescript/index.js", 'throw new Error("never loaded");\n');
      return root;
    };
    const checked = async (root: string) => {
      const pi = session(root);
      await pi.emit("session_start", { type: "session_start", reason: "startup" });
      write(root, "src/bad.ts", "export const n: number = 'x';\n");
      await edit(pi, "src/bad.ts");
      await until(() => expect(pi.sent).toHaveLength(1));
      return (await status(pi)).split("\n").find((line) => line.startsWith("- tsconfig.json: "));
    };

    expect(await checked(withPackage({ language: "typescript", typeConfig: "tsconfig.json" }))).toMatch(/TypeScript [\d.]+ \(zita's own: no types\.compiler set, /);
    const named = withPackage({ language: "typescript", typeConfig: "tsconfig.json", types: { compiler: "node_modules/typescript" } });
    expect(await checked(named)).toContain(`(zita's own: types.compiler ${join(named, "node_modules/typescript")} could not be loaded, `);
  });

  test("/zita status says, before any edit, a compiler the stack names that does not load and a config it names that is not there", async () => {
    const root = typedRepo(undefined, undefined, { language: "typescript", typeConfig: ["tsconfig.json", "tsconfig.test.json"], types: { compiler: "vendor/typescript" } });
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });

    const text = await status(pi);

    expect(text).toContain("- app: typeConfig tsconfig.test.json is not found: nothing is read with it. Fix it in .zita/stack.json.");
    expect(text).toContain("- app: types.compiler vendor/typescript could not be loaded: zita's own TypeScript checks the project. Install it, or fix it in .zita/stack.json.");
    expect(pi.notifications.at(-1)!.level).toBe("warning");
  });

  test("the project is the config typeConfig names, wherever it sits and whatever its name; a tsconfig.json nobody names is not read", async () => {
    const root = typedRepo(undefined, { compilerOptions: { strict: false, noEmit: true, types: [] }, include: ["src"] }, { language: "typescript", typeConfig: "config/tsconfig.strict.json" });
    write(root, "config/tsconfig.strict.json", JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ["../src"] }));
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    // An implicit any: an error under the named config, none under the tsconfig.json at the root.
    write(root, "src/loose.ts", "export function twice(value) {\n  return value * 2;\n}\n");
    await edit(pi, "src/loose.ts");
    await until(() => expect(pi.sent).toHaveLength(1));
    expect(pi.sent[0]!.content).toMatch(/src\/loose\.ts:1 BLD-1 No type errors/);
    expect(pi.sent[0]!.content).toMatch(/TS7006: .* \(TypeScript [\d.]+, config\/tsconfig\.strict\.json\./);
    expect((await status(pi)).split("\n").filter((line) => /^- .*tsconfig.*: TypeScript/.test(line))).toMatchObject([expect.stringMatching(/^- config\/tsconfig\.strict\.json: /)]);
  });

  test("with several configs named, a file is checked with the first one that includes it", async () => {
    const root = typedRepo(
      undefined,
      { compilerOptions: { strict: true, noEmit: true, types: [] }, include: ["src"], exclude: ["**/*.test.ts"] },
      { language: "typescript", typeConfig: ["tsconfig.json", "tsconfig.test.json"] },
    );
    write(root, "tsconfig.test.json", JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ["src/**/*.test.ts"] }));
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/age.test.ts", "export const n: number = 'x';\n");
    await edit(pi, "src/age.test.ts");
    await until(() => expect(pi.sent).toHaveLength(1));
    expect(pi.sent[0]!.content).toMatch(/src\/age\.test\.ts:1 BLD-1 No type errors/);
    expect(pi.sent[0]!.content).toContain("tsconfig.test.json.");
  });

  test("a project the stack does not say is TypeScript is skipped, whatever files it holds, and so is every file while BLD-1 is not applied", async () => {
    // A tsconfig.json at the root, and no stack.json: nothing is guessed from the file.
    const plain = typedRepo(undefined, undefined, null);
    const pi = session(plain);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(plain, "src/bad.ts", "export const n: number = 'x';\n");
    await edit(pi, "src/bad.ts");
    await settle();
    expect(pi.sent).toEqual([]);
    const unset = await status(pi);
    expect(unset.split("\n").find((line) => line.startsWith("BLD-1 "))).toMatch(/type check \(off: not set in \.zita\/stack\.json: projects\.app\.language\)$/);
    expect(unset).toContain("Not read as TypeScript: app. not set in .zita/stack.json: projects.app.language (run the stack stage of /zita align-harness).");

    const pending = typedRepo({ "BLD-1": { status: "pending", reason: "too many errors today" } });
    const off = session(pending);
    await off.emit("session_start", { type: "session_start", reason: "startup" });
    write(pending, "src/bad.ts", "export const n: number = 'x';\n");
    await edit(off, "src/bad.ts");
    await settle();
    expect(off.sent).toEqual([]);
    const text = await status(off);
    expect(text).not.toContain("Type check (BLD-1)");
    expect(text.split("\n").find((line) => line.startsWith("BLD-1 "))).toMatch(/ off$/);
  });
});

describe("zones on and off", () => {
  /** A reviewer whose IDs sit in two zones: data and state, and production. */
  const twoZones: ReviewerCore = { ...nulls, name: "two-zones", checks: [{ id: "DAT-5", section: "Only legal states" }, { id: "PRD-16", section: "Only legal states" }] };
  /**
   * A repo with zita on, every ID applied, the cast rule (DAT-6), lint on console calls (PRD-14),
   * a strict TypeScript project (BLD-1) and `zones` as the repo default.
   */
  const zonedRepo = (zones?: unknown) => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, ".zita/checks.json", JSON.stringify({ checks: allApplied(), ...(zones === undefined ? {} : { zones }) }));
    writeRoles(root);
    write(root, ".zita/rules/casts.yml", castRule);
    write(root, ".zita/lint.json", JSON.stringify({ rules: { noConsole: { check: "PRD-14" } } }));
    writeTypeScript(root);
    write(root, "tsconfig.json", JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ["src"] }));
    return root;
  };
  /** A cast, a console call and a type error: one finding each from the rule, lint and the type check. */
  const broken = (n: number) =>
    `declare const input: unknown;\ntype User = { name: string };\nexport const user = input as User;\nconsole.log(user.name);\nexport const n: number = "${String(n)}";\n`;
  const titles = (pi: ReturnType<typeof session>) =>
    pi.sent.flatMap((message) => [...message.content.matchAll(/^- [0-9a-f]+ src\/user\.ts:\d+ ([A-Z]+-\d+)/gm)].map((match) => match[1]!));
  const ids = (pi: ReturnType<typeof session>) => [...pi.sent.map((message) => message.content).join("\n").matchAll(/^- ([0-9a-f]+) /gm)].map((match) => match[1]!);
  const zonesShown = async (pi: ReturnType<typeof session>) => {
    await pi.command("zones");
    return pi.notifications.at(-1)!.message;
  };
  const read = (pi: ReturnType<typeof session>) => pi.emit("tool_call", { toolName: "edit", input: { path: "src/user.ts" } });

  test("a zone turned off stops its rule, lint, type and reviewer findings on the next edit; turned back on, they return", async () => {
    const model = fakeModel(makeDir("zita-model-"), [
      { ...finding, line: 4, title: "DAT-5 Null read" },
      { ...finding, line: 3, quote: "const user", title: "PRD-16 Swallowed error" },
    ]);
    process.argv[1] = model.script;
    const root = zonedRepo();
    const pi = session(root, [], [twoZones]);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    await pi.command("zone off DAT");
    await pi.command("zone off bld");
    expect(pi.notifications.at(-1)!.message).toContain("BLD is off for this session.");

    // The rule (DAT-6) and the type check (BLD-1) stay silent; lint (PRD-14) runs. The reviewer runs for
    // PRD-16, and its DAT-5 finding is dropped.
    write(root, "src/user.ts", broken(1));
    await writeChecked(pi, "src/user.ts", 2);
    expect(titles(pi).toSorted()).toEqual(["PRD-14", "PRD-16"]);
    expect(model.calls()).toHaveLength(1);
    const decide = pi.tools[0]!;
    for (const id of ids(pi)) expect((await decide.execute("c", { findingId: id, decision: "accept", reason: "fixing it" })).details.saved).toBe(true);

    await pi.command("zone on DAT");
    await pi.command("zone on BLD");
    // The agent goes on after deciding: the next findings are sent at the next wake.
    await pi.emit("agent_start");
    write(root, "src/user.ts", broken(2));
    // The PRD findings were decided on the last revision: the same ones are not raised again.
    await writeChecked(pi, "src/user.ts", 5);
    expect(titles(pi).slice(2).toSorted()).toEqual(["BLD-1", "DAT-5", "DAT-6"]);
  });

  test("a reviewer none of whose IDs is in a zone that is on does not run", async () => {
    const model = fakeModel(makeDir("zita-model-"), [{ ...finding, title: "DAT-5 Null read" }]);
    process.argv[1] = model.script;
    const root = zonedRepo({ PRD: "off" });
    const pi = session(root, [], [twoZones]);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    await pi.command("zone off DAT");
    await pi.command("zone off BLD");
    write(root, "src/user.ts", "const user = null;\nconsole.log(user.name);\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });
    await new Promise((done) => setTimeout(done, 1000));
    expect(model.calls()).toEqual([]);
    expect(pi.sent).toEqual([]);
  });

  test("a zone off by repo default runs none of its checks in a session; the session can turn it on", async () => {
    const root = zonedRepo({ DAT: "off", BLD: "off" });
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    expect(pi.notifications).toEqual([]);
    write(root, "src/user.ts", broken(1));
    await writeChecked(pi, "src/user.ts", 1);
    expect(titles(pi)).toEqual(["PRD-14"]);
    await pi.tools[0]!.execute("c", { findingId: ids(pi)[0]!, decision: "accept", reason: "fixing it" });

    await pi.command("zone on DAT");
    await pi.emit("agent_start");
    write(root, "src/user.ts", broken(2));
    await writeChecked(pi, "src/user.ts", 2);
    expect(titles(pi).slice(1)).toEqual(["DAT-6"]);
  });

  test("open findings in a zone turned off stop holding the agent and are not shown; they return when it is turned on", async () => {
    const root = zitaRepo({ "rules/casts.yml": castRule });
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    write(root, "src/user.ts", "export const user = input as User;\n");
    await pi.emit("tool_result", { toolName: "write", input: { path: "src/user.ts" }, isError: false });
    await until(() => expect(pi.sent).toHaveLength(1));
    expect(await read(pi)).toMatchObject({ block: true });

    await pi.command("zone off DAT");
    expect(await read(pi)).toBeUndefined();
    // The message that presented it drops it from the agent's context.
    const context = (await pi.emit("context", { messages: [{ role: "custom", ...pi.sent[0]! }] })) as { messages: unknown[] };
    expect(context.messages).toEqual([]);

    await pi.command("zone on DAT");
    const held = await read(pi);
    expect(held).toMatchObject({ block: true });
    expect((held as { reason: string }).reason).toContain("DAT-6 No blind casts");
  });

  test("/zita zones lists each zone with its state and source, /zita status shows the zones off and why, and /reload clears the override", async () => {
    const root = zonedRepo({ PRD: "off" });
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    let shown = await zonesShown(pi);
    expect(shown).toMatch(/^PRD production +off {2}repo default$/m);
    expect(shown).toMatch(/^DAT data and state +on {3}repo default$/m);

    await pi.command("zone on PRD");
    await pi.command("zone off TST");
    expect(pi.notifications.at(-1)!.message).toContain("The commit and push hooks in this checkout follow this override while this session lasts.");
    shown = await zonesShown(pi);
    expect(shown).toMatch(/^PRD production +on {3}session override \(this session, pi process \d+\)$/m);
    expect(shown).toMatch(/^TST tests +off {2}session override \(this session, pi process \d+\)$/m);

    await pi.command("status");
    const status = pi.notifications.at(-1)!.message;
    expect(status).toContain(`Zones off (1); their applied checks do not run:\n- TST (tests): session override (this session, pi process ${String(process.pid)})`);
    expect(status.split("\n").find((line) => line.startsWith("TST-7 "))).toMatch(/off: zone TST off$/);
    expect(status.split("\n").find((line) => line.startsWith("PRD-14 "))).toMatch(/lint noConsole \(does not block\)$/);

    await pi.command("zone off XYZ");
    expect(pi.notifications.at(-1)).toMatchObject({ level: "error", message: expect.stringContaining("XYZ is not a zita zone.") });

    // A reload loads zita afresh: the repo default again.
    await pi.emit("session_shutdown", { type: "session_shutdown", reason: "reload" });
    const reloaded = session(root, pi.entries);
    await reloaded.emit("session_start", { type: "session_start", reason: "reload" });
    shown = await zonesShown(reloaded);
    expect(shown).toMatch(/^PRD production +off {2}repo default$/m);
    expect(shown).toMatch(/^TST tests +on {3}repo default$/m);
  });

  test("the turn-end run follows the session's zones", async () => {
    const root = zitaRepo({ "rules/casts.yml": castRule }, { "DAT-6": { status: "applied", blocking: true } });
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    await pi.command("zone off DAT");
    write(root, "src/user.ts", "export const user = input as User;\n");
    const stop = () =>
      pi.emit("agent_before_settle", { type: "agent_before_settle", outcome: "completed", entries: [], continue: false, context: {} }) as Promise<
        { entries: Message[]; continue: boolean } | undefined
      >;
    expect(await stop()).toBeUndefined();
    await pi.command("zone on DAT");
    const sentBack = await stop();
    expect(sentBack?.continue).toBe(true);
    expect(sentBack!.entries[0]!.content).toContain("src/user.ts:1 DAT-6 · No blind casts");
  });

  test("/zita zone reset goes back to the repo default", async () => {
    const root = zonedRepo({ PRD: "off" });
    const pi = session(root);
    await pi.emit("session_start", { type: "session_start", reason: "startup" });
    await pi.command("zone on PRD");
    await pi.command("zone reset");
    expect(pi.notifications.at(-1)!.message).toContain("Every zone is back to the repo default.");
    expect(await zonesShown(pi)).toMatch(/^PRD production +off {2}repo default$/m);
  });
});
