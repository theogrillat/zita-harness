import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  RegisteredCommand,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { ALIGN_SKILL, CLI_FILE, prepareAlignment, refreshOnboarding } from "./align.ts";
import { describeChecks } from "./check-table.ts";
import { CONFIG_FILE, readConfig } from "./config.ts";
import { DISPUTE_BRIEF, disputeJudgeModel } from "./judged/dispute-judge.ts";
import { ONBOARDING_FILE } from "./onboarding.ts";
import { refusalForCall, refusalMessage } from "./guard.ts";
import { CLOSED_SECTION, closedList, closedNotice, closedRefusalForCall, closedRefusalMessage, closedWarning, describeClosed } from "./closed-paths.ts";
import { hookSkipForCall, hookSkipMessage, pushIn } from "./hook-guard.ts";
import { checkBeforePush, commandAfter } from "./push-check.ts";
import { describeHooks, hooksWarning, readHooks } from "./hooks.ts";
import { manifestWarning, readManifest } from "./manifest.ts";
import { loadReviewers } from "./reviews/reviewers.ts";
import { REVIEWER_CORES, type ReviewerCore } from "./reviewer-cores.ts";
import { repoHome } from "./home.ts";
import { DISPUTES_USAGE, readDisputesArgs, runDisputes } from "./disputes-command.ts";
import { baselineWarning, describeBaseline, fingerprintOf, readBaseline, staleStatus, staleWarning } from "./baseline.ts";
import { readBaselineArgs, runBaseline } from "./baseline-command.ts";
import { describeProgress, reportProgress, SILENT, type ProgressEvent } from "./progress.ts";
import { readDefinitions, readStaleChecks, recordableIds } from "./baseline-run.ts";
import { summarizeFindings } from "./findings-summary.ts";
import { describePage, readReportArgs, writeReport } from "./report/command.ts";
import { listRepoFiles, readRoleMap, roleMapWarning } from "./roles.ts";
import reviews, { type ReviewHandle } from "./reviews/index.ts";
import { loadLint, lintWarning } from "./lint.ts";
import { loadRules, rulesWarning } from "./rules.ts";
import { buildSkills, findShadows, readApplied, servedFile, SKILLS } from "./skills.ts";
import turnEnd, { baseRunShown } from "./turn-end/index.ts";
import { loadCodeChecks } from "./turn-end/code-checks.ts";
import { nameRepo } from "./turn-end/provenance.ts";
import { fileJudgements } from "./judged/judgements.ts";
import { piJudge } from "./judged/pi-judge.ts";
import { hostOf } from "./reviews/host.ts";
import { TYPE_CHECK, typedProblems, typeScriptFor } from "./type-check.ts";
import { shownTypeCommands } from "./type-command.ts";
import { narrowedChecks, partlyChecks, unavailableChecks } from "./turn-end/run.ts";
import { PACKAGE_ROOT } from "./tools.ts";
import { readThresholds, thresholdsWarning } from "./thresholds.ts";
import { readStack, stackWarning, typedProjects } from "./stack.ts";
import { describeShadow, describeSkill, describeStatus, resolveStatus, type ZitaStatus } from "./status.ts";
import { SessionZones } from "./session-zones.ts";
import { describeZones, isZone, runnable, ZONES, type Zone } from "./zones.ts";

export { ALIGN_SKILL } from "./align.ts";

/** What `/zita` takes after its name for `.zita/` itself. The reviewers add their own commands. */
const SUBCOMMANDS = ["status", "zones", "zone", "unlock", "lock", ALIGN_SKILL, "onboarding", "findings", "report", "disputes", "baseline"] as const;

const ZONE_USAGE = `Usage: /zita zone on <ZONE> | off <ZONE> | reset. Zones: ${ZONES.map((zone) => zone.id).join(", ")}.`;

export const OPENED_MESSAGE = [
  ".zita/ is open to the agent for this session, with any path its zita.json closes.",
  "Use this session for the alignment only. Start a new session for product work: an agent that has read the checks writes code for them.",
  "/zita lock closes it again.",
].join("\n");

