#!/usr/bin/env node
// Times a project's type command (BLD-1, `types.command` in `.zita/stack.json`)
// on a real repo, as zita runs it at the gates: with no shell, from the
// project's root, its output read by zita's mypy reader.
//
//   npm run build && node scripts/time-type-command.mjs <root> <file> [runs] -- <program> [args...]
//
// <root> is the project's root, the folder the command runs in; <file> a
// source file under it, as a path from <root>, put in place of `{files}`
// when the command has it; [runs] how many times it runs (default 3). The
// command is written as in the stack: the program is a path from <root> when
// it has a `/`, else looked for on PATH.
//
//   node scripts/time-type-command.mjs ~/repo/backend app/models.py -- .venv/bin/mypy -O json {files}
//   node scripts/time-type-command.mjs ~/repo/backend app/models.py -- .venv/bin/mypy -O json .
//
// The script writes nothing. The checker may: mypy keeps a cache in the
// folder it runs in, so the first run after a change of branch is the slow one.
import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { MYPY } from "../dist/mypy.js";
import { execTool, locateNamed } from "../dist/tools.js";

const FILES = "{files}";
const split = process.argv.indexOf("--");
const [rootArg, fileArg, runsArg = "3"] = split === -1 ? [] : process.argv.slice(2, split);
const command = split === -1 ? [] : process.argv.slice(split + 1);
if (rootArg === undefined || fileArg === undefined || command.length === 0) {
  console.error("usage: node scripts/time-type-command.mjs <root> <file> [runs] -- <program> [args...]");
  process.exit(2);
}
const root = realpathSync(rootArg);
if (!existsSync(resolve(root, fileArg))) {
  console.error(`${fileArg} is not a file under ${root}`);
  process.exit(1);
}
const program = await locateNamed(root, command[0], process.env);
if (!("path" in program)) {
  console.error(`the program ${command[0]} is not found ${program.notFound}`);
  process.exit(1);
}
const args = command.slice(1).map((arg) => (arg === FILES ? fileArg : arg));
const seconds = (ms) => `${(ms / 1000).toFixed(2)} s`;

const version = await execTool(program.path, [...args.filter((arg) => arg !== fileArg), ...MYPY.versionArgs], root);
console.log(`program   ${program.path}`);
console.log(`checker   ${MYPY.version(version.stdout) === null ? "version not read" : `mypy ${MYPY.version(version.stdout)}`}`);
console.log(`command   ${[command[0], ...args].join(" ")}`);
console.log(`checks    ${command.includes(FILES) ? `one file, ${fileArg}` : "what the command names"}`);

for (let index = 1; index <= Number(runsArg); index += 1) {
  const started = performance.now();
  const run = await execTool(program.path, args, root);
  const elapsed = performance.now() - started;
  if (run.error !== undefined) {
    console.error(`run ${String(index)}     could not start: ${run.error}`);
    process.exit(1);
  }
  const report = MYPY.read(run.stdout);
  const errors = report ?? [];
  const unread = run.status !== 0 && report === null ? ` (it failed and printed no report zita reads: ${MYPY.needs})` : "";
  console.log(`run ${String(index)}     ${seconds(elapsed)}, status ${String(run.status)}, ${String(errors.length)} errors in ${String(new Set(errors.map((error) => error.file)).size)} files${unread}`);
}
