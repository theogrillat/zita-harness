import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describeStatus, resolveStatus } from "./status.ts";

/**
 * zita's single pi extension.
 *
 * It registers `/zita` and nothing else. Without a valid `.zita/` it stays silent
 * until `/zita` is run.
 */
export default function zita(pi: ExtensionAPI): void {
  pi.registerCommand("zita", {
    description: "Show whether zita is active here and which .zita/ it found",
    handler: async (_args, ctx) => {
      const status = await resolveStatus(ctx.cwd);
      const message = describeStatus(status);
      const level = status.state === "invalid" ? "error" : "info";
      if (ctx.hasUI) ctx.ui.notify(message, level);
      else process.stdout.write(`${message}\n`);
    },
  });
}