export const CLOSED_MESSAGE = [
  ".zita/ is closed to the agent again, with any path its zita.json closes.",
  "If the agent read it in this session, start a new session for product work.",
].join("\n");

type Level = "info" | "warning" | "error";
type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
type CommandOptions = Omit<RegisteredCommand, "name" | "sourceInfo">;
type ActiveStatus = Extract<ZitaStatus, { state: "active" }>;


/** Events after which the session, and so maybe its repo, has changed. Only `session_start` warns. */
const SESSION_STARTS = new Set(["session_start", "session_tree", "session_switch", "session_branch"]);

/** The session's model as `provider/model`, or null when it has none. */
function sessionModel(ctx: ExtensionContext): string | null {
  return ctx.model === undefined ? null : `${ctx.model.provider}/${ctx.model.id}`;
}

function say(ctx: ExtensionContext, message: string, level: Level): void {
  if (ctx.hasUI) ctx.ui.notify(message, level);
  else process.stdout.write(`${message}\n`);
}

/** The status line that says how many applied checks are stale in the baseline, while any is. */
const STALE_STATUS = "zita-stale";

/**
 * Reads which applied checks are stale in the baseline, for zita's status in
 * `ctx`, and shows their count on the status line, or clears it when none is.
 * None while zita is off.
 */
async function showStale(ctx: ExtensionContext, status: ZitaStatus): Promise<string[]> {
  const stale = status.state === "active" ? await readStaleChecks(status.zitaDir) : [];
  if (ctx.hasUI) ctx.ui.setStatus(STALE_STATUS, staleStatus(stale));
  return stale;
}

/** The status line `/zita baseline` keeps while a step runs. */
const PROGRESS_STATUS = "zita-baseline";

/**
 * Shows `/zita baseline`'s steps to the developer: a start or an end as a
 * notice; a step still running in the status line, until that step ends.
 * Steps run side by side, so another step's end leaves it as it is.
 */
function progressShown(ctx: ExtensionContext): (event: ProgressEvent) => void {
  // The step the status line shows, or null when it is clear.
  let shown: string | null = null;
  return (event) => {
    const line = `zita baseline: ${describeProgress(event)}`;
    if (event.kind === "running") {
      shown = event.step;
      if (ctx.hasUI) ctx.ui.setStatus(PROGRESS_STATUS, line);
      return;
    }
    if (event.kind !== "started" && event.step === shown) {
      shown = null;
      if (ctx.hasUI) ctx.ui.setStatus(PROGRESS_STATUS, undefined);
    }
    say(ctx, line, event.kind === "did not run" ? "warning" : "info");
  };
}

/**
 * zita's single pi extension.
 *
 * It registers `/zita`, serves zita's skills at session start, keeps the agent
 * out of `.zita/`, and runs the per-edit reviewers (copied from
 * pi-pair-programmer) while the session's `.zita/` is valid. `.zita/` opens for a session only through
 * `/zita unlock` or `/zita align-harness`, which only the developer can run:
 * zita gives the agent no tool that opens it. Without a `.zita/` it serves
 * nothing, refuses nothing, reviews nothing, and stays silent until `/zita` is
 * run; with an invalid one it warns once at session start.
 */
export default function zita(pi: ExtensionAPI): void {
  zitaWith({})(pi);
}

/** What a test may replace in zita. */
export interface ZitaOptions {
  /** The reviewers zita ships; the session seam swaps in its own so a test runs only the reviewers it means to. */
  reviewers?: readonly ReviewerCore[];
}

/** zita, with `options` in place of what it ships. */
export function zitaWith(options: ZitaOptions): (pi: ExtensionAPI) => void {
  return (pi) => {
    start(pi, options.reviewers ?? REVIEWER_CORES);
  };
}

