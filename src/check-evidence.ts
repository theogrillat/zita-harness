/**
 * What would enforce each check ID in a repo, and whether it can run there:
 * the evidence a status rests on. It is read whatever the ID's status is, so
 * the alignment can tell what applying an ID would switch on.
 *
 * zita's own checks (the turn-end, commit and push checks, the code scans and
 * the type check) are off when a role they need is not mapped, when their
 * tool cannot run here, or when `.zita/stack.json` does not say the code they
 * read is TypeScript (or, for the checks that read it, Python). The type
 * check is also off in a project a command checks when the stack names no
 * command for it, or its program is not on this machine. The
 * repo's reviewers, rules and lint rules are off when none of their roles is
 * mapped.
 */
import { CHECKS, type CheckDefinition } from "./checks.ts";
import { reachOff, skipNotes } from "./code-scans/python.ts";
import { CODE_SCANS } from "./code-scans/run.ts";
import { languagesOf, reachIn, typeScriptOff } from "./code-scans/stack.ts";
import { lintOff, lintRoleNotMapped, type LintSet } from "./lint.ts";
import { roleNotMapped, type ReviewerConfig } from "./reviews/reviewers.ts";
import { unmappedRoles, type Role, type RoleMap } from "./roles.ts";
import { ruleRoleNotMapped, type RuleSet } from "./rules.ts";
import type { Stack } from "./stack.ts";
import type { Off, StagesHere } from "./turn-end/findings.ts";
import { TURN_END_CHECKS } from "./turn-end/run.ts";
import { TYPE_CHECK } from "./type-check.ts";
import { typeCheckReach, type LocatedTypeCommand } from "./type-command.ts";

/** One thing that would enforce a check ID here. */
export interface Enforcer {
  /** What it is: `turn-end check`, `push check`, `code scan`, `reviewer <name>`, `rule <id>`, ... */
  name: string;
  /** `zita` for zita's own checks; `repo` for the reviewers, rules and lint rules the repo writes. */
  owner: "zita" | "repo";
  /** Why it cannot run here, or `null` when it can. */
  off: string | null;
}

/** The evidence for one check ID. */
export interface Evidence {
  check: CheckDefinition;
  /** zita's own first, then the repo's. Empty when nothing would enforce it. */
  enforcers: Enforcer[];
  /** Where it would run only in part, such as projects a code scan skips; `null` when nowhere. */
  partly: string | null;
}

/** What the evidence is read from. */
export interface Surroundings {
  roles: RoleMap;
  /** The repo's enforcers; each `null` when it is not there or does not load. */
  reviewers: readonly ReviewerConfig[] | null;
  rules: RuleSet | null;
  lint: LintSet | null;
  /** zita's checks that cannot run here, by ID, with why: a tool that is missing, say. */
  unavailable: ReadonlyMap<string, Off>;
  /** zita's checks that run at fewer stages here, by ID, with those stages and why. */
  narrowed?: ReadonlyMap<string, StagesHere>;
  /** zita's checks that are off in some projects here, by ID, with where and why. */
  offIn?: ReadonlyMap<string, string>;
  /** The repo's stack: which role-map projects are TypeScript or Python, and what each is read with. */
  stack: Stack;
  /** The projects a command type-checks, as found on this machine; left out, they are read as the stack names them. */
  typeCommands?: readonly LocatedTypeCommand[];
}

