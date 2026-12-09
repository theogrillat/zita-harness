/**
 * The two standard reports the test checks read, whatever runs the tests:
 * JUnit XML for which tests passed, and LCOV for which lines ran. Most test
 * runners and coverage tools write both.
 */
import { realpathSync } from "node:fs";
import { dirname, extname, isAbsolute, relative, resolve } from "node:path";
import { PREVIEW_LENGTH } from "./report.ts";


/** One element of an XML document: enough of XML to read a JUnit report. */
interface XmlElement {
  name: string;
  attributes: Readonly<Record<string, string>>;
  children: XmlElement[];
  text: string;
}

const ENTITIES: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, entity: string) => {
    if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith("#")) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return ENTITIES[entity] ?? whole;
  });
}

const ATTRIBUTE = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

/** Where an opening tag ends: the first `>` outside a quoted attribute value. */
function tagEnd(source: string, from: number): number {
  let quote: string | null = null;
  for (let at = from + 1; at < source.length; at += 1) {
    const char = source[at]!;
    if (quote !== null) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === ">") return at;
  }
  throw new Error("an unclosed tag");
}

/** Parses an XML document into its root element. Throws on text that is not well-formed enough to read. */
function parseXml(source: string): XmlElement {
  const root: XmlElement = { name: "", attributes: {}, children: [], text: "" };
  const open: XmlElement[] = [root];
  let at = 0;
  const skipPast = (end: string) => {
    const index = source.indexOf(end, at);
    if (index === -1) throw new Error(`an unclosed ${end === "-->" ? "comment" : "section"}`);
    return index;
  };
  while (at < source.length) {
    const current = open.at(-1)!;
    const next = source.indexOf("<", at);
    if (next === -1) {
      current.text += decode(source.slice(at));
      break;
    }
    current.text += decode(source.slice(at, next));
    at = next;
    if (source.startsWith("<!--", at)) at = skipPast("-->") + 3;
    else if (source.startsWith("<![CDATA[", at)) {
      const end = skipPast("]]>");
      current.text += source.slice(at + 9, end);
      at = end + 3;
    } else if (source.startsWith("<?", at)) at = skipPast("?>") + 2;
    else if (source.startsWith("<!", at)) at = skipPast(">") + 1;
    else if (source.startsWith("</", at)) {
      const end = skipPast(">");
      const name = source.slice(at + 2, end).trim();
      if (open.length === 1 || current.name !== name) throw new Error(`a closing </${name}> that matches no open element`);
      open.pop();
      at = end + 1;
    } else {
      const end = tagEnd(source, at);
      const tag = source.slice(at + 1, end);
      const selfClosing = tag.endsWith("/");
      const body = selfClosing ? tag.slice(0, -1) : tag;
      const name = /^[^\s/>]+/.exec(body)?.[0];
      if (name === undefined) throw new Error("a tag with no name");
      const attributes: Record<string, string> = {};
      for (const match of body.slice(name.length).matchAll(ATTRIBUTE)) attributes[match[1]!] = decode(match[3] ?? match[4] ?? "");
      const element: XmlElement = { name, attributes, children: [], text: "" };
      current.children.push(element);
      if (!selfClosing) open.push(element);
      at = end + 1;
    }
  }
  if (open.length > 1) throw new Error(`<${open.at(-1)!.name}> is never closed`);
  return root;
}

/** One test as the JUnit report gives it. */
export type TestCase = {
  /** Its file, relative to the folder the runner ran in, when the report names a file the repo holds. */
  file: string | null;
  name: string;
  seconds: number | null;
} & (
  | { status: "passed" | "skipped" }
  | {
      status: "failed";
      /** The first line of what went wrong. */
      failure: string;
      /** Whether it is the whole file that failed to load, not one test in it. */
      wholeFile: boolean;
    }
);

/**
 * The paths a relative name may stand for, from the folder the runner ran in:
 * the name itself, then the name read from each folder above it, nearest
 * first. A runner told to take a folder above the one it ran in as its root
 * names files from there. A name that leaves the folder stands for none.
 */
function readFromAbove(roots: readonly string[]): (plain: string) => string[] {
  const prefixes = [
    ...new Set(
      roots.flatMap((root) => {
        const found: string[] = [];
        for (let above = dirname(root); ; above = dirname(above)) {
          found.push(`${relative(above, root).split("\\").join("/")}/`);
          if (dirname(above) === above) break;
        }
        return found;
      }),
    ),
  ].toSorted((one, other) => one.length - other.length);
  return (plain) => [plain, ...prefixes.filter((prefix) => plain.startsWith(prefix)).map((prefix) => plain.slice(prefix.length))];
}

