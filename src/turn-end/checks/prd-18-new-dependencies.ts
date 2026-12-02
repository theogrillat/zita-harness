import { parse as parseToml } from "smol-toml";
import { z } from "zod";
import { named, type GitCheck } from "../findings.ts";

const ManifestSchema = z.looseObject({
  dependencies: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
});

/** A version that points inside the repo: a workspace package, not a new dependency. */
const LOCAL_VERSION = /^(workspace|file|link|portal):/;

/** The name a Python requirement starts with (PEP 508), before any extras, version or marker. */
const REQUIREMENT_NAME = /^\s*([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)/;
/** A Python requirement that points at a local path or file, not at an outside package. */
const LOCAL_REQUIREMENT = /@\s*(?:git\+)?file:/;

const PoetryTableSchema = z.record(z.string(), z.unknown()).default({});
const PyprojectSchema = z.looseObject({
  project: z
    .looseObject({
      name: z.string().optional(),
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
          name: z.string().optional(),
          dependencies: PoetryTableSchema,
          "dev-dependencies": PoetryTableSchema,
          group: z.record(z.string(), z.looseObject({ dependencies: PoetryTableSchema })).default({}),
        })
        .optional(),
    })
    .default({}),
});

/** Python package names compare case-blind, with runs of `-`, `_` and `.` the same (PEP 503). */
function pythonKey(name: string): string {
  return name.toLowerCase().replaceAll(/[-_.]+/g, "-");
}

/** The package a PEP 508 requirement names: none when it points at a local path. */
function requirementPackages(requirement: string): string[] {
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

/** The packages a `pyproject.toml` lists. The project itself, named in an extra that pulls in its other extras, is not one. */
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
  const own = [parsed.project.name, poetry?.name].flatMap((name) => (name === undefined ? [] : [pythonKey(name)]));
  return [
    ...requirements.flatMap(requirementPackages),
    ...(poetry === undefined
      ? []
      : [poetry.dependencies, ...Object.values(poetry.group).map((group) => group.dependencies), poetry["dev-dependencies"]].flatMap(poetryNames)),
  ].filter((name) => !own.includes(pythonKey(name)));
}

/** A requirements file's packages. Options (`-r`, `-e`, `--index-url`), paths and URLs are not packages. */
function requirementsNames(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, "").trim())
    .filter((line) => line !== "" && !line.startsWith("-") && !/^[./~]/.test(line) && !/^\w+\+?\w*:\/\//.test(line))
    .flatMap(requirementPackages);
}

/** A kind of manifest: which paths it is, how it lists its packages, and how two names are compared. */
interface ManifestKind {
  path: RegExp;
  /** Throws, or lists none, on a manifest it cannot read. */
  names(text: string): string[];
  key(name: string): string;
}

const MANIFESTS: readonly ManifestKind[] = [
  { path: /(^|\/)package\.json$/, names: packageJsonNames, key: (name) => name },
  { path: /(^|\/)pyproject\.toml$/, names: pyprojectNames, key: pythonKey },
  // `requirements.txt`, `requirements-dev.txt`, and the files of a `requirements/` folder.
  { path: /(^|\/)(requirements[^/]*|requirements\/[^/]+)\.txt$/, names: requirementsNames, key: pythonKey },
];

/**
 * The outside packages a manifest depends on, by the key they compare by,
 * each with the name it is written as. A manifest that is missing or does not
 * parse lists none: the install already fails loudly on it.
 */
function dependencies(kind: ManifestKind, manifest: string | null): Map<string, string> {
  if (manifest === null) return new Map();
  try {
    return new Map(kind.names(manifest).map((name) => [kind.key(name), name]));
  } catch {
    return new Map();
  }
}

/** Packages a change added to any `package.json`, `pyproject.toml` or requirements file. */
export const newDependenciesCheck: GitCheck = {
  id: "PRD-18",
  roles: [],
  run(repo) {
    return repo.changedFiles
      .map((file) => file.path)
      .flatMap((path) => {
        const kind = MANIFESTS.find((manifest) => manifest.path.test(path));
        if (kind === undefined) return [];
        const before = dependencies(kind, repo.readAtBase(path));
        return [...dependencies(kind, repo.read(path))]
          .filter(([key]) => !before.has(key))
          .map(([, name]) => ({
            blocking: false,
            subject: named(name),
            message: `new dependency ${name}. Say in the commit what it is for and why an installed package would not do`,
            file: path,
            fix: "outside-services › New dependencies are a decision",
          }));
      });
  },
};