function start(pi: ExtensionAPI, cores: readonly ReviewerCore[]): void {
  /** Sessions in which the developer opened `.zita/`. Kept in memory only, so nothing the agent writes can open it. */
  const open = new Set<string>();
  const sessionOf = (ctx: ExtensionContext) => ctx.sessionManager.getSessionId();

  pi.on("resources_discover", async (event, ctx) => {
    const status = await resolveStatus(event.cwd);
    if (status.state !== "active") return {};
    const served = await buildSkills(status.gitRoot, status.zitaDir);
    // pi has loaded every user and project skill by now; a same-named one wins over zita's.
    for (const shadow of findShadows(pi.getCommands(), served)) {
      if (ctx.hasUI) ctx.ui.notify(describeShadow(shadow), "warning");
    }
    return { skillPaths: served.map((skill) => skill.file) };
  });

  pi.on("tool_call", async (event, ctx) => {
    // The paths the repo closes open and close with `.zita/`.
    if (!open.has(sessionOf(ctx))) {
      const refusal = refusalForCall(event.input, ctx.cwd);
      if (refusal !== null) return { block: true, reason: refusalMessage(refusal, ctx.cwd) };
      const status = await resolveStatus(ctx.cwd);
      const closed = status.state === "active" ? closedRefusalForCall(event.input, ctx.cwd, closedList(status.zitaDir, status.config)) : null;
      if (closed !== null) return { block: true, reason: closedRefusalMessage(closed, ctx.cwd) };
    }
    // Opening `.zita/` for an alignment opens nothing else: the hooks stay closed.
    const skip = await hookSkipForCall(event.input, ctx.cwd);
    if (skip !== null) return { block: true, reason: hookSkipMessage(skip, ctx.cwd) };
    // The push checks run before git connects to the remote, which the hook would hold open while they ran.
    // A push that may go from another checkout is left to that checkout's hook.
    const push = event.toolName === "bash" ? pushIn(event.input) : { kind: "none" as const };
    if (push.kind === "here") {
      const refusal = commandAfter(await checkBeforePush(ctx, baseRunShown(ctx)), push.gitOnly, (message, level) => say(ctx, message, level));
      if (refusal !== null) return { block: true, reason: refusal };
    }
  });

  /** This session's zones: the repo default and the developer's override, in memory only. */
  const zones = new SessionZones();

  pi.on("session_shutdown", async (_event, ctx) => {
    open.delete(sessionOf(ctx));
    await zones.end();
  });

  // Each session starts from the repo default, with no record of this process left behind.
  pi.on("session_start", async (_event, ctx) => {
    const status = await resolveStatus(ctx.cwd);
    if (status.state !== "active") return;
    await zones.startIn(repoHome(status.gitRoot), (await readManifest(status.zitaDir)).zonesOff);
    // zita's folder for the repo is first used here: it names the repo it belongs to. A failed write never stops the session.
    await nameRepo(status.gitRoot, repoHome(status.gitRoot)).catch(() => undefined);
  });

  // The agent is told which paths the repo closes, in its system prompt, while they are closed.
  pi.on("before_agent_start", async (event, ctx) => {
    const status = await resolveStatus(ctx.cwd);
    const notice =
      status.state === "active" && !open.has(sessionOf(ctx)) ? closedNotice(closedList(status.zitaDir, status.config)) : null;
    const sections = (event.systemPromptOptions as Partial<typeof event.systemPromptOptions> | undefined)?.sections;
    if (sections !== undefined) {
      if (notice === null) delete sections[CLOSED_SECTION];
      else sections[CLOSED_SECTION] = notice;
      return undefined;
    }
    // A host without prompt sections: the notice goes at the end of the prompt.
    return notice === null ? undefined : { systemPrompt: `${event.systemPrompt}\n\n${notice}` };
  });

  // While `.zita/` is open, the counts in onboarding.md follow what the agent writes there.
  // Only at turn end: rewriting the file between two of the agent's edits would break the second.
  pi.on("turn_end", async (_event, ctx) => {
    if (!open.has(sessionOf(ctx))) return;
    const status = await resolveStatus(ctx.cwd);
    if (status.state === "no-repo" || status.state === "no-zita") return;
    try {
      await refreshOnboarding(status.zitaDir);
    } catch (error) {
      say(ctx, `zita could not update ${join(status.zitaDir, ONBOARDING_FILE)}: ${(error as Error).message}`, "warning");
    }
  });

  const reviewCommands = gateReviews(pi, cores, zones);
  const names = (): string[] => [...SUBCOMMANDS, ...reviewCommands.names()];
  const usage = () => `Usage: /zita [${names().join(" | ")}]`;

  /** The one way `.zita/` opens: a command the developer runs. */
  const openZita = (ctx: ExtensionCommandContext) => {
    open.add(sessionOf(ctx));
    say(ctx, OPENED_MESSAGE, "warning");
  };

  /**
   * `/zita align-harness`: creates `.zita/` when there is none, rewrites the
   * counts in onboarding.md, opens `.zita/` for the session, and starts the
   * skill with the tool check and the file as it is now.
   */
  const startAlignment = async (args: string, ctx: ExtensionCommandContext) => {
    const alignment = await prepareAlignment(await resolveStatus(ctx.cwd), args);
    if (!alignment.ok) {
      say(ctx, `${ALIGN_SKILL} was not started: ${alignment.problem}`, "error");
      return;
    }
    if (alignment.created) {
      say(ctx, `Created ${alignment.zitaDir} with ${CONFIG_FILE} and ${ONBOARDING_FILE}. Run /reload once the alignment is done to turn zita on in this session.`, "info");
    }
    openZita(ctx);
    pi.sendUserMessage(alignment.prompt, ctx.isIdle() ? undefined : { deliverAs: "followUp" });
  };

  /** `/zita onboarding`: rewrites the counts in onboarding.md, keeping the notes. */
  const updateOnboarding = async (ctx: ExtensionCommandContext) => {
    const status = await resolveStatus(ctx.cwd);
    if (status.state === "no-repo" || status.state === "no-zita") {
      say(ctx, describeStatus(status), "info");
      return;
    }
    const { file, changed } = await refreshOnboarding(status.zitaDir);
    say(ctx, changed ? `Updated the counts in ${file}.` : `The counts in ${file} are up to date.`, "info");
  };

  /** `/zita` alone: the status, then for each served skill what it holds and whether another skill hides it. */
  const showStatus = async (ctx: ExtensionCommandContext) => {
    const status = await resolveStatus(ctx.cwd);
    const lines = [describeStatus(status)];
    let level: Level = status.state === "invalid" ? "error" : "info";
    if (status.state === "active") {
      const served = SKILLS.map((skill) => ({ name: skill.name, file: servedFile(status.gitRoot, skill.name) }));
      const shadows = findShadows(pi.getCommands(), served);
      for (const skill of SKILLS) {
        lines.push(describeSkill(skill.name, await readApplied(status.zitaDir, skill)));
        const shadow = shadows.find((s) => s.name === skill.name);
        if (shadow) lines.push(describeShadow(shadow));
      }
      if (shadows.length > 0) level = "warning";
    }
    say(ctx, lines.join("\n"), level);
  };

  /** The active status for a command that needs zita on; null, after saying why zita is off. */
  const activeOnly = async (ctx: ExtensionCommandContext): Promise<ActiveStatus | null> => {
    const status = await resolveStatus(ctx.cwd);
    if (status.state === "active") return status;
    say(ctx, describeStatus(status), status.state === "invalid" ? "error" : "info");
    return null;
  };

  /** `/zita status`: every check ID with its status, reason and what enforces it, then the flags and counts. */
  const showChecks = async (ctx: ExtensionCommandContext) => {
    const status = await activeOnly(ctx);
    if (status === null) return;
    const manifest = await readManifest(status.zitaDir);
    let reviewers: Awaited<ReturnType<typeof loadReviewers>> | Error;
    try {
      reviewers = await loadReviewers(status.zitaDir, cores);
    } catch (error) {
      reviewers = error instanceof Error ? error : new Error(String(error));
    }
    const roles = await readRoleMap(status.zitaDir);
    const stack = await readStack(status.zitaDir, roles);
    // The file as it is now, under this session's override.
    const zoneViews = zones.view(manifest.zonesOff);
    const runs = runnable(manifest.applied, zoneViews);
    const where = {
      base: roles.base,
      gitRoot: status.gitRoot,
      roles,
      applied: runs,
      stack,
      env: process.env,
      packageRoot: PACKAGE_ROOT,
    };
    const unavailable = await unavailableChecks(where);
    const report = describeChecks(
      manifest,
      reviewers,
      roles,
      await listRepoFiles(roles.base),
      await loadRules(status.zitaDir),
      await loadLint(status.zitaDir),
      stack,
      reviewCommands.disputes(),
      runs.has(TYPE_CHECK.id)
        ? {
            own: typeScriptFor(null).origin,
            projects: reviewCommands.typeProjects(),
            problems: typedProblems(roles.base, typedProjects(stack, roles)),
            commands: await shownTypeCommands({ stack, roles, env: process.env }),
          }
        : null,
      unavailable,
      await readThresholds(status.zitaDir),
      zoneViews,
      await narrowedChecks(where),
      await partlyChecks(where),
    );
    const baseline = await readBaseline(status.zitaDir);
    const definitions = await readDefinitions(status.zitaDir);
    // The applied IDs a baseline records, whatever the zones: one with no section never blocks until it is recorded.
    const recordable = recordableIds(manifest.applied, await loadCodeChecks(status.zitaDir, roles, manifest.applied, definitions.thresholds));
    const baselineLines = describeBaseline(baseline, (check) => fingerprintOf(check, definitions), recordable);
    const hooks = describeHooks(await readHooks(ctx.cwd), CLI_FILE);
    const list = closedList(status.zitaDir, status.config);
    const closed = describeClosed(list, await listRepoFiles(list.base));
    const flagged = report.flagged || hooks.flagged || closed.flagged || baselineWarning(baseline) !== null;
    say(ctx, `${report.text}\n\n${baselineLines.join("\n")}\n\n${closed.text}\n\n${hooks.text}`, flagged ? "warning" : "info");
  };

  /** The active status and the repo's zone default as `.zita/checks.json` holds it now; null, after saying why zita is off. */
  const activeZones = async (ctx: ExtensionCommandContext): Promise<{ status: ActiveStatus; repoOff: ReadonlySet<Zone> } | null> => {
    const status = await activeOnly(ctx);
    if (status === null) return null;
    return { status, repoOff: (await readManifest(status.zitaDir)).zonesOff };
  };

  /** `/zita zones`: each zone, on or off, and why. */
  const listZones = (ctx: ExtensionCommandContext, repoOff: ReadonlySet<Zone>, before: string[] = [], hooks: string | null = null) => {
    say(
      ctx,
      [
        ...before,
        "Zones in this session:",
        ...describeZones(zones.view(repoOff)),
        "A check runs only when its status is applied and its zone is on. /zita zone off|on <ZONE> overrides a zone for this session; /zita zone reset goes back to the repo default.",
        ...(hooks === null ? [] : [hooks]),
      ].join("\n"),
      "info",
    );
  };

  /** `/zita zone on|off <ZONE>` and `/zita zone reset`: this session's override, which the commit and push hooks follow while it lasts. */
  const changeZone = async (args: readonly string[], ctx: ExtensionCommandContext) => {
    const [action = "", name = "", ...extra] = args;
    const zone = name.toUpperCase();
    if (action === "reset" && name === "") {
      const here = await activeZones(ctx);
      if (here === null) return;
      await zones.reset();
      listZones(ctx, here.repoOff, ["Every zone is back to the repo default."]);
      return;
    }
    if ((action !== "on" && action !== "off") || extra.length > 0 || !isZone(zone)) {
      say(ctx, name !== "" && !isZone(zone) ? `${name} is not a zita zone. ${ZONE_USAGE}` : ZONE_USAGE, "error");
      return;
    }
    const here = await activeZones(ctx);
    if (here === null) return;
    const problem = await zones.set(repoHome(here.status.gitRoot), zone, action);
    const hooks =
      problem === null
        ? "The commit and push hooks in this checkout follow this override while this session lasts."
        : `The override record could not be written (${problem}): the commit and push hooks follow the repo default.`;
    listZones(ctx, here.repoOff, [`${zone} is ${action} for this session.`], hooks);
  };

  pi.registerCommand("zita", {
    description: `Show whether zita is active here and what each skill holds. \`status\` lists every check ID with its status, reason and what enforces it. \`zones\` lists each zone, on or off and why; \`zone on|off <ZONE>\` or \`zone reset\` overrides it for this session. \`unlock\` or \`lock\` opens or closes .zita/ for this session; \`align-harness\` opens it and starts the skill; \`onboarding\` updates the counts in .zita/onboarding.md; \`findings\` summarises the findings log; \`report [--since=YYYY-MM-DD] [--out <file>] [--no-open]\` writes one page of the findings logs and the baseline trend, and opens it; \`disputes\` lists the disputes, \`disputes waive|uphold <id> <reason>\` settles one; \`baseline [--check <ID> | --shrink | --add <id> --reason <text>]\` records what is already wrong in .zita/baseline.json; ${reviewCommands
      .names()
      .map((name) => `\`${name}\``)
      .join(", ")} drive the reviewers`,
    getArgumentCompletions: (prefix) => {
      const items = names().filter((value) => value.startsWith(prefix.trim()));
      return items.length > 0 ? items.map((value) => ({ value, label: value })) : null;
    },
    handler: async (args, ctx) => {
      const [subcommand = "", ...rest] = args.trim().split(/\s+/);
      switch (subcommand) {
        case "":
          await showStatus(ctx);
          return;
        case "status":
          await showChecks(ctx);
          return;
        case "zones": {
          const here = await activeZones(ctx);
          if (here !== null) listZones(ctx, here.repoOff);
          return;
        }
        case "zone":
          await changeZone(rest.filter((arg) => arg !== ""), ctx);
          return;
        case "unlock":
          openZita(ctx);
          return;
        case "lock":
          open.delete(sessionOf(ctx));
          say(ctx, CLOSED_MESSAGE, "info");
          return;
        case "findings": {
          // Reads the checkout's findings log on the machine; works whether or not zita is on here.
          const summary = await summarizeFindings(ctx.cwd, rest.filter((arg) => arg !== ""));
          if ("error" in summary) say(ctx, summary.error, "error");
          else say(ctx, summary.text, "info");
          return;
        }
        case "report": {
          // The same report as `zita report`, for the developer only: the page's path is a notice, and the agent is given nothing.
          const request = readReportArgs(rest.filter((arg) => arg !== ""), "pi");
          if ("problem" in request || request.kind !== "page") {
            say(ctx, "problem" in request ? request.problem : "/zita report writes the page.", "error");
            return;
          }
          const page = await writeReport(ctx.cwd, request);
          say(ctx, describePage(page), page.opened.kind === "failed" ? "warning" : "info");
          return;
        }
        case "disputes": {
          // A person types it: the agent cannot run a command. Works whether or not zita is on here.
          const request = readDisputesArgs(rest.filter((arg) => arg !== ""));
          const result = request === undefined ? { error: `Usage: /zita ${DISPUTES_USAGE}` } : await runDisputes(ctx.cwd, request);
          if ("error" in result) say(ctx, result.error, "error");
          else say(ctx, result.text, "info");
          return;
        }
        case "baseline": {
          // A slash command: only the developer types it, so it is not refused here as it is in the agent's shell.
          const read = readBaselineArgs(rest.filter((arg) => arg !== ""), "/zita");
          if ("problem" in read) {
            say(ctx, read.problem, "error");
            return;
          }
          say(ctx, "zita: recording the baseline; every applied check runs over the whole repo.", "info");
          // Shown to the developer, never to the agent: a step's start and end as notices, a step still running in the status line.
          const progress = read.quiet ? null : reportProgress(progressShown(ctx));
          try {
            const result = await runBaseline(ctx.cwd, read.request, progress ?? SILENT);
            if ("error" in result) say(ctx, result.error, "error");
            else say(ctx, result.text, "info");
          } finally {
            progress?.stop();
            if (ctx.hasUI) ctx.ui.setStatus(PROGRESS_STATUS, undefined);
          }
          // A check recorded again is no longer stale.
          await showStale(ctx, await resolveStatus(ctx.cwd));
          return;
        }
        case ALIGN_SKILL:
          await startAlignment(rest.join(" "), ctx);
          return;
        case "onboarding":
          await updateOnboarding(ctx);
          return;
        default:
          if (!(await reviewCommands.run(subcommand, rest.join(" "), ctx)))
            say(ctx, `Unknown /zita argument "${subcommand}". ${usage()}`, "error");
      }
    },
  });
}

/**
 * Loads the reviewers through a view of pi that holds their events, commands
 * and decision tool, and opens the gate at each session start while the
 * session's `.zita/` is valid. Returns their commands for `/zita` to route.
 */
function gateReviews(pi: ExtensionAPI, cores: readonly ReviewerCore[], zones: SessionZones): {
  names: () => string[];
  run: (name: string, args: string, ctx: ExtensionCommandContext) => Promise<boolean>;
  /** The disputes open in this session; none while the reviewers are off. */
  disputes: ReviewHandle["disputes"];
  /** The TypeScript projects loaded in this session; none while the reviewers are off. */
  typeProjects: ReviewHandle["typeProjects"];
} {
  const handlers = new Map<string, Handler[]>();
  const commands = new Map<string, CommandOptions>();
  let decisionTool: ToolDefinition | undefined;
  let toolRegistered = false;
  let status: ZitaStatus | undefined;
  let reviewsOn = false;

  const active = (): ActiveStatus => {
    if (status?.state !== "active") throw new Error("zita reviews ran without an active .zita/");
    return status;
  };

  const gated = new Proxy(pi, {
    get(target, property, receiver) {
      switch (property) {
        case "on":
          return (name: string, handler: Handler) => {
            handlers.set(name, [...(handlers.get(name) ?? []), handler]);
          };
        case "registerCommand":
          return (name: string, options: CommandOptions) => {
            commands.set(name, options);
          };
        case "registerTool":
          return (tool: ToolDefinition) => {
            decisionTool = tool;
          };
        case "registerShortcut":
          return (
            key: Parameters<ExtensionAPI["registerShortcut"]>[0],
            options: Parameters<ExtensionAPI["registerShortcut"]>[1],
          ) => {
            target.registerShortcut(key, {
              ...options,
              handler: (ctx) => (reviewsOn ? options.handler(ctx) : undefined),
            });
          };
        default: {
          const value: unknown = Reflect.get(target, property, receiver);
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        }
      }
    },
  });
  const desk = reviews(gated, {
    stateDir: () => repoHome(active().gitRoot),
    gitRoot: () => active().gitRoot,
    appliedChecks: async () => (await readManifest(active().zitaDir)).applied,
    blockingOverrides: async () => (await readManifest(active().zitaDir)).overrides,
    roleMap: () => readRoleMap(active().zitaDir),
    typescript: async () => {
      const roles = await readRoleMap(active().zitaDir);
      return typedProjects(await readStack(active().zitaDir, roles), roles);
    },
    rules: () => loadRules(active().zitaDir),
    lint: () => loadLint(active().zitaDir),
    reviewers: () => loadReviewers(active().zitaDir, cores),
    zoneOn: (id) => zones.isOn(id),
  });
  // The turn-end checks share the gate and the reviewers' decision step.
  turnEnd(
    gated,
    {
      gitRoot: () => active().gitRoot,
      zitaDir: () => active().zitaDir,
      stateDir: () => repoHome(active().gitRoot),
      typeCheck: () => desk.typeCheck(),
      court: (ctx) => ({
        judge: piJudge({ host: hostOf(ctx), cwd: ctx.cwd, model: sessionModel(ctx) }),
        judgements: fileJudgements(),
      }),
      disputeCourt: async (ctx) => {
        const config = await readConfig(active().zitaDir);
        const model = disputeJudgeModel(config.ok ? config.config.judge?.model : undefined, sessionModel(ctx));
        return { judge: piJudge({ host: hostOf(ctx), cwd: ctx.cwd, model }, DISPUTE_BRIEF), judgements: fileJudgements(), model };
      },
      zoneSessions: () => zones.sessions(),
    },
    desk,
  );

  async function dispatch(name: string, event: unknown, ctx: ExtensionContext): Promise<unknown> {
    let result: unknown;
    for (const handler of handlers.get(name) ?? []) result = (await handler(event, ctx)) ?? result;
    return result;
  }

  function enableTool(): void {
    if (decisionTool === undefined) return;
    if (!toolRegistered) {
      pi.registerTool(decisionTool);
      toolRegistered = true;
      return;
    }
    const tools = pi.getActiveTools();
    if (!tools.includes(decisionTool.name)) pi.setActiveTools([...tools, decisionTool.name]);
  }

  function disableTool(): void {
    if (decisionTool === undefined || !toolRegistered) return;
    const name = decisionTool.name;
    const tools = pi.getActiveTools();
    if (tools.includes(name)) pi.setActiveTools(tools.filter((tool) => tool !== name));
  }

  /** Re-reads `.zita/` for the session in `ctx` and opens or closes the gate. */
  async function refresh(ctx: ExtensionContext, warn: boolean): Promise<void> {
    status = await resolveStatus(ctx.cwd);
    if (warn && status.state === "invalid") say(ctx, describeStatus(status), "warning");
    // A session in a repo where zita is off shows no count left from another.
    if (warn && status.state !== "active") await showStale(ctx, status);
    // One warning when the manifest is invalid or leaves an ID without a status, a reason or a known ID.
    if (warn && status.state === "active") {
      const warning = manifestWarning(await readManifest(status.zitaDir));
      if (warning !== null) say(ctx, warning, "warning");
      const roles = roleMapWarning(await readRoleMap(status.zitaDir));
      if (roles !== null) say(ctx, roles, "warning");
      const rules = rulesWarning(await loadRules(status.zitaDir));
      if (rules !== null) say(ctx, rules, "warning");
      const lint = lintWarning(await loadLint(status.zitaDir));
      if (lint !== null) say(ctx, lint, "warning");
      const thresholds = thresholdsWarning(await readThresholds(status.zitaDir));
      if (thresholds !== null) say(ctx, thresholds, "warning");
      const baseline = baselineWarning(await readBaseline(status.zitaDir));
      if (baseline !== null) say(ctx, baseline, "warning");
      // For the developer: a stale check stops blocking, which nothing else would tell.
      const stale = staleWarning(await showStale(ctx, status));
      if (stale !== null) say(ctx, stale, "warning");
      // For the developer only: the agent is not told. Reads the hooks folder; never changes it.
      const hooks = hooksWarning(await readHooks(ctx.cwd), CLI_FILE);
      if (hooks !== null) say(ctx, hooks, "warning");
      const stack = stackWarning(await readStack(status.zitaDir, await readRoleMap(status.zitaDir)));
      if (stack !== null) say(ctx, stack, "warning");
      const closed = closedWarning(closedList(status.zitaDir, status.config));
      if (closed !== null) say(ctx, closed, "warning");
    }
    const on = status.state === "active";
    if (on) enableTool();
    else {
      disableTool();
      // A previous session in this process had reviews running: stop them.
      if (reviewsOn) await dispatch("session_shutdown", { type: "session_shutdown" }, ctx);
    }
    reviewsOn = on;
  }

  // SAFETY: the names come from the reviewers' own `pi.on` calls, including
  // OMP-only events that pi never emits.
  const on = pi.on.bind(pi) as unknown as (name: string, handler: Handler) => void;
  for (const name of new Set([...handlers.keys(), "session_start"])) {
    on(name, async (event, ctx) => {
      if (SESSION_STARTS.has(name)) await refresh(ctx, name === "session_start");
      if (!reviewsOn) return undefined;
      return await dispatch(name, event, ctx);
    });
  }

  return {
    disputes: () => (reviewsOn ? desk.disputes() : []),
    typeProjects: () => (reviewsOn ? desk.typeProjects() : []),
    names: () => [...commands.keys()],
    run: async (name, args, ctx) => {
      const command = commands.get(name);
      if (command === undefined) return false;
      if (!reviewsOn) {
        const current = status ?? (await resolveStatus(ctx.cwd));
        say(ctx, describeStatus(current), current.state === "invalid" ? "error" : "info");
        return true;
      }
      await command.handler(args, ctx);
      return true;
    },
  };
}
