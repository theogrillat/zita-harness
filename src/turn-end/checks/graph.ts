/**
 * The import graph: the walls between roles, checked on resolved paths, and
 * platform code shared too early. dependency-cruiser only reads the graph,
 * with no rule of the repo's; the walls come from the role map. It reads the
 * projects `.zita/stack.json` says are TypeScript, each on its own, with the
 * first compiler config the stack names for it (`typeConfig`), so its path
 * aliases resolve, and follows no import into the folders the stack says
 * packages are installed in. One reading serves FEA-1, FEA-6, ARC-1 and FEA-7.
 */
import { realpath, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { z } from "zod";
import { named, type Found, type TurnEndCheck } from "../findings.ts";
import type { Layout } from "../layout.ts";
import { readReport } from "../report.ts";
import type { Repo } from "../repo.ts";
import { inScanScope, type Toolbox } from "../toolbox.ts";
import { typeScriptOff } from "../../code-scans/stack.ts";
import type { Off } from "../findings.ts";
import { DEPENDENCY_CRUISER, locateBundled } from "../../tools.ts";
import { isUnread, type Role, type RoleMap } from "../../roles.ts";
import { installedFolders, notListed, typedProjects } from "../../stack.ts";

const CruiseSchema = z.looseObject({
  modules: z.array(
    z.looseObject({
      source: z.string(),
      dependencies: z.array(z.looseObject({ resolved: z.string() })),
    }),
  ),
});
/** The graph dependency-cruiser prints: each module and what it imports, by path. */
export type Graph = z.infer<typeof CruiseSchema>;

export function readGraph(text: string): Graph {
  return readReport("dependency-cruiser", text, CruiseSchema);
}

/**
 * The folders the stack says packages are installed in, as dependency-cruiser
 * meets them: from `base`, the folder holding `.zita/`, as listed, and as
 * the real path of one that is a link, since it reads the graph by real paths.
 */
async function installedPaths(base: string, installed: readonly string[]): Promise<string[]> {
  const paths = new Set(installed);
  for (const folder of installed) {
    const real = await realpath(join(base, folder)).catch(() => null);
    if (real !== null) paths.add(relative(base, real).split(sep).join("/"));
  }
  paths.delete("");
  return [...paths];
}

/**
 * How dependency-cruiser reads the code: no rules, type-only imports count,
 * and no import is followed into `installed`, the folders packages are
 * installed in (`installedPaths`). No file is left out by its name: the files
 * the role map says no check reads are taken out of the graph once it is read
 * (`withoutUnread`).
 */
function cruiseOptions(installed: readonly string[]) {
  const inside = installed.map((folder) => `^${folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(/|$)`);
  return {
    forbidden: [],
    options: {
      ...(inside.length === 0 ? {} : { doNotFollow: { path: inside } }),
      // A type import is still a dependency.
      tsPreCompilationDeps: true,
      enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "types", "default"] },
    },
  };
}

/** The root of each project the stack says is TypeScript, with the compiler config its imports resolve with, both relative to the base. */
function projectRoots(tools: Toolbox): { root: string; config: string }[] {
  const roots = new Map(tools.roles.projects.map((project) => [project.name, project.root]));
  return typedProjects(tools.stack, tools.roles).flatMap((project) => {
    const root = roots.get(project.name);
    const [config] = project.configs;
    return root === undefined || config === undefined ? [] : [{ root, config }];
  });
}

/** Reads the graph of every project once per check run. */
function graphs(tools: Toolbox): Promise<Graph[]> {
  return tools.once("dependency-cruiser", async () => {
    const cruiser = await locateBundled(DEPENDENCY_CRUISER, tools.packageRoot);
    if (cruiser === null) throw new Error("dependency-cruiser is missing from zita's dependencies");
    const config = join(tools.scratch, "dependency-cruiser.cjs");
    // Every project read lists its folders, or the checks are off (`unavailable`).
    const installed = await installedPaths(tools.base, installedFolders(tools.stack, tools.roles) ?? []);
    await writeFile(config, `module.exports = ${JSON.stringify(cruiseOptions(installed))};\n`);
    const read: Graph[] = [];
    for (const { root, config: typeConfig } of projectRoots(tools)) {
      const run = await tools.exec(
        process.execPath,
        [cruiser, root, "--config", config, "--ts-config", typeConfig, "--output-type", "json"],
        tools.base,
      );
      if (run.error !== undefined) throw new Error(`dependency-cruiser did not start: ${run.error}`);
      read.push(withoutUnread(readGraph(run.stdout.trim() === "" ? run.stderr : run.stdout), tools.roles));
    }
    return read;
  });
}

