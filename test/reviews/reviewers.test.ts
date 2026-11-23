import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  loadReviewers,
  matchingReviewers,
  reviewerKey,
  reviewerLabel,
  roleNotMapped,
  type ReviewerConfig,
} from "../../src/reviews/reviewers.js";
import { coreText, REVIEWER_CORES, type ReviewerCore } from "../../src/reviewer-cores.js";
import { roleMap } from "../../src/roles.js";

const directories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(
    path.join(tmpdir(), "pair-programmer-reviewers-"),
  );
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

/** Two cores standing in for the ones zita ships. */
const cores: ReviewerCore[] = [
  {
    name: "states",
    title: "Only legal states",
    checks: [{ id: "DAT-2", section: "Only legal states" }],
    judges: "Flag a combination of fields the product forbids.",
    model: "provider/model",
    roles: ["domain", "action"],
    exceptRoles: ["test"],
  },
  {
    name: "names",
    title: "Names that say what it does",
    checks: [{ id: "DES-20", section: "Names that explain" }],
    judges: "Flag a name that does not say what the thing does.",
    model: "provider/other",
    roles: ["domain"],
    exceptRoles: [],
  },
];
const states: ReviewerConfig = {
  name: "states",
  checks: ["DAT-2"],
  model: "provider/model",
  prompt: coreText(cores[0]!),
  roles: ["domain", "action"],
  exceptRoles: ["test"],
};
const names: ReviewerConfig = {
  name: "names",
  checks: ["DES-20"],
  model: "provider/other",
  prompt: coreText(cores[1]!),
  roles: ["domain"],
  exceptRoles: [],
};

it("runs every reviewer zita ships, as shipped, when the repo has no reviewers.json", async () => {
  const directory = await temporaryDirectory();
  expect(await loadReviewers(directory, cores)).toEqual([states, names]);
  expect((await loadReviewers(directory)).map((reviewer) => reviewer.name)).toEqual(
    REVIEWER_CORES.map((core) => core.name),
  );
});

it("takes the repo's note, model and roles per reviewer, and keeps zita's for what it leaves out", async () => {
  const directory = await temporaryDirectory();
  const file = path.join(directory, "reviewers.json");
  await writeFile(
    file,
    JSON.stringify({
      reviewers: {
        states: { note: "  Here, states are tagged unions.\n", model: "current" },
        names: { roles: ["action"], exceptRoles: ["edge"] },
      },
    }),
  );
  expect(await loadReviewers(directory, cores)).toEqual([
    { ...states, note: "Here, states are tagged unions.", model: "current" },
    { ...names, roles: ["action"], exceptRoles: ["edge"] },
  ]);
  await writeFile(file, JSON.stringify({ reviewers: { names: { exceptRoles: ["test"] } } }));
  expect(await loadReviewers(directory, cores)).toEqual([states, { ...names, exceptRoles: ["test"] }]);
  await writeFile(file, JSON.stringify({ reviewers: {} }));
  expect(await loadReviewers(directory, cores)).toEqual([states, names]);
});

it("reports a non-missing unreadable config instead of falling back", async () => {
  const directory = await temporaryDirectory();
  const file = path.join(directory, "reviewers.json");
  await mkdir(file);
  await expect(loadReviewers(directory, cores)).rejects.toThrow(file);
});

it("rejects invalid JSON with the configuration path", async () => {
  const directory = await temporaryDirectory();
  const file = path.join(directory, "reviewers.json");
  await writeFile(file, "not JSON");
  await expect(loadReviewers(directory, cores)).rejects.toThrow(file);
});

it.each([
  ["null", "configuration"],
  ["[]", "configuration"],
  ["{}", "reviewers"],
  ['{"reviewers":[]}', "reviewers"],
  ['{"reviewers":{},"retry":1}', "retry"],
  ['{"reviewers":{"security":{"note":"x"}}}', "reviewers.security"],
  ['{"reviewers":{"states":null}}', "reviewers.states"],
  ['{"reviewers":{"states":{"prompt":"my own"}}}', "reviewers.states.prompt"],
  ['{"reviewers":{"states":{"checks":["DAT-5"]}}}', "reviewers.states.checks"],
  ['{"reviewers":{"states":{"include":["src/**"]}}}', "reviewers.states.include"],
  ['{"reviewers":{"states":{"note":"  "}}}', "reviewers.states.note"],
  ['{"reviewers":{"states":{"note":3}}}', "reviewers.states.note"],
  ['{"reviewers":{"states":{"model":""}}}', "reviewers.states.model"],
  ['{"reviewers":{"states":{"roles":[]}}}', "reviewers.states.roles"],
  ['{"reviewers":{"states":{"roles":null}}}', "reviewers.states.roles"],
  ['{"reviewers":{"states":{"roles":["features"]}}}', "reviewers.states.roles[0] features is not a zita role"],
  ['{"reviewers":{"states":{"exceptRoles":["src/**"]}}}', "reviewers.states.exceptRoles[0]"],
])(
  "rejects malformed config at the relevant field: %s",
  async (contents, field) => {
    const directory = await temporaryDirectory();
    const file = path.join(directory, "reviewers.json");
    await writeFile(file, contents);
    const loading = loadReviewers(directory, cores);
    await expect(loading).rejects.toThrow(file);
    await expect(loading).rejects.toThrow(field);
  },
);

