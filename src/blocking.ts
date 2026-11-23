/**
 * Whether a finding blocks the agent.
 *
 * A finding from a blocking check is fixed or disputed: the agent cannot
 * reject it. A finding from a non-blocking check is accepted or rejected. The
 * default depends on what produced the finding; the repo overrides it per
 * check ID in `.zita/checks.json`, for every finding of that ID whatever its
 * source.
 */

/** What produces a per-edit finding. Lint and types come in later tickets; their default is set here. */
export type FindingSource = "rule" | "lint" | "types" | "reviewer";

/** zita's defaults: rules, lint and types block; reviewers do not. */
const BLOCKS_BY_DEFAULT: Readonly<Record<FindingSource, boolean>> = {
  rule: true,
  lint: true,
  types: true,
  reviewer: false,
};

/** How each source reads in zita's messages. */
const SOURCE_LABELS: Readonly<Record<FindingSource, string>> = {
  rule: "rules",
  lint: "lint",
  types: "the type check",
  reviewer: "reviewers",
};

/** The sources whose findings block, or do not, by default, as words: `rules, lint, the type check`. */
export function sourcesThatBlock(blocking: boolean): string {
  return (Object.keys(BLOCKS_BY_DEFAULT) as FindingSource[])
    .filter((source) => BLOCKS_BY_DEFAULT[source] === blocking)
    .map((source) => SOURCE_LABELS[source])
    .join(", ");
}

/** The repo's overrides: check ID to whether it blocks. An ID absent from the map keeps zita's default. */
export type BlockingOverrides = ReadonlyMap<string, boolean>;

/**
 * Whether a finding from `source`, guarding `ids`, blocks. It blocks when one
 * of its IDs blocks for that source: an ID blocks when the repo says so, or,
 * with no override, when the source blocks by default. A rule guards one ID; a
 * reviewer guards the applied IDs it lists.
 */
export function blocks(source: FindingSource, ids: readonly string[], overrides: BlockingOverrides): boolean {
  return ids.some((id) => overrides.get(id) ?? BLOCKS_BY_DEFAULT[source]);
}

/** The decisions an agent can take on a finding. */
export const DECISIONS = ["accept", "reject", "dispute"] as const;
export type Decision = (typeof DECISIONS)[number];

/**
 * Why a decision is refused for a finding, or `null` when it is allowed.
 * Blocking: accept (the agent will fix it) or dispute. Non-blocking: accept or reject.
 */
export function refusedDecision(blocking: boolean, decision: Decision): string | null {
  if (blocking && decision === "reject")
    return "This finding comes from a blocking check: it cannot be rejected. Fix it and accept it, or dispute it with your reason if you believe the check is wrong.";
  if (!blocking && decision === "dispute")
    return "This finding comes from a non-blocking check: it is accepted or rejected, not disputed.";
  return null;
}
