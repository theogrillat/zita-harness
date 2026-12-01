/**
 * Check seam: each judged check's script on fake code placed through pigen's
 * role map. These are pigen's judged-check tests: the script finds the
 * candidates, and the judge is tested apart (judge.test.ts).
 */
import { describe, expect, test } from "vitest";
import { featureInSharedCodeCheck } from "../../src/judged/checks/des-19-feature-in-shared-code.ts";
import { replaceDontLayerCheck } from "../../src/judged/checks/des-13-replace-dont-layer.ts";
import { oneWayCheck } from "../../src/judged/checks/fea-11-one-way.ts";
import { reuseWhatExistsCheck } from "../../src/judged/checks/sim-6-reuse-what-exists.ts";
import { codeSections } from "../../src/judged/evidence.ts";
import { DEFAULT_THRESHOLDS } from "../../src/thresholds.ts";
import { fakeCode } from "../code-scans/fake-code.ts";
import { fakeRepo } from "../turn-end/fake-repo.ts";

type Files = Readonly<Record<string, string>>;

describe("SIM-6 reuse what exists", () => {
  const EXISTING = "apps/web/src/common/elapsed.ts";
  const CHANGED = "apps/web/src/features/chat/chat-atoms.ts";
  const OLD = "export function elapsedLabel(seconds: number) { return seconds * 1000; }";

  test("pairs a new function with the existing one whose name is closest", () => {
    const files = {
      [EXISTING]: OLD,
      [CHANGED]: "export const title = 1;\nexport function formatElapsed(seconds: number) { return seconds * 1e3; }",
    };
    const found = reuseWhatExistsCheck.candidates(fakeCode(files), fakeRepo({ base: { [EXISTING]: OLD, [CHANGED]: "export const title = 1;" }, head: files }), DEFAULT_THRESHOLDS);

    expect(found).toMatchObject([
      {
        file: CHANGED,
        line: 2,
        summary: "formatElapsed is new, and elapsedLabel in apps/web/src/common/elapsed.ts has a similar name",
        fix: "design-doctrine › Reuse before you write",
      },
    ]);
    expect(found[0]?.evidence).toBe(
      "New function, in apps/web/src/features/chat/chat-atoms.ts:\nexport function formatElapsed(seconds: number) { return seconds * 1e3; }\n\nExisting function, in apps/web/src/common/elapsed.ts:\nexport function elapsedLabel(seconds: number) { return seconds * 1000; }",
    );
  });

  test("asks only above the repo's name similarity", () => {
    const files = { [EXISTING]: OLD, [CHANGED]: "export function formatElapsed(seconds: number) { return seconds * 1e3; }" };
    const repo = fakeRepo({ base: { [EXISTING]: OLD }, head: files });

    expect(reuseWhatExistsCheck.candidates(fakeCode(files), repo, DEFAULT_THRESHOLDS)).toHaveLength(1);
    expect(reuseWhatExistsCheck.candidates(fakeCode(files), repo, { ...DEFAULT_THRESHOLDS, "reuse-name-similarity-min": 0.9 })).toEqual([]);
  });

  test("finds nothing for a new function unlike any other, or a function that was already there", () => {
    const alreadyThere = `${OLD}\nexport function elapsedText(seconds: number) { return String(seconds); }`;
    const files = { [EXISTING]: alreadyThere, [CHANGED]: "export function sendPrompt(text: string) { return text; }" };

    expect(reuseWhatExistsCheck.candidates(fakeCode(files), fakeRepo({ base: { [EXISTING]: alreadyThere }, head: files }), DEFAULT_THRESHOLDS)).toEqual([]);
  });
});

