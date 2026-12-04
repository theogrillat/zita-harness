/**
 * `zita report` and `/zita report`: writes the report's page and opens it,
 * or prints its data (`--json`). The page goes in zita's folder on the
 * machine, never inside a repo, unless `--out` names another file. It reads
 * the logs and the baseline's history; it changes neither.
 */
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isDay } from "../findings-summary.ts";
import { zitaHome } from "../home.ts";
import { buildReport } from "./data.ts";
import { renderReport } from "./page.ts";

/** How the report is asked for. */
export const REPORT_USAGE = "report [--since=YYYY-MM-DD] [--out <file>] [--no-open] [--json]";

/** The page's file in zita's folder when `--out` is left out: one page, written again by each report. */
export const REPORT_FILE = "report.html";

export interface ReportRequest {
  /** The day it starts at, `YYYY-MM-DD`, or null for everything. */
  since: string | null;
  /** Where to write the page, as given; null for zita's folder. */
  out: string | null;
  open: boolean;
  json: boolean;
}

/** The arguments as a request, or what is wrong with them. */
export function readReportArgs(args: readonly string[]): ReportRequest | { problem: string } {
  const request: ReportRequest = { since: null, out: null, open: true, json: false };
  const usage = `Usage: zita ${REPORT_USAGE}`;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--no-open") request.open = false;
    else if (arg === "--json") request.json = true;
    else if (arg === "--out") {
      const file = args[index + 1];
      if (file === undefined || file === "") return { problem: `--out needs a file. ${usage}` };
      request.out = file;
      index += 1;
    } else if (arg.startsWith("--since=")) {
      const day = arg.slice("--since=".length);
      if (!isDay(day)) return { problem: `The start date must be a day, YYYY-MM-DD. ${usage}` };
      request.since = day;
    } else return { problem: `${arg} is not an argument of zita report. ${usage}` };
  }
  if (request.json && (request.out !== null || !request.open))
    return { problem: `--json prints the data and writes no page: it takes no --out or --no-open. ${usage}` };
  return request;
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

/** What a report run gave: the data as JSON, or the page written (and whether it opened). */
export type ReportResult = { kind: "json"; text: string } | { kind: "page"; file: string; openProblem: string | null; opened: boolean };

/** Makes the report in `cwd`: the data, or the page written and opened. */
export async function runReport(
  cwd: string,
  request: ReportRequest,
  { env = process.env, open = openWithSystem }: { env?: NodeJS.ProcessEnv; open?: Opener } = {},
): Promise<ReportResult> {
  const data = await buildReport(cwd, request.since, env);
  if (request.json) return { kind: "json", text: JSON.stringify(data, null, 2) };
  const file = request.out === null ? join(zitaHome(env), REPORT_FILE) : resolve(cwd, request.out);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, renderReport(data));
  if (!request.open) return { kind: "page", file, openProblem: null, opened: false };
  const problem = await open(file);
  return { kind: "page", file, openProblem: problem, opened: problem === null };
}

/** What a written page says to the person: where it is, and whether it opened. */
export function describePage(result: Extract<ReportResult, { kind: "page" }>): string {
  if (result.openProblem !== null) return `The report is at ${result.file}. It could not be opened (${result.openProblem}): open it in a browser.`;
  return result.opened ? `The report is at ${result.file}, opened in the default browser.` : `The report is at ${result.file}.`;
}
