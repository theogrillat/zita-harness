import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { z } from "zod";
import {
  buildChangeEvidence,
  captureBaseline,
  lineChanges,
  pruneBaselines,
  restoreBaseline,
  type TaskBaseline,
} from "./change-evidence.js";
import {
  cardFindingId,
  DECISION_MESSAGE,
  decisionLook,
  FINDING_CARD,
  findingCardRenderer,
  LEGACY_ACCEPTED_MESSAGE,
  renderDecision,
  renderLegacyAccepted,
  type CardDetails,
  type CardState,
  type Decided,
  decisionsIn,
  type FindingCardData,
} from "./finding-card.js";
import { showWaitingRefusals, waitingReason } from "./blocked-call.js";
import { FindingAdmission, findingId } from "./finding-admission.js";
import { createPairLogger, type PairLogger } from "./logger.js";
import type { ModelCallObserver } from "./model-usage.js";
import {
  SessionAccounting,
  STATS_ENTRY,
  type JudgmentObserver,
  type PairStats,
  type ReviewOutcome,
} from "./pair-stats.js";
import {
  StatsView,
  statsHotspots,
  type Tab,
  statsLines,
  statsSummary,
} from "./stats-view.js";
import { StatusOverlay, type StatusTone } from "./status-overlay.js";
import { ReviewFeed } from "./review-feed.js";
import { feedLines, ReviewSidebar } from "./review-sidebar.js";
import { canFloat, hostOf, type Host } from "./host.js";
import {
  isInherited,
  reviewFile,
  ReviewTimeoutError,
  type ProposedFinding,
} from "./review-runner.js";
import { ReviewStore, type Finding } from "./review-store.js";
import {
  blocks,
  refusedDecision,
  type BlockingOverrides,
} from "../blocking.ts";
import {
  lintFinding,
  LintEngine,
  lintKey,
  lintOff,
  lintRoleNotMapped,
  matchingLint,
  ruffOf,
  type LintDiagnostic,
  type LintRule,
  type LintSet,
} from "../lint.ts";
import { isUnread, type RoleMap } from "../roles.ts";
import type { TypedProject } from "../stack.ts";
import { isCheckId } from "../checks.ts";
import {
  disputeOf,
  KeySchema,
  putToAgent,
  readDisputes,
  recordDispute,
  sameKey,
  type DisputeKey,
  type DisputeState,
} from "../turn-end/disputes.ts";
import { flaggedCode, subjectKey } from "../turn-end/findings.ts";
import { logDecision, type LoggedDecision } from "../turn-end/log.ts";
import { logProvenance } from "../turn-end/provenance.ts";
import {
  findMatches,
  matchingRules,
  MAX_RULE_FINDINGS,
  ruleFinding,
  ruleRoleNotMapped,
  type Rule,
  type RuleSet,
} from "../rules.ts";
import {
  isTypeScriptFile,
  TYPE_CHECK,
  TypeCheck,
  typeFinding,
  type ProjectInfo,
} from "../type-check.ts";
import {
  alreadyReported,
  matchingReviewers,
  reviewerPrompt,
  reviewerKey,
  roleNotMapped,
  reviewerLabel,
  type ReviewerConfig,
} from "./reviewers.js";

const MAX_DELIVERY = 4;
const DECISION_TOOL = "zita_decide";
const WAKE_COALESCE_MS = 250;

const ToolPathSchema = z.string();
const ContinuingRunSchema = z.object({ willContinue: z.literal(true) });

const DecisionChoice = Type.Union([
  Type.Literal("accept"),
  Type.Literal("reject"),
  Type.Literal("dispute"),
]);
/** One decision, or several in `decisions`: many findings are then decided in one call, not one call each. */
const DecisionParameters = Type.Object({
  findingId: Type.Optional(Type.String({ minLength: 1 })),
  decision: Type.Optional(DecisionChoice),
  reason: Type.Optional(Type.String({ minLength: 1 })),
  decisions: Type.Optional(
    Type.Array(
      Type.Object({
        findingId: Type.String({ minLength: 1 }),
        decision: DecisionChoice,
        reason: Type.String({ minLength: 1 }),
      }),
      { minItems: 1 },
    ),
  ),
});

/**
 * The tools that only look: while findings wait they still run, once the
 * agent has been given the findings, so it can read the code a finding names
 * before it decides. Every tool that can change something waits.
 */
const LOOKING_TOOLS: ReadonlySet<string> = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "ffgrep",
  "fffind",
  "lsp_diagnostics",
  "lsp_hover",
  "lsp_definition",
  "lsp_references",
  "lsp_symbols",
]);

/** What produces a job's findings: an LLM reviewer, one of the repo's rules, one of its mapped lint rules, or the type check. */
type Checker =
  | { kind: "reviewer"; reviewer: ReviewerConfig }
  | { kind: "rule"; rule: Rule }
  | { kind: "lint"; lint: LintRule }
  | { kind: "types" };

/** The model a rule job is shown with in the feed: it calls none. */
const RULE_MODEL = "zita/rule";
/** The model a lint job is shown with in the feed: it calls none. */
const LINT_MODEL = "zita/lint";
/** The model the type check is shown with in the feed: it calls none. */
const TYPES_MODEL = "zita/types";
/** How the type check is named on its findings' cards. */
const TYPES_LABEL = "type check";

