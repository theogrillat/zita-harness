import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { normalizeRelative } from "../globs.ts";
import type { LintRule } from "../lint.ts";
import type { Rule } from "../rules.ts";
import { coreText, REVIEWER_CORES, type ReviewerCore } from "../reviewer-cores.ts";
import { isRole, placeOf, unmappedRoles, type Role, type RoleMap } from "../roles.ts";

export interface ReviewerConfig {
  /** Short display label; not part of the reviewer's identity. */
  name?: string | undefined;
  /** The zita check IDs the reviewer guards. It runs only while one of them is applied. */
  checks: readonly string[];
  model: string;
  /** What the reviewer judges: zita's core, before the repo's note and the generated list are added. */
  prompt: string;
  /** The repo's applied note: how the core shows up in this codebase. */
  note?: string | undefined;
  /** The roles whose files the reviewer reads. It runs on a file that plays any of them. */
  roles: readonly Role[];
  /** Roles it skips: a file that plays any of them is not reviewed, whatever else it plays. */
  exceptRoles?: readonly Role[] | undefined;
}

const RoleSchema = z.custom<Role>((value) => typeof value === "string" && isRole(value), {
  error: (issue) => `${String(issue.input)} is not a zita role`,
});
const nonBlank = z.string().refine((value) => value.trim().length > 0, { message: "must not be blank" });
/** What a repo may set for one of zita's reviewers. */
const OverrideSchema = z.strictObject({
  note: nonBlank.optional(),
  model: nonBlank.optional(),
  roles: z.array(RoleSchema).min(1).optional(),
  exceptRoles: z.array(RoleSchema).optional(),
});
const configSchema = (cores: readonly ReviewerCore[]) =>
  z.strictObject({
    reviewers: z.strictObject(
      Object.fromEntries(cores.map((core) => [core.name, OverrideSchema.optional()])),
    ),
  });
const MissingConfigErrorSchema = z.object({ code: z.literal("ENOENT") });

/** The reviewer list's file name inside a repo's `.zita/` directory. */
export const REVIEWERS_FILE = "reviewers.json";

/** A core as it runs with no override: zita's prompt, model and roles. */
function fromCore(core: ReviewerCore): ReviewerConfig {
  return {
    name: core.name,
    checks: core.checks.map((check) => check.id),
    model: core.model,
    prompt: coreText(core),
    roles: core.roles,
    exceptRoles: core.exceptRoles,
  };
}

/**
 * zita's reviewers with the repo's overrides from `<zitaDir>/reviewers.json`:
 * per reviewer name, a note, a model, and roles that replace zita's. Without
 * the file, every reviewer runs as zita ships it. A name zita does not ship is refused.
 */