/** Finds the repo's file a report names: a path, absolute or relative to where the runner ran or to a folder above it, or a dotted module name. */
function fileResolver(files: readonly string[], roots: readonly string[]): (named: string | undefined) => string | null {
  const known = new Set(files);
  const fromAbove = readFromAbove(roots);
  /** The extensions of the repo's files: a name ending in one is a file name, never a module name. */
  const extensions = new Set(files.map((file) => extname(file)).filter((ext) => ext !== ""));
  const byStem = new Map<string, string>();
  for (const file of files) {
    const stem = file.replace(/\.[^./]+$/, "");
    if (!byStem.has(stem)) byStem.set(stem, file);
  }
  return (named) => {
    if (named === undefined || named.trim() === "") return null;
    const path = named.trim().split("\\").join("/");
    if (isAbsolute(path)) {
      for (const root of roots) {
        const inside = relative(root, path).split("\\").join("/");
        if (!inside.startsWith("..") && known.has(inside)) return inside;
      }
      return null;
    }
    const plain = path.replace(/^\.\//, "");
    const found = fromAbove(plain).find((inside) => known.has(inside));
    if (found !== undefined) return found;
    // A dotted module name, as some runners write the class of a test. A file name is not one.
    if (!/^[\w.]+$/.test(plain) || extensions.has(extname(plain))) return null;
    const parts = plain.split(".");
    for (let count = parts.length; count > 0; count -= 1) {
      const file = byStem.get(parts.slice(0, count).join("/"));
      if (file !== undefined) return file;
    }
    return null;
  };
}

/** The folder a runner ran in, and its real path when it differs: reports spell it either way. */
export function rootsOf(root: string): string[] {
  const roots = new Set([resolve(root)]);
  try {
    roots.add(realpathSync(root));
  } catch {
    // A root that does not exist has no real path.
  }
  return [...roots];
}

const firstLine = (text: string | undefined) => text?.split("\n").find((line) => line.trim() !== "")?.trim();

function failureOf(element: XmlElement): string {
  const line = firstLine(element.attributes["message"]) ?? firstLine(element.text) ?? "no failure message";
  const type = element.attributes["type"];
  return type === undefined || type === "" || line.startsWith(type) ? line : `${type}: ${line}`;
}

/**
 * Reads a JUnit XML report: every test case of every suite, how it ended,
 * and its file among `files` (relative to `root`, where the runner ran).
 * A report that is not XML, or holds no suite, throws: the check then says it
 * did not run.
 */
export function readJUnit(tool: string, text: string, files: readonly string[], root: string): TestCase[] {
  let document: XmlElement;
  try {
    document = parseXml(text);
  } catch (error) {
    throw new Error(`${tool} did not write the JUnit XML report this check reads (${(error as Error).message}). It wrote: ${text.slice(0, PREVIEW_LENGTH) || "nothing"}`);
  }
  const top = document.children.find((element) => element.name === "testsuites" || element.name === "testsuite");
  if (top === undefined) throw new Error(`${tool}'s report is not a JUnit report: it has no <testsuites> or <testsuite>. It wrote: ${text.slice(0, PREVIEW_LENGTH)}`);
  const fileOf = fileResolver(files, rootsOf(root));
  const cases: TestCase[] = [];
  const walk = (element: XmlElement, suite: XmlElement | null) => {
    for (const child of element.children) {
      if (child.name === "testsuite") walk(child, child);
      else if (child.name === "testcase") {
        const named = child.attributes;
        const file =
          [named["file"], suite?.attributes["file"], named["classname"], suite?.attributes["name"], named["name"]].map(fileOf).find((found) => found !== null) ?? null;
        const name = named["name"] ?? "unnamed test";
        const seconds = named["time"] === undefined || Number.isNaN(Number(named["time"])) ? null : Number(named["time"]);
        const failed = child.children.find((part) => part.name === "failure" || part.name === "error");
        if (failed !== undefined) cases.push({ file, name, seconds, status: "failed", failure: failureOf(failed), wholeFile: file !== null && fileOf(name) === file });
        else cases.push({ file, name, seconds, status: child.children.some((part) => part.name === "skipped") ? "skipped" : "passed" });
      } else walk(child, suite);
    }
  };
  walk(document, null);
  return cases;
}

/** Which lines of each file ran, and how often: by path relative to the folder the runner ran in. */
export type LineCoverage = ReadonlyMap<string, ReadonlyMap<number, number>>;

const LCOV_LINE = /^([A-Z]+:|end_of_record$)/;

/**
 * Reads an LCOV report: per source file (`SF`), the hits of each line (`DA`).
 * Paths are made relative to `root`, where the runner ran; a file outside it
 * is left out. A relative path that names one of `files` (relative to
 * `root`) from a folder above it, as a runner given a root above the folder
 * it ran in writes it, is read as that file. A text that is not LCOV throws.
 */
export function readLcov(tool: string, text: string, root: string, files: readonly string[] = []): LineCoverage {
  const roots = rootsOf(root);
  const known = new Set(files);
  const fromAbove = readFromAbove(roots);
  const relativeFile = (plain: string) => fromAbove(plain).find((inside) => known.has(inside)) ?? plain;
  const coverage = new Map<string, Map<number, number>>();
  let lines: Map<number, number> | null = null;
  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (line === "") continue;
    if (!LCOV_LINE.test(line)) throw new Error(`${tool} did not write the LCOV report this check reads: line ${String(index + 1)} is "${line.slice(0, PREVIEW_LENGTH)}"`);
    if (line.startsWith("SF:")) {
      const named = line.slice(3).split("\\").join("/");
      const path = isAbsolute(named)
        ? roots.map((base) => relative(base, named).split("\\").join("/")).find((inside) => !inside.startsWith(".."))
        : relativeFile(named.replace(/^\.\//, ""));
      // A file outside the folder the runner ran in is not the project's.
      lines = path === undefined || path.startsWith("../") ? null : (coverage.get(path) ?? new Map<number, number>());
      if (path !== undefined && lines !== null) coverage.set(path, lines);
    } else if (line.startsWith("DA:") && lines !== null) {
      const [at, hits] = line.slice(3).split(",").map(Number);
      if (at !== undefined && hits !== undefined && !Number.isNaN(at) && !Number.isNaN(hits)) lines.set(at, (lines.get(at) ?? 0) + hits);
    } else if (line === "end_of_record") lines = null;
  }
  return coverage;
}
