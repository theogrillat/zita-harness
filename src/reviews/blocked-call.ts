import type {
  ToolRendererResolver,
  ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

/** The first line of a refusal while findings wait: what the developer sees of it. */
export function waitingLine(count: number): string {
  return `zita is waiting for ${String(count)} finding${count === 1 ? "" : "s"} to be decided.`;
}

/** Every line `waitingLine` gives, and nothing else: change them together. */
const WAITING = /^zita is waiting for \d+ findings? to be decided\.$/;

/** Why a tool call is refused while findings wait: the short line, then everything the agent needs to decide. */
export function waitingReason(count: number, findings: string): string {
  return `${waitingLine(count)}\n\n${findings}`;
}

/** The refusal's text when a result is zita's refusal while findings wait; null otherwise. */
function waitingText(
  content: readonly { type: string; text?: string }[],
  isError: boolean,
): string | null {
  if (!isError) return null;
  const text = content
    .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
    .join("\n");
  return WAITING.test(text.split("\n", 1)[0] ?? "") ? text : null;
}

/** Thrown to hand a result back to pi's own drawing: pi draws a result renderer that throws as plain text. */
class UsePiDrawing extends Error {}

/**
 * Draws a tool call zita refused while findings wait as the refusal's first
 * line; expanded, as the whole text the agent got. Every other result is drawn
 * as before. A result that is not zita's, of a tool with no result renderer,
 * goes back to pi's own drawing, which pi uses when a renderer throws.
 */
export const showWaitingRefusals: ToolRendererResolver = (_toolName, next) => {
  const base = next();
  // A tool pi does not know is never run, so zita never refuses it.
  if (base === undefined) return undefined;
  const renderers: ToolRenderers = {
    ...(base.renderShell === undefined ? {} : { renderShell: base.renderShell }),
    ...(base.renderCall === undefined ? {} : { renderCall: base.renderCall }),
    renderResult(result, options, theme, context) {
      const text = waitingText(result.content, context.isError);
      if (text !== null) {
        const [first = "", ...rest] = text.split("\n");
        const line = theme.fg("warning", first);
        return new Text(
          options.expanded && rest.length > 0
            ? `${line}\n${theme.fg("muted", rest.join("\n"))}`
            : line,
          0,
          0,
        );
      }
      if (base.renderResult !== undefined)
        return base.renderResult(result, options, theme, context);
      throw new UsePiDrawing();
    },
  };
  return renderers;
};
