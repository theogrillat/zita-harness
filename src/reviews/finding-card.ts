import type { MessageRenderer, Theme } from "@earendil-works/pi-coding-agent";
import {
  sliceByColumn,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
} from "@earendil-works/pi-tui";
import { z } from "zod";
import { truncatePath } from "./format.js";

/** Transcript message for a decided finding, whatever the decision. */
export const DECISION_MESSAGE = "zita-decision";
/** Older sessions stored accepted findings under this type, without a decision. */
export const LEGACY_ACCEPTED_MESSAGE = "zita-accepted";

const CardDetails = z.object({
  title: z.string(),
  file: z.string(),
  line: z.number(),
  evidence: z.string(),
  /** Any decision value; known ones get their own wording and color. */
  decision: z.string().min(1),
  reason: z.string(),
  reviewer: z.string().optional(),
});
export type CardDetails = z.infer<typeof CardDetails>;
const LegacyDetails = CardDetails.omit({ decision: true });

type Painter = Pick<Theme, "fg" | "bold">;
type Color = Parameters<Theme["fg"]>[0];
/** The transcript message a card renders; stable across Pi's rebuilds. */
type CardKey = Parameters<MessageRenderer>[0];

const KNOWN: Record<string, { label: string; icon: string; color: Color }> = {
  accept: { label: "accepted", icon: "◆", color: "warning" },
  reject: { label: "rejected", icon: "✗", color: "muted" },
  dispute: { label: "disputed", icon: "⚑", color: "error" },
  /** The judge's verdicts on a dispute, at turn end. */
  "judge-waived": { label: "waived by the judge", icon: "✓", color: "success" },
  "judge-upheld": { label: "upheld by the judge", icon: "⚑", color: "error" },
};

/** How a decision reads on a card; an unknown decision shows as given. */
export function decisionLook(decision: string): {
  label: string;
  icon: string;
  color: Color;
} {
  return KNOWN[decision] ?? { label: decision, icon: "◆", color: "accent" };
}

/**
 * A decided finding: bold title, then location, reviewer and decision.
 * Expanding reveals the evidence and the agent's reason.
 */
export function cardLines(
  details: CardDetails,
  theme: Painter,
  width: number,
  expanded: boolean,
  pad = 0,
): string[] {
  const look = decisionLook(details.decision);
  const indent = " ".repeat(Math.max(0, Math.min(pad, width - 4)));
  const inner = Math.max(1, width - visibleWidth(indent) - 2);
  const marker = theme.fg("dim", expanded ? " ▾" : " ▸");
  const title = wrapTextWithAnsi(details.title, Math.max(1, inner - 2));
  const lines = title.map((part, index) => {
    const first = index === 0 ? theme.fg(look.color, look.icon) : " ";
    return `${first} ${theme.bold(part)}${index === title.length - 1 ? marker : ""}`;
  });
  // A finding on a whole file has no line; one on the whole change has no file either.
  const location = details.line > 0 ? `:${String(details.line)}` : "";
  const by = details.reviewer === undefined ? "" : ` · ${details.reviewer}`;
  const meta = `${location}${by} · `;
  const path = truncatePath(
    details.file === "" ? "(the change)" : details.file,
    Math.max(1, inner - visibleWidth(meta + look.label)),
  );
  lines.push(
    `  ${theme.fg("dim", path + meta)}${theme.fg(look.color, look.label)}`,
  );
  if (expanded)
    lines.push(
      ...wrapTextWithAnsi(details.evidence, inner).map(
        (part) => `  ${theme.fg("muted", part)}`,
      ),
      ...wrapTextWithAnsi(`“${details.reason}”`, inner).map(
        (part) => `  ${theme.fg("dim", part)}`,
      ),
    );
  return lines.map((line) => sliceByColumn(indent + line, 0, width));
}

/**
 * A card's own click toggle, remembered per message because Pi rebuilds the
 * component on every expand or theme change. `base` records the global expand
 * state when clicked; once ctrl+o changes it, the toggle is dropped so the
 * global state wins from then on.
 */
const toggled = new WeakMap<CardKey, { open: boolean; base: boolean }>();

function isOpen(key: CardKey, expanded: boolean): boolean {
  const state = toggled.get(key);
  if (state === undefined) return expanded;
  if (state.base === expanded) return state.open;
  toggled.delete(key);
  return expanded;
}

function cardFor(
  message: CardKey,
  details: CardDetails,
  options: Parameters<MessageRenderer>[1],
  theme: Painter,
): Component {
  const { expanded, outputPad } = options;
  return {
    render: (width: number): string[] =>
      cardLines(details, theme, width, isOpen(message, expanded), outputPad),
    handleMouse(event) {
      if (event.type !== "click" || event.button !== "left") return;
      toggled.set(message, {
        open: !isOpen(message, expanded),
        base: expanded,
      });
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
  return cardFor(message, parsed.data, options, theme);
};

/** Accepted findings stored by older sessions, drawn by the same card. */
export const renderLegacyAccepted: MessageRenderer = (
  message,
  options,
  theme,
) => {
  const parsed = LegacyDetails.safeParse(message.details);
  if (!parsed.success) return;
  return cardFor(
    message,
    { ...parsed.data, decision: "accept" },
    options,
    theme,
  );
};
