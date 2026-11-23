/**
 * The lint engine zita brings: Biome, through its WebAssembly workspace.
 *
 * The workspace reads files only from an in-memory file system that zita
 * fills, so Biome never reads the repo's own configuration (`biome.json`,
 * nested configurations, ignore files): it runs with the configuration zita
 * builds, and nothing else. The formatter and the assists are off, and only
 * lint diagnostics are pulled, so nothing about formatting comes out.
 *
 * This module holds no state of its own: the per-edit worker
 * (`lint-worker.ts`) keeps a project open, and the lint reader uses
 * `ruleGroup` to check a mapping before anything runs.
 */
import { MemoryFileSystem, Workspace } from "@biomejs/wasm-nodejs";

/** Biome's rule groups. A lint rule belongs to exactly one. */
export const LINT_GROUPS = ["a11y", "complexity", "correctness", "nursery", "performance", "security", "style", "suspicious"] as const;
export type LintGroup = (typeof LINT_GROUPS)[number];

/** One Biome rule to run, with its options. */
export interface EnabledRule {
  group: LintGroup;
  name: string;
  /** The rule's own options, as Biome takes them; `undefined` for its defaults. */
  options: Readonly<Record<string, unknown>> | undefined;
}

/** One lint diagnostic, placed in the file it was pulled for. */
export interface LintDiagnostic {
  /** The rule, as `group/name`. */
  rule: string;
  /** 1-based. */
  line: number;
  /** Text from the first line of the diagnostic's span. */
  quote: string;
  message: string;
}

type Configuration = Parameters<Workspace["updateSettings"]>[0]["configuration"];
type ProjectKey = ReturnType<Workspace["openProject"]>["projectKey"];

const MAX_QUOTE = 240;

/**
 * The whole configuration Biome runs with: the given rules at `error`, every
 * other rule off, no formatter, no assists, no version control, no file
 * filter beyond what zita puts in the project.
 */
export function biomeConfiguration(rules: readonly EnabledRule[]): Configuration {
  const groups: Record<string, Record<string, unknown>> = {};
  for (const rule of rules) {
    groups[rule.group] = {
      ...groups[rule.group],
      [rule.name]: rule.options === undefined ? "error" : { level: "error", options: rule.options },
    };
  }
  // SAFETY: Biome checks the shape itself in `updateSettings`; `ruleGroup` has run every rule through it.
  return {
    root: true,
    vcs: { enabled: false },
    files: { ignoreUnknown: true },
    formatter: { enabled: false },
    assist: { enabled: false },
    linter: { enabled: true, rules: { preset: "none", ...groups } },
  } as unknown as Configuration;
}

let checker: { workspace: Workspace; projectKey: ProjectKey } | undefined;

/** A workspace with an empty project, used only to check rules against Biome. */
function checkingWorkspace(): { workspace: Workspace; projectKey: ProjectKey } {
  if (checker === undefined) {
    const workspace = Workspace.withFileSystem(new MemoryFileSystem());
    const { projectKey } = workspace.openProject({ path: "/zita-lint-check", openUninitialized: true });
    checker = { workspace, projectKey };
  }
  return checker;
}

function accepts(rule: EnabledRule): boolean {
  const { workspace, projectKey } = checkingWorkspace();
  try {
    workspace.updateSettings({ projectKey, configuration: biomeConfiguration([rule]) });
    return true;
  } catch {
    return false;
  }
}

/**
 * The group Biome files the rule `name` under, or why it cannot run: Biome
 * has no such rule, or does not take its options.
 */
export function ruleGroup(name: string, options: EnabledRule["options"]): { group: LintGroup } | { problem: string } {
  const group = LINT_GROUPS.find((candidate) => accepts({ group: candidate, name, options: undefined }));
  if (group === undefined) return { problem: `Biome has no lint rule named ${name}` };
  if (options !== undefined && !accepts({ group, name, options }))
    return { problem: `Biome does not take these options for ${name}: ${JSON.stringify(options)}` };
  return { group };
}

/** The 1-based line holding byte `offset` of `source`, and the text of the span from there to the end of that line or of `end`. */
function place(source: Buffer, offset: number, end: number): { line: number; quote: string } {
  const before = source.subarray(0, offset).toString("utf8");
  const line = before.split("\n").length;
  const lineEnd = source.indexOf(0x0a, offset);
  const stop = Math.min(end, lineEnd === -1 ? source.length : lineEnd);
  let quote = source.subarray(offset, Math.max(offset, stop)).toString("utf8").trim();
  if (quote.length === 0) {
    const start = before.lastIndexOf("\n") + 1;
    quote = (before.slice(start) + source.subarray(offset, lineEnd === -1 ? source.length : lineEnd).toString("utf8")).trim();
  }
  return { line, quote: quote.slice(0, MAX_QUOTE) };
}

/**
 * One Biome project held in memory: the repo's source files, scanned so that
 * rules which follow imports and types can see across files. Paths are
 * absolute and real.
 */
export class BiomeProject {
  private readonly files = new MemoryFileSystem();
  private readonly workspace = Workspace.withFileSystem(this.files);
  private readonly projectKey: ProjectKey;

  constructor(root: string, rules: readonly EnabledRule[], sources: Iterable<[path: string, content: Uint8Array]>) {
    for (const [path, content] of sources) this.files.insert(path, content);
    this.projectKey = this.workspace.openProject({ path: root, openUninitialized: true }).projectKey;
    this.workspace.updateSettings({
      projectKey: this.projectKey,
      configuration: biomeConfiguration(rules),
      workspaceDirectory: root,
      moduleGraphResolutionKind: "modulesAndTypes",
    });
    this.workspace.scanProject({ projectKey: this.projectKey, scanKind: "project", force: false, watch: false });
  }

  /** Puts `content` at `path`, or takes the file out when it is `null`, and updates what the other files see of it. */
  update(path: string, content: Uint8Array | null): void {
    const { projectKey, workspace } = this;
    try {
      if (content === null) {
        this.files.remove(path);
        workspace.updateModuleGraph({ projectKey, path, updateKind: "remove" });
        return;
      }
      this.files.insert(path, content);
      // Opening the file is what makes Biome read it again into the module graph.
      workspace.openFile({ projectKey, path, content: { type: "fromServer" } });
      workspace.closeFile({ projectKey, path });
    } catch {
      // A file Biome does not read (an unknown kind) has no place in the module graph.
    }
  }

  /** The lint diagnostics for `path`, whose content is `source`. */
  lint(path: string, source: Buffer): LintDiagnostic[] {
    this.update(path, source);
    const { projectKey, workspace } = this;
    workspace.openFile({ projectKey, path, content: { type: "fromServer" } });
    try {
      const result = workspace.pullDiagnostics({ projectKey, path, categories: ["lint"], maxDiagnostics: 1000 });
      return result.diagnostics.flatMap((diagnostic) => {
        const category = diagnostic.category ?? "";
        const span = diagnostic.location.span;
        if (!category.startsWith("lint/") || span === undefined) return [];
        return [{ rule: category.slice("lint/".length), message: diagnostic.description, ...place(source, span[0], span[1]) }];
      });
    } finally {
      workspace.closeFile({ projectKey, path });
    }
  }
}