/** One project at the base: TypeScript is domain code, `*.test.ts` is also a test, docs are platform code. */
const roles = roleMap("/repo", [
  {
    name: "app",
    root: ".",
    roles: {
      domain: { include: ["**/*.ts"], exclude: ["generated/**"] },
      test: { include: ["**/*.test.ts"], exclude: [] },
      platform: { include: ["docs/**/*.md"], exclude: [] },
    },
  },
]);

it("runs a reviewer on files that play one of its roles and none of its exceptions", () => {
  const source: ReviewerConfig = {
    checks: ["DAT-2"],
    model: "current",
    prompt: "source",
    roles: ["domain"],
    exceptRoles: ["test"],
  };
  const docs: ReviewerConfig = {
    checks: ["DAT-2"],
    model: "current",
    prompt: "docs",
    roles: ["platform", "edge"],
  };
  const reviewers = [source, docs];
  expect(matchingReviewers("index.ts", reviewers, roles)).toEqual([source]);
  expect(matchingReviewers("src/nested/file.ts", reviewers, roles)).toEqual([source]);
  expect(matchingReviewers(String.raw`src\nested\file.ts`, reviewers, roles)).toEqual([source]);
  expect(matchingReviewers("src/./nested/../file.ts", reviewers, roles)).toEqual([source]);
  expect(matchingReviewers("docs/guide.md", reviewers, roles)).toEqual([docs]);
  expect(matchingReviewers("src/file.test.ts", reviewers, roles)).toEqual([]);
  expect(matchingReviewers("generated/file.ts", reviewers, roles)).toEqual([]);
  expect(matchingReviewers("images/logo.png", reviewers, roles)).toEqual([]);
});

it("says a reviewer is off only when none of its roles is mapped", () => {
  const reviewer: ReviewerConfig = { checks: ["DAT-2"], model: "current", prompt: "p", roles: ["edge", "ui-kit"] };
  expect(roleNotMapped(reviewer, roles)).toBe(true);
  expect(roleNotMapped({ ...reviewer, roles: ["edge", "domain"] }, roles)).toBe(false);
  expect(matchingReviewers("src/file.ts", [reviewer], roles)).toEqual([]);
});

it.each([
  "",
  ".",
  "..",
  "../outside.ts",
  String.raw`..\outside.ts`,
  "src/../../outside.ts",
  "/outside/file.ts",
  "C:outside.ts",
  String.raw`C:\private\file.ts`,
  String.raw`\\server\share\file.ts`,
  `src/${String.fromCodePoint(0)}file.ts`,
])(
  "never matches a path outside the project or an invalid file: %s",
  (file) => {
    expect(
      matchingReviewers(
        file,
        [{ checks: ["DAT-2"], model: "current", prompt: "all", roles: ["domain"] }],
        roleMap("/repo", [{ name: "all", root: ".", roles: { domain: { include: ["**/*"], exclude: [] } } }]),
      ),
    ).toEqual([]);
  },
);

it("uses semantic reviewer identity regardless of pattern order", () => {
  const first: ReviewerConfig = {
    checks: ["DAT-2"],
    model: "current",
    prompt: "Check correctness",
    roles: ["domain", "action"],
    exceptRoles: ["test", "edge"],
  };
  const same: ReviewerConfig = {
    ...first,
    roles: first.roles.toReversed(),
    exceptRoles: first.exceptRoles?.toReversed(),
  };
  const changed: ReviewerConfig = { ...first, prompt: "Check security" };
  const key = reviewerKey(first);
  expect(key).toBe(reviewerKey(same));
  expect(key).not.toBe(reviewerKey(changed));
  expect(key).not.toBe(reviewerKey({ ...first, model: "other/model" }));
  expect(key).not.toBe(reviewerKey({ ...first, roles: ["domain"] }));
  expect(key).not.toBe(reviewerKey({ ...first, exceptRoles: [] }));
});

it("labels a reviewer by its name, which is not part of its identity", () => {
  const unnamed: ReviewerConfig = {
    checks: states.checks,
    model: states.model,
    prompt: states.prompt,
    roles: states.roles,
  };
  expect(reviewerKey({ ...states, exceptRoles: undefined })).toBe(reviewerKey(unnamed));
  expect(reviewerKey({ ...states, name: "renamed" })).toBe(reviewerKey(states));
  expect(reviewerKey({ ...states, note: "a note" })).not.toBe(reviewerKey(states));
  expect(reviewerLabel(states, "provider/model")).toBe("states");
  expect(reviewerLabel(unnamed, "openai/gpt-5")).toBe("gpt-5");
  expect(reviewerLabel(unnamed, "local")).toBe("local");
});
