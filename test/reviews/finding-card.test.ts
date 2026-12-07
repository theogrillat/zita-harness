import type { MessageRenderer } from "@earendil-works/pi-coding-agent";
import {
  visibleWidth,
  type Component,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import {
  cardFindingId,
  cardLines,
  findingCardRenderer,
  renderDecision,
  renderLegacyAccepted,
  type CardState,
} from "../../src/reviews/finding-card.js";

const theme = {
  fg: (color: string, text: string) => `<${color}>${text}`,
  bold: (text: string) => `*${text}`,
};
const plain = {
  fg: (_color: string, text: string) => text,
  bold: (text: string) => text,
};
const details = {
  title: "Imperative loop used to construct collection",
  file: "apps/hush/lib/pages/chat_detail/widgets/message_bubble/linkified_message_text.dart",
  line: 91,
  evidence: "The changed code builds TextSpan children with a collection-for.",
  decision: "accept",
  reason: "Reworking it for the unsafe-index warning.",
};
type Args = Parameters<MessageRenderer>;
/** Keybinding hints newer pi versions pass to message renderers. */
const hints = { keyText: () => "", keyHint: () => "" };
const render = (
  message: Partial<Args[0]>,
  expanded: boolean,
  width = 120,
): readonly string[] | undefined =>
  renderDecision(
    message as Args[0],
    { expanded, outputPad: 1, ...hints },
    theme as unknown as Args[2],
  )?.render(width);

/** Rebuilds the same message's card, as Pi does on each expand change. */
const cardFor =
  (message: Args[0]) =>
  (expanded: boolean): Component | undefined =>
    renderDecision(
      message,
      { expanded, outputPad: 0, ...hints },
      plain as unknown as Args[2],
    );

describe("finding card", () => {
  it("collapses to the title and a file-name-first location", () => {
    expect(render({ details }, false)).toEqual([
      " <warning>◆ *Imperative loop used to construct collection<dim> ▸",
      `   <dim>${details.file}:91 · <warning>accepted`,
    ]);
    expect(cardLines(details, plain, 70, false, 1)).toEqual([
      " ◆ Imperative loop used to construct collection ▸",
      "   …/widgets/message_bubble/linkified_message_text.dart:91 · accepted",
    ]);
  });

  it("reveals the evidence and quoted reason when expanded", () => {
    const lines = render({ details }, true) ?? [];
    expect(lines).toHaveLength(4);
    expect(lines[2]).toBe(
      "   <muted>The changed code builds TextSpan children with a collection-for.",
    );
    expect(lines[3]).toBe(
      "   <dim>“Reworking it for the unsafe-index warning.”",
    );
    expect(
      cardLines({ ...details, reviewer: "entropy" }, plain, 60, false)[1],
    ).toBe("  …/linkified_message_text.dart:91 · entropy · accepted");
  });

  it("wraps within narrow widths and keeps the file name", () => {
    for (const width of [3, 12, 24, 40]) {
      const lines = cardLines(details, plain, width, true, 4);
      for (const line of lines)
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }
    const narrow = cardLines(details, plain, 24, false);
    expect(narrow.at(-1)).toContain("…");
    expect(narrow.at(-1)).toContain(":91");
    expect(narrow.slice(1, -1).every((line) => line.startsWith("  "))).toBe(
      true,
    );
  });

  it("toggles by left click, survives rebuilds, and yields to the global expand", () => {
    const card = cardFor({ details } as Args[0]);
    const click = { type: "click", button: "left" } as TuiMouseEvent;
    const collapsed = card(false);
    expect(collapsed?.render(120)).toHaveLength(2);
    const ignored: TuiMouseEvent[] = [
      { ...click, button: "right" },
      { ...click, type: "press" },
      { ...click, type: "wheel" },
    ];
    for (const event of ignored)
      expect(collapsed?.handleMouse?.(event)).toBeUndefined();
    expect(collapsed?.handleMouse?.(click)).toEqual({
      handled: true,
      render: true,
    });
    expect(collapsed?.render(120)).toHaveLength(4);
    expect(collapsed?.render(120)[0]).toContain("▾");
    expect(card(false)?.render(120)).toHaveLength(4);
    card(false)?.handleMouse?.(click);
    expect(card(false)?.render(120)).toHaveLength(2);
    card(false)?.handleMouse?.(click);
    expect(card(true)?.render(120)).toHaveLength(4);
    card(true)?.handleMouse?.(click);
    expect(card(true)?.render(120)).toHaveLength(2);
    expect(card(false)?.render(120)).toHaveLength(2);
    expect(
      renderDecision(
        { details } as Args[0],
        { expanded: true, outputPad: 0, ...hints },
        plain as unknown as Args[2],
      )?.render(120),
    ).toHaveLength(4);
  });

  it("lets ctrl+o collapse a card that was clicked open", () => {
    const card = cardFor({ details } as Args[0]);
    card(false)?.handleMouse?.({
      type: "click",
      button: "left",
    } as TuiMouseEvent);
    expect(card(false)?.render(120)).toHaveLength(4);
    expect(card(true)?.render(120)).toHaveLength(4);
    expect(card(false)?.render(120)).toHaveLength(2);
  });

  it.each([
    ["accept", "<warning>◆", "<warning>accepted"],
    ["reject", "<muted>✗", "<muted>rejected"],
    ["dispute", "<error>⚑", "<error>disputed"],
  ])(
    "draws a %s decision with the same card, its decision and reason",
    (decision, icon, label) => {
      const lines =
        render(
          { details: { ...details, decision, reviewer: "entropy" } },
          true,
          200,
        ) ?? [];
      expect(lines).toEqual([
        ` ${icon} *Imperative loop used to construct collection<dim> ▾`,
        `   <dim>${details.file}:91 · entropy · ${label}`,
        `   <muted>${details.evidence}`,
        `   <dim>“${details.reason}”`,
      ]);
    },
  );

  it("draws accepted cards stored by older sessions as accepted", () => {
    const { decision: _decision, ...legacy } = details;
    const card = renderLegacyAccepted(
      { details: legacy } as Args[0],
      { expanded: false, outputPad: 0, ...hints },
      plain as unknown as Args[2],
    );
    expect(card?.render(200)[1]).toBe(`  ${details.file}:91 · accepted`);
    expect(render({ details: legacy }, false)).toBeUndefined();
  });

  it("draws the judge's verdicts with the same card", () => {
    expect(
      render({ details: { ...details, decision: "judge-waived" } }, false, 200)?.[1],
    ).toBe(`   <dim>${details.file}:91 · <success>waived by the judge`);
    expect(
      render({ details: { ...details, decision: "judge-upheld" } }, true, 200),
    ).toEqual([
      " <error>⚑ *Imperative loop used to construct collection<dim> ▾",
      `   <dim>${details.file}:91 · <error>upheld by the judge`,
      `   <muted>${details.evidence}`,
      `   <dim>“${details.reason}”`,
    ]);
  });

  it("falls back to Pi's default rendering for older or malformed messages", () => {
    expect(render({}, false)).toBeUndefined();
    expect(
      render({ details: { ...details, line: "91" } }, true),
    ).toBeUndefined();
    const component = renderDecision(
      { details } as Args[0],
      { expanded: false, outputPad: 0, ...hints },
      theme as unknown as Args[2],
    );
    expect(() => component?.invalidate()).not.toThrow();
  });
});

describe("a per-edit finding's card", () => {
  const data = {
    findingId: "f1",
    title: details.title,
    file: details.file,
    line: 91,
    evidence: details.evidence,
    blocking: false,
    reviewer: "entropy",
  };
  const entry = (stored: unknown = data) => ({
    type: "custom",
    customType: "zita-finding",
    id: "e1",
    parentId: null,
    timestamp: "",
    data: stored,
  });
  type EntryArgs = Parameters<ReturnType<typeof findingCardRenderer>>;
  /** Draws the card of `stored` while its finding is in `state`. */
  const draw = (
    state: CardState,
    expanded: boolean,
    stored: unknown = data,
  ): readonly string[] | undefined =>
    findingCardRenderer(() => state)(
      entry(stored) as EntryArgs[0],
      { expanded, ...hints },
      theme as unknown as EntryArgs[2],
    )?.render(200);
  const place = `   <dim>${details.file}:91 · entropy · `;
  const title = "*Imperative loop used to construct collection";

  it("is open while the finding waits for the agent, and says so when it blocks", () => {
    expect(draw({ kind: "open" }, false)).toEqual([
      ` <accent>○ ${title}<dim> ▸`,
      `${place}<accent>waiting for the agent`,
    ]);
    expect(draw({ kind: "open" }, true, { ...data, blocking: true })).toEqual([
      ` <accent>○ ${title}<dim> ▾`,
      `${place}<accent>blocking · waiting for the agent`,
      `   <muted>${details.evidence}`,
    ]);
  });

  it.each([
    ["accept", "<warning>◆", "<warning>accepted"],
    ["reject", "<muted>✗", "<muted>rejected"],
    ["dispute", "<error>⚑", "<error>disputed"],
    ["judge-waived", "<success>✓", "<success>waived by the judge"],
    ["judge-upheld", "<error>⚑", "<error>upheld by the judge"],
  ])("shows a %s decision like the decision card, with its reason when open", (decision, icon, label) => {
    const state = { kind: "decided" as const, decision, reason: details.reason };
    expect(draw(state, false)).toEqual([
      ` ${icon} ${title}<dim> ▸`,
      `${place}${label}`,
    ]);
    expect(draw(state, true)).toEqual([
      ` ${icon} ${title}<dim> ▾`,
      `${place}${label}`,
      `   <muted>${details.evidence}`,
      `   <dim>“${details.reason}”`,
    ]);
  });

  it("says when its finding was cleared, and says nothing of it before the session is read", () => {
    expect(draw({ kind: "cleared" }, false)?.[1]).toBe(`${place}<dim>cleared`);
    expect(draw({ kind: "unknown" }, true)).toEqual([
      ` <dim>○ ${title}<dim> ▾`,
      `${place}<dim>…`,
      `   <muted>${details.evidence}`,
    ]);
  });

  it("changes after it is shown, as its finding is decided", () => {
    let state: CardState = { kind: "open" };
    const card = findingCardRenderer(() => state)(
      entry() as EntryArgs[0],
      { expanded: false, ...hints },
      plain as unknown as EntryArgs[2],
    );
    expect(card?.render(200)[1]).toContain("waiting for the agent");
    state = { kind: "decided", decision: "reject", reason: "fine here" };
    expect(card?.render(200)).toEqual([
      " ✗ Imperative loop used to construct collection ▸",
      `   ${details.file}:91 · entropy · rejected`,
    ]);
    card?.handleMouse?.({ type: "click", button: "left" } as TuiMouseEvent);
    expect(card?.render(200).at(-1)).toBe("   “fine here”");
  });

  it("knows its finding from what the session stores, and draws nothing for a malformed entry", () => {
    expect(cardFindingId(entry())).toBe("f1");
    expect(cardFindingId({ ...entry(), customType: "zita-review" })).toBeNull();
    expect(cardFindingId(entry({ ...data, findingId: "" }))).toBeNull();
    expect(draw({ kind: "open" }, false, { ...data, line: "91" })).toBeUndefined();
  });
});
