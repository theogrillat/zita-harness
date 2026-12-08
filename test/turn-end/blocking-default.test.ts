/**
 * Engine seam: what blocks at a gate. No check blocks unless the repo marks
 * its ID blocking in `.zita/checks.json`: then its findings are fixed or
 * disputed, never rejected. One change gives a finding from each kind of
 * check that runs at commit: a turn-end check, a code scan, a rule, a lint
 * rule and the type check. The push gates go through the same engine; their
 * command seam is in `push-gates-command.test.ts`.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { refusedDecision } from "../../src/blocking.ts";
import { checkChange } from "../../src/turn-end/check-change.ts";
import { disputeId, keyOf, recordDispute, settleDispute } from "../../src/turn-end/disputes.ts";
import { identityOf, type CheckFinding } from "../../src/turn-end/findings.ts";
import { makeDir, makeRepo, PROVENANCE, write, writeTypeScript } from "../helpers.ts";

/** Each kind of check, by the ID it reports under. */
const KINDS = { "turn-end check": "DES-20", "code scan": "DES-3", rule: "DAT-6", lint: "PRD-14", "type check": "BLD-1" } as const;

const CAST_RULE = `id: no-blind-casts
check: DAT-6
roles: [domain]
language: TypeScript
message: A cast tells the compiler to stop checking.
rule:
  kind: as_expression
fixtures:
  invalid:
    - const a = b as C;
  valid:
    - const a = c(b);
`;

/** A file every kind of check reports on: a vague name, a class that only forwards, a cast, a console call and a type error. */
const FLAGGED = `export class Sessions {
  constructor(private store: Map<string, string>) {}
  find(id: string) { return this.store.get(id); }
  remove(id: string) { this.store.delete(id); }
}
export const count = (1 as unknown) as number;
console.log(count);
export const name: string = 1;
`;

/** A repo with one commit, then a change that adds the flagged file; each ID applied, with `blocking` when given. */
function changedRepo(blocking?: boolean): string {
  const root = makeRepo();
  const entry = blocking === undefined ? { status: "applied" } : { status: "applied", blocking };
  write(root, ".zita/zita.json", '{"version":1}');
  write(root, ".zita/checks.json", JSON.stringify({ checks: Object.fromEntries(Object.values(KINDS).map((id) => [id, entry])) }));
  write(root, ".zita/roles.json", JSON.stringify({ projects: [{ name: "app", root: ".", roles: { domain: { include: ["src/**"] } } }] }));
  write(root, ".zita/rules/casts.yml", CAST_RULE);
  write(root, ".zita/lint.json", JSON.stringify({ rules: { noConsole: { check: "PRD-14" } } }));
  write(root, "tsconfig.json", JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }));
  writeTypeScript(root);
  write(root, "src/a.ts", "export const a = 1;\n");
  execFileSync("git", ["-C", root, "add", "-A"]);
  execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base"]);
  write(root, "src/utils.ts", FLAGGED);
  return root;
}

async function findings(root: string): Promise<CheckFinding[]> {
  const checked = await checkChange(root, join(root, ".zita"), "commit", { stateDir: makeDir("zita-state-") });
  return checked!.run.findings;
}

/** One finding per kind of check, each found. */
function byKind(found: readonly CheckFinding[]): [string, CheckFinding][] {
  return Object.entries(KINDS).map(([kind, id]) => {
    const finding = found.find((each) => each.check === id);
    expect(finding, `${kind} ${id} found nothing`).toBeDefined();
    return [kind, finding!];
  });
}

describe("what blocks at a gate", () => {
  test("with no override, no finding blocks, whatever produced it: each is accepted or rejected", async () => {
    for (const [kind, finding] of byKind(await findings(changedRepo()))) {
      expect([kind, finding.blocking]).toEqual([kind, false]);
      expect(refusedDecision(finding.blocking, "reject")).toBeNull();
      expect(refusedDecision(finding.blocking, "accept")).toBeNull();
      expect(refusedDecision(finding.blocking, "dispute")).toMatch(/non-blocking check/);
    }
  }, 60_000);

  test('with "blocking": true on its ID, every finding blocks: it is accepted or disputed, never rejected', async () => {
    for (const [kind, finding] of byKind(await findings(changedRepo(true)))) {
      expect([kind, finding.blocking]).toEqual([kind, true]);
      expect(refusedDecision(finding.blocking, "reject")).toMatch(/blocking check: it cannot be rejected/);
      expect(refusedDecision(finding.blocking, "accept")).toBeNull();
      expect(refusedDecision(finding.blocking, "dispute")).toBeNull();
    }
  }, 60_000);

  test("a check's minor finding never blocks, even on an ID marked blocking; its real findings do", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":1}');
    write(root, ".zita/checks.json", JSON.stringify({ checks: { "TST-6": { status: "applied", blocking: true } } }));
    write(root, ".zita/roles.json", JSON.stringify({ projects: [{ name: "app", root: ".", roles: { domain: { include: ["src/**"] }, test: { include: ["**/*.test.ts"] } } }] }));
    write(root, "vitest.config.ts", "export default {};\n");
    write(root, "src/a.test.ts", 'it("works", () => {});\n');
    execFileSync("git", ["-C", root, "add", "-A"]);
    execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base"]);
    // An edit to the test runner's config is minor; a test switched off is not.
    write(root, "vitest.config.ts", "export default { test: {} };\n");
    write(root, "src/a.test.ts", 'it.skip("works", () => {});\n');

    const found = await findings(root);

    expect(found.map(({ file, blocking }) => [file, blocking])).toEqual([
      ["src/a.test.ts", true],
      ["vitest.config.ts", false],
    ]);
    expect(found.every((finding) => !("minor" in finding))).toBe(true);
  });

  test("a finding whose dispute was upheld blocks with no override, and can only be accepted", async () => {
    const root = changedRepo();
    const stateDir = makeDir("zita-state-");
    const check = async () => (await checkChange(root, join(root, ".zita"), "commit", { stateDir }))!.run.findings;
    for (const [, finding] of byKind(await check())) {
      await recordDispute(stateDir, { ...keyOf(finding), title: finding.check, reason: "the check is wrong here" });
      const settled = await settleDispute(stateDir, disputeId(identityOf(finding)), { verdict: "upheld", by: "person", reason: "it is right" }, PROVENANCE);
      expect(settled).toHaveProperty("settled");
    }

    for (const [kind, finding] of byKind(await check())) {
      expect([kind, finding.dispute?.state, finding.blocking]).toEqual([kind, "upheld", true]);
      expect(refusedDecision(finding.blocking, "reject", "upheld")).toMatch(/dispute was upheld/);
      expect(refusedDecision(finding.blocking, "dispute", "upheld")).toMatch(/dispute was upheld/);
      expect(refusedDecision(finding.blocking, "accept", "upheld")).toBeNull();
    }
  }, 60_000);
});
