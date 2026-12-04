/**
 * Check seam: each code scan run on fake code placed through pigen's role
 * map. These are pigen's scan tests; an error there is a blocking finding
 * here, and a report a non-blocking one.
 */
import { describe, expect, test } from "vitest";
import type { Code, CodeScan } from "../../src/code-scans/code.ts";
import { stateCardinalityScan } from "../../src/code-scans/scans/dat-1-state-cardinality.ts";
import { oneHomePerFormatScan } from "../../src/code-scans/scans/des-12-one-home-per-format.ts";
import { classCohesionScan } from "../../src/code-scans/scans/des-14-class-cohesion.ts";
import { smallInterfacesScan } from "../../src/code-scans/scans/des-18-small-interfaces.ts";
import { interfaceCostScan } from "../../src/code-scans/scans/des-2-interface-cost.ts";
import { passThroughClassesScan } from "../../src/code-scans/scans/des-3-pass-through-classes.ts";
import { passThroughValuesScan } from "../../src/code-scans/scans/des-4-pass-through-values.ts";
import { layersThatAddNothingScan } from "../../src/code-scans/scans/des-5-layers-that-add-nothing.ts";
import { commonCaseSimpleScan } from "../../src/code-scans/scans/des-6-common-case-simple.ts";
import { repeatedGuardsScan } from "../../src/code-scans/scans/des-7-repeated-guards.ts";
import { featureEnvyScan } from "../../src/code-scans/scans/sim-12-feature-envy.ts";
import { builtForTodayScan } from "../../src/code-scans/scans/sim-2-built-for-today.ts";
import { extractedTooEarlyScan } from "../../src/code-scans/scans/sim-3-extracted-too-early.ts";
import { dataClumpsScan } from "../../src/code-scans/scans/sim-8-data-clumps.ts";
import { tooComplexToTestScan } from "../../src/code-scans/scans/tst-11-too-complex-to-test.ts";
import { smallTestsScan } from "../../src/code-scans/scans/tst-13-small-tests.ts";
import { outputsNotCallsScan } from "../../src/code-scans/scans/tst-14-outputs-not-calls.ts";
import { DEFAULT_THRESHOLDS, type Thresholds } from "../../src/thresholds.ts";
import type { Repo } from "../../src/turn-end/repo.ts";
import { fakeRepo } from "../turn-end/fake-repo.ts";
import { fakeCode, pigenSettings } from "./fake-code.ts";

type Files = Readonly<Record<string, string>>;

/** Runs a scan as the runner does: each finding stamped with its check ID. */
function run(scan: CodeScan, code: Code, repo: Repo = fakeRepo({ head: {} }), limits: Thresholds = DEFAULT_THRESHOLDS) {
  return scan.run(code, repo, limits).map((found) => ({ check: scan.id, ...found }));
}

/** Runs a scan with every file new, or against a base, so only its added lines are the change. */
function runOnChange(scan: CodeScan, files: Files, base: Files = {}) {
  return run(scan, fakeCode(files), fakeRepo({ base, head: files }));
}

describe("DAT-1 count the possible states", () => {
  const PANEL = "apps/web/src/features/panel/Panel.tsx";
  const panel = (source: string) => runOnChange(stateCardinalityScan, { [PANEL]: source });

  test("reports an object type whose flags and options multiply", () => {
    expect(panel('export interface PanelState {\n  open: boolean;\n  pinned: boolean;\n  mode: "list" | "grid";\n  title: string;\n}')).toMatchObject([
      {
        check: "DAT-1",
        blocking: false,
        file: PANEL,
        line: 1,
        message: "this type allows 8 combinations of its flags, options and modes. List the ones that are legal and make it a union of exactly those",
      },
    ]);
  });

  const USE_STATE =
    "declare function useState<S>(initial: S): [S, (next: S) => void];\nconst [panel] = useState<{ open: boolean; error: string | null; busy: boolean }>({ open: false, error: null, busy: false });";

  test("reports a state call whose state multiplies", () => {
    expect(panel(USE_STATE)).toMatchObject([{ check: "DAT-1", line: 2 }]);
  });

  test("reads state calls only from the repo's names", () => {
    const files = { [PANEL]: USE_STATE };
    expect(run(stateCardinalityScan, fakeCode(files, { ...pigenSettings(), stateCalls: [] }), fakeRepo({ head: files }))).toEqual([]);
  });

  test("accepts a union that names each state, and open data", () => {
    expect(
      panel(
        'export type Panel = { kind: "closed" } | { kind: "open"; title: string } | { kind: "failed"; reason: string };\nexport interface Row { id: string; label: string; count: number }',
      ),
    ).toEqual([]);
  });
});

