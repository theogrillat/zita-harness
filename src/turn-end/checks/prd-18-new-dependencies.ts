import { parse as parseToml } from "smol-toml";
import { z } from "zod";
import type { GitCheck } from "../findings.ts";

const ManifestSchema = z.looseObject({
  dependencies: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
});

/** A version that points inside the repo: a workspace package, not a new dependency. */
const LOCAL_VERSION = /^(workspace|file|link|portal):/;

/** The name a Python requirement starts with (PEP 508), before any extras, version or marker. */
const REQUIREMENT_NAME = /^\s*([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)/;
/** A Python requirement that points at a local path or file, not at an outside package. */
const LOCAL_REQUIREMENT = /@\s*file:/;

const PoetryTableSchema = z.record(z.string(), z.unknown()).default({});
const PyprojectSchema = z.looseObject({
  project: z
    .looseObject({
      dependencies: z.array(z.string()).default([]),
      "optional-dependencies": z.record(z.string(), z.array(z.string())).default({}),
    })
    .default({ dependencies: [], "optional-dependencies": {} }),
  // PEP 735: a group lists requirements, or tables that include another group.
  "dependency-groups": z.record(z.string(), z.array(z.unknown())).default({}),
  tool: z
    .looseObject({
      poetry: z
        .looseObject({
          dependencies: PoetryTableSchema,
          "dev-dependencies": PoetryTableSchema,
          group: z.record(z.string(), z.looseObject({ dependencies: PoetryTableSchema })).default({}),
        })
        .optional(),
    })
    .default({}),
});

/** The kind of manifest a path is, by its name. */
type ManifestKind = "package.json" | "pyproject.toml" | "requirements";

function manifestKind(path: string): ManifestKind | null {
  if (/(^|\/)package\.json$/.test(path)) return "package.json";
  if (/(^|\/)pyproject\.toml$/.test(path)) return "pyproject.toml";
  if (/(^|\/)requirements[^/]*\.txt$/.test(path)) return "requirements";
  return null;
}

/** Python package names compare case-blind, with runs of `-`, `_` and `.` the same (PEP 503). */
function pythonKey(name: string): string {
  return name.toLowerCase().replaceAll(/[-_.]+/g, "-");
}

/** The package a PEP 508 requirement names, or none when it points at a local path. */
function requirementName(requirement: string): string[] {
  if (LOCAL_REQUIREMENT.test(requirement)) return [];
  const name = REQUIREMENT_NAME.exec(requirement)?.[1];
  return name === undefined ? [] : [name];
}

function packageJsonNames(text: string): string[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const parsed = ManifestSchema.parse(json);
  return Object.entries({ ...parsed.dependencies, ...parsed.devDependencies })
    .filter(([, version]) => !LOCAL_VERSION.test(version))
    .map(([name]) => name);
}

/** A Poetry table's outside packages: `python` is the interpreter, and a `path` entry is local. */
function poetryNames(table: Record<string, unknown>): string[] {
  return Object.entries(table)
    .filter(([name, spec]) => name !== "python" && !(typeof spec === "object" && spec !== null && "path" in spec))
    .map(([name]) => name);
}

function pyprojectNames(text: string): string[] {
  const parsed = PyprojectSchema.parse(parseToml(text));
  const poetry = parsed.tool.poetry;
  const requirements = [
    ...parsed.project.dependencies,
    ...Object.values(parsed.project["optional-dependencies"]).flat(),
    ...Object.values(parsed["dependency-groups"])
      .flat()
      .filter((entry) => typeof entry === "string"),
  ];
  return [
    ...requirements.flatMap(requirementName),
    ...(poetry === undefined
      ? []
      : [poetry.dependencies, ...Object.values(poetry.group).map((group) => group.dependencies), poetry["dev-dependencies"]].flatMap(poetryNames)),
  ];
}

/** A requirements file's packages. Options (`-r`, `-e`, `--index-url`) and paths are not packages. */
function requirementsNames(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, "").trim())
    .filter((line) => line !== "" && !line.startsWith("-") && !/^[./~]/.test(line) && !/^\w+\+?\w*:\/\//.test(line))
    .flatMap(requirementName);
}

/** How each kind of manifest lists its packages. Each reader throws on a manifest it cannot read. */
const READERS: Readonly<Record<ManifestKind, (text: string) => string[]>> = {
  "package.json": packageJsonNames,
  "pyproject.toml": pyprojectNames,
  requirements: requirementsNames,
};

/** The key a dependency is compared by, for each kind of manifest. */
function keyOf(kind: ManifestKind, name: string): string {
  return kind === "package.json" ? name : pythonKey(name);
}

/**
 * The outside packages a manifest depends on. A manifest that is missing or
 * does not parse lists none: the install already fails loudly on it.
 */
function dependencyNames(kind: ManifestKind, manifest: string | null): string[] {
  if (manifest === null) return [];
  try {
    const names = READERS[kind](manifest);
    return [...new Map(names.map((name) => [keyOf(kind, name), name])).values()];
  } catch {
    return [];
  }
}

/** Packages a change added to any `package.json`, `pyproject.toml` or `requirements*.txt`. */
export const newDependenciesCheck: GitCheck = {
  id: "PRD-18",
  roles: [],
  run(repo) {
    return repo.changedFiles
      .map((file) => file.path)
      .flatMap((path) => {
        const kind = manifestKind(path);
        if (kind === null) return [];
        const before = new Set(dependencyNames(kind, repo.readAtBase(path)).map((name) => keyOf(kind, name)));
        return dependencyNames(kind, repo.read(path))
          .filter((name) => !before.has(keyOf(kind, name)))
          .map((name) => ({
            blocking: false,
            message: `new dependency ${name}. Say in the commit what it is for and why an installed package would not do`,
            file: path,
            fix: "outside-services › New dependencies are a decision",
          }));
      });
  },
};
