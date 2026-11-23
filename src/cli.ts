#!/usr/bin/env node
/**
 * zita's command line. Today it has one command:
 *
 *   zita test-rules   runs each rule in `.zita/rules/` on its own examples
 *
 * It finds `.zita/` from the working directory the same way the extension
 * does, and loads the rules through the same reader. It exits 1 when a rule
 * is refused or does not flag an example it should, or flags one it should
 * accept; 0 when every rule passes.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describeRefusal, loadRules, testRule, type FixtureFailure } from "./rules.ts";
import { describeStatus, resolveStatus } from "./status.ts";

const USAGE = "Usage: zita test-rules";

interface Output {
  out: (text: string) => void;
  err: (text: string) => void;
}

function indent(code: string): string {
  return code
    .trimEnd()
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
}

function describeFailure(failure: FixtureFailure): string {
  const what =
    failure.kind === "invalid"
      ? `invalid example ${String(failure.index)} is not flagged`
      : `valid example ${String(failure.index)} is flagged`;
  return `  ${what}:\n${indent(failure.code)}`;
}

/** `zita test-rules`: every rule in the repo's `.zita/rules/` against its fixtures. Returns the exit code. */
export async function testRules(cwd: string, { out, err }: Output): Promise<number> {
  const status = await resolveStatus(cwd);
  if (status.state !== "active") {
    err(describeStatus(status));
    return status.state === "invalid" ? 1 : 0;
  }
  const set = await loadRules(status.zitaDir);
  out(`Testing the rules in ${set.dir}`);
  let failing = 0;
  for (const rule of set.rules) {
    const failures = testRule(rule);
    if (failures.length === 0) {
      out(`ok      ${rule.id} (${rule.check.id})`);
      continue;
    }
    failing += 1;
    out(`FAIL    ${rule.id} (${rule.check.id}): it no longer matches its examples`);
    for (const failure of failures) out(describeFailure(failure));
  }
  for (const refusal of set.refused) out(`REFUSED ${describeRefusal(set, refusal)}`);
  const total = set.rules.length + set.refused.length;
  out(
    `${String(total)} rule${total === 1 ? "" : "s"}: ${String(set.rules.length - failing)} pass, ${String(failing)} fail, ${String(set.refused.length)} refused.`,
  );
  return failing > 0 || set.refused.length > 0 ? 1 : 0;
}

/** Runs one command line. Returns the exit code. */
export async function main(args: readonly string[], cwd: string, output: Output): Promise<number> {
  const [command, ...rest] = args;
  if (command === "test-rules" && rest.length === 0) return testRules(cwd, output);
  output.err(USAGE);
  return 2;
}

const invoked = process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (invoked) {
  process.exitCode = await main(process.argv.slice(2), process.cwd(), {
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
  });
}