describe("DES-13 replace, don't layer", () => {
  const CLIENT = "apps/web/src/common/adapters/api-client.ts";
  const USER = "apps/web/src/features/health/health-atoms.ts";
  const WRAPPER = "apps/web/src/common/safe-client.ts";
  const OLD = {
    [CLIENT]: "export function getJson(path: string) { return path; }",
    [USER]: 'import { getJson } from "@/common/adapters/api-client";\nexport const health = getJson("/health");',
  };

  test("finds a new file whose functions call into a module others still import", () => {
    const files = {
      ...OLD,
      [WRAPPER]: 'import { getJson } from "@/common/adapters/api-client";\nexport function safeGetJson(path: string) { return getJson(path.trim()); }',
    };
    const found = replaceDontLayerCheck.candidates(fakeCode(files), fakeRepo({ base: OLD, head: files }), DEFAULT_THRESHOLDS);

    expect(found).toMatchObject([
      {
        file: WRAPPER,
        summary: "apps/web/src/common/safe-client.ts is new and calls into apps/web/src/common/adapters/api-client.ts, which 1 other files still import directly",
        fix: "design-doctrine › Replace, don't layer",
      },
    ]);
    expect(found[0]?.evidence).toContain(
      "Files that still import apps/web/src/common/adapters/api-client.ts directly: apps/web/src/features/health/health-atoms.ts",
    );
  });

  test("finds nothing when no other file imports that module, or the new file does not call it", () => {
    const alone = {
      [CLIENT]: OLD[CLIENT],
      [WRAPPER]: 'import { getJson } from "@/common/adapters/api-client";\nexport function safeGetJson(path: string) { return getJson(path); }',
    };
    const unrelated = {
      ...OLD,
      [WRAPPER]:
        'import { getJson } from "@/common/adapters/api-client";\nexport type Getter = typeof getJson;\nexport function trimmed(path: string) { return path.trim(); }',
    };

    expect(replaceDontLayerCheck.candidates(fakeCode(alone), fakeRepo({ base: { [CLIENT]: OLD[CLIENT] }, head: alone }), DEFAULT_THRESHOLDS)).toEqual([]);
    expect(replaceDontLayerCheck.candidates(fakeCode(unrelated), fakeRepo({ base: OLD, head: unrelated }), DEFAULT_THRESHOLDS)).toEqual([]);
  });
});

describe("FEA-11 one way to do each job", () => {
  const CHAT = "apps/web/src/features/chat/chat-atoms.ts";
  const HEALTH = "apps/web/src/features/health/health-atoms.ts";

  test("puts a changed feature file next to the file that plays the same part in another feature, and offers the judge the paradigms' sections", () => {
    const files = {
      [CHAT]: "export const chat = 2;",
      [HEALTH]: "export const health = 1;",
      "apps/web/src/features/health/HealthStatus.tsx": "export const HealthStatus = () => null;",
      "apps/server/src/features/health/routes.ts": "export const routes = 1;",
    };
    const found = oneWayCheck.candidates(fakeCode(files), fakeRepo({ base: { ...files, [CHAT]: "export const chat = 1;" }, head: files }), DEFAULT_THRESHOLDS);

    expect(found).toMatchObject([
      {
        file: CHAT,
        summary: "apps/web/src/features/chat/chat-atoms.ts plays the same part as apps/web/src/features/health/health-atoms.ts",
        evidence:
          "Changed file, apps/web/src/features/chat/chat-atoms.ts:\nexport const chat = 2;\n\nSame part in another feature, apps/web/src/features/health/health-atoms.ts:\nexport const health = 1;",
        fix: "design-doctrine › Reuse before you write",
      },
    ]);
    expect(found[0]?.sections).toEqual(codeSections());
    expect(codeSections()).toContain("server-use-case › Errors mapped once");
    expect(codeSections()).not.toContain("design-doctrine › Gotchas");
  });

  test("shows the sibling with the same shape of name first", () => {
    const files: Files = {
      "apps/web/src/features/chat/chat-atoms.ts": "export const chat = 2;",
      "apps/web/src/features/health/health-hooks.ts": "export const hooks = 1;",
      "apps/web/src/features/health/health-view.ts": "export const view = 1;",
      "apps/web/src/features/health/health-atoms.ts": "export const health = 1;",
    };
    const found = oneWayCheck.candidates(fakeCode(files), fakeRepo({ base: { ...files, [CHAT]: "a" }, head: files }), DEFAULT_THRESHOLDS);

    expect(found[0]?.summary).toMatch(/plays the same part as apps\/web\/src\/features\/health\/health-atoms\.ts and /);
  });

  test("finds nothing for the only feature, for a pure rule, or for shared code", () => {
    const rule = "apps/web/src/features/chat/domain/order.ts";
    const shared = "apps/web/src/common/clock.ts";
    const files = {
      [CHAT]: "export const chat = 2;",
      [rule]: "export const order = 2;",
      "apps/web/src/features/health/domain/label.ts": "export const label = 1;",
      [shared]: "export const clock = 2;",
    };

    expect(oneWayCheck.candidates(fakeCode(files), fakeRepo({ base: { ...files, [CHAT]: "a", [rule]: "b", [shared]: "c" }, head: files }), DEFAULT_THRESHOLDS)).toEqual([]);
  });
});

