#!/usr/bin/env node
// Runs pigen's reviewers before and after the split on a sample of pigen's
// files, with real models, and writes the findings side by side.
//
//   npm run build && node scripts/compare-reviewers.mjs <pigen> <pi-cli> <out.md> [--dry-run | --prompts]
//
// <pigen> is a pigen checkout; <pi-cli> pi's cli.js, which the reviewers run
// (`node <pi-cli> --model ... --print`), with the user's own pi login. Each
// sample is a file as one of pigen's commits left it, and the change is that
// commit's diff of the file. "Before" is pigen's prompt and folder scope
// (test/fixtures/pigen-reviewers.before.json); "after" is zita's core, pigen's
// note and the generated list, scoped by pigen's role map
// (test/fixtures/pigen/.zita/). Both run on each reviewer's default model.
// --dry-run lists the calls and makes none; --prompts writes each reviewer's
// prompt before and after, and makes no call. Writes nothing in <pigen>.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { minimatch } from "minimatch";
import { CHECKS } from "../dist/checks.js";
import { loadLint, lintRoleNotMapped } from "../dist/lint.js";
import { readRoleMap } from "../dist/roles.js";
import { loadRules, ruleRoleNotMapped } from "../dist/rules.js";
import { reviewFile } from "../dist/reviews/review-runner.js";
import { alreadyReported, loadReviewers, matchingReviewers, reviewerPrompt } from "../dist/reviews/reviewers.js";

const [pigen, piCli, out, flag] = process.argv.slice(2);
if (pigen === undefined || piCli === undefined || out === undefined) {
  console.error("usage: node scripts/compare-reviewers.mjs <pigen> <pi-cli> <out.md> [--dry-run | --prompts]");
  process.exit(2);
}
const dryRun = flag === "--dry-run";
const promptsOnly = flag === "--prompts";

/**
 * The sample: eight files from two recent pigen commits, web and server, each
 * with the reviewers that judge it most, so every reviewer runs at least once.
 * Every other reviewer whose scope changed on a file is listed without a call.
 */
const SAMPLE = [
  ["b11737b", "apps/web/src/features/session/Composer.tsx", ["state-home", "animation-data", "declarative", "state-entropy"]],
  ["b11737b", "apps/web/src/features/session/SessionPage.tsx", ["server-owns-rules", "state-ownership", "cardinality"]],
  ["b11737b", "apps/web/src/features/session/domain/composer.ts", ["ui-text-in-core", "illegal-states", "names"]],
  ["b11737b", "apps/web/src/features/session/domain/composer.test.ts", ["test-intent", "names"]],
  ["b11737b", "apps/web/src/features/session/use-follow-bottom.ts", ["state-ownership", "comments", "animation-data"]],
  ["f340b26", "apps/server/src/common/adapters/desktop.ts", ["module-design", "type-switch", "retry-recover", "built-for-today", "log-level"]],
  ["f340b26", "apps/server/src/features/windows/actions/launch-app.ts", ["log-level", "code-entropy", "ui-text-in-core", "comments"]],
  ["f340b26", "packages/protocol/src/windows.ts", ["illegal-states", "cardinality"]],
];

const fixtures = fileURLToPath(new URL("../test/fixtures/", import.meta.url));
const zitaDir = `${fixtures}pigen/.zita`;
const beforeFile = `${fixtures}pigen-reviewers.before.json`;
let before;
try {
  before = JSON.parse(readFileSync(beforeFile, "utf8")).reviewers;
} catch (error) {
  console.error(`${beforeFile}: cannot read pigen's reviewers: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const roles = await readRoleMap(zitaDir);
const applied = new Set(CHECKS.map((check) => check.id));
const rules = (await loadRules(zitaDir)).rules.filter((rule) => !ruleRoleNotMapped(rule, roles));
const lint = (await loadLint(zitaDir)).rules.filter((rule) => !lintRoleNotMapped(rule, roles));
const reported = alreadyReported(rules, lint, applied);
const after = (await loadReviewers(zitaDir)).map((reviewer) => ({ ...reviewer, prompt: reviewerPrompt(reviewer, reported) }));

if (promptsOnly) {
  const lines = ["# pigen's reviewer prompts before and after the split (TECH-153)", ""];
  for (const old of before) {
    const next = after.find((reviewer) => reviewer.name === old.name);
    lines.push(
      `## ${old.name}`,
      "",
      `Before: ${old.model}; include ${old.include.join(", ")}; exclude ${old.exclude.join(", ") || "nothing"}.`,
      "",
      "~~~text",
      old.prompt,
      "~~~",
      "",
      `After: ${next.model}; roles ${next.roles.join(", ")}; except ${next.exceptRoles?.join(", ") || "nothing"}.`,
      "",
      "~~~markdown",
      next.prompt,
      "~~~",
      "",
    );
  }
  writeFileSync(out, lines.join("\n"));
  console.log(`wrote ${out}`);
  process.exit(0);
}

const git = (...args) => execFileSync("git", ["-C", pigen, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });

