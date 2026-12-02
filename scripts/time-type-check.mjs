#!/usr/bin/env node
// Times the per-edit type check (BLD-1) on a real repo, without writing to it.
//
//   npm run build && node scripts/time-type-check.mjs <base> <typeConfig> <file> [edits]
//
// <base> is the folder that holds (or would hold) `.zita/`; <typeConfig> the
// compiler config to read the file with, as the repo's `.zita/stack.json`
// would name it, here as a path from <base>; <file> a TypeScript file under
// <base>. It is checked with zita's own TypeScript. It loads the file's
// project, checks the file as it is, then
// checks it again after each of [edits] (default 5) in-memory edits that
// append a line. The last edit adds a type error, which must be reported.
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { roleMap } from "../dist/roles.js";
import { TypeCheck } from "../dist/type-check.js";

const [baseArg, configArg, fileArg, editsArg = "5"] = process.argv.slice(2);
if (baseArg === undefined || configArg === undefined || fileArg === undefined) {
  console.error("usage: node scripts/time-type-check.mjs <base> <typeConfig> <file> [edits]");
  process.exit(2);
}
const base = realpathSync(baseArg);
const file = realpathSync(resolve(base, fileArg));
const source = readFileSync(file, "utf8");
// No role map: the file sits in no project, and is read with the one config named.
const check = new TypeCheck(roleMap(base, []), [{ name: "timed", configs: [configArg], compiler: null }]);
const ms = (value) => `${(value / 1000).toFixed(2)} s`;

let started = performance.now();
const first = check.check(file, source);
const firstTotal = performance.now() - started;
if (first === null) {
  console.error(`${file}: ${configArg} does not include it, nor does a project it references`);
  process.exit(1);
}
const { project } = first;
console.log(`project   ${project.config}`);
console.log(`typescript ${project.typescript.version} (${project.typescript.from}, ${project.typescript.path})`);
console.log(`files     ${String(project.files)}`);
console.log(`load      ${ms(project.loadMs)}`);
console.log(`1st check ${ms(project.lastCheckMs)} (load + check ${ms(firstTotal)}), ${String(first.errors.length)} errors`);

const edits = Number(editsArg);
for (let index = 1; index <= edits; index += 1) {
  const broken = index === edits;
  const line = broken ? `export const zitaTiming${String(index)}: number = "not a number";\n` : `export const zitaTiming${String(index)} = ${String(index)};\n`;
  started = performance.now();
  const result = check.check(file, `${source}\n${line}`);
  const total = performance.now() - started;
  const errors = result?.errors ?? [];
  console.log(`edit ${String(index)}    ${ms(total)}, ${String(errors.length)} errors${broken ? ` (${errors.map((error) => error.code).join(", ") || "none: the planted error was missed"})` : ""}`);
}
check.dispose();