describe("DES-2 interface cost", () => {
  const CLOCK = "apps/server/src/common/clock.ts";
  const BEFORE = "export function now(): Date { return new Date(0); }";
  const AFTER = "export function now(): Date { return new Date(0); }\nexport function format(date: Date, utc: boolean): string { return String(date) + utc; }";

  test("reports shared code whose interface grew", () => {
    expect(run(interfaceCostScan, fakeCode({ [CLOCK]: AFTER }), fakeRepo({ base: { [CLOCK]: BEFORE }, head: { [CLOCK]: AFTER } }))).toMatchObject([
      {
        check: "DES-2",
        blocking: false,
        file: CLOCK,
        message: "interface cost 5 (was 1): 2 exports, 2 parameters, 1 boolean flags. Shared code earns each one by hiding more than it asks",
      },
    ]);
  });

  test("says nothing when the interface did not grow, or the file is a feature's", () => {
    const feature = "apps/server/src/features/health/routes.ts";
    expect(
      run(interfaceCostScan, fakeCode({ [CLOCK]: BEFORE, [feature]: AFTER }), fakeRepo({ base: { [CLOCK]: AFTER }, head: { [CLOCK]: BEFORE, [feature]: AFTER } })),
    ).toEqual([]);
  });
});

describe("DES-3 classes that only pass along", () => {
  const FILE = "apps/server/src/common/sessions.ts";

  test("flags a class where half the methods forward to a field", () => {
    const code = fakeCode({
      [FILE]: "export class Sessions {\n  constructor(private store: Map<string, string>) {}\n  find(id: string) { return this.store.get(id); }\n  remove(id: string) { this.store.delete(id); }\n}",
    });
    expect(run(passThroughClassesScan, code)).toMatchObject([
      { check: "DES-3", blocking: true, file: FILE, line: 1, message: /^2 of this class's 2 methods only forward to a field \(find, remove\)/ },
    ]);
  });

  test("accepts a class whose methods do work", () => {
    const code = fakeCode({
      [FILE]:
        "export class Sessions {\n  constructor(private store: Map<string, string>) {}\n  find(id: string) { const session = this.store.get(id.trim()); return session ?? null; }\n  names() { return [...this.store.values()].toSorted(); }\n  size() { return this.store.size; }\n}",
    });
    expect(run(passThroughClassesScan, code)).toEqual([]);
  });
});

describe("DES-4 values passed straight through", () => {
  test("flags a value three functions hand on without using", () => {
    const code = fakeCode({
      "apps/server/src/common/report.ts":
        "export function build(title: string, locale: string) { return section(title, locale); }\nfunction section(heading: string, locale: string) { return line(heading.trim(), locale); }\nfunction line(text: string, locale: string) { return format(text, locale); }\nfunction format(text: string, locale: string) { return text.toLocaleUpperCase(locale); }",
    });
    expect(run(passThroughValuesScan, code)).toMatchObject([
      {
        check: "DES-4",
        blocking: true,
        file: "apps/server/src/common/report.ts",
        line: 1,
        message: /^locale is handed on unchanged through 3 functions \(build → section → line\) that never use it/,
      },
    ]);
  });

  test("follows a prop through components", () => {
    const code = fakeCode({
      "apps/web/src/features/chat/Chat.tsx":
        "export function Chat({ theme }: { theme: string }) { return <Panel theme={theme} />; }\nfunction Panel({ theme }: { theme: string }) { return <Row theme={theme} />; }\nfunction Row({ theme }: { theme: string }) { return <Cell theme={theme} />; }\nfunction Cell({ theme }: { theme: string }) { return <span>{theme.length}</span>; }",
    });
    expect(run(passThroughValuesScan, code)).toMatchObject([{ check: "DES-4", line: 1, message: /\(Chat → Panel → Row\)/ }]);
  });

  test("accepts a value that is used on the way, or handed on only twice", () => {
    const code = fakeCode({
      "apps/server/src/common/report.ts":
        "export function build(title: string, locale: string) { return section(title, locale); }\nfunction section(heading: string, locale: string) { return format(heading, locale); }\nfunction format(text: string, locale: string) { return text.toLocaleUpperCase(locale); }",
    });
    expect(run(passThroughValuesScan, code)).toEqual([]);
  });
});

describe("DES-5 each layer adds something", () => {
  const STORE = "export function saveSession(id: string, title: string, cwd: string) { return id + title + cwd; }";

  test("reports a function that repeats the parameters of one it calls elsewhere", () => {
    const code = fakeCode({
      "apps/server/src/common/store/session-store.ts": STORE,
      "apps/server/src/features/sessions/actions/save-session.ts":
        'import { saveSession } from "@/common/store/session-store";\nexport function save(id: string, title: string, cwd: string) { return saveSession(id, title, cwd); }',
    });
    expect(run(layersThatAddNothingScan, code)).toMatchObject([
      {
        check: "DES-5",
        blocking: false,
        file: "apps/server/src/features/sessions/actions/save-session.ts",
        message: /^save takes nearly the same parameters as saveSession/,
      },
    ]);
  });

  test("says nothing when the outer function asks for something different", () => {
    const code = fakeCode({
      "apps/server/src/common/store/session-store.ts": STORE,
      "apps/server/src/features/sessions/actions/save-session.ts":
        'import { saveSession } from "@/common/store/session-store";\nexport function save(command: { id: string; title: string }, cwd: string) { return saveSession(command.id, command.title, cwd); }',
    });
    expect(run(layersThatAddNothingScan, code)).toEqual([]);
  });
});

describe("DES-6 common case simple", () => {
  const FORMAT = "export function formatBytes(size: number, binary: boolean) { return binary ? size / 1024 : size / 1000; }";

  test("flags a required parameter nearly every caller sets to the same literal", () => {
    const code = fakeCode({
      "apps/web/src/common/format-bytes.ts": FORMAT,
      "apps/web/src/features/files/FileList.tsx":
        'import { formatBytes } from "@/common/format-bytes";\nexport const sizes = [formatBytes(1, true), formatBytes(2, true), formatBytes(3, true), formatBytes(4, true), formatBytes(5, true)];',
    });
    expect(run(commonCaseSimpleScan, code)).toMatchObject([
      { check: "DES-6", blocking: true, file: "apps/web/src/common/format-bytes.ts", message: /^5 of 5 callers of formatBytes pass true for binary/ },
    ]);
  });

  test("accepts a parameter whose callers differ, or that has few callers", () => {
    const code = fakeCode({
      "apps/web/src/common/format-bytes.ts": FORMAT,
      "apps/web/src/features/files/FileList.tsx":
        'import { formatBytes } from "@/common/format-bytes";\nexport const sizes = [formatBytes(1, true), formatBytes(2, false), formatBytes(3, true), formatBytes(4, false), formatBytes(5, true)];',
    });
    expect(run(commonCaseSimpleScan, code)).toEqual([]);
  });
});

describe("DES-7 pull complexity down", () => {
  const READ = "export function readTitle(id: string): string | null { return id === '' ? null : id; }";

  test("flags a fallback three callers write around the same function", () => {
    const code = fakeCode({
      "apps/web/src/common/titles.ts": READ,
      "apps/web/src/features/chat/Chat.tsx":
        'import { readTitle } from "@/common/titles";\nexport const a = readTitle("1") ?? "Untitled";\nexport const b = readTitle("2") ?? "Untitled";\nexport const c = readTitle("3") ?? "Untitled";',
    });
    expect(run(repeatedGuardsScan, code)).toMatchObject([
      { check: "DES-7", blocking: true, file: "apps/web/src/common/titles.ts", message: /^3 callers wrap readTitle in the same fallback for nothing/ },
    ]);
  });

  test("flags a try/catch three callers write around the same function", () => {
    const code = fakeCode({
      "apps/web/src/common/titles.ts": READ,
      "apps/web/src/features/chat/Chat.tsx":
        'import { readTitle } from "@/common/titles";\nexport function one() { try { return readTitle("1"); } catch { return null; } }\nexport function two() { try { return readTitle("2"); } catch { return null; } }\nexport function three() { try { return readTitle("3"); } catch { return null; } }',
    });
    expect(run(repeatedGuardsScan, code)).toMatchObject([{ check: "DES-7", message: /in the same try\/catch/ }]);
  });

  test("accepts two guarded callers", () => {
    const code = fakeCode({
      "apps/web/src/common/titles.ts": READ,
      "apps/web/src/features/chat/Chat.tsx":
        'import { readTitle } from "@/common/titles";\nexport const a = readTitle("1") ?? "Untitled";\nexport const b = readTitle("2") ?? "Untitled";\nexport const c = readTitle("3");',
    });
    expect(run(repeatedGuardsScan, code)).toEqual([]);
  });
});

describe("DES-12 one home per format", () => {
  const findingsIn = (files: Files, base: Files = {}) => runOnChange(oneHomePerFormatScan, files, base);

  test("flags a path written out on both sides of the wire", () => {
    expect(
      findingsIn({
        "apps/server/src/app/create-app.ts": 'export const mounted = ["/api/health"];',
        "apps/web/src/features/health/health-atoms.ts": 'export const path = "/api/health";',
      }),
    ).toMatchObject([
      {
        check: "DES-12",
        blocking: true,
        file: "apps/server/src/app/create-app.ts",
        line: 1,
        message: /^"\/api\/health" is also written out in apps\/web\/src\/features\/health\/health-atoms.ts:1/,
      },
    ]);
  });

  test("reports only a literal this change added, on the side it added", () => {
    const server = "apps/server/src/features/session/adapters/live-sessions.ts";
    const web = "apps/web/src/features/session/domain/transcript.ts";
    const before = { [server]: 'export const logged = "session_closed";', [web]: 'export const shown = "session_closed";' };

    expect(findingsIn({ ...before, "apps/web/src/common/clock.ts": "export const a = 1;" }, before)).toEqual([]);
    expect(findingsIn({ ...before, [web]: 'export const shown = "session_closed";\nexport const again = "session_closed";' }, before)).toMatchObject([
      {
        check: "DES-12",
        file: web,
        line: 2,
        message: `"session_closed" is also written out in ${server}:1. A key or format has one home: export it once, from the wire types when both sides of the wire use it, and import it here`,
      },
    ]);
  });

  test("leaves alone import paths, class names, object keys and repeats inside one zone", () => {
    expect(
      findingsIn({
        "apps/web/src/features/health/HealthStatus.tsx":
          'import { x } from "./health-atoms";\nexport const a = <span className="font-semibold">a</span>;\nexport const event = "health_checked";\nexport const again = "health_checked";',
        "apps/web/src/features/chat/Chat.tsx":
          'import { x } from "./health-atoms";\nexport const b = <span className="font-semibold">b</span>;\nexport const headers = { "content-type": 1 };',
        "apps/server/src/common/headers.ts": 'export const headers = { "content-type": 2 };',
      }),
    ).toEqual([]);
  });

  test("leaves alone a string inside one of the repo's class-name calls", () => {
    const files = {
      "apps/web/src/features/chat/Chat.tsx": 'declare function cn(...names: string[]): string;\nexport const a = cn("text-muted-foreground");',
      "apps/web/src/features/files/Files.tsx": 'declare function cn(...names: string[]): string;\nexport const b = cn("text-muted-foreground");',
    };
    expect(findingsIn(files)).toEqual([]);
    expect(run(oneHomePerFormatScan, fakeCode(files, { ...pigenSettings(), classNameCalls: [] }), fakeRepo({ head: files }))).toMatchObject([{ check: "DES-12" }]);
  });

  test("leaves alone a member of a union the compiler checks: a type, a case, a comparison, a value", () => {
    expect(
      findingsIn({
        "packages/protocol/src/session.ts":
          'export const KINDS = ["tool_started", "tool_ended"] as const;\nexport type Kind = (typeof KINDS)[number];\nexport interface SessionEvent { kind: Kind }',
        "apps/server/src/features/session/errors.ts": 'export interface Started { kind: "tool_started" }',
        "apps/server/src/features/session/domain/clip.ts":
          'import type { SessionEvent } from "@pigen/protocol/session";\nexport function label(event: SessionEvent): number {\n  switch (event.kind) {\n    case "tool_started":\n      return 1;\n    case "tool_ended":\n      return 2;\n  }\n}\nexport const isEnd = (event: SessionEvent) => event.kind === "tool_ended";\nexport const first: SessionEvent = { kind: "tool_started" };',
      }),
    ).toEqual([]);
  });

  test("leaves alone a literal in a match pattern, which the matcher checks, but not one in a handler", () => {
    expect(
      findingsIn({
        "packages/protocol/src/session.ts": 'export const STARTED = "tool_started";\nexport const FAILED = "agent_error";\nexport const ENDED = "turn_ended";',
        "apps/web/src/features/session/domain/label.ts":
          'import { match, P } from "ts-pattern";\nexport const label = (event: { kind: string }) =>\n  match(event)\n    .with({ kind: "tool_started" }, () => 1)\n    .with({ kind: P.union("agent_error", "x") }, () => 2)\n    .with({ kind: "y" }, () => "turn_ended")\n    .otherwise(() => 3);',
      }),
    ).toMatchObject([{ check: "DES-12", file: "apps/web/src/features/session/domain/label.ts", line: 6, message: /^"turn_ended" is also written out/ }]);
  });

  test("types a newer built-in as the build does: findLast keeps its callback typed", () => {
    expect(
      findingsIn({
        "packages/protocol/src/session.ts": 'export type SessionEvent = { kind: "prompt_sent" } | { kind: "turn_ended" };',
        "apps/web/src/features/session/domain/label.ts": 'export const STARTED = "turn_ended";',
        "apps/server/src/features/session/domain/event-log.ts":
          'import type { SessionEvent } from "@pigen/protocol/session";\nexport const last = (log: readonly SessionEvent[]) =>\n  log.findLast((event) => event.kind === "turn_ended");',
      }),
    ).toEqual([]);
  });

  test("still flags a key compared with a plain string, which the compiler cannot check", () => {
    expect(
      findingsIn({
        "packages/protocol/src/session.ts": 'export const STARTED = "tool_started";',
        "apps/web/src/features/session/domain/label.ts": 'export const isStart = (kind: string) => kind === "tool_started";',
      }),
    ).toMatchObject([{ check: "DES-12", file: "apps/web/src/features/session/domain/label.ts", line: 1 }]);
  });
});

describe("DES-14 one job per class", () => {
  const FILE = "apps/server/src/common/session.ts";

  test("flags a class whose methods fall into groups that share nothing", () => {
    const code = fakeCode({
      [FILE]:
        'export class Session {\n  private title = "";\n  private clock = 0;\n  rename(title: string) { this.title = title; }\n  label() { return this.title.trim(); }\n  tick() { this.clock += 1; }\n  elapsed() { return this.clock; }\n}',
    });
    expect(run(classCohesionScan, code)).toMatchObject([
      {
        check: "DES-14",
        blocking: true,
        file: FILE,
        message: /^this class is 2 groups of methods that share no field and never call each other \(rename, label \| tick, elapsed\)/,
      },
    ]);
  });

  test("accepts a class held together by its fields and calls", () => {
    const code = fakeCode({
      [FILE]:
        'export class Session {\n  private title = "";\n  rename(title: string) { this.title = title; }\n  label() { return this.title.trim(); }\n  shout() { return this.label().toUpperCase(); }\n}',
    });
    expect(run(classCohesionScan, code)).toEqual([]);
  });
});

describe("DES-18 small interfaces", () => {
  const SESSION = "export interface Session { id: string; title: string; cwd: string; model: string; startedAt: Date }";

  test("reports a function that takes a large type and reads a small part", () => {
    const code = fakeCode({ "apps/web/src/common/session.ts": `${SESSION}\nexport function label(session: Session) { return session.title.trim(); }` });
    expect(run(smallInterfacesScan, code)).toMatchObject([
      { check: "DES-18", blocking: false, line: 2, message: /^session has 5 members and this function reads 1 \(title\)/ },
    ]);
  });

  test("says nothing when most members are read, or the whole value is passed on", () => {
    const code = fakeCode({
      "apps/web/src/common/session.ts": `${SESSION}\nexport function summary(session: Session) { return session.id + session.title + session.cwd; }\nexport function keep(session: Session) { return [session, session.id]; }`,
    });
    expect(run(smallInterfacesScan, code)).toEqual([]);
  });
});

describe("SIM-2 built for today", () => {
  const PORT = "apps/server/src/common/adapters/pi-runtime.ts";
  const INTERFACE = "export interface PiRuntime { version(): string }\nexport const piRuntime: PiRuntime = { version: () => '1' };";

  test("flags an interface with one implementation and no fake", () => {
    expect(run(builtForTodayScan, fakeCode({ [PORT]: INTERFACE }))).toMatchObject([
      { check: "SIM-2", blocking: true, file: PORT, line: 1, message: /^PiRuntime has one implementation and no fake/ },
    ]);
  });

  test("counts a fake built in a test as the second implementation", () => {
    const code = fakeCode({
      [PORT]: INTERFACE,
      "apps/server/src/features/health/health.test.ts":
        'import type { PiRuntime } from "@/common/adapters/pi-runtime";\nfunction start(deps: { piRuntime: PiRuntime }) { return deps; }\nstart({ piRuntime: { version: () => "9.9.9" } });',
    });
    expect(run(builtForTodayScan, code)).toEqual([]);
  });

  test("counts a class that is not ours, built where the interface is expected", () => {
    const code = fakeCode({
      "apps/web/src/common/adapters/stream-client.ts":
        "export interface EventSourceLike extends EventTarget { close(): void }\nexport function createClient(open: (path: string) => EventSourceLike) { return open; }\nexport const client = createClient((path) => new EventSource(path));",
      "apps/web/src/common/adapters/fake-event-source.ts":
        'import type { EventSourceLike } from "./stream-client";\nexport class FakeEventSource extends EventTarget implements EventSourceLike { close() {} }',
      "apps/web/src/common/adapters/stream-client.test.ts":
        'import { FakeEventSource } from "./fake-event-source";\nimport { createClient } from "./stream-client";\ncreateClient(() => new FakeEventSource());',
    });
    expect(run(builtForTodayScan, code)).toEqual([]);
  });

  test("counts each interface's implementations on its own", () => {
    const code = fakeCode({
      "apps/server/src/common/adapters/ports.ts":
        "export interface Clock { now(): number }\nexport interface Store { read(): string }\nexport const clock: Clock = { now: () => 1 };\nexport const store: Store = { read: () => 'a' };\nexport class MemoryStore implements Store { read() { return 'b'; } }",
    });
    expect(run(builtForTodayScan, code)).toMatchObject([{ check: "SIM-2", message: /^Clock has one implementation and no fake/ }]);
  });

  test("flags an optional parameter no caller passes", () => {
    const code = fakeCode({
      "apps/server/src/common/titles.ts":
        "export function title(text: string, fallback = 'Untitled', trim?: boolean) { return (trim ? text.trim() : text) || fallback; }\nexport const a = title('x', 'y');\nexport const b = title('z');",
    });
    expect(run(builtForTodayScan, code)).toMatchObject([{ check: "SIM-2", blocking: true, message: /^no caller of title passes trim/ }]);
  });
});

describe("SIM-3 extract on the second caller", () => {
  const SHARED = "apps/web/src/common/clock.ts";
  const SOURCE = "export function elapsed(start: number, now: number) { return now - start; }";
  const CALLER = 'import { elapsed } from "@/common/clock";\nexport const a = elapsed(1, 2);';

  test("reports new shared code with a single caller", () => {
    expect(runOnChange(extractedTooEarlyScan, { [SHARED]: SOURCE, "apps/web/src/features/chat/Chat.tsx": CALLER })).toMatchObject([
      {
        check: "SIM-3",
        blocking: false,
        file: SHARED,
        message: "elapsed is new shared code with one caller, apps/web/src/features/chat/Chat.tsx. Keep it beside that caller until a second one needs it",
      },
    ]);
  });

  test("says nothing once a second file calls it, or when it was already there", () => {
    const single = { [SHARED]: SOURCE, "apps/web/src/features/chat/Chat.tsx": CALLER };
    expect(runOnChange(extractedTooEarlyScan, { ...single, "apps/web/src/features/files/Files.tsx": CALLER })).toEqual([]);
    expect(runOnChange(extractedTooEarlyScan, single, single)).toEqual([]);
  });

  test("leaves an adapter alone: shared code that talks to the outside is not extracted early", () => {
    const adapter = "apps/web/src/common/adapters/clock.ts";
    expect(runOnChange(extractedTooEarlyScan, { [adapter]: SOURCE, "apps/web/src/features/chat/Chat.tsx": CALLER.replace("@/common/clock", "@/common/adapters/clock") })).toEqual([]);
  });
});

describe("SIM-8 data clumps", () => {
  const FILE = "apps/server/src/common/window.ts";

  test("flags parameters that travel together through three functions, once", () => {
    const code = fakeCode({
      [FILE]:
        "export function open(x: number, y: number, width: number, height: number) {}\nexport function move(height: number, width: number, x: number, y: number) {}\nexport const resize = (x: number, y: number, width: number, height: number, animate: boolean) => {};",
    });
    expect(run(dataClumpsScan, code)).toMatchObject([
      { check: "SIM-8", blocking: true, file: FILE, line: 1, message: /^parameters height, width, x, y travel together through 3 functions \(open, move, resize\)/ },
    ]);
  });

  test("accepts a group shared by only two functions", () => {
    const code = fakeCode({
      [FILE]: "export function open(x: number, y: number, width: number) {}\nexport function move(x: number, y: number, width: number) {}\nexport function close(id: string) {}",
    });
    expect(run(dataClumpsScan, code)).toEqual([]);
  });
});

describe("SIM-12 logic lives with its data", () => {
  const FILE = "apps/server/src/common/invoice.ts";

  test("flags a method that reads a parameter more than its own object", () => {
    const code = fakeCode({
      [FILE]:
        "interface Order { net: number; tax: number; discount: number }\nexport class Invoice {\n  private rate = 1;\n  total(order: Order) { return (order.net + order.tax - order.discount) * this.rate; }\n}",
    });
    expect(run(featureEnvyScan, code)).toMatchObject([
      { check: "SIM-12", blocking: true, file: FILE, line: 4, message: /^total reads order 3 times and its own object 1 times/ },
    ]);
  });

  test("accepts a method that mostly works on its own fields", () => {
    const code = fakeCode({
      [FILE]: "interface Order { net: number }\nexport class Invoice {\n  private rate = 1;\n  private fee = 2;\n  total(order: Order) { return order.net * this.rate + this.fee; }\n}",
    });
    expect(run(featureEnvyScan, code)).toEqual([]);
  });
});

describe("TST-11 too complex to test", () => {
  const FILE = "apps/server/src/features/sessions/actions/start-session.ts";
  const IMPORTS = 'import { a, b, c } from "@/common/things";\n';

  test("reports a changed function that both decides and coordinates", () => {
    const tangled = `${IMPORTS}export function start(x: number, y: number) {\n  if (x > 1) { a(); }\n  if (y > 1) { b(); }\n  for (const i of [x, y]) { if (i > 2 && x > y) { c(); } }\n  return x > y ? 1 : 2;\n}`;
    expect(runOnChange(tooComplexToTestScan, { [FILE]: tangled })).toMatchObject([
      { check: "TST-11", blocking: false, file: FILE, line: 2, message: /^start has complexity 7 and works with 3 imports \(a, b, c\)/ },
    ]);
  });

  test("counts each branch of one of the repo's match calls", () => {
    const matched = `${IMPORTS}import { match } from "ts-pattern";\nexport function pick(x: number) {\n  a(); b(); c();\n  return match(x).with(1, () => 1).with(2, () => 2).with(3, () => 3).when((n) => n > 9, () => 4).otherwise(() => 5);\n}`;
    expect(runOnChange(tooComplexToTestScan, { [FILE]: matched })).toMatchObject([{ check: "TST-11", message: /^pick has complexity 5/ }]);
    const files = { [FILE]: matched };
    expect(run(tooComplexToTestScan, fakeCode(files, { ...pigenSettings(), matchCalls: [] }), fakeRepo({ head: files }))).toEqual([]);
  });

  test("says nothing about a function that only decides, or only coordinates", () => {
    const simple = `${IMPORTS}export function decide(x: number, y: number) {\n  if (x > 1) { return 1; }\n  if (y > 1) { return 2; }\n  if (x > y && y > 0) { return 3; }\n  return x > 5 ? 4 : 5;\n}\nexport function coordinate() { a(); b(); c(); }`;
    expect(runOnChange(tooComplexToTestScan, { [FILE]: simple })).toEqual([]);
  });
});

describe("TST-13 small tests", () => {
  const FILE = "apps/server/src/features/health/health.test.ts";
  const setup = Array.from({ length: 9 }, (_, index) => `  const value${String(index)} = ${String(index)};`).join("\n");

  test("reports a changed test that needs a lot of setup", () => {
    expect(runOnChange(smallTestsScan, { [FILE]: `it("works", () => {\n${setup}\n  expect(value0).toBe(0);\n});` })).toMatchObject([
      { check: "TST-13", blocking: false, file: FILE, line: 1, message: /^this test is 12 lines with 9 statements before its first assertion/ },
    ]);
  });

  test("says nothing about a short test", () => {
    expect(runOnChange(smallTestsScan, { [FILE]: 'it("works", () => {\n  const value = 1;\n  expect(value).toBe(1);\n});' })).toEqual([]);
  });
});

describe("TST-14 check outputs, not calls", () => {
  const FILE = "apps/server/src/features/health/health.test.ts";

  test("reports what the assertions of a changed test file check", () => {
    const source =
      'it("works", async () => {\n  expect(run(1)).toBe(2);\n  expect(await load()).toEqual([]);\n  expect(lines).toEqual([]);\n  expect(send).toHaveBeenCalledTimes(1);\n});';
    expect(runOnChange(outputsNotCallsScan, { [FILE]: source })).toMatchObject([
      { check: "TST-14", blocking: false, file: FILE, message: "4 assertions: 2 on outputs, 1 on values read back, 1 on calls" },
    ]);
  });
});

describe("a repo's threshold overrides", () => {
  const limits = (overrides: Partial<Thresholds>): Thresholds => ({ ...DEFAULT_THRESHOLDS, ...overrides });

  test("DES-6 flags a parameter with fewer callers once the repo lowers the callers it needs", () => {
    const code = fakeCode({
      "apps/web/src/common/format-bytes.ts": "export function formatBytes(size: number, binary: boolean) { return binary ? size / 1024 : size / 1000; }",
      "apps/web/src/features/files/FileList.tsx":
        'import { formatBytes } from "@/common/format-bytes";\nexport const sizes = [formatBytes(1, true), formatBytes(2, true), formatBytes(3, true)];',
    });
    expect(run(commonCaseSimpleScan, code)).toEqual([]);
    expect(run(commonCaseSimpleScan, code, undefined, limits({ "common-case-callers-min": 3 }))).toMatchObject([
      { check: "DES-6", message: /^3 of 3 callers of formatBytes pass true for binary/ },
    ]);
  });

  test("TST-13 accepts a long setup once the repo raises the statements a test may run before its first assertion", () => {
    const FILE = "apps/server/src/features/health/health.test.ts";
    const setup = Array.from({ length: 9 }, (_, index) => `  const value${String(index)} = ${String(index)};`).join("\n");
    const files = { [FILE]: `it("works", () => {\n${setup}\n  expect(value0).toBe(0);\n});` };
    const repo = fakeRepo({ head: files });
    expect(run(smallTestsScan, fakeCode(files), repo)).toHaveLength(1);
    expect(run(smallTestsScan, fakeCode(files), repo, limits({ "test-setup-statements-max": 9 }))).toEqual([]);
  });

  test("SIM-8 counts clumps of the size the repo asks for", () => {
    const code = fakeCode({
      "apps/server/src/common/window.ts":
        "export function open(x: number, y: number, width: number) {}\nexport function move(x: number, y: number, width: number) {}\nexport function place(y: number, x: number, width: number) {}",
    });
    expect(run(dataClumpsScan, code)).toMatchObject([{ check: "SIM-8", message: /^parameters width, x, y travel together through 3 functions/ }]);
    expect(run(dataClumpsScan, code, undefined, limits({ "data-clump-parameters-min": 4 }))).toEqual([]);
    expect(run(dataClumpsScan, code, undefined, limits({ "data-clump-parameters-min": 2, "data-clump-functions-min": 4 }))).toEqual([]);
  });

  test("DAT-1 allows the combinations the repo allows", () => {
    const files = { "apps/web/src/features/panel/Panel.tsx": 'export interface PanelState {\n  open: boolean;\n  pinned: boolean;\n  mode: "list" | "grid";\n}' };
    const repo = fakeRepo({ head: files });
    expect(run(stateCardinalityScan, fakeCode(files), repo)).toHaveLength(1);
    expect(run(stateCardinalityScan, fakeCode(files), repo, limits({ "state-combinations-max": 8 }))).toEqual([]);
  });
});

describe("the code scans", () => {
  test("judge only files that play a role", () => {
    const code = fakeCode({ "apps/server/src/features/x/a.ts": "export const a = 1;", "apps/server/vitest.config.ts": "export const b = 2;", "scripts/x.ts": "export const c = 3;" });
    expect(code.files.map((file) => code.pathOf(file))).toEqual(["apps/server/src/features/x/a.ts"]);
  });
});