/** The commit's diff of the file, as the reviewers' line changes. */
function changesOf(commit, file) {
  const hunks = [];
  let current;
  for (const line of git("diff", "-U0", `${commit}^`, commit, "--", file).split("\n")) {
    const header = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header !== null) {
      const added = header[3] === undefined ? 1 : Number(header[3]);
      current = { start: added === 0 ? Number(header[2]) + 1 : Number(header[2]), added, removed: [] };
      hunks.push(current);
    } else if (current !== undefined && line.startsWith("-") && !line.startsWith("---")) current.removed.push(line.slice(1));
  }
  return { status: "available", hunks };
}

const oldScope = (reviewer, file) =>
  reviewer.include.some((pattern) => minimatch(file, pattern)) && !reviewer.exclude.some((pattern) => minimatch(file, pattern));

const jobs = [];
/** Reviewers whose scope on a sample file changed, without a call. */
const scopeChanges = [];
for (const [commit, file, chosen] of SAMPLE) {
  const source = git("show", `${commit}:${file}`);
  const changes = changesOf(commit, file);
  const newNames = new Set(matchingReviewers(file, after, roles).map((reviewer) => reviewer.name));
  for (const old of before) {
    const inOld = oldScope(old, file);
    const inNew = newNames.has(old.name);
    if (inOld !== inNew) scopeChanges.push(`- ${file}: ${old.name} ${inOld ? "no longer reads it" : "now reads it"}`);
    if ((!inOld && !inNew) || !chosen.includes(old.name)) continue;
    const next = after.find((reviewer) => reviewer.name === old.name);
    jobs.push({ commit, file, source, changes, name: old.name, model: old.model, inOld, inNew, oldPrompt: old.prompt, newPrompt: next.prompt, newModel: next.model });
  }
}
const calls = jobs.reduce((count, job) => count + Number(job.inOld) + Number(job.inNew), 0);
console.log(`${String(jobs.length)} file-reviewer pairs, ${String(calls)} model calls`);
if (dryRun) {
  for (const job of jobs) console.log(`${job.file}  ${job.name}  before:${job.inOld ? "yes" : "no"} after:${job.inNew ? "yes" : "no"}`);
  process.exit(0);
}

process.argv[1] = piCli;
const review = async (model, prompt, job) => {
  try {
    return await reviewFile({ host: "pi", cwd: pigen, model, prompt, file: job.file, source: job.source, changes: job.changes, signal: AbortSignal.timeout(180_000) });
  } catch (error) {
    return { error: error instanceof Error ? error.message.split("\n")[0] : String(error) };
  }
};
let next = 0;
let done = 0;
async function worker() {
  while (next < jobs.length) {
    const job = jobs[next++];
    const [old, now] = await Promise.all([
      job.inOld ? review(job.model, job.oldPrompt, job) : null,
      job.inNew ? review(job.newModel, job.newPrompt, job) : null,
    ]);
    job.before = old;
    job.after = now;
    done += 1;
    console.log(`${String(done)}/${String(jobs.length)} ${job.file} ${job.name}`);
  }
}
await Promise.all(Array.from({ length: 6 }, worker));

const cell = (result, inScope) => {
  if (!inScope) return ["_not in scope_"];
  if (result.error !== undefined) return [`_failed: ${result.error}_`];
  if (result.length === 0) return ["_no finding_"];
  return result.map((finding) => `- L${String(finding.line)} **${finding.title}**: ${finding.evidence.replaceAll("\n", " ")}`);
};
const lines = [
  "# pigen's reviewers before and after the split (TECH-153)",
  "",
  `Sample: ${String(SAMPLE.length)} files from pigen commits b11737b (web) and f340b26 (server, protocol), each with the reviewers that judge it most, so every reviewer runs at least once; the change is each commit's diff of the file. ${String(jobs.length)} file-reviewer pairs, ${String(calls)} model calls, each reviewer on its default model. Before: pigen's prompt and folder scope. After: zita's core, pigen's note and the generated "already reported" list, scoped by pigen's role map. Findings are the reviewer's raw output, before the outside service filters inherited ones. One run each: model output varies from run to run.`,
  "",
];
const count = (result) => (Array.isArray(result) ? result.length : 0);
lines.push("| File | Reviewer | Before | After |", "|---|---|---|---|");
for (const job of jobs)
  lines.push(`| ${job.file.split("/").at(-1)} | ${job.name} | ${job.inOld ? String(count(job.before)) : "not in scope"} | ${job.inNew ? String(count(job.after)) : "not in scope"} |`);
lines.push(
  "",
  `Totals: before ${String(jobs.reduce((sum, job) => sum + count(job.before), 0))} findings, after ${String(jobs.reduce((sum, job) => sum + count(job.after), 0))}.`,
  "",
);
lines.push("Scope changes on the sample files (from roles), whether or not the pair ran:", "", ...scopeChanges, "");
for (const [commit, file] of SAMPLE) {
  lines.push(`## ${file} (${commit})`, "");
  for (const job of jobs.filter((each) => each.file === file)) {
    lines.push(`### ${job.name}`, "", "Before:", "", ...cell(job.before, job.inOld), "", "After:", "", ...cell(job.after, job.inNew), "");
  }
}
writeFileSync(out, lines.join("\n"));
console.log(`wrote ${out}`);
