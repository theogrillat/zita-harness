import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { refusalForCall, refusalMessage } from "./guard.ts";
import { describeStatus, resolveStatus } from "./status.ts";

/** The skill `/zita align-harness` starts. */
export const ALIGN_SKILL = "align-harness";

/** What `/zita` takes after its name. The handler's switch covers each. */
const SUBCOMMANDS = ["unlock", "lock", ALIGN_SKILL] as const;

const USAGE = `Usage: /zita [${SUBCOMMANDS.join(" | ")}]`;

export const OPENED_MESSAGE = [
  ".zita/ is open to the agent for this session.",
  "Use this session for the alignment only. Start a new session for product work: an agent that has read the checks writes code for them.",
  "/zita lock closes it again.",
].join("\n");

export const CLOSED_MESSAGE = [
  ".zita/ is closed to the agent again.",
  "If the agent read it in this session, start a new session for product work.",
].join("\n");

type Level = "info" | "warning" | "error";

function say(ctx: ExtensionContext, message: string, level: Level): void {
  if (ctx.hasUI) ctx.ui.notify(message, level);
  else process.stdout.write(`${message}\n`);
}

/**
 * zita's single pi extension.
 *
 * It registers `/zita` and keeps the agent out of `.zita/`. `.zita/` opens for
 * a session only through `/zita unlock` or `/zita align-harness`, which only
 * the developer can run: zita gives the agent no tool. Without a `.zita/`
 * there is nothing to refuse, and zita stays silent until `/zita` is run.
 */
export default function zita(pi: ExtensionAPI): void {
  /** Sessions in which the developer opened `.zita/`. Kept in memory only, so nothing the agent writes can open it. */
  const open = new Set<string>();
  const sessionOf = (ctx: ExtensionContext) => ctx.sessionManager.getSessionId();

  pi.on("tool_call", (event, ctx) => {
    if (open.has(sessionOf(ctx))) return;
    const refusal = refusalForCall(event.input, ctx.cwd);
    if (refusal !== null) return { block: true, reason: refusalMessage(refusal, ctx.cwd) };
  });

  pi.on("session_shutdown", (_event, ctx) => {
    open.delete(sessionOf(ctx));
  });

  /** The one way `.zita/` opens: a command the developer runs. */
  const openZita = (ctx: ExtensionCommandContext) => {
    open.add(sessionOf(ctx));
    say(ctx, OPENED_MESSAGE, "warning");
  };

  const startAlignment = (args: string, ctx: ExtensionCommandContext) => {
    openZita(ctx);
    const skill = `skill:${ALIGN_SKILL}`;
    if (!pi.getCommands().some((command) => command.name === skill)) {
      say(ctx, `The ${ALIGN_SKILL} skill is not available in this pi session, so it was not started.`, "error");
      return;
    }
    const prompt = args === "" ? `/${skill}` : `/${skill} ${args}`;
    pi.sendUserMessage(prompt, ctx.isIdle() ? { expandPromptTemplates: true } : { expandPromptTemplates: true, deliverAs: "followUp" });
  };

  pi.registerCommand("zita", {
    description: "Show whether zita is active here. `unlock` or `lock` opens or closes .zita/ for this session; `align-harness` opens it and starts the skill",
    getArgumentCompletions: (prefix) => {
      const items = SUBCOMMANDS.filter((value) => value.startsWith(prefix));
      return items.length > 0 ? items.map((value) => ({ value, label: value })) : null;
    },
    handler: async (args, ctx) => {
      const [subcommand = "", ...rest] = args.trim().split(/\s+/);
      switch (subcommand) {
        case "": {
          const status = await resolveStatus(ctx.cwd);
          say(ctx, describeStatus(status), status.state === "invalid" ? "error" : "info");
          return;
        }
        case "unlock":
          openZita(ctx);
          return;
        case "lock":
          open.delete(sessionOf(ctx));
          say(ctx, CLOSED_MESSAGE, "info");
          return;
        case ALIGN_SKILL:
          startAlignment(rest.join(" "), ctx);
          return;
        default:
          say(ctx, `Unknown /zita argument "${subcommand}". ${USAGE}`, "error");
      }
    },
  });
}