/** The graph without the files no check reads: no wall is judged from them, to them or through them. */
export function withoutUnread(graph: Graph, roles: RoleMap): Graph {
  if (roles.unread.length === 0) return graph;
  return {
    ...graph,
    modules: graph.modules
      .filter((module) => !isUnread(roles, module.source))
      .map((module) => ({ ...module, dependencies: module.dependencies.filter((dependency) => !isUnread(roles, dependency.resolved)) })),
  };
}

const not = (layout: Layout, path: string, ...roles: Role[]) => roles.every((role) => !layout.plays(path, role));
const playsAny = (layout: Layout, path: string, roles: readonly Role[]) => roles.some((role) => layout.plays(path, role));

/** Each import in the graph: who imports what. */
function edges(graph: Graph): { from: string; to: string }[] {
  return graph.modules.flatMap((module) => module.dependencies.map((dependency) => ({ from: module.source, to: dependency.resolved })));
}

/** Every module `from` reaches through its imports, itself left out. */
function reachableFrom(graph: Graph, from: string): Set<string> {
  const imports = new Map(graph.modules.map((module) => [module.source, module.dependencies.map((dependency) => dependency.resolved)]));
  const seen = new Set<string>();
  const queue = [...(imports.get(from) ?? [])];
  while (queue.length > 0) {
    const next = queue.shift()!;
    if (next === from || seen.has(next)) continue;
    seen.add(next);
    queue.push(...(imports.get(next) ?? []));
  }
  return seen;
}

/** A wall a finding reports: what was imported, why it may not be, and where to read how to fix it. */
function wall(file: string, to: string, message: string, fix: string): Found {
  return { blocking: true, subject: named(file, to), message: `imports ${to}: ${message}`, file, fix };
}

/** FEA-1: a feature is reached only through the registries, and never from another feature. */
export function featureWalls(graph: Graph, layout: Layout): Found[] {
  const fix = "feature-slices › Nothing reaches in";
  return edges(graph).flatMap(({ from, to }): Found[] => {
    if (!layout.plays(to, "feature")) return [];
    const source = layout.placeOf(from);
    const target = layout.placeOf(to);
    if (layout.plays(from, "feature")) {
      return source.project !== target.project || source.feature !== target.feature
        ? [wall(from, to, "a feature imports another feature. Code two features need moves out of them on its third use; until then each feature keeps its own", fix)]
        : [];
    }
    return layout.playsAnyRole(from) && !layout.plays(from, "registry")
      ? [wall(from, to, "only the registries may import a feature", fix)]
      : [];
  });
}

/** FEA-6: platform code imports only platform code. */
export function platformWalls(graph: Graph, layout: Layout): Found[] {
  return edges(graph).flatMap(({ from, to }) =>
    layout.plays(from, "platform") && layout.playsAnyRole(to) && !layout.plays(to, "platform")
      ? [wall(from, to, "platform code imports only platform code and outside packages", "feature-slices › Shared on the third use")]
      : [],
  );
}

/** What each inner role must never reach, directly or through another module, and what to read about it. */
const LAYERS: readonly { from: Role; above: readonly Role[]; message: string; fix: string }[] = [
  {
    from: "domain",
    above: ["action", "adapter", "registry", "edge"],
    message: "domain code reaches an action, adapter, entry point or registry, directly or through another module. The pure core takes values and returns values",
    fix: "functional-core › Values in, values out",
  },
  {
    from: "adapter",
    above: ["action", "registry", "edge"],
    message: "an adapter reaches an action, entry point or registry. It returns a value and lets the action decide",
    fix: "server-use-case › The request path",
  },
  {
    from: "action",
    above: ["registry", "edge"],
    message: "an action reaches an entry point or registry. The entry point calls the action, never the other way round",
    fix: "server-use-case › The request path",
  },
];

