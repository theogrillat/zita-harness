import type {
  EntryRenderer,
  MessageRenderer,
  Theme,
} from "@earendil-works/pi-coding-agent";
import {
  sliceByColumn,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { z } from "zod";
import { truncatePath } from "./format.js";

/**
 * Transcript message for a decided finding, whatever the decision. It is in
 * the agent's context. Since a per-edit finding has its own card, its decision
 * is stored hidden; older sessions and turn-end findings show it as a card.
 */
export const DECISION_MESSAGE = "zita-decision";
/** Older sessions stored accepted findings under this type, without a decision. */
export const LEGACY_ACCEPTED_MESSAGE = "zita-accepted";
/**
 * Transcript entry for a per-edit finding, appended when it reaches the agent.
 * Only the developer sees it; its card follows the finding to its decision.
 */
export const FINDING_CARD = "zita-finding";

const CardDetails = z.object({
  title: z.string(),
  file: z.string(),
  line: z.number(),
  evidence: z.string(),
  /** Any decision value; known ones get their own wording and color. */
  decision: z.string().min(1),
  reason: z.string(),
  reviewer: z.string().optional(),
  /** The decided finding, on a per-edit decision: what its own card reads. Absent in older sessions and on a judge's verdict. */
  findingId: z.string().min(1).optional(),
});
export type CardDetails = z.infer<typeof CardDetails>;
const LegacyDetails = CardDetails.omit({ decision: true });

const StoredDecision = z.object({
  type: z.literal("custom_message"),
  customType: z.literal(DECISION_MESSAGE),
  details: CardDetails.required({ findingId: true }),
});

/** A finding's decision, as a card shows it. */
export interface Decided {
  decision: string;
  reason: string;
}

/** The decisions a session's entries hold, by finding: what the findings' cards show, whatever happened to the findings since. */
export function decisionsIn(entries: readonly unknown[]): Map<string, Decided> {
  const decided = new Map<string, Decided>();
  for (const entry of entries) {
    const parsed = StoredDecision.safeParse(entry);
    if (parsed.success) {
      const { findingId, decision, reason } = parsed.data.details;
      decided.set(findingId, { decision, reason });
    }
  }
  return decided;
}

const FindingCardData = z.object({
  findingId: z.string().min(1),
  title: z.string(),
  file: z.string(),
  line: z.number(),
  evidence: z.string(),
  blocking: z.boolean(),
  reviewer: z.string().optional(),
});
/** What a finding's card entry stores: the finding as it reached the agent. */
export type FindingCardData = z.infer<typeof FindingCardData>;

const StoredCard = z.object({
  type: z.literal("custom"),
  customType: z.literal(FINDING_CARD),
  data: FindingCardData,
});

/** The finding ID a stored card entry is for; null for anything else. */
export function cardFindingId(entry: unknown): string | null {
  const parsed = StoredCard.safeParse(entry);
  return parsed.success ? parsed.data.data.findingId : null;
}

/**
 * Where a finding stands, as its card shows it. `unknown` is before the
 * session's findings are read, as on a reload: the card never guesses.
 */
export type CardState =
  | { kind: "open" }
  | ({ kind: "decided" } & Decided)
  | { kind: "cleared" }
  | { kind: "unknown" };

type Painter = Pick<Theme, "fg" | "bold">;
type Color = Parameters<Theme["fg"]>[0];

interface Look {
  label: string;
  icon: string;
  color: Color;
}

const KNOWN: Record<string, Look> = {
  accept: { label: "accepted", icon: "◆", color: "warning" },
  reject: { label: "rejected", icon: "✗", color: "muted" },
  dispute: { label: "disputed", icon: "⚑", color: "error" },
  /** The judge's verdicts on a dispute, at turn end. */
  "judge-waived": { label: "waived by the judge", icon: "✓", color: "success" },
  "judge-upheld": { label: "upheld by the judge", icon: "⚑", color: "error" },
};

/** How a decision reads on a card; an unknown decision shows as given. */
export function decisionLook(decision: string): Look {
  return KNOWN[decision] ?? { label: decision, icon: "◆", color: "accent" };
}

/** How a finding's card reads in each state. */
function stateLook(state: CardState, blocking: boolean): Look {
  switch (state.kind) {
    case "open":
      return {
        label: blocking
          ? "blocking · waiting for the agent"
          : "waiting for the agent",
        icon: "○",
        color: "accent",
      };
    case "decided":
      return decisionLook(state.decision);
    case "cleared":
      return { label: "cleared", icon: "○", color: "dim" };
    case "unknown":
      return { label: "…", icon: "○", color: "dim" };
  }
}

/** What every card shows of its finding. */
type Subject = Pick<CardDetails, "title" | "file" | "line" | "evidence" | "reviewer">;

/**
 * One card: bold title, then location, source and state. Expanding reveals
 * the evidence and, once there is one, the quoted reason.
 */
function drawCard(
  subject: Subject,
  look: Look,
  reason: string | null,
  theme: Painter,
  width: number,
  expanded: boolean,
  pad: number,
): string[] {
  const indent = " ".repeat(Math.max(0, Math.min(pad, width - 4)));
  const inner = Math.max(1, width - visibleWidth(indent) - 2);
  const marker = theme.fg("dim", expanded ? " ▾" : " ▸");
  const title = wrapTextWithAnsi(subject.title, Math.max(1, inner - 2));
  const lines = title.map((part, index) => {
    const first = index === 0 ? theme.fg(look.color, look.icon) : " ";
    return `${first} ${theme.bold(part)}${index === title.length - 1 ? marker : ""}`;
  });
  // A finding on a whole file has no line; one on the whole change has no file either.
  const location = subject.line > 0 ? `:${String(subject.line)}` : "";
  const by = subject.reviewer === undefined ? "" : ` · ${subject.reviewer}`;
  const meta = `${location}${by} · `;
  const path = truncatePath(
    subject.file === "" ? "(the change)" : subject.file,
    Math.max(1, inner - visibleWidth(meta + look.label)),
  );
  lines.push(
    `  ${theme.fg("dim", path + meta)}${theme.fg(look.color, look.label)}`,
  );
  if (expanded) {
    lines.push(
      ...wrapTextWithAnsi(subject.evidence, inner).map(
        (part) => `  ${theme.fg("muted", part)}`,
      ),
    );
    if (reason !== null)
      lines.push(
        ...wrapTextWithAnsi(`“${reason}”`, inner).map(
          (part) => `  ${theme.fg("dim", part)}`,
        ),
      );
  }
  return lines.map((line) => sliceByColumn(indent + line, 0, width));
}

/** A decided finding's card. */
export function cardLines(
  details: CardDetails,
  theme: Painter,
  width: number,
  expanded: boolean,
  pad = 0,
): string[] {
  return drawCard(
    details,
    decisionLook(details.decision),
    details.reason,
    theme,
    width,
    expanded,
    pad,
  );
}

/** A finding's card in the state it is in now. */
export function findingCardLines(
  data: FindingCardData,
  state: CardState,
  theme: Painter,
  width: number,
  expanded: boolean,
  pad = 0,
): string[] {
  return drawCard(
    data,
    stateLook(state, data.blocking),
    state.kind === "decided" ? state.reason : null,
    theme,
    width,
    expanded,
    pad,
  );
}

/**
 * A card's own click toggle, remembered per transcript message or entry
 * because Pi rebuilds the component on every expand or theme change. `base`
 * records the global expand state when clicked; once ctrl+o changes it, the
 * toggle is dropped so the global state wins from then on.
 */
const toggled = new WeakMap<object, { open: boolean; base: boolean }>();

function isOpen(key: object, expanded: boolean): boolean {
  const state = toggled.get(key);
  if (state === undefined) return expanded;
  if (state.base === expanded) return state.open;
  toggled.delete(key);
  return expanded;
}

/** A card that draws `lines` each frame, so it shows what it reads now, and opens on a click. */
function clickable(
  key: object,
  expanded: boolean,
  lines: (width: number, open: boolean) => string[],
): Component {
  return {
    render: (width: number): string[] => lines(width, isOpen(key, expanded)),
    handleMouse(event: TuiMouseEvent) {
      if (event.type !== "click" || event.button !== "left") return;
      toggled.set(key, { open: !isOpen(key, expanded), base: expanded });
      return { handled: true, render: true };
    },
    invalidate(): void {
      return;
    },
  };
}

/** Every decided finding; unknown payloads fall back to Pi's default rendering. */
export const renderDecision: MessageRenderer = (message, options, theme) => {
  const parsed = CardDetails.safeParse(message.details);
  if (!parsed.success) return;
  const details = parsed.data;
  return clickable(message, options.expanded, (width, open) =>
    cardLines(details, theme, width, open, options.outputPad),
  );
};

/** Accepted findings stored by older sessions, drawn by the same card. */
export const renderLegacyAccepted: MessageRenderer = (
  message,
  options,
  theme,
) => {
  const parsed = LegacyDetails.safeParse(message.details);
  if (!parsed.success) return;
  const details = { ...parsed.data, decision: "accept" };
  return clickable(message, options.expanded, (width, open) =>
    cardLines(details, theme, width, open, options.outputPad),
  );
};

/**
 * A per-edit finding's card. It reads the finding's state at each frame, so
 * the card shown when the finding reached the agent changes to its decision.
 * Pi pads entries itself, so the card adds none.
 */
export function findingCardRenderer(
  stateOf: (findingId: string) => CardState,
): EntryRenderer {
  return (entry, options, theme) => {
    const parsed = FindingCardData.safeParse(entry.data);
    if (!parsed.success) return;
    const data = parsed.data;
    return clickable(entry, options.expanded, (width, open) =>
      findingCardLines(data, stateOf(data.findingId), theme, width, open, 1),
    );
  };
}
