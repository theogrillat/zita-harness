/**
 * `zita report` and `/zita report`: writes the report's page and opens it,
 * or prints its data (`--json`, in a terminal only). The page goes in zita's
 * folder on the machine, never inside a repo, unless `--out` names another
 * file. It reads the logs and the baseline's history; it changes neither.
 */
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isDay } from "../findings-summary.ts";
import { zitaHome } from "../home.ts";
import { buildReport } from "./data.ts";
import { renderReport } from "./page.ts";

/** How the report is asked for in a terminal. */
export const REPORT_USAGE = "report [--since=YYYY-MM-DD] [--out <file>] [--no-open] [--json]";
/** How the report is asked for in pi: the page only. */
const SLASH_USAGE = "/zita report [--since=YYYY-MM-DD] [--out <file>] [--no-open]";

/** The page's file in zita's folder when `--out` is left out: one page, written again by each report. */
export const REPORT_FILE = "report.html";

/** What is asked: the page, written (to `out`, or zita's folder when null) and opened or not; or the data, printed. */
export type ReportRequest =
  | { kind: "page"; since: string | null; out: string | null; open: boolean }
  | { kind: "json"; since: string | null };

/** Who reads the arguments: a terminal (`zita report`, which also takes `--json`) or pi (`/zita report`). */
export type ReportCaller = "terminal" | "pi";

/** The arguments as a request, or what is wrong with them. */
export function readReportArgs(args: readonly string[], caller: ReportCaller = "terminal"): ReportRequest | { problem: string } {
  const usage = `Usage: ${caller === "terminal" ? `zita ${REPORT_USAGE}` : SLASH_USAGE}`;
  let since: string | null = null;
  let out: string | null = null;
  let open = true;
  let json = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--no-open") open = false;
    else if (arg === "--json" && caller === "terminal") json = true;
    else if (arg === "--out") {
      const file = args[index + 1];
      if (file === undefined || file === "") return { problem: `--out needs a file. ${usage}` };
      out = file;
      index += 1;
    } else if (arg.startsWith("--since=")) {
      const day = arg.slice("--since=".length);
      if (!isDay(day)) return { problem: `The start date must be a day, YYYY-MM-DD. ${usage}` };
      since = day;
    } else if (arg === "--json") return { problem: `In pi the report is a page; \`zita report --json\` in a terminal prints its data. ${usage}` };
    else return { problem: `${arg} is not an argument of the report. ${usage}` };
  }
  if (!json) return { kind: "page", since, out, open };
  if (out !== null || !open) return { problem: `--json prints the data and writes no page: it takes no --out or --no-open. ${usage}` };
  return { kind: "json", since };
}

/** Opens a file with the system's default handler. Resolves to null once started, or to why it could not be. */
export type Opener = (file: string) => Promise<string | null>;

/** The system's default handler: what a double click on the file would do. */
export const openWithSystem: Opener = (file) => {
  const [program, args] =
    process.platform === "darwin" ? ["open", [file]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", file]] : ["xdg-open", [file]];
  return new Promise((done) => {
    const child = spawn(program, args, { detached: true, stdio: "ignore" });
    child.once("error", (error) => done(error.message));
    child.once("spawn", () => {
      child.unref();
      done(null);
    });
  });
};

/** Whether the written page was opened: not asked, opened, or not, and why. */
type Opened = { kind: "not-asked" } | { kind: "opened" } | { kind: "failed"; problem: string };

/** The page written, and whether it opened. */
export interface WrittenPage {
  file: string;
  opened: Opened;
}

/** Writes the page for a request in `cwd`, and opens it when asked. */
export async function writeReport(
  cwd: string,
  request: Extract<ReportRequest, { kind: "page" }>,
  { env = process.env, open = openWithSystem }: { env?: NodeJS.ProcessEnv; open?: Opener } = {},
): Promise<WrittenPage> {
  const data = await buildReport(cwd, request.since, env);
  const file = request.out === null ? join(zitaHome(env), REPORT_FILE) : resolve(cwd, request.out);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, renderReport(data));
  if (!request.open) return { file, opened: { kind: "not-asked" } };
  const problem = await open(file);
  return { file, opened: problem === null ? { kind: "opened" } : { kind: "failed", problem } };
}

/** The report's data for a request in `cwd`, as JSON text. */
export async function reportJson(cwd: string, request: Extract<ReportRequest, { kind: "json" }>, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  return JSON.stringify(await buildReport(cwd, request.since, env), null, 2);
}

/** What a written page says to the person: where it is, and whether it opened. */
export function describePage(page: WrittenPage): string {
  switch (page.opened.kind) {
    case "not-asked":
      return `The report is at ${page.file}.`;
    case "opened":
      return `The report is at ${page.file}, opened in the default browser.`;
    case "failed":
      return `The report is at ${page.file}. It could not be opened (${page.opened.problem}): open it in a browser.`;
  }
}
