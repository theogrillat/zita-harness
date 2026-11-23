import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { isCheckId } from "../checks.ts";
import { normalizeRelative } from "../globs.ts";
import { isRole, placeOf, unmappedRoles, type Role, type RoleMap } from "../roles.ts";

export interface ReviewerConfig {
  /** Short display label; not part of the reviewer's identity. */
  name?: string | undefined;
  /** The zita check IDs the reviewer guards. It runs only while one of them is applied. */
  checks: readonly string[];
  model: string;
  prompt: string;
  /** The roles whose files the reviewer reads. It runs on a file that plays any of them. */
  roles: readonly Role[];
  /** Roles it skips: a file that plays any of them is not reviewed, whatever else it plays. */
  exceptRoles?: readonly Role[] | undefined;
}

const RoleSchema = z.custom<Role>((value) => typeof value === "string" && isRole(value), {
  error: (issue) => `${String(issue.input)} is not a zita role`,
});
const ReviewerSchema = z.strictObject({
  name: z
    .string()
    .refine(
      (value) =>
        value.trim() === value &&
        value.length > 0 &&
        value.length <= 24 &&
        !/\p{Cc}/u.test(value),
      { message: "must be 1-24 characters without surrounding spaces" },
    )
    .optional(),
  checks: z
    .array(
      z.string().refine(isCheckId, {
        error: (issue) => `${String(issue.input)} is not a zita check ID`,
      }),
    )
    .min(1),
  model: z.string().refine((value) => value.trim().length > 0),
  prompt: z.string().refine((value) => value.trim().length > 0),
  roles: z.array(RoleSchema).min(1),
  exceptRoles: z.array(RoleSchema).optional(),
});
const ConfigSchema = z.strictObject({ reviewers: z.array(ReviewerSchema) });
const MissingConfigErrorSchema = z.object({ code: z.literal("ENOENT") });

/** The reviewer list's file name inside a repo's `.zita/` directory. */
export const REVIEWERS_FILE = "reviewers.json";

/** Reads `<zitaDir>/reviewers.json`; without it, no reviewer runs. */
export async function loadReviewers(
  zitaDir: string,
): Promise<readonly ReviewerConfig[]> {
  const file = path.join(zitaDir, REVIEWERS_FILE);
  let contents: string;
  try {
    contents = await readFile(file, "utf8");
  } catch (error) {
    if (MissingConfigErrorSchema.safeParse(error).success) {
      return [];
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
  const result = ConfigSchema.safeParse(parsed);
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
  return result.data.reviewers;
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
        reviewer.roles.toSorted((left, right) => left.localeCompare(right)),
        (reviewer.exceptRoles ?? []).toSorted((left, right) =>
          left.localeCompare(right),
        ),
      ]),
    )
    .digest("hex");
}