function checkerKey(checker: Checker): string {
  let parts: unknown[];
  switch (checker.kind) {
    case "reviewer":
      return reviewerKey(checker.reviewer);
    case "rule":
      parts = ["rule", checker.rule.id, checker.rule.check.id, checker.rule.message, checker.rule.matcher];
      break;
    case "lint":
      parts = ["lint", lintKey(checker.lint), checker.lint.check.id, checker.lint.options ?? null];
      break;
    case "types":
      parts = ["types", TYPE_CHECK.id];
      break;
  }
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/**
 * At most `MAX_RULE_FINDINGS` of a rule's, a lint rule's or the type check's
 * findings in one file revision, those on changed lines first. They are then
 * filtered like a reviewer's.
 */
function changedFirst<Hit extends { line: number }>(
  hits: readonly Hit[],
  changes: Awaited<ReturnType<typeof lineChanges>>,
): Hit[] {
  const hunks =
    changes.status === "available"
      ? changes.hunks
      : changes.status === "approximate"
        ? [changes.region]
        : [];
  const changed = (line: number) =>
    hunks.some((hunk) => line >= hunk.start && line < hunk.start + hunk.added);
  return hits
    .map((hit, index) => ({ hit, index, changed: changed(hit.line) }))
    .toSorted(
      (left, right) =>
        Number(right.changed) - Number(left.changed) || left.index - right.index,
    )
    .slice(0, MAX_RULE_FINDINGS)
    .map(({ hit }) => hit);
}

/** A rule's findings in one file revision, at most `MAX_RULE_FINDINGS`, changed lines first. */
function proposeRuleFindings(
  rule: Rule,
  file: string,
  source: string,
  changes: Awaited<ReturnType<typeof lineChanges>>,
): ProposedFinding[] {
  return changedFirst(
    findMatches(rule, file, source).map((match) => ruleFinding(rule, match)),
    changes,
  );
}

/** What a gate knows a checker's findings by; `null` for a reviewer, which never runs at a gate. */
function originOf(checker: Checker): Pick<DisputeKey, "source" | "check"> | null {
  switch (checker.kind) {
    case "reviewer":
      return null;
    case "rule":
      return { source: "rule", check: checker.rule.check.id };
    case "lint":
      return { source: "lint", check: checker.lint.check.id };
    case "types":
      return { source: "types", check: TYPE_CHECK.id };
  }
}

/** The check ID a title starts with, when `covers` holds it; null otherwise. */
export function leadingCheck(title: string, covers: (id: string) => boolean): string | null {
  const id = /^\s*([A-Z]+-\d+)\b/.exec(title)?.[1];
  return id !== undefined && covers(id) ? id : null;
}

/** Where a decided finding came from, as the findings log keeps it. */
type DecisionOrigin = Pick<LoggedDecision, "stage" | "check" | "source" | "by">;

/**
 * The session entry that keeps what makes a finding the same problem at a
 * gate, so a reload or a resume still knows which problems the agent decided.
 */
const FINDING_KEY_ENTRY = "zita-finding-key";
const KeptKeySchema = z.object({
  id: z.string(),
  key: KeySchema,
  /** Where the finding was raised: a turn-end one also keeps where it came from, for the findings log. */
  stage: z.enum(["edit", "turn-end"]),
  by: z.string().optional(),
});
type KeptKey = z.infer<typeof KeptKeySchema>;
const KeptKeyEntrySchema = z.object({ type: z.literal("custom"), customType: z.literal(FINDING_KEY_ENTRY), data: KeptKeySchema });

/**
 * A per-edit finding's origin from the checker that raised it. A reviewer's
 * finding names its check in its title; only an ID the reviewer covers counts,
 * so a model that names the wrong ID does not count against another check.
 */
function editOrigin(checker: Checker, title: string): DecisionOrigin {
  switch (checker.kind) {
    case "reviewer":
      return {
        stage: "edit",
        source: "reviewer",
        check: leadingCheck(title, (id) => checker.reviewer.checks.includes(id)),
        by: reviewerLabel(checker.reviewer, checker.reviewer.model),
      };
    case "rule":
      return { stage: "edit", source: "rule", check: checker.rule.check.id, by: checker.rule.id };
    case "lint":
      return { stage: "edit", source: "lint", check: checker.lint.check.id, by: checker.lint.name };
    case "types":
      return { stage: "edit", source: "types", check: TYPE_CHECK.id, by: TYPES_LABEL };
  }
}

function checkerLabel(checker: Checker, model: string): string {
  switch (checker.kind) {
    case "reviewer":
      return reviewerLabel(checker.reviewer, model);
    case "rule":
      return checker.rule.id;
    case "lint":
      return checker.lint.name;
    case "types":
      return TYPES_LABEL;
  }
}

interface ReviewJob {
  id: string;
  stats: PairStats;
  file: string;
  fullPath: string;
  revision: string;
  source: string;
  model: string;
  checker: Checker;
  session: number;
  version: number;
  key: string;
  host: Host;
  cwd: string;
  ctx: ExtensionContext;
}

function isFreshSession(
  reason: string | undefined,
  header: { parentSession?: string } | null | undefined,
  entries: readonly { type: string }[] | undefined,
): boolean {
  if (
    header === undefined ||
    header === null ||
    header.parentSession !== undefined
  )
    return false;
  return (
    [undefined, "startup", "new"].includes(reason) &&
    entries?.every((entry) =>
      [
        "model_change",
        "thinking_level_change",
        "mode_change",
        "service_tier_change",
      ].includes(entry.type),
    ) === true
  );
}

/** Whether a call only looks at the repo. A `read` of an `xd://` device runs a tool on OMP: that is not looking. */
function onlyLooks(toolName: string, input: Record<string, unknown>): boolean {
  if (!LOOKING_TOOLS.has(toolName)) return false;
  if (toolName !== "read") return true;
  const target = input["path"];
  return typeof target === "string" && !/^\s*xd:\/\//iu.test(target);
}

function decisionInteraction(
  toolName: string,
  input: Record<string, unknown>,
): boolean {
  if (toolName === DECISION_TOOL) return true;
  if (toolName !== "read" && toolName !== "write") return false;
  const target = input["path"];
  if (typeof target !== "string") return false;
  const device = target.trim();
  return (
    device.slice(0, 5).toLowerCase() === "xd://" &&
    device.slice(5) === DECISION_TOOL
  );
}

function idle(ctx: ExtensionContext): boolean {
  try {
    return ctx.isIdle();
  } catch {
    return false;
  }
}

function revisionOf(source: string): string {
  return createHash("sha256").update(source).digest("hex");
}

/** The custom message that presents findings to the agent. */
export const FINDINGS_MESSAGE = "zita-findings";

/** The reviewer key of findings the turn-end checks raise. */
export const TURN_END_REVIEWER = "turn-end";

/** Closes a list that holds turn-end findings. A finding is fixed from the skill, never from the code that produced it. */
const TURN_END_GUIDANCE = [
  "The turn-end checks found these when you stopped. How to fix them:",
  "- Each one ends with `→ skill › Section`. Load that skill, read that section, and change the code that way.",
  "- Don't look at how a finding was produced. The skill section is the answer.",
  "- If one looks wrong, leave the code and say why: dispute it if it is blocking, reject it if not. The developer decides.",
].join("\n");

/** Where a finding sits: `file:line`, the file alone with no line, or the change as a whole with no file. */
export function findingPlace(file: string, line: number): string {
  if (file === "") return "(the change)";
  return line > 0 ? `${file}:${String(line)}` : file;
}

function describe(findings: readonly Finding[]): string {
  const lines = findings.map(
    (finding) =>
      `- ${finding.id} ${findingPlace(finding.file, finding.line)} ${finding.title}\n  ${finding.evidence}${finding.blocking === true ? "\n  Blocking: fix it and accept it, or dispute it." : ""}`,
  );
  const guidance = findings.some((finding) => finding.reviewer === TURN_END_REVIEWER) ? `\n${TURN_END_GUIDANCE}` : "";
  return `Review findings:\n${lines.join("\n")}${guidance}\nDecide every finding with zita_decide(findingId, decision, reason) before using another tool; decide several in one call with zita_decide(decisions: [{findingId, decision, reason}, ...]). Tools that only read or search still run. A finding marked blocking cannot be rejected: accept it and fix it, or dispute it if you believe the check is wrong; a dispute stays open for a person to settle: you are not sent back with it again, and it stops the push until a person settles it. A finding whose dispute was upheld can only be fixed. Accept or reject every other finding. Give a concrete reason for each decision.`;
}

const OwnDecisionSchema = z.object({
  customType: z.literal(DECISION_MESSAGE),
  details: z.object({ decision: z.enum(["accept", "reject", "dispute"]) }),
});

/** Whether a message is the card of a decision the agent made itself; a judge's verdict is not. */
function ownDecision(message: unknown): boolean {
  return OwnDecisionSchema.safeParse(message).success;
}

/** The findings still waiting, by ID, place and title only: for an agent that was already given each in full. */
function remind(findings: readonly Finding[]): string {
  const lines = findings.map((finding) => `- ${finding.id} ${findingPlace(finding.file, finding.line)} ${finding.title}`);
  return `Review findings:\n${lines.join("\n")}\nYou were given each in full above. Decide them with zita_decide before using a tool that changes or runs anything; tools that only read or search still run.`;
}

function optionalReviewer(name: string | undefined): { reviewer?: string } {
  return name === undefined ? {} : { reviewer: name };
}

/** The card's text: what pi shows without the renderer, and what the model reads. */
function decidedReview(
  finding: Finding,
  decision: string,
  reason: string,
): string {
  const { label } = decisionLook(decision);
  const heading = label.charAt(0).toUpperCase() + label.slice(1);
  return `**${heading} review · ${finding.title}**\n\n\`${findingPlace(finding.file, finding.line)}\`\n\n${finding.evidence}\n\n**Why ${label}:** ${reason}`;
}

/** Where a session's reviewers come from and where its files go. Read at each session start. */
export interface ReviewSetup {
  /** zita's folder for the repo holding `cwd`: logs and task-start copies go under it. */
  stateDir(cwd: string): string;
  /** The git root of the repo holding `cwd`: where a decision logged now comes from is read there. */
  gitRoot(cwd: string): string;
  /** The check IDs the repo marks `applied`. A reviewer none of whose IDs is applied is off. */
  appliedChecks(cwd: string): Promise<ReadonlySet<string>>;
  /** The repo's role map. A reviewer reads the files that play its roles; one whose roles are all unmapped is off. */
  roleMap(cwd: string): Promise<RoleMap>;
  /** The repo's rules, through zita's one rule reader. A rule runs on the files that play its roles while its ID is applied. */
  rules(cwd: string): Promise<RuleSet>;
  /** The repo's blocking overrides per check ID, from its manifest. */
  blockingOverrides(cwd: string): Promise<BlockingOverrides>;
  /** The repo's lint mapping, through zita's one lint reader. A lint rule runs on the files that play its roles while its ID is applied. */
  lint(cwd: string): Promise<LintSet>;
  /** zita's reviewers with the repo's overrides; throws when the repo's reviewer file is invalid. */
  reviewers(cwd: string): Promise<readonly ReviewerConfig[]>;
  /**
   * The projects the repo's stack says are TypeScript, with the configs and
   * compiler it names: what the type check reads. Absent: none, and the type
   * check reads nothing.
   */
  typescript?(cwd: string): Promise<readonly TypedProject[]>;
  /**
   * Whether a check ID's zone is on in this session now. Asked at each edit
   * and each delivery, so a zone the developer turns off or on takes effect
   * at once. Absent: every zone is on.
   */
  zoneOn?(checkId: string): boolean;
}

/** What the reviewers tell the rest of zita about the current session. */
export interface ReviewHandle {
  /** Findings the agent disputed in this session's branch, with its reason: still open. */
  disputes(): readonly { finding: Finding; reason: string }[];
  /** The TypeScript projects the type check loaded in this session. */
  typeProjects(): readonly ProjectInfo[];
  /** The session's type check, with the projects it loaded: the gates reuse it. */
  typeCheck(): TypeCheck | undefined;
}

/** A finding raised outside the per-edit reviews, to go through the same decision step. */
export interface OutsideFinding {
  id: string;
  file: string;
  line: number;
  title: string;
  evidence: string;
  /** What the change looked like when it was raised. */
  revision: string;
  /** From a blocking check, after the repo's override: fixed or disputed, never rejected. */
  blocking: boolean;
  /** What makes it the same problem at a later gate, should the agent dispute it. */
  origin: DisputeKey;
  /** The rule's id, the lint rule's name or `type check`, when it came from one. */
  by?: string | undefined;
}

/**
 * What became of turn-end findings handed to the decision step: the reviews
 * are toggled off; none of them awaits a decision; or the message that
 * presents those that do.
 */
export type TurnEndAdmission = { kind: "off" } | { kind: "decided" } | { kind: "awaiting"; message: string };

/** How the turn-end checks hand their findings to the reviewers' decision step. */
export interface DecisionDesk {
  /**
   * Adds the turn-end findings and marks them delivered, so every other tool
   * call is refused until each is decided.
   */
  admitTurnEnd(findings: readonly OutsideFinding[]): TurnEndAdmission;
  /**
   * Whether the agent already decided, in this session, a finding that is the
   * same problem: per edit or at an earlier turn end, matched by what makes
   * findings the same problem at a gate (source, check, file, subject).
   */
  decided(origin: DisputeKey): boolean;
}

export default function pairProgrammer(
  pi: ExtensionAPI,
  setup: ReviewSetup,
): DecisionDesk & ReviewHandle {
  const appendReviewEntry = (data: unknown): void => {
    pi.appendEntry("zita-review", data);
  };
  let logger: PairLogger | undefined;
  let logging: Promise<void> = Promise.resolve();
  let logDirectory: string | undefined;
  let stateDir: string | undefined;
  /** Opens the log for `directory`, closing the previous one when the repo changes. */
  function openLog(directory: string): void {
    if (directory === logDirectory) return;
    logDirectory = directory;
    const previous = logging;
    logging = (async () => {
      await previous;
      const closing = logger;
      logger = undefined;
      await closing?.close();
      logger = await createPairLogger(pi, { directory });
    })();
  }
  const statsView = new StatsView();
  const statusOverlay = new StatusOverlay();
  const feed = new ReviewFeed();
  const reviewerNames = new Map<string, string>();
  const sidebar = new ReviewSidebar(
    () => feed.list(),
    (id) => store.lookup(id),
  );
  const accounting = new SessionAccounting();
  let activeContext: ExtensionContext | undefined;
  const cancelJobs = new Map<AbortController, () => void>();
  let store = new ReviewStore(appendReviewEntry);
  /**
   * The decisions the session's decision messages hold, by finding: what the
   * findings' cards show. Read from the session's entries at its start, and
   * added to with each decision message zita sends. Absent from a session
   * change until then: a card says nothing of where its finding stands.
   */
  let cardDecisions: Map<string, Decided> | undefined;
  let admission = new FindingAdmission(store);
  // OMP may not expose entry renderers: there, a per-edit finding has no card of its own, and its decision shows as a card.
  const findingCards = typeof pi.registerEntryRenderer === "function";
  let reviewers: readonly ReviewerConfig[] = [];
  /** The rules loaded at session start whose roles are mapped; `applied` says which IDs may run. */
  let rules: readonly Rule[] = [];
  /** The mapped lint rules whose ID is applied and whose roles are mapped, and the linter that runs them. */
  let lintRules: readonly LintRule[] = [];
  let linter: LintEngine | undefined;
  /** One lint run per file revision, shared by the jobs of every lint rule on it. */
  const lintRuns = new Map<string, { revision: string; run: Promise<LintDiagnostic[]> }>();

  /** The lint diagnostics for a job's file revision: one run of the linter, whatever the number of lint rules on the file. */
  function lintDiagnostics(job: ReviewJob): Promise<LintDiagnostic[]> {
    const engine = linter;
    if (engine === undefined) return Promise.resolve([]);
    const known = lintRuns.get(job.fullPath);
    if (known?.revision === job.revision) return known.run;
    const run = engine.lint(job.fullPath, job.source);
    lintRuns.set(job.fullPath, { revision: job.revision, run });
    // A failed run is not kept: the next edit tries again.
    run.catch(() => {
      if (lintRuns.get(job.fullPath)?.run === run) lintRuns.delete(job.fullPath);
    });
    return run;
  }

  /** Whether the findings of `checker` block, after the repo's overrides. */
  function checkerBlocks(checker: Checker): boolean {
    switch (checker.kind) {
      case "rule":
        return blocks("rule", [checker.rule.check.id], overrides);
      case "lint":
        return blocks("lint", [checker.lint.check.id], overrides);
      case "types":
        return blocks("types", [TYPE_CHECK.id], overrides);
      case "reviewer":
        return blocks(
          "reviewer",
          checker.reviewer.checks.filter((id) => runs(id)),
          overrides,
        );
    }
  }

  /** Whether a check ID's zone is on in this session now. */
  const zoneOn = (id: string): boolean => setup.zoneOn?.(id) ?? true;
  /** Whether a check ID runs now: applied in the repo, and its zone on. */
  const runs = (id: string): boolean => applied.has(id) && zoneOn(id);
  /**
   * Whether a finding is shown and holds the agent: not when the check ID its
   * title starts with is in a zone that is off. It stays in the store, and
   * comes back when the zone is turned on again.
   */
  const shown = (finding: { title: string }): boolean => {
    const id = leadingCheck(finding.title, isCheckId);
    return id === null || zoneOn(id);
  };
  /** The delivered findings awaiting a decision that hold the agent now. */
  const holding = (): readonly Finding[] => store.outstanding().filter(shown);

  /** A lint rule's findings in a job's file revision, changed lines first. */
  async function proposeLintFindings(
    job: ReviewJob,
    rule: LintRule,
    changes: Awaited<ReturnType<typeof lineChanges>>,
  ): Promise<ProposedFinding[]> {
    const key = lintKey(rule);
    const hits = (await lintDiagnostics(job)).filter(
      (diagnostic) => diagnostic.rule === key,
    );
    return changedFirst(hits, changes).map((hit) =>
      lintFinding(rule, hit),
    );
  }

  /** Replaces the session's linter, stopping the previous one. */
  function replaceLinter(next: LintEngine | undefined): void {
    const previous = linter;
    linter = next;
    lintRuns.clear();
    void previous?.dispose();
  }
  let applied: ReadonlySet<string> = new Set();
  let overrides: BlockingOverrides = new Map();
  /** The session's loaded TypeScript projects; released when the session ends. */
  let types: TypeCheck | undefined;
  /** The role map read at session start; reviews wait for it. */
  let roles: RoleMap | undefined;
  let root = process.cwd();
  let baseline: TaskBaseline | undefined;
  let baselineSession: string | undefined;
  let generation = 0;
  let unresolved = 0;
  let nextVersion = 0;
  const versions = new Map<string, number>();
  const reviewed = new Map<string, string>();
  const timers = new Map<string, NodeJS.Timeout>();
  const presented = new Set<string>();
  /** What each findings message gives the agent, fixed the first time it is sent: null for one that gives nothing. */
  const sentAs = new Map<string, { ids: readonly string[]; content: string | null }>();
  /**
   * What makes each finding from a rule, lint, the type check or a turn-end
   * check the same problem at a gate. A dispute of one of them is written to
   * the checkout's disputes file, so every gate shows it.
   */
  const disputeKeys = new Map<string, DisputeKey>();
  /** Where each turn-end finding came from, for the findings log. */
  const turnEndOrigins = new Map<string, DecisionOrigin>();

  function keepKey(kept: KeptKey): void {
    disputeKeys.set(kept.id, kept.key);
    if (kept.stage === "turn-end")
      turnEndOrigins.set(kept.id, {
        stage: "turn-end",
        source: kept.key.source,
        check: kept.key.check,
        ...(kept.by === undefined ? {} : { by: kept.by }),
      });
  }

  /** Keeps a finding's key, and writes it to the session the first time, so it outlives a reload. */
  function rememberKey(kept: KeptKey): void {
    if (!disputeKeys.has(kept.id)) pi.appendEntry(FINDING_KEY_ENTRY, kept);
    keepKey(kept);
  }
  let wakeTimer: NodeJS.Timeout | undefined;
  let wakePending = false;
  const controllers = new Map<AbortController, string>();
  let resetTimer: NodeJS.Timeout | undefined;
  let checkReset: (() => void) | undefined;

  function showState(ctx = activeContext): void {
    if (ctx === undefined) return;
    const findings = store.summary();
    const running = accounting.stats.snapshot().reviews.running;
    let tone: StatusTone = "success";
    let state = "watching";
    if (!store.enabled) {
      tone = "dim";
      state = "paused";
    } else if (holding().length > 0) {
      tone = "warning";
      state = `${String(holding().length)} awaiting decision`;
    } else if (running > 0) {
      tone = "accent";
      state = `reviewing · ${String(running)}`;
    } else if (findings.pending > 0) {
      tone = "accent";
      state = `${String(findings.pending)} queued`;
    }
    statusOverlay.show(ctx, { tone, text: state });
    sidebar.refresh(ctx);
  }

  function stopWatchingResets(): void {
    clearInterval(resetTimer);
    resetTimer = undefined;
    checkReset = undefined;
  }

  function watchResets(ctx: ExtensionContext): void {
    if (hostOf(ctx) !== "omp") return;
    const manager = ctx.sessionManager;
    let previousLeaf = manager.getLeafId();
    checkReset = () => {
      const leaf = manager.getLeafId();
      let id = leaf;
      let reset = false;
      while (id !== null && id !== previousLeaf) {
        const entry = manager.getEntry(id);
        if (entry === undefined) break;
        if ((entry.type as string) === "reset_boundary") {
          reset = true;
          break;
        }
        id = entry.parentId;
      }
      previousLeaf = leaf;
      if (!reset) return;
      stop("cleared");
      store = new ReviewStore(appendReviewEntry, manager.getBranch());
      admission = new FindingAdmission(store);
      showState(ctx);
    };
    resetTimer = setInterval(checkReset, 100);
    resetTimer.unref();
  }

  function stop(
    reasonCode: "session_change" | "shutdown" | "disabled" | "cleared",
  ): void {
    logger?.log("session.stop", {
      sessionId: accounting.stats.sessionId,
      reasonCode,
    });
    statsView.close();
    for (const cancel of cancelJobs.values()) cancel();
    cancelJobs.clear();
    accounting.retain(accounting.stats);
    generation += 1;
    unresolved = 0;
    versions.clear();
    reviewed.clear();
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    for (const controller of controllers.keys()) controller.abort();
    controllers.clear();
    clearTimeout(wakeTimer);
    wakeTimer = undefined;
    wakePending = false;
    presented.clear();
    sentAs.clear();
    if (reasonCode === "session_change" || reasonCode === "shutdown") {
      cardDecisions = undefined;
      types?.dispose();
      types = undefined;
    }
    if (reasonCode === "session_change" || reasonCode === "cleared") {
      feed.clear();
      // The findings they belong to are gone with the session or the clear.
      disputeKeys.clear();
      turnEndOrigins.clear();
    }
  }

  /** What makes a job's finding the same problem at a gate; null for a reviewer, whose findings are never disputed at a gate. */
  function keyOfJob(job: ReviewJob, quote: string): DisputeKey | null {
    const origin = originOf(job.checker);
    if (origin === null || roles === undefined) return null;
    return {
      ...origin,
      file: path.relative(roles.base, job.fullPath).split(path.sep).join("/"),
      // The same identity a gate gives the finding: its flagged code.
      subjectHash: subjectKey(flaggedCode(quote)),
      text: quote.trim(),
    };
  }

  /** The findings of a job less those whose dispute is waived in the checkout's disputes file. */
  async function withoutWaived<Raised extends { quote: string }>(
    job: ReviewJob,
    raised: readonly Raised[],
  ): Promise<Raised[]> {
    if (stateDir === undefined || originOf(job.checker) === null) return [...raised];
    const disputes = await readDisputes(stateDir);
    return raised.filter((finding) => {
      const key = keyOfJob(job, finding.quote);
      const dispute = key === null ? undefined : disputeOf(disputes, key);
      return dispute === undefined || putToAgent(dispute.state, "edit");
    });
  }

  /** The state of the dispute standing on a finding's problem, read from the checkout's disputes file; none when there is none. */
  async function disputeState(id: string): Promise<DisputeState | null> {
    const key = disputeKeys.get(id);
    if (key === undefined || stateDir === undefined) return null;
    return disputeOf(await readDisputes(stateDir), key)?.state ?? null;
  }

  /**
   * Where a finding came from, for the findings log. A turn-end finding knows
   * it from the run; a per-edit one from the checker its reviewer key names.
   * After a reload or a change to `.zita/`, a finding whose checker is gone
   * keeps the zita ID its title starts with, and no source.
   */
  function decisionOrigin(finding: Finding): DecisionOrigin {
    const turnEnd = turnEndOrigins.get(finding.id);
    if (turnEnd !== undefined) return turnEnd;
    if (finding.reviewer === TURN_END_REVIEWER)
      return { stage: "turn-end", check: leadingCheck(finding.title, isCheckId) };
    const checkers: Checker[] = [
      ...reviewers.map((reviewer) => ({ kind: "reviewer" as const, reviewer })),
      ...rules.map((rule) => ({ kind: "rule" as const, rule })),
      ...lintRules.map((lint) => ({ kind: "lint" as const, lint })),
      { kind: "types" },
    ];
    const checker = checkers.find((candidate) => checkerKey(candidate) === finding.reviewer);
    return checker === undefined
      ? { stage: "edit", check: leadingCheck(finding.title, isCheckId) }
      : editOrigin(checker, finding.title);
  }

  /**
   * The findings ready to be put to the agent. In the middle of its turn, a
   * type error waits: a change across several edits does not type-check
   * between two of them, and the next edit of the file checks it again. It is
   * put to the agent when it stops with the error still there.
   */
  function deliverable(midTurn = false): readonly Finding[] {
    checkReset?.();
    const typeCheck = checkerKey({ kind: "types" });
    return !store.enabled || unresolved > 0 || holding().length > 0
      ? []
      : store
          .ready()
          .filter((finding) => shown(finding) && !timers.has(finding.file) && !(midTurn && finding.reviewer === typeCheck))
          .slice(0, MAX_DELIVERY);
  }

  function send(batch: readonly Finding[], waking: Host | undefined): void {
    let options: Parameters<ExtensionAPI["sendMessage"]>[1] = {
      deliverAs: "nextTurn",
      triggerTurn: false,
    };
    if (waking === "pi") options = { triggerTurn: true };
    else if (waking === "omp")
      options = { deliverAs: "nextTurn", triggerTurn: true };
    pi.sendMessage(
      {
        customType: FINDINGS_MESSAGE,
        content: describe(batch),
        display: false,
      },
      options,
    );
    // A finding sent again keeps the card it got the first time.
    const firstTime = batch.filter((finding) => store.lookup(finding.id)?.status === "queued");
    const ids = batch.map((finding) => finding.id);
    markDelivered(ids, waking === undefined ? "passive" : "ready");
    if (waking !== undefined) {
      wakePending = true;
      for (const id of ids) presented.add(id);
    }
    for (const finding of firstTime) showCard(finding);
  }

  /** Shows the developer a card for a per-edit finding that has reached the agent. */
  function showCard(finding: Finding): void {
    if (!findingCards) return;
    pi.appendEntry(FINDING_CARD, {
      findingId: finding.id,
      title: finding.title,
      file: finding.file,
      line: finding.line,
      evidence: finding.evidence,
      blocking: finding.blocking === true,
      ...optionalReviewer(reviewerNames.get(finding.reviewer)),
    } satisfies FindingCardData);
  }

  /**
   * Where a finding stands: its decision from the session's decision
   * messages, which a clear does not remove; else waiting while the store
   * holds it undecided; else cleared.
   */
  function cardState(id: string): CardState {
    if (cardDecisions === undefined) return { kind: "unknown" };
    const decided = cardDecisions.get(id);
    if (decided !== undefined) return { kind: "decided", ...decided };
    return store.lookup(id)?.status === "awaiting" ? { kind: "open" } : { kind: "cleared" };
  }

  /** Whether a finding has its own card in the session: then its decision is not shown again. */
  function hasCard(id: string): boolean {
    if (!findingCards) return false;
    const entries = activeContext?.sessionManager.getBranch() ?? [];
    return entries.some((entry) => cardFindingId(entry) === id);
  }

  /** The bookkeeping of every delivery: the store, the status line and the log. */
  function markDelivered(
    ids: readonly string[],
    reasonCode: "passive" | "ready" | "turn_end",
  ): void {
    store.deliver(ids);
    showState();
    logger?.log("delivery.sent", {
      sessionId: accounting.stats.sessionId,
      count: ids.length,
      reasonCode,
    });
  }

  function deliver(): void {
    const batch = deliverable(true);
    if (batch.length > 0) send(batch, undefined);
  }

  function wake(ctx: ExtensionContext, ending: boolean): void {
    checkReset?.();
    if (!store.enabled || wakePending) {
      logger?.log("delivery.wake", {
        sessionId: accounting.stats.sessionId,
        reasonCode: wakePending ? "wake_pending" : "disabled",
      });
      return;
    }
    if (!ending && !idle(ctx)) {
      logger?.log("delivery.wake", {
        sessionId: accounting.stats.sessionId,
        reasonCode: "busy",
      });
      return;
    }
    const outstanding = holding();
    if (outstanding.length === 0) {
      const batch = deliverable();
      logger?.log("delivery.wake", {
        sessionId: accounting.stats.sessionId,
        reasonCode: batch.length > 0 ? "ready" : "no_findings_ready",
      });
      if (batch.length > 0) send(batch, hostOf(ctx));
    } else if (outstanding.some((finding) => !presented.has(finding.id))) {
      logger?.log("delivery.wake", {
        sessionId: accounting.stats.sessionId,
        reasonCode: "outstanding",
      });
      send(outstanding, hostOf(ctx));
    } else {
      logger?.log("delivery.wake", {
        sessionId: accounting.stats.sessionId,
        reasonCode: "already_presented",
      });
    }
  }

  function scheduleWake(ctx: ExtensionContext): void {
    wakeTimer ??= setTimeout(() => {
      wakeTimer = undefined;
      wake(ctx, false);
    }, WAKE_COALESCE_MS);
  }

  function start(job: ReviewJob): void {
    const controller = new AbortController();
    const started = performance.now();
    const fields = {
      sessionId: job.stats.sessionId,
      jobId: job.id,
      reviewerId: checkerKey(job.checker),
      modelId: revisionOf(job.model),
    };
    const reviewState: { outcome: ReviewOutcome } = { outcome: "success" };
    let finished = false;
    const finish = (result: ReviewOutcome, settled = true): void => {
      if (finished) return;
      finished = true;
      const durationMs = performance.now() - started;
      job.stats.finish(job.id, result, durationMs, settled);
      feed.finish(job.id, result, durationMs);
      logger?.log("review.finished", {
        ...fields,
        outcome: result,
        durationMs,
      });
    };
    const onModelCall: ModelCallObserver = (observation) => {
      job.stats.observe(job.id, observation);
      logger?.log("model.finished", {
        ...fields,
        modelId: revisionOf(
          JSON.stringify([
            observation.provider,
            observation.model,
            observation.requestedModel,
          ]),
        ),
        stage: observation.stage,
        outcome: observation.outcome,
        durationMs: observation.durationMs,
        ...observation.usage,
      });
      if (observation.stage === "review")
        reviewState.outcome = observation.outcome;
      else if (
        observation.outcome === "failed" ||
        observation.outcome === "timeout"
      ) {
        logger?.log("finding.filtered", {
          ...fields,
          stage: observation.stage,
          reasonCode:
            observation.stage === "attribution"
              ? "attribution_fallback"
              : "dedup_fallback",
        });
      }
    };
    const onJudgment: JudgmentObserver = (judgment) => {
      job.stats.judge(job.id, judgment);
      logger?.log("finding.judged", {
        ...fields,
        stage: judgment.stage,
        outcome: judgment.decision === "fail" ? "invalid" : judgment.decision,
        reasonCode: judgment.reason,
        confidence:
          judgment.stage === "attribution" ? judgment.confidence : undefined,
        probability:
          judgment.stage === "attribution"
            ? judgment.probabilities?.inherited
            : undefined,
        score: judgment.stage === "dedup" ? judgment.score : undefined,
      });
    };
    controllers.set(controller, job.key);
    cancelJobs.set(controller, () => {
      finish("cancelled", false);
    });
    job.stats.start(job.id);
    reviewerNames.set(
      checkerKey(job.checker),
      checkerLabel(job.checker, job.model),
    );
    feed.start(job.id, {
      file: job.file,
      reviewer: checkerLabel(job.checker, job.model),
      model: job.model,
    });
    showState(job.ctx);
    logger?.log("review.started", fields);
    void (async () => {
      try {
        const result = await runJob(
          job,
          controller.signal,
          onModelCall,
          onJudgment,
        );
        const settledOutcome =
          reviewState.outcome === "success" ? result : reviewState.outcome;
        finish(controller.signal.aborted ? "cancelled" : settledOutcome);
      } catch (error) {
        const failure =
          error instanceof ReviewTimeoutError ? "timeout" : "failed";
        finish(controller.signal.aborted ? "cancelled" : failure);
      } finally {
        job.stats.settle(job.id);
        accounting.retain(job.stats);
        controllers.delete(controller);
        cancelJobs.delete(controller);
        if (job.session === generation) showState(job.ctx);
      }
    })();
  }

  function active(job: ReviewJob): boolean {
    checkReset?.();
    return (
      store.enabled &&
      job.session === generation &&
      job.version === versions.get(job.key)
    );
  }

  async function current(job: ReviewJob): Promise<boolean> {
    if (!active(job)) return false;
    try {
      return (
        (await realpath(job.fullPath)) === job.fullPath &&
        revisionOf(await readFile(job.fullPath, "utf8")) === job.revision &&
        active(job)
      );
    } catch {
      return false;
    }
  }

  async function runJob(
    job: ReviewJob,
    signal: AbortSignal,
    onModelCall: ModelCallObserver,
    onJudgment: JudgmentObserver,
  ): Promise<ReviewOutcome> {
    const changes = await lineChanges(baseline, job.file, job.source, signal);
    const { checker } = job;
    const raised =
      checker.kind === "types"
        ? await proposeTypeFindings(job, changes)
        : checker.kind === "reviewer"
        ? await reviewFile({
            host: job.host,
            cwd: job.cwd,
            model: job.model,
            prompt: checker.reviewer.prompt,
            file: job.file,
            source: job.source,
            changes,
            signal,
            onModelCall,
            onJudgment,
          })
        : checker.kind === "rule"
          ? proposeRuleFindings(checker.rule, job.file, job.source, changes)
          : await proposeLintFindings(job, checker.lint, changes);
    if (!(await current(job))) {
      logger?.log("review.skipped", {
        sessionId: job.stats.sessionId,
        jobId: job.id,
        reasonCode: "stale",
      });
      return "obsolete";
    }
    // A finding for an ID in a zone that is off is dropped; the others stand.
    // So is one whose problem a person waived: it blocks nowhere.
    const proposed = await withoutWaived(job, raised.filter(shown));
    const reviewer = checkerKey(job.checker);
    if (proposed.length === 0) {
      reviewed.set(`${job.key}:${reviewer}:${job.model}`, job.revision);
      return "success";
    }
    const scope = { file: job.file, reviewer, revision: job.revision };
    // A rule or a lint rule flags the code of one line. On a line the task
    // did not change, that code was there when the task started: no model is
    // asked. A type error is not read this way: a change elsewhere makes one
    // on an old line. Nor is a reviewer's finding, which reads the lines around.
    const hunks =
      (checker.kind === "rule" || checker.kind === "lint") && changes.status === "available" ? changes.hunks : null;
    const untouched = (line: number): boolean =>
      hunks?.every((hunk) => line < hunk.start || line >= hunk.start + hunk.added) === true;
    const inheritedBy = async (finding: ProposedFinding): Promise<boolean> => {
      if (untouched(finding.line)) {
        onJudgment({
          stage: "attribution",
          decision: "drop",
          reason: "line_unchanged",
          line: finding.line,
          title: finding.title,
          quote: finding.quote,
          evidenceStatus: "available",
          evidenceReason: null,
          findingId: findingId(scope, finding),
        });
        return true;
      }
      return isInherited({
        finding,
        evidence: await buildChangeEvidence(baseline, job.file, job.source, finding.line, finding.quote, signal),
        signal,
        onModelCall,
        onJudgment: (attribution) => {
          onJudgment({ ...attribution, findingId: findingId(scope, finding) });
        },
      });
    };
    const judged = await Promise.all(proposed.map(async (finding) => ({ finding, inherited: await inheritedBy(finding) })));
    logger?.log("finding.filtered", {
      sessionId: job.stats.sessionId,
      jobId: job.id,
      reasonCode: "inherited",
      count: judged.filter(({ inherited }) => inherited).length,
    });
    if (signal.aborted || !(await current(job))) return "obsolete";
    const result = await admission.admit({
      ...scope,
      blocking: checkerBlocks(job.checker),
      findings: judged.flatMap(({ finding, inherited }) =>
        inherited ? [] : [finding],
      ),
      signal,
      isCurrent: () => current(job),
      onModelCall,
      onJudgment,
    });
    logger?.log("finding.admission", {
      sessionId: job.stats.sessionId,
      jobId: job.id,
      outcome: result.outcome,
    });
    if (result.outcome === "obsolete") return "obsolete";
    const admitted = new Set(result.ids);
    for (const { finding } of judged.filter(({ finding }) => admitted.has(findingId(scope, finding)))) {
      const key = keyOfJob(job, finding.quote);
      if (key !== null) rememberKey({ id: findingId(scope, finding), key, stage: "edit" });
    }
    if (result.outcome === "added") {
      feed.attach(job.id, result.ids);
      scheduleWake(job.ctx);
    }
    reviewed.set(`${job.key}:${reviewer}:${job.model}`, job.revision);
    return "success";
  }

  /** The type errors in the job's file revision, through the session's loaded program of its project. */
  async function proposeTypeFindings(
    job: ReviewJob,
    changes: Awaited<ReturnType<typeof lineChanges>>,
  ): Promise<ProposedFinding[]> {
    // The check runs on this thread: let pending events through before it starts.
    await new Promise((done) => setImmediate(done));
    const check = types;
    const base = roles?.base;
    if (check === undefined || base === undefined || !active(job)) return [];
    const result = check.check(job.fullPath, job.source);
    if (result === null) return [];
    logger?.log("types.checked", {
      sessionId: job.stats.sessionId,
      jobId: job.id,
      durationMs: result.project.lastCheckMs,
      count: result.errors.length,
    });
    return changedFirst(
      result.errors.map((error) => typeFinding(error, result.project, base)),
      changes,
    );
  }

  function startReviews(
    base: Omit<ReviewJob, "model" | "checker" | "id" | "stats">,
    ctx: ExtensionContext,
  ): void {
    const jobs: ReviewJob[] = [];
    const keys = new Set<string>();
    if (roles === undefined) return;
    const inMap = path.relative(roles.base, base.fullPath);
    // A file no check reads gets no reviewer, rule, lint rule or type check.
    if (isUnread(roles, inMap.split(path.sep).join("/"))) return;
    const checkers: { checker: Checker; model: string }[] = [];
    // A reviewer runs while any of its IDs runs: applied, and its zone on.
    for (const reviewer of matchingReviewers(inMap, reviewers, roles).filter((each) => each.checks.some(runs))) {
      let model = reviewer.model;
      if (model === "current") {
        if (ctx.model === undefined) {
          logger?.log("review.skipped", {
            sessionId: accounting.stats.sessionId,
            reasonCode: "missing_model",
          });
          continue;
        }
        model = `${ctx.model.provider}/${ctx.model.id}`;
      }
      checkers.push({ checker: { kind: "reviewer", reviewer }, model });
    }
    // What runs now: the applied IDs whose zone is on in this session.
    const running = new Set([...applied].filter(runs));
    for (const rule of matchingRules(inMap, rules, roles, running))
      checkers.push({ checker: { kind: "rule", rule }, model: RULE_MODEL });
    for (const lint of matchingLint(inMap, lintRules, roles, running))
      checkers.push({ checker: { kind: "lint", lint }, model: LINT_MODEL });
    // Every TypeScript file under the base, whatever role it plays.
    if (
      types !== undefined &&
      running.has(TYPE_CHECK.id) &&
      isTypeScriptFile(inMap) &&
      !inMap.startsWith("..") &&
      !path.isAbsolute(inMap)
    )
      checkers.push({ checker: { kind: "types" }, model: TYPES_MODEL });
    for (const { checker, model } of checkers) {
      const key = `${base.file}:${checkerKey(checker)}:${model}`;
      if (reviewed.get(key) === base.revision || keys.has(key)) {
        logger?.log("review.skipped", {
          sessionId: accounting.stats.sessionId,
          reasonCode: keys.has(key) ? "duplicate_config" : "unchanged",
        });
        continue;
      }
      keys.add(key);
      const id = randomUUID();
      logger?.log("review.scheduled", {
        sessionId: accounting.stats.sessionId,
        jobId: id,
      });
      jobs.push({ ...base, model, checker, id, stats: accounting.stats });
    }
    for (const job of jobs) start(job);
  }

  async function prepare(
    fullPath: string,
    file: string,
    ctx: ExtensionContext,
    version: number,
    session: number,
  ): Promise<void> {
    checkReset?.();
    try {
      if (
        (await realpath(fullPath)) !== fullPath ||
        !(await stat(fullPath)).isFile()
      ) {
        if (
          store.enabled &&
          session === generation &&
          version === versions.get(file)
        ) {
          store.discardStale(file, "missing");
        }
        return;
      }
      const source = await readFile(fullPath, "utf8");
      if (
        !store.enabled ||
        session !== generation ||
        version !== versions.get(file)
      )
        return;
      const revision = revisionOf(source);
      store.discardStale(file, revision);
      const host = hostOf(ctx);
      startReviews(
        {
          file,
          fullPath,
          revision,
          source,
          session,
          version,
          key: file,
          host,
          cwd: ctx.cwd,
          ctx,
        },
        ctx,
      );
    } catch {
      if (
        store.enabled &&
        session === generation &&
        version === versions.get(file)
      ) {
        store.discardStale(file, "missing");
      }
    }
  }

  async function schedule(
    filePath: string,
    ctx: ExtensionContext,
    version: number,
    session: number,
  ): Promise<void> {
    const requested = path.resolve(ctx.cwd, filePath);
    const lexical = path.relative(ctx.cwd, requested).split(path.sep).join("/");
    if (
      !lexical ||
      lexical.startsWith("../") ||
      lexical === ".." ||
      path.isAbsolute(lexical)
    )
      return;
    try {
      const fullPath = await realpath(requested);
      const file = path.relative(root, fullPath).split(path.sep).join("/");
      if (
        !file ||
        file.startsWith("../") ||
        file === ".." ||
        path.isAbsolute(file)
      ) {
        if (store.enabled && session === generation)
          store.discardStale(lexical, "missing");
        return;
      }
      if (
        !store.enabled ||
        session !== generation ||
        version < (versions.get(file) ?? 0)
      )
        return;
      if (lexical !== file) store.discardStale(lexical, "missing");
      versions.set(file, version);
      for (const [controller, activeFile] of controllers) {
        if (activeFile === file) {
          cancelJobs.get(controller)?.();
          controller.abort();
        }
      }
      clearTimeout(timers.get(file));
      timers.set(
        file,
        setTimeout(() => {
          timers.delete(file);
          void prepare(fullPath, file, ctx, version, session);
        }, 120),
      );
    } catch {
      if (store.enabled && session === generation)
        store.discardStale(lexical, "missing");
    }
  }

  function replaceBaseline(next: TaskBaseline | undefined): void {
    const previous = baseline;
    baseline = next;
    // Kept for its session, it stays for a resume; else it goes with this process.
    void previous?.release();
  }

  async function assessBaseline(
    event: { reason?: string },
    ctx: ExtensionContext,
    session: number,
  ): Promise<void> {
    const controller = new AbortController();
    controllers.set(controller, "");
    try {
      const manager = ctx.sessionManager as Partial<
        ExtensionContext["sessionManager"]
      >;
      const header = manager.getHeader?.();
      if (event.reason === "fork" || header?.id !== baselineSession) {
        replaceBaseline(undefined);
        baselineSession = header?.id;
        const storage =
          stateDir === undefined
            ? undefined
            : path.join(stateDir, "baselines");
        if (
          event.reason !== "fork" &&
          storage !== undefined &&
          header?.id !== undefined &&
          !isFreshSession(event.reason, header, manager.getEntries?.())
        ) {
          // A session resumed after a restart or a reload: what its task started from was kept.
          const restored = await restoreBaseline(
            storage,
            header.id,
            controller.signal,
          );
          if (session === generation) replaceBaseline(restored);
        }
        if (isFreshSession(event.reason, header, manager.getEntries?.())) {
          if (storage !== undefined) await pruneBaselines(storage);
          const capture = await captureBaseline(
            root,
            controller.signal,
            storage,
          );
          const captured =
            capture.status === "available" ? capture.baseline : undefined;
          if (header?.id !== undefined) await captured?.keepFor(header.id);
          if (session === generation) replaceBaseline(captured);
          else void captured?.release();
        }
      }
    } catch {
      if (session === generation) replaceBaseline(undefined);
    } finally {
      controllers.delete(controller);
    }
  }

  async function startSession(
    event: { reason?: string },
    ctx: ExtensionContext,
  ): Promise<void> {
    stopWatchingResets();
    activeContext = ctx;
    accounting.suspend();
    stop("session_change");
    const session = generation;
    const resolvedRoot = await realpath(ctx.cwd);
    if (session !== generation) return;
    root = resolvedRoot;
    stateDir = setup.stateDir(ctx.cwd);
    openLog(path.join(stateDir, "logs"));
    const manager = ctx.sessionManager as Partial<
      ExtensionContext["sessionManager"]
    >;
    accounting.activate(
      manager,
      (data) => {
        pi.appendEntry(STATS_ENTRY, data);
      },
      () =>
        logger?.log("extension.persistence_failed", {
          reasonCode: "persistence_failed",
        }),
    );
    store = new ReviewStore(appendReviewEntry, ctx.sessionManager.getBranch());
    for (const entry of ctx.sessionManager.getBranch()) {
      const kept = KeptKeyEntrySchema.safeParse(entry);
      if (kept.success) keepKey(kept.data.data);
    }
    cardDecisions = decisionsIn(ctx.sessionManager.getBranch());
    admission = new FindingAdmission(store);
    showState(ctx);
    watchResets(ctx);
    await logging;
    if (session !== generation) return;
    logger?.log("session.start", { sessionId: accounting.stats.sessionId });
    await assessBaseline(event, ctx, session);
    if (session !== generation) return;
    const appliedNow = await setup.appliedChecks(ctx.cwd);
    const map = await setup.roleMap(ctx.cwd);
    const ruleSet = await setup.rules(ctx.cwd);
    const lintSet = await setup.lint(ctx.cwd);
    const overridesNow = await setup.blockingOverrides(ctx.cwd);
    const typed = (await setup.typescript?.(ctx.cwd)) ?? [];
    if (session !== generation) return;
    roles = map;
    applied = appliedNow;
    overrides = overridesNow;
    // matchingRules decides, per file, whether a rule's ID is applied.
    rules = ruleSet.rules.filter((rule) => !ruleRoleNotMapped(rule, map));
    types?.dispose();
    types = new TypeCheck(map, typed);
    // The linters run only the mapped rules whose ID is applied and whose linter is there, so
    // nothing else is turned on in the engine; matchingLint still decides per file, as matchingRules does.
    lintRules = lintSet.rules.filter(
      (rule) =>
        appliedNow.has(rule.check.id) &&
        !lintRoleNotMapped(rule, map) &&
        lintOff(rule, lintSet) === null,
    );
    replaceLinter(
      lintRules.length > 0
        ? new LintEngine(map.base, lintRules, ruffOf(lintSet))
        : undefined,
    );
    try {
      const loaded = await setup.reviewers(ctx.cwd);
      if (session === generation) {
        // The prompt is the core, the repo's note, then what its rules and lint already report.
        const reported = alreadyReported(rules, lintRules, appliedNow);
        reviewers = loaded
          .filter(
            (reviewer) =>
              reviewer.checks.some((id) => appliedNow.has(id)) &&
              !roleNotMapped(reviewer, map),
          )
          .map((reviewer) => ({ ...reviewer, prompt: reviewerPrompt(reviewer, reported) }));
      }
    } catch (error) {
      if (session !== generation) return;
      reviewers = [];
      logger?.log("review.skipped", {
        sessionId: accounting.stats.sessionId,
        reasonCode: "configuration_failed",
      });
      ctx.ui.notify(String(error), "warning");
    }
  }

  pi.on("session_start", startSession);
  const beforeSessionChange = (): void => {
    stopWatchingResets();
    stop("session_change");
  };
  pi.on("session_before_switch", beforeSessionChange);
  pi.on("session_before_fork", beforeSessionChange);
  pi.on("session_before_tree", beforeSessionChange);
  // SAFETY: OMP emits this event; Pi's event map omits it and never calls the handler.
  const onOmpBeforeBranch = pi.on.bind(pi) as unknown as (
    name: "session_before_branch",
    handler: () => void,
  ) => void;
  onOmpBeforeBranch("session_before_branch", beforeSessionChange);
  // SAFETY: OMP emits these session events with Pi-compatible contexts; Pi never calls them.
  const onOmpSession = pi.on.bind(pi) as unknown as (
    name: "session_switch" | "session_branch",
    handler: (
      event: { reason?: string },
      ctx: ExtensionContext,
    ) => Promise<void>,
  ) => void;
  onOmpSession("session_switch", startSession);
  onOmpSession("session_branch", (_event, ctx) =>
    startSession({ reason: "fork" }, ctx),
  );

  pi.on("session_tree", (_event, ctx) => startSession({ reason: "tree" }, ctx));

  pi.on("session_shutdown", () => {
    stopWatchingResets();
    stop("shutdown");
    statusOverlay.dispose();
    sidebar.dispose();
    activeContext = undefined;
    accounting.suspend();
    replaceBaseline(undefined);
    replaceLinter(undefined);
    baselineSession = undefined;
    const sessionId = accounting.stats.sessionId;

    logDirectory = undefined;
    const previous = logging;
    logging = (async () => {
      await previous;
      const closing = logger;
      logger = undefined;
      closing?.log("extension.shutdown", { sessionId });
      await closing?.close();
    })();
  });

  pi.on("tool_result", (event, ctx) => {
    checkReset?.();
    if (
      !store.enabled ||
      event.isError ||
      (event.toolName !== "write" && event.toolName !== "edit")
    )
      return;
    const filePath = ToolPathSchema.safeParse(event.input["path"]);
    if (!filePath.success) return;
    const version = ++nextVersion;
    const session = generation;
    unresolved += 1;
    void schedule(filePath.data, ctx, version, session)
      .finally(() => {
        if (session === generation) unresolved -= 1;
      })
      .catch(() => {
        return;
      });
  });

  pi.on("context", (event) => {
    checkReset?.();
    const ours = (message: (typeof event.messages)[number]): boolean =>
      message.role === "custom" && (message.customType === FINDINGS_MESSAGE || ownDecision(message));
    if (!event.messages.some(ours)) return;
    const outstanding = store.enabled ? holding() : [];
    /** The findings a message earlier in the context already gives the agent. */
    const given = new Set<string>();
    return {
      messages: event.messages.flatMap((message): typeof event.messages => {
        if (message.role !== "custom") return [message];
        // The agent made the decision in a tool call it still has: the card is for the developer.
        if (ownDecision(message)) return [];
        if (message.customType !== FINDINGS_MESSAGE) return [message];
        const text = typeof message.content === "string" ? message.content : "";
        const key = `${String(message.timestamp)}:${text}`;
        // What a findings message gives the agent is fixed the first time the
        // agent is sent it: the findings then waiting that no earlier message
        // gives. It is never rewritten after, so the provider's prompt cache
        // of the conversation before it stays valid.
        let sent = sentAs.get(key);
        if (sent === undefined) {
          const relevant = outstanding.filter((finding) => text.includes(finding.id) && !given.has(finding.id));
          sent = { ids: relevant.map((finding) => finding.id), content: relevant.length === 0 ? null : describe(relevant) };
          sentAs.set(key, sent);
        }
        for (const id of sent.ids) {
          given.add(id);
          presented.add(id);
        }
        return sent.content === null ? [] : [{ ...message, content: sent.content }];
      }),
    };
  });

  pi.on("turn_end", () => {
    deliver();
  });

  pi.on("before_agent_start", () => {
    deliver();
  });

  pi.on("agent_start", () => {
    wakePending = false;
  });

  pi.on("agent_settled", (_event, ctx) => {
    wake(ctx, false);
  });

  pi.on("agent_end", (event, ctx) => {
    if (hostOf(ctx) === "omp" && !ContinuingRunSchema.safeParse(event).success)
      wake(ctx, true);
  });

  pi.on("tool_call", (event) => {
    checkReset?.();
    if (!store.enabled || decisionInteraction(event.toolName, event.input))
      return;
    deliver();
    const outstanding = holding();
    if (outstanding.length === 0) return;
    const given = outstanding.every((finding) => presented.has(finding.id));
    // Looking at the code is how a finding gets decided well.
    if (given && onlyLooks(event.toolName, event.input)) return;
    for (const finding of outstanding) presented.add(finding.id);
    // The developer sees the first line; the agent gets it all the first time it sees them, then only which ones wait.
    return { block: true, reason: waitingReason(outstanding.length, given ? remind(outstanding) : describe(outstanding)) };
  });

  pi.registerTool({
    name: DECISION_TOOL,
    label: "Decide review finding",
    description:
      "Decide delivered review findings and explain why before coding continues: one with findingId, decision and reason, or several at once with decisions. A blocking finding is accepted (you fix it) or disputed (you believe the check is wrong; it stays open for a person). Any other finding is accepted or rejected.",
    parameters: DecisionParameters,
    async execute(_toolCallId, input) {
      checkReset?.();
      if (!store.enabled) {
        return {
          content: [{ type: "text" as const, text: "zita reviews are off." }],
          details: { saved: false },
        };
      }
      const single =
        input.findingId !== undefined && input.decision !== undefined && input.reason !== undefined
          ? [{ findingId: input.findingId, decision: input.decision, reason: input.reason }]
          : [];
      const asked = [...single, ...(input.decisions ?? [])];
      if (asked.length === 0) {
        return {
          content: [{ type: "text" as const, text: "Give findingId, decision and reason, or decisions: a list of them." }],
          details: { saved: false },
        };
      }
      // One after the other: each reads the disputes the one before may have written.
      const results: { saved: boolean; text: string }[] = [];
      for (const each of asked) results.push(await decideOne(each));
      return {
        content: [{ type: "text" as const, text: results.map((result) => result.text).join("\n") }],
        details: { saved: results.every((result) => result.saved) },
      };
    },
  });

  /** Records one decision of the agent on one delivered finding, and says what became of it. */
  async function decideOne(params: { findingId: string; decision: "accept" | "reject" | "dispute"; reason: string }): Promise<{ saved: boolean; text: string }> {
    const finding = store.deliveredFinding(params.findingId);
    const refusal =
      finding === undefined
        ? null
        : refusedDecision(
            finding.blocking === true,
            params.decision,
            await disputeState(params.findingId),
          );
    if (refusal !== null) {
      logger?.log("finding.verdict", {
        sessionId: accounting.stats.sessionId,
        outcome: "refused",
      });
      return { saved: false, text: `Refused ${params.decision} for ${params.findingId}. ${refusal}` };
    }
    const saved = store.decide(
      params.findingId,
      params.decision,
      params.reason,
    );
    const key = disputeKeys.get(params.findingId);
    const disputed =
      saved && params.decision === "dispute" && finding !== undefined && key !== undefined && stateDir !== undefined
        ? recordDispute(stateDir, { ...key, title: finding.title, reason: params.reason.trim() }).catch(() => undefined)
        : Promise.resolve();
    // Every decision goes to the findings log, for the summary of what the agent rejects and disputes.
    // The folder as it is now: `stateDir` can change before the callback below runs.
    const logDir = stateDir;
    const logged =
      saved && finding !== undefined && logDir !== undefined
        ? logProvenance(setup.gitRoot(root), logDir)
            .then((provenance) =>
              logDecision(logDir, provenance, {
                ...decisionOrigin(finding),
                blocking: finding.blocking === true,
                decision: params.decision,
                reason: params.reason.trim(),
                title: finding.title,
                ...(finding.file === "" ? {} : { file: finding.file, line: finding.line }),
              }),
            )
            .catch(() => undefined)
        : Promise.resolve();
    showState();
    logger?.log("finding.verdict", {
      sessionId: accounting.stats.sessionId,
      outcome: saved ? params.decision : "invalid",
    });
    if (saved && finding !== undefined) {
      const details = {
        title: finding.title,
        file: finding.file,
        line: finding.line,
        evidence: finding.evidence,
        decision: params.decision,
        reason: params.reason,
        ...optionalReviewer(reviewerNames.get(finding.reviewer)),
        findingId: finding.id,
      } satisfies CardDetails;
      // Every decision reaches the transcript as the same card: the finding's own, when it has one, which now shows it.
      pi.sendMessage(
        {
          customType: DECISION_MESSAGE,
          content: decidedReview(finding, params.decision, params.reason),
          display: !hasCard(finding.id),
          details,
        },
        { triggerTurn: false },
      );
      cardDecisions?.set(finding.id, { decision: params.decision, reason: params.reason });
    }
    await Promise.all([disputed, logged]);
    return {
      saved,
      text: saved
        ? `Recorded ${params.decision} for ${params.findingId}.`
        : "Unknown, already decided, or invalid finding. Decide each delivered finding with a reason.",
    };
  }

  pi.registerCommand("toggle", {
    description: "Toggle background peer review on or off",
    handler: (_args, ctx) => {
      checkReset?.();
      const enabled = !store.enabled;
      if (!enabled) stop("disabled");
      store.setEnabled(enabled);
      showState(ctx);
      logger?.log("extension.toggle", {
        sessionId: accounting.stats.sessionId,
        outcome: enabled ? "on" : "off",
      });
      ctx.ui.notify(`zita reviews ${enabled ? "on" : "off"}.`, "info");
      return Promise.resolve();
    },
  });

  pi.registerCommand("clear", {
    description: "Cancel reviews and clear all review findings",
    handler: (_args, ctx) => {
      checkReset?.();
      stop("cleared");
      store.clear();
      showState(ctx);
      ctx.ui.notify("zita reviews cleared.", "info");
      return Promise.resolve();
    },
  });

  const openStats = (ctx: ExtensionContext, tab?: Tab): Promise<void> => {
    checkReset?.();
    return statsView.open(
      ctx,
      () => {
        const snapshot = accounting.stats.snapshot();
        return {
          summary: statsSummary(snapshot, store),
          details: statsLines(snapshot, store),
          hotspots: (width: number) => statsHotspots(store, width),
          feed: (width: number) =>
            feedLines(feed.list(), (id) => store.lookup(id), width),
        };
      },
      tab,
    );
  };
  // Hosts without non-capturing overlays (OMP) get the feed on demand instead.
  const toggleFeed = (ctx: ExtensionContext): Promise<void> => {
    checkReset?.();
    if (!sidebar.open && !canFloat(ctx)) return openStats(ctx, "feed");
    sidebar.toggle(ctx);
    return Promise.resolve();
  };
  // OMP may not expose message renderers; its default rendering stays readable.
  if (typeof pi.registerMessageRenderer === "function") {
    pi.registerMessageRenderer(DECISION_MESSAGE, renderDecision);
    pi.registerMessageRenderer(LEGACY_ACCEPTED_MESSAGE, renderLegacyAccepted);
  }
  if (findingCards) pi.registerEntryRenderer(FINDING_CARD, findingCardRenderer(cardState));
  // OMP may not expose tool renderers: there, a refusal shows whole, its first line the short one.
  if (typeof pi.registerToolRenderer === "function") pi.registerToolRenderer(showWaitingRefusals);

  pi.registerCommand("feed", {
    description: "Toggle the live review sidebar (a feed view on OMP)",
    handler: (_args, ctx) => toggleFeed(ctx),
  });
  // OMP may not expose shortcuts; the command remains the portable toggle.
  if (typeof pi.registerShortcut === "function")
    pi.registerShortcut("alt+r", {
      description: "Toggle the zita review sidebar",
      handler: (ctx) => {
        void toggleFeed(ctx);
      },
    });

  pi.registerCommand("stats", {
    description:
      "Show on-demand zita review activity, findings and extension usage",
    handler: (_args, ctx) => openStats(ctx),
  });

  reviewerNames.set(TURN_END_REVIEWER, "turn-end check");
  reviewerNames.set(checkerKey({ kind: "types" }), TYPES_LABEL);
  return {
    admitTurnEnd(findings) {
      checkReset?.();
      if (!store.enabled) return { kind: "off" };
      for (const { blocking, origin, by, ...finding } of findings) {
        rememberKey({ id: finding.id, key: origin, stage: "turn-end", ...(by === undefined ? {} : { by }) });
        store.add({
          ...finding,
          reviewer: TURN_END_REVIEWER,
          ...(blocking ? { blocking: true } : {}),
        });
      }
      const ids = new Set(findings.map((finding) => finding.id));
      markDelivered([...ids], "turn_end");
      const awaiting = holding().filter((finding) => ids.has(finding.id));
      // The turn-end message presents them; a wake must not send them again.
      for (const finding of awaiting) presented.add(finding.id);
      return awaiting.length === 0 ? { kind: "decided" } : { kind: "awaiting", message: describe(awaiting) };
    },
    decided(origin) {
      checkReset?.();
      for (const [id, key] of disputeKeys) {
        if (key.source !== origin.source || !sameKey(key, origin)) continue;
        const status = store.lookup(id)?.status;
        if (status === "accepted" || status === "rejected" || status === "disputed") return true;
      }
      return false;
    },
    disputes: () => {
      checkReset?.();
      return store.disputed();
    },
    typeProjects: () => types?.describe() ?? [],
    typeCheck: () => types,
  };
}