describe("DES-19 general stays general", () => {
  const FEATURE = { "apps/web/src/features/session-list/SessionList.tsx": "" };
  const candidatesIn = (files: Files) => {
    const all = { ...FEATURE, ...files };
    return featureInSharedCodeCheck.candidates(fakeCode(all), fakeRepo({ head: all }), DEFAULT_THRESHOLDS);
  };

  test("puts to the judge a shared file whose own names or texts contain a feature's name", () => {
    const client = "apps/web/src/common/adapters/api-client.ts";
    const card = "packages/catalog/src/card.ts";

    expect(
      candidatesIn({
        [client]: "export const ok = 1;\nexport function getSessionList() {}",
        [card]: 'export const path = "/api/session-list";',
      }),
    ).toMatchObject([
      {
        file: client,
        line: 2,
        summary: 'shared code names the feature "session-list" (getSessionList)',
        evidence: `Shared file, ${client}:\nexport const ok = 1;\nexport function getSessionList() {}`,
        fix: "deep-modules › General stays general",
      },
      { file: card, line: 1, summary: 'shared code names the feature "session-list" ("/api/session-list")' },
    ]);
  });

  test("asks only about the shared files the change touched", () => {
    const untouched = "apps/web/src/common/titles.ts";
    const touched = "apps/web/src/common/labels.ts";
    const deleted = "apps/web/src/common/gone.ts";
    const old = "export const sessionListTitle = 1;";
    const head = { ...FEATURE, [untouched]: old, [touched]: "export const sessionListLabel = 2;" };
    const base = { ...FEATURE, [untouched]: old, [touched]: "export const label = 2;", [deleted]: old };

    expect(featureInSharedCodeCheck.candidates(fakeCode(head), fakeRepo({ base, head }), DEFAULT_THRESHOLDS)).toMatchObject([
      { file: touched, summary: 'shared code names the feature "session-list" (sessionListLabel)' },
    ]);
  });

  test("asks once per file, however many times the word appears", () => {
    expect(
      candidatesIn({
        "apps/web/src/common/titles.ts": "export const sessionListTitle = 1;\nexport const sessionListIcon = 2;\nexport const sessionListTitleAgain = sessionListTitle;",
      }),
    ).toMatchObject([{ line: 1, summary: 'shared code names the feature "session-list" (sessionListTitle, sessionListIcon, sessionListTitleAgain)' }]);
  });

  test("leaves alone a word the file only imports, reads off a value or writes in a comment", () => {
    expect(
      candidatesIn({
        "apps/server/src/common/adapters/pi-agent.ts":
          'import { createSessionList } from "some-sdk";\n// Starts a session list.\nexport const start = () => createSessionList().sessionListId;',
      }),
    ).toEqual([]);
  });

  test("leaves the registries, the wire types, the features and tests alone", () => {
    expect(
      candidatesIn({
        "apps/web/src/app/routes/index.tsx": "export const sessionList = 1;",
        "packages/protocol/src/session-list.ts": "export const SessionList = 1;",
        "apps/web/src/features/session-list/session-list-atoms.ts": "export const sessionListAtom = 1;",
        "apps/web/src/common/clock.test.ts": "const sessionList = 1;",
      }),
    ).toEqual([]);
  });
});
