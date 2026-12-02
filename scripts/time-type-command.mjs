#!/usr/bin/env node
// Times a project's type command (BLD-1, `types.command` in `.zita/stack.json`)
// on a real repo, as zita runs it at the gates: with no shell, from the
// project's root, its run read by the reader of its checker.
//
//   npm run build && node scripts/time-type-command.mjs <root> <file> [runs] -- <program> [args...]
//
// <root> is the project's root, the folder the command runs in; <file> a
// source file under it, as a path from <root>, put in place of `{files}`
// when the command has it; [runs] how many times it runs (default 3). The
// command is written as in the stack: the program is a path from <root> when
// it has a `/`, else looked for on PATH. The checker is mypy, the one command
// checker zita reads.
//
//   node scripts/time-type-command.mjs ~/repo/backend app/models.py -- .venv/bin/mypy -O json {files}
//   node scripts/time-type-command.mjs ~/repo/backend app/models.py -- .venv/bin/mypy -O json .
//
// The script writes nothing. The checker may: mypy keeps a cache in the
// folder it runs in, so the first run after a change of branch is the slow one.
import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { FILES_PLACEHOLDER } from "../dist/stack.js";
import { execTool, locateCommandProgram } from "../dist/tools.js";
import { readerOf } from "../dist/type-command.js";

const CHECKER = "mypy";
const reader = readerOf(CHECKER);
const split = process.argv.indexOf("--");
const [rootArg, fileArg, runsArg = "3"] = split === -1 ? [] : process.argv.slice(2, split);
const [named, ...written] = split === -1 ? [] : process.argv.slice(split + 1);
if (rootArg === undefined || fileArg === undefined || named === undefined) {
  console.error("usage: node scripts/time-type-command.mjs <root> <file> [runs] -- <program> [args...]");
  process.exit(2);
}
const root = realpathSync(rootArg);
if (!existsSync(resolve(root, fileArg))) {
  console.error(`${fileArg} is not a file under ${root}`);
  process.exit(1);
}
const program = await locateCommandProgram(root, named, process.env);
if (!("path" in program)) {
  console.error(`the program ${named} is not found ${program.notFound}`);
  process.exit(1);
}
const takesFiles = written.includes(FILES_PLACEHOLDER);
const args = written.map((arg) => (arg === FILES_PLACEHOLDER ? fileArg : arg));
const seconds = (ms) => `${(ms / 1000).toFixed(2)} s`;

// As /zita status asks: the version arguments in place of {files}, or after the command's own.
const versionArgs = takesFiles ? written.flatMap((arg) => (arg === FILES_PLACEHOLDER ? reader.versionArgs : [arg])) : [...written, ...reader.versionArgs];
const version = reader.version((await execTool(program.path, versionArgs, root)).stdout);
console.log(`program   ${program.path}`);
console.log(`checker   ${version === null ? `${CHECKER}, version not read` : `${CHECKER} ${version}`}`);
console.log(`command   ${[named, ...args].join(" ")}`);
console.log(`checks    ${takesFiles ? `one file, ${fileArg}` : "what the command names"}`);

for (let index = 1; index <= Number(runsArg); index += 1) {
  const started = performance.now();
  const run = await execTool(program.path, args, root);
  const elapsed = performance.now() - started;
  if (run.error !== undefined) {
    console.error(`run ${String(index)}     could not start: ${run.error}`);
    process.exit(1);
  }
  const errors = reader.read(run);
  const found = errors === null ? `no report zita reads: ${reader.needs}` : `${String(errors.length)} errors in ${String(new Set(errors.map((error) => error.file)).size)} files`;
  console.log(`run ${String(index)}     ${seconds(elapsed)}, status ${String(run.status)}, ${found}`);
}