export async function loadReviewers(
  zitaDir: string,
  cores: readonly ReviewerCore[] = REVIEWER_CORES,
): Promise<readonly ReviewerConfig[]> {
  const file = path.join(zitaDir, REVIEWERS_FILE);
  let contents: string;
  try {
    contents = await readFile(file, "utf8");
  } catch (error) {
    if (MissingConfigErrorSchema.safeParse(error).success) {
      return cores.map(fromCore);
    }
    throw new Error(`${file}: could not read reviewer configuration`, {
      cause: error,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents) as unknown;
  } catch (error) {
    throw new Error(`${file}: invalid JSON`, { cause: error });
  }
  const result = configSchema(cores).safeParse(parsed);
  if (!result.success) {
    const descriptions = result.error.issues.map((issue) => {
      const segments = [
        ...issue.path,
        ...(issue.code === "unrecognized_keys" ? [issue.keys[0]] : []),
      ];
      const location =
        segments.length === 0
          ? "configuration"
          : segments.reduce<string>((text, segment) => {
              if (typeof segment === "number")
                return `${text}[${String(segment)}]`;
              const separator = text.length === 0 ? "" : ".";
              return `${text}${separator}${String(segment)}`;
            }, "");
      return `${location} ${issue.message}`;
    });
    throw new Error(`${file}: ${descriptions.join("; ")}`);
  }
  const overrides = result.data.reviewers;
  return cores.map((core) => {
    const override = overrides[core.name];
    const reviewer = fromCore(core);
    if (override === undefined) return reviewer;
    // Each key the repo gives replaces zita's value for it; a key left out keeps zita's.
    return {
      ...reviewer,
      note: override.note?.trim(),
      model: override.model ?? reviewer.model,
      roles: override.roles ?? reviewer.roles,
      exceptRoles: override.exceptRoles ?? reviewer.exceptRoles,
    };
  });
}

/** One thing the repo's rules or lint already report for a reviewer's IDs. */
export interface AlreadyReported {
  check: string;
  /** "rule <id>" or "lint rule <name>". */
  by: string;
  /** What it reports, when known. */
  message?: string | undefined;
}

/**
 * What the repo's rules and lint report on each edit: the rules whose ID is
 * applied, and the mapped lint rules, as the session loaded them.
 */
export function alreadyReported(
  rules: readonly Rule[],
  lint: readonly LintRule[],
  applied: ReadonlySet<string>,
): AlreadyReported[] {
  return [
    ...rules
      .filter((rule) => applied.has(rule.check.id))
      .map((rule) => ({ check: rule.check.id, by: `rule ${rule.id}`, message: rule.message })),
    ...lint
      .filter((rule) => applied.has(rule.check.id))
      .map((rule) => ({
        check: rule.check.id,
        by: `lint rule ${rule.name} (Biome, ${rule.group}${rule.options === undefined ? "" : `, options ${JSON.stringify(rule.options)}`})`,
      })),
  ];
}

/**
 * The prompt a reviewer's model receives: zita's core, then the repo's note,
 * then the generated list of what the repo's rules and lint already report
 * for the reviewer's IDs.
 */
export function reviewerPrompt(reviewer: ReviewerConfig, reported: readonly AlreadyReported[]): string {
  const parts = [reviewer.prompt.trim()];
  if (reviewer.note !== undefined)
    parts.push(
      `## In this codebase\n\nHow the criterion above shows up in this repo. If this note and the criterion disagree, the criterion wins.\n\n${reviewer.note}`,
    );
  const mine = reported.filter((item) => reviewer.checks.includes(item.check));
  parts.push(
    mine.length === 0
      ? "## Already reported\n\nNo rule or lint rule in this repo reports these check IDs yet."
      : `## Already reported\n\nThis repo's rules and lint already report the following for these check IDs, on every edit. Do not flag what they report.\n\n${mine
          .map((item) => `- ${item.check}, ${item.by}${item.message === undefined ? "" : `: ${item.message}`}`)
          .join("\n")}`,
  );
  return parts.join("\n\n");
}

/**
 * The reviewers that read `file`, a path relative to the role map's base: a
 * reviewer runs on a file that plays one of its roles and none of its
 * `exceptRoles`. A path outside the base plays no role.
 */
export function matchingReviewers(
  file: string,
  reviewers: readonly ReviewerConfig[],
  roles: RoleMap,
): ReviewerConfig[] {
  const normalized = normalizeRelative(file);
  if (normalized === null) return [];
  const plays = placeOf(roles, normalized).roles;
  return reviewers.filter(
    (reviewer) =>
      reviewer.roles.some((role) => plays.has(role)) &&
      (reviewer.exceptRoles ?? []).every((role) => !plays.has(role)),
  );
}

/** Whether no project maps any of the reviewer's roles: it is off, "role not mapped". */
export function roleNotMapped(reviewer: ReviewerConfig, roles: RoleMap): boolean {
  return unmappedRoles(roles, reviewer.roles).length === reviewer.roles.length;
}

/** The reviewer's name, or the short model name when unnamed. */
export function reviewerLabel(reviewer: ReviewerConfig, model: string): string {
  return reviewer.name ?? model.slice(model.lastIndexOf("/") + 1);
}

export function reviewerKey(reviewer: ReviewerConfig): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        reviewer.model,
        reviewer.prompt,
        reviewer.note ?? null,
        reviewer.roles.toSorted((left, right) => left.localeCompare(right)),
        (reviewer.exceptRoles ?? []).toSorted((left, right) =>
          left.localeCompare(right),
        ),
      ]),
    )
    .digest("hex");
}
