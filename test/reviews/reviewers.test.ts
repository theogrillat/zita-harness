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

it("runs no reviewer when the optional config does not exist", async () => {
  const directory = await temporaryDirectory();
  expect(await loadReviewers(directory)).toEqual([]);
});

it("rejects a reviewer with no check ID or an unknown one", async () => {
  const directory = await temporaryDirectory();
  const file = path.join(directory, "reviewers.json");
  const reviewer = { model: "current", prompt: "review", roles: ["domain"] };
  await writeFile(file, JSON.stringify({ reviewers: [reviewer] }));
  await expect(loadReviewers(directory)).rejects.toThrow("reviewers[0].checks");
  await writeFile(file, JSON.stringify({ reviewers: [{ ...reviewer, checks: [] }] }));
  await expect(loadReviewers(directory)).rejects.toThrow("reviewers[0].checks");
  await writeFile(file, JSON.stringify({ reviewers: [{ ...reviewer, checks: ["DAT-2", "XYZ-9"] }] }));
  await expect(loadReviewers(directory)).rejects.toThrow("reviewers[0].checks[1] XYZ-9 is not a zita check ID");
});

it("reports a non-missing unreadable config instead of falling back", async () => {
  const directory = await temporaryDirectory();
  const file = path.join(directory, "reviewers.json");
  await mkdir(file);
  await expect(loadReviewers(directory)).rejects.toThrow(file);
});

it("loads exactly the configured reviewers and honors an explicitly empty list", async () => {
  const directory = await temporaryDirectory();
  const file = path.join(directory, "reviewers.json");
  await writeFile(file, JSON.stringify({ reviewers: [] }));
  expect(await loadReviewers(directory)).toEqual([]);

  const configured: ReviewerConfig = {
    checks: ["DAT-2"],
    model: "provider/model",
    prompt: "Find material errors with file and line evidence",
    roles: ["domain", "action"],
    exceptRoles: ["test"],
  };
  await writeFile(file, JSON.stringify({ reviewers: [configured] }));
  expect(await loadReviewers(directory)).toEqual([configured]);
  const firstLoad = await loadReviewers(directory);
  const secondLoad = await loadReviewers(directory);
  expect(firstLoad.map(reviewerKey)).toEqual(secondLoad.map(reviewerKey));
});

it("rejects invalid JSON with the configuration path", async () => {
  const directory = await temporaryDirectory();
  const file = path.join(directory, "reviewers.json");
  await writeFile(file, "not JSON");
  await expect(loadReviewers(directory)).rejects.toThrow(file);
});

it.each([
  ["null", "configuration"],
  ["[]", "configuration"],
  ["{}", "reviewers"],
  ['{"reviewers":{}}', "reviewers"],
  ['{"reviewers":[],"retry":1}', "retry"],
  ['{"reviewers":[null]}', "reviewers[0]"],
  [
    '{"reviewers":[{"model":"current","prompt":"review","roles":["domain"],"timeout":1}]}',
    "reviewers[0].timeout",
  ],
  [
    '{"reviewers":[{"model":"","prompt":"review","roles":["domain"]}]}',
    "reviewers[0].model",
  ],
  [
    '{"reviewers":[{"model":"  ","prompt":"review","roles":["domain"]}]}',
    "reviewers[0].model",
  ],
  [
    '{"reviewers":[{"model":"current","prompt":"  ","roles":["domain"]}]}',
    "reviewers[0].prompt",
  ],
  [
    '{"reviewers":[{"model":"current","prompt":3,"roles":["domain"]}]}',
    "reviewers[0].prompt",
  ],
  [
    '{"reviewers":[{"model":"current","prompt":"review","roles":null}]}',
    "reviewers[0].roles",
  ],
  [
    '{"reviewers":[{"model":"current","prompt":"review","roles":[]}]}',
    "reviewers[0].roles",
  ],
  [
    '{"reviewers":[{"model":"current","prompt":"review","roles":["features"]}]}',
    "reviewers[0].roles[0] features is not a zita role",
  ],
  [
    '{"reviewers":[{"model":"current","prompt":"review","roles":["domain"],"exceptRoles":["src/**"]}]}',
    "reviewers[0].exceptRoles[0]",
  ],
  [
    '{"reviewers":[{"model":"current","prompt":"review","roles":["domain"],"include":["src/**"]}]}',
    "reviewers[0].include",
  ],
])(
  "rejects malformed config at the relevant field: %s",
  async (contents, field) => {
    const directory = await temporaryDirectory();
    const file = path.join(directory, "reviewers.json");
    await writeFile(file, contents);
    const loading = loadReviewers(directory);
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

it("accepts short reviewer names that label without changing identity", async () => {
  const directory = await temporaryDirectory();
  const file = path.join(directory, "reviewers.json");
  const named: ReviewerConfig = {
    checks: ["DAT-2"],
    name: "security",
    model: "provider/model",
    prompt: "Is it exploitable?",
    roles: ["edge"],
  };
  await writeFile(file, JSON.stringify({ reviewers: [named] }));
  expect(await loadReviewers(directory)).toEqual([named]);
  for (const name of ["", " padded ", "x".repeat(25), "bad\u{7}"]) {
    await writeFile(file, JSON.stringify({ reviewers: [{ ...named, name }] }));
    await expect(loadReviewers(directory)).rejects.toThrow(
      "reviewers[0].name must be 1-24 characters",
    );
  }
  const unnamed: ReviewerConfig = {
    checks: named.checks,
    model: named.model,
    prompt: named.prompt,
    roles: named.roles,
  };
  expect(reviewerKey(named)).toBe(reviewerKey(unnamed));
  expect(reviewerKey({ ...named, name: "renamed" })).toBe(reviewerKey(named));
  expect(reviewerLabel(named, "provider/model")).toBe("security");
  expect(reviewerLabel(unnamed, "openai/gpt-5")).toBe("gpt-5");
  expect(reviewerLabel(unnamed, "local")).toBe("local");
});