const roleOff = (missing: readonly Role[]) => `role not mapped (needs ${missing.join(", ")})`;
const anyRoleOff = (roles: readonly Role[] | null) => (roles === null ? "role not mapped (needs any role)" : `role not mapped (needs one of ${roles.join(", ")})`);
/** The evidence for every check ID zita defines, in zita's order. */
export function gatherEvidence(where: Surroundings): Evidence[] {
  const { roles, stack } = where;
  const languages = languagesOf(stack, roles);
  const noTypeScript = typeScriptOff(stack, roles);
  return CHECKS.map((check): Evidence => {
    const enforcers: Enforcer[] = [];
    let partly: string | null = null;
    const zita = (name: string, off: string | null) => enforcers.push({ name, owner: "zita", off });
    const repo = (name: string, off: string | null) => enforcers.push({ name, owner: "repo", off });

    const single = TURN_END_CHECKS.find((candidate) => candidate.id === check.id);
    if (single !== undefined) {
      const missing = unmappedRoles(roles, single.roles);
      const cannot = where.unavailable.get(check.id);
      const here = where.narrowed?.get(check.id);
      const stages = here?.stages ?? single.stages;
      zita(
        `${stages?.length === 1 ? `${stages[0]!} check` : "turn-end check"}${here === undefined ? "" : ` (${here.reason})`}`,
        missing.length > 0 ? roleOff(missing) : cannot !== undefined ? `cannot run here: ${cannot.reason}` : null,
      );
      const offIn = where.offIn?.get(check.id);
      if (missing.length === 0 && cannot === undefined && offIn !== undefined) partly = `the ${stages?.length === 1 ? `${stages[0]!} check` : "turn-end check"} is ${offIn}`;
    }
    const scan = CODE_SCANS.find((candidate) => candidate.id === check.id);
    if (scan !== undefined) {
      const missing = unmappedRoles(roles, scan.roles);
      const reach = reachIn(check.id, languages);
      zita("code scan", missing.length > 0 ? roleOff(missing) : reachOff(reach, stack));
      const skips = skipNotes(reach, stack);
      if (reach.off === null && skips.length > 0) partly = `the code scan skips ${skips.join("; ")}`;
    }
    if (check.id === TYPE_CHECK.id) {
      const reach = typeCheckReach(stack, roles, where.typeCommands);
      zita("type check", reach.off);
      if (reach.off === null && reach.skips.length > 0) partly = `the type check is off in ${reach.skips.join("; ")}`;
    }

    for (const [index, reviewer] of (where.reviewers ?? []).entries()) {
      if (reviewer.checks.includes(check.id))
        repo(`reviewer ${reviewer.name ?? `#${String(index + 1)}`}`, roleNotMapped(reviewer, roles) ? anyRoleOff(reviewer.roles) : null);
    }
    for (const rule of where.rules?.rules ?? []) {
      if (rule.check.id === check.id) repo(`rule ${rule.id} [${rule.language}]`, ruleRoleNotMapped(rule, roles) ? anyRoleOff(rule.roles) : null);
    }
    const lint = where.lint;
    if (lint !== null)
      for (const rule of lint.rules) {
        if (rule.check.id !== check.id) continue;
        // Biome reads TypeScript; ruff reads Python, and is off when the repo's ruff is unavailable.
        const off = lintRoleNotMapped(rule, roles) ? anyRoleOff(rule.roles) : rule.linter === "biome" && noTypeScript !== null ? noTypeScript : lintOff(rule, lint);
        repo(`lint ${rule.name}`, off);
      }
    return { check, enforcers, partly };
  });
}

/** The evidence as one line: what would enforce the ID, and whether each can run here. */
export function describeEvidence(evidence: Evidence): string {
  if (evidence.enforcers.length === 0)
    return "nothing enforces it here yet: zita has no check of its own for it, and the repo has no reviewer, rule or lint rule for it";
  const parts = evidence.enforcers.map((enforcer) => `${enforcer.name} (${enforcer.off === null ? "can run" : `off: ${enforcer.off}`})`);
  const own = evidence.enforcers.some((enforcer) => enforcer.owner === "zita") ? "" : "; zita has no check of its own for it";
  return `${parts.join(", ")}${own}${evidence.partly === null ? "" : `; ${evidence.partly}`}`;
}

/** Whether anything would enforce the ID here and can run. */
export function canRun(evidence: Evidence): boolean {
  return evidence.enforcers.some((enforcer) => enforcer.off === null);
}