/** ARC-1: nothing below imports the registry, and inner layers never reach the layers above them. */
export function layerWalls(graph: Graph, layout: Layout): Found[] {
  const registry = edges(graph).flatMap(({ from, to }) =>
    layout.plays(to, "registry") && layout.playsAnyRole(from) && not(layout, from, "registry", "test")
      ? [wall(from, to, "the registry sits on top; nothing below imports it", "feature-slices › Wired in one place")]
      : [],
  );
  const layers = LAYERS.flatMap((layer) =>
    graph.modules
      .map((module) => module.source)
      .filter((from) => layout.plays(from, layer.from) && !layout.plays(from, "test"))
      .flatMap((from) => [...reachableFrom(graph, from)].filter((to) => playsAny(layout, to, layer.above)).map((to) => wall(from, to, layer.message, layer.fix))),
  );
  return [...registry, ...layers];
}

/** Platform code a feature could have kept: not an adapter, not the UI kit, not wire types, not a test. */
function couldLiveInAFeature(path: string, layout: Layout): boolean {
  return layout.plays(path, "platform") && not(layout, path, "test", "adapter", "ui-kit", "wire-types");
}

/** FEA-7: platform modules whose only consumer is one feature. Reported, never blocking. */
export function sharedTooEarly(graph: Graph, layout: Layout): Found[] {
  return graph.modules
    .map((module) => module.source)
    .filter((path) => couldLiveInAFeature(path, layout))
    .flatMap((path): Found[] => {
      const consumers = graph.modules
        .filter((module) => !layout.plays(module.source, "test") && module.dependencies.some((dependency) => dependency.resolved === path))
        .map((module) => (layout.plays(module.source, "feature") ? layout.placeOf(module.source).feature : null));
      const features = new Set(consumers);
      const [only] = features;
      return consumers.length > 0 && features.size === 1 && only !== undefined && only !== null
        ? [
            {
              blocking: false,
              subject: named(path, only),
              message: `only feature "${only}" uses this platform module. Code is shared on its third use; until then it lives in the feature`,
              file: path,
              fix: "feature-slices › Shared on the third use",
            },
          ]
        : [];
    });
}

/** The findings of every project's graph, each once: projects can read the same module. */
function acrossGraphs(read: readonly Graph[], layout: Layout, find: (graph: Graph, layout: Layout) => Found[]): Found[] {
  const seen = new Set<string>();
  return read.flatMap((graph) => find(graph, layout)).filter((found) => {
    const key = JSON.stringify([found.file, found.subject, found.message]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Off when the stack names no TypeScript project to read, or when one it
 * reads does not list its installed folders (every import into its packages
 * would be followed), with the setting to write; a missing dependency-cruiser
 * is a missing tool.
 */
async function unavailable(where: Pick<Toolbox, "packageRoot" | "stack" | "roles">): Promise<string | Off | null> {
  const off = typeScriptOff(where.stack, where.roles);
  if (off !== null) return { tag: off, reason: `the import graph is read in the projects .zita/stack.json says are TypeScript, and there is none: ${off}` };
  const unset = notListed(where.stack, "installed", typedProjects(where.stack, where.roles).map((project) => project.name));
  if (unset !== null) return unset;
  return (await locateBundled(DEPENDENCY_CRUISER, where.packageRoot)) === null ? "dependency-cruiser is missing from zita's dependencies. Reinstall zita" : null;
}

function graphCheck(id: string, roles: readonly Role[], find: (graph: Graph, layout: Layout) => Found[]): TurnEndCheck {
  return {
    id,
    roles,
    unavailable,
    async run(repo: Repo, layout: Layout, tools: Toolbox) {
      return inScanScope(acrossGraphs(await graphs(tools), layout, find), repo);
    },
  };
}

export const featureWallsCheck = graphCheck("FEA-1", ["feature"], featureWalls);
export const platformWallsCheck = graphCheck("FEA-6", ["platform"], platformWalls);
export const layerWallsCheck = graphCheck("ARC-1", [], layerWalls);
export const sharedTooEarlyCheck = graphCheck("FEA-7", ["platform", "feature"], sharedTooEarly);
