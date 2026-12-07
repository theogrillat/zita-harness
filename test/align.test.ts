import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ALIGN_SKILL_FILE, APPLIED_COMMAND, CLI_FILE, ROLES_COMMAND, STACK_COMMAND, STATUSES_COMMAND, TEST_RULES_COMMAND } from "../src/align.ts";
import { CHECKS } from "../src/checks.ts";
import zita, { OPENED_MESSAGE } from "../src/index.ts";
import { checkTools, describeTools, type Machine } from "../src/machine.ts";
import { GENERATED_END, GENERATED_START, INITIAL_NOTES, notesOf } from "../src/onboarding.ts";
import { SKILLS } from "../src/skills.ts";
import { emptyStack, UNSET_PROJECT } from "../src/stack.ts";
import { allApplied, loadExtension, makeContext, makeDir, makeRepo, write, writeRoles } from "./helpers.ts";
import { mapOf } from "./turn-end/fake-repo.ts";

const OTHER_SKILLS = SKILLS.map((skill) => skill.name).filter((name) => name !== "choose-the-right-state");

let home: string;
const savedHome = process.env["ZITA_HOME"];
beforeEach(() => {
  home = makeDir("zita-home-");
  process.env["ZITA_HOME"] = home;
});
afterEach(() => {
  if (savedHome === undefined) delete process.env["ZITA_HOME"];
  else process.env["ZITA_HOME"] = savedHome;
});

const onboardingOf = (root: string) => readFileSync(join(root, ".zita/onboarding.md"), "utf8");

/** The generated part of a file, between the markers. */
const generatedOf = (text: string) => text.slice(text.indexOf(GENERATED_START), text.indexOf(GENERATED_END) + GENERATED_END.length);

function activeRepo(): string {
  const root = makeRepo();
  write(root, ".zita/zita.json", '{"version":1}\n');
  return root;
}

async function runZita(root: string, args: string, sessionId = "session-1") {
  const extension = loadExtension(zita);
  const ctx = makeContext(root, sessionId);
  await extension.commands.get("zita")!(args, ctx);
  return { ...extension, ctx };
}

/**
 * A manifest with known counts: 3 applied, 2 pending (one with no reason), 1
 * not-applicable, one unknown ID, the rest no status; the first ID is made
 * blocking and the second not.
 */
function writeFixtureManifest(root: string): void {
  const [a, b, c, d, e, f] = CHECKS.map((check) => check.id);
  write(
    root,
    ".zita/checks.json",
    JSON.stringify({
      checks: {
        [a!]: { status: "applied", blocking: true },
        [b!]: { status: "applied", blocking: false },
        [c!]: { status: "applied" },
        [d!]: { status: "pending", reason: "not in place yet" },
        [e!]: { status: "pending" },
        [f!]: { status: "not-applicable", reason: "no such thing here" },
        "XYZ-1": { status: "applied" },
      },
    }),
  );
}

describe("/zita align-harness", () => {
  test("creates .zita/ at the git root when there is none, with zita.json and onboarding.md, then starts the skill", async () => {
    const root = makeRepo();
    write(root, "src/app.ts", "export {};\n");
    const { ctx, sent } = await runZita(join(root, "src"), "align-harness");

    expect(JSON.parse(readFileSync(join(root, ".zita/zita.json"), "utf8"))).toEqual({ version: 1 });
    expect(ctx.notifications).toEqual([
      {
        message: `Created ${join(root, ".zita")} with zita.json and onboarding.md. Run /reload once the alignment is done to turn zita on in this session.`,
        level: "info",
      },
      { message: OPENED_MESSAGE, level: "warning" },
    ]);
    const text = onboardingOf(root);
    expect(text.startsWith(`# zita onboarding\n\n${GENERATED_START}\n`)).toBe(true);
    expect(text.endsWith(`${GENERATED_END}\n\n${INITIAL_NOTES}`)).toBe(true);
    expect(text).toContain("- Check statuses: not started: checks.json is missing");
    expect(text).toContain(`- no status: ${String(CHECKS.length)}`);
    expect(sent).toHaveLength(1);
  });

  test("starts the skill with its text, the tool check and the file as it is now", async () => {
    const root = activeRepo();
    const { sent } = await runZita(root, "align-harness");
    const prompt = sent[0]!.content as string;
    const skill = readFileSync(ALIGN_SKILL_FILE, "utf8");

    expect(prompt).toMatch(new RegExp(`^<skill name="align-harness" location="${ALIGN_SKILL_FILE}">\\nReferences are relative to `));
    expect(prompt).toContain(skill.slice(skill.indexOf("# Align the harness")).trim());
    expect(prompt).not.toContain("disable-model-invocation");
    expect(prompt).toContain("</skill>\n\nStart the alignment of this repo.\n\n## Tool check\n\n");
    expect(prompt).toMatch(/Missing \(\d+\):|Nothing is missing\./);
    expect(prompt).toContain(`## ${join(root, ".zita/onboarding.md")}, as it is now\n\n~~~~markdown\n${onboardingOf(root).trimEnd()}\n~~~~`);
  });

  test("gives the skill the command that previews a role map, pointing at the built zita", async () => {
    const root = activeRepo();
    const { sent } = await runZita(root, "align-harness");
    const prompt = sent[0]!.content as string;
    expect(ROLES_COMMAND).toBe(`${JSON.stringify(process.execPath)} ${JSON.stringify(CLI_FILE)} roles`);
    expect(CLI_FILE.endsWith(join("dist", "cli.js"))).toBe(true);
    expect(existsSync(CLI_FILE)).toBe(true);
    expect(prompt).toContain(`## The role-map preview\n\n`);
    expect(prompt).toContain("```sh\n" + `${ROLES_COMMAND} <map.json>` + "\n```");
  });

  test("gives the skill the command that previews a stack, pointing at the built zita, and the skill has a stack stage between the role map and the statuses", async () => {
    const root = activeRepo();
    const { sent } = await runZita(root, "align-harness");
    const prompt = sent[0]!.content as string;
    expect(STACK_COMMAND).toBe(`${JSON.stringify(process.execPath)} ${JSON.stringify(CLI_FILE)} stack`);
    expect(prompt).toContain("## The stack preview\n\n");
    expect(prompt).toContain("```sh\n" + `${STACK_COMMAND} <stack.json>` + "\n```");
    const stages = [...prompt.matchAll(/^## (Stage \d: .+)$/gm)].map((match) => match[1]);
    expect(stages).toEqual(["Stage 1: the role map", "Stage 2: the stack", "Stage 3: the check statuses", "Stage 4: applied text and rules"]);
  });

  test("gives the skill the command that previews check statuses, pointing at the built zita", async () => {
    const root = activeRepo();
    const { sent } = await runZita(root, "align-harness");
    const prompt = sent[0]!.content as string;
    expect(STATUSES_COMMAND).toBe(`${JSON.stringify(process.execPath)} ${JSON.stringify(CLI_FILE)} statuses`);
    expect(prompt).toContain("## The check-status preview\n\n");
    expect(prompt).toContain("```sh\n" + `${STATUSES_COMMAND} <checks.json>` + "\n```");
  });

  test("gives the skill the command that previews a skill's applied part, and the fixture command, pointing at the built zita", async () => {
    const root = activeRepo();
    const { sent } = await runZita(root, "align-harness");
    const prompt = sent[0]!.content as string;
    expect(APPLIED_COMMAND).toBe(`${JSON.stringify(process.execPath)} ${JSON.stringify(CLI_FILE)} applied`);
    expect(TEST_RULES_COMMAND).toBe(`${JSON.stringify(process.execPath)} ${JSON.stringify(CLI_FILE)} test-rules`);
    expect(prompt).toContain("## The applied-part preview\n\n");
    expect(prompt).toContain("```sh\n" + `${APPLIED_COMMAND} <skill> <proposal-dir>` + "\n```");
    expect(prompt).toContain("## The fixture command\n\n");
    expect(prompt).toContain("```sh\n" + TEST_RULES_COMMAND + "\n```");
    expect(prompt).toContain("## Stage 4: applied text and rules");
  });

  test("the skill proposes applied for a check the repo goes against, and its last stage asks the developer to type /zita baseline", async () => {
    const root = activeRepo();
    const { sent } = await runZita(root, "align-harness");
    const prompt = sent[0]!.content as string;
    const skill = prompt.slice(0, prompt.indexOf("</skill>"));

    // Old code never keeps a check pending: the two status stages say so, and the old pending reason is gone.
    expect(skill).toContain("Never propose `pending` because the repo goes against a check");
    expect(skill).toContain("`applied` when something enforces the ID here and can run, whether or not the repo goes against it today");
    // The reason an earlier zita had the skill write for such a check must not come back, through a merge for example.
    expect(skill).not.toContain("the repo goes against the paradigm: <what, where>");

    // The baseline is the last stage: after the applied text and rules, with nothing but how the skill works after it.
    const stages = [...skill.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
    expect(stages.slice(-2)).toEqual(["Last: the baseline", "How you work"]);
    const last = skill.slice(skill.indexOf("## Last: the baseline"), skill.indexOf("## How you work"));
    expect(last).toContain("ask the developer to type `/zita baseline`");
    // The note is written before the turn ends, since the developer types the command after it.
    expect(last.indexOf("note it in `onboarding.md`")).toBeGreaterThan(-1);
    expect(last.indexOf("note it in `onboarding.md`")).toBeLessThan(last.indexOf("Then stop and wait"));
  });

  test("the applied-text stage shows each skill whose applied file is written, at the end of the turn", async () => {
    const root = activeRepo();
    const { commands, emit } = loadExtension(zita);
    const ctx = makeContext(root);
    await commands.get("zita")!("align-harness", ctx);
    expect(onboardingOf(root)).toContain(`- Applied text: not started: 0 of ${String(SKILLS.length)} skills have an applied file`);

    write(root, ".zita/skills/functional-core.md", "Rules live in the domain folders.\n");
    await emit("turn_end", { type: "turn_end" }, ctx);
    const text = onboardingOf(root);
    expect(text).toContain(`- Applied text: in progress: 1 of ${String(SKILLS.length)} skills have an applied file`);
    expect(text).toContain("With an applied file (1): functional-core");
    expect(text).toContain(`Without one (${String(SKILLS.length - 1)}): `);
  });

  test("the role-map stage shows done once the agreed map is written, at the end of the turn", async () => {
    const root = activeRepo();
    const { commands, emit } = loadExtension(zita);
    const ctx = makeContext(root);
    await commands.get("zita")!("align-harness", ctx);
    expect(onboardingOf(root)).toContain("- Role map: not started: roles.json is missing");

    writeRoles(root, [
      { name: "backend", root: "backend", roles: { feature: { include: ["<feature>/**"], exclude: ["config/**"] }, test: { include: ["**/*.test.ts"] } } },
    ]);
    await emit("turn_end", { type: "turn_end" }, ctx);
    expect(onboardingOf(root)).toContain(
      "- Role map: done: 1 project, 2 of 11 roles mapped (not mapped: registry, core, platform, action, adapter, domain, edge, wire-types, ui-kit)",
    );
  });

  test("checks each test command .zita/stack.json gives, and says what to set when it gives none", async () => {
    const root = activeRepo();
    writeRoles(root, [{ name: "api", root: "apps/api", roles: { test: { include: ["**/*.test.ts"] } } }]);
    const none = (await runZita(root, "align-harness")).sent[0]!.content as string;
    expect(none).toContain(
      "- test command: not set in .zita/stack.json: projects.<project>.tests (run the stack stage of /zita align-harness), so zita runs no tests. Install: write it in .zita/stack.json",
    );

    write(root, ".zita/stack.json", JSON.stringify({ version: 1, projects: { api: { tests: { command: ["./run-tests", "--junit={junit}"] } } } }));
    const prompt = (await runZita(root, "align-harness", "session-2")).sent[0]!.content as string;
    expect(prompt).toContain(
      `- tests.command of api: the test command of api: its program ./run-tests is not found at ${join(root, "apps/api/run-tests")}. Install: install it, or fix it in .zita/stack.json`,
    );
  });

  test("a second run starts from the file: the notes the skill wrote are in the message", async () => {
    const root = activeRepo();
    await runZita(root, "align-harness");
    const notes = "## Decisions\n\n- The backend and the frontend are two projects.\n\n## Next steps\n\n- Map the frontend's roles.\n";
    write(root, ".zita/onboarding.md", onboardingOf(root).replace(INITIAL_NOTES, notes));

    const { sent } = await runZita(root, "align-harness", "session-2");
    const prompt = sent[0]!.content as string;
    expect(prompt).toContain("- The backend and the frontend are two projects.");
    expect(prompt).toContain("- Map the frontend's roles.");
    expect(notesOf(onboardingOf(root))).toContain(notes);
  });

  test("starts on an invalid zita.json and leaves it for the skill to fix", async () => {
    const root = makeRepo();
    write(root, ".zita/zita.json", '{"version":2}\n');
    const { sent, ctx } = await runZita(root, "align-harness");
    expect(sent).toHaveLength(1);
    expect(ctx.notifications).toEqual([{ message: OPENED_MESSAGE, level: "warning" }]);
    expect(readFileSync(join(root, ".zita/zita.json"), "utf8")).toBe('{"version":2}\n');
  });
});

describe("onboarding.md", () => {
  test("shows the counts of the repo's manifest and applied files", async () => {
    const root = activeRepo();
    writeFixtureManifest(root);
    writeRoles(root);
    write(root, ".zita/skills/choose-the-right-state.md", "Applied text.\n");
    await runZita(root, "onboarding");
    const [a, b] = CHECKS.map((check) => check.id);

    expect(generatedOf(onboardingOf(root))).toBe(
      [
        GENERATED_START,
        "",
        "## Where the setup is",
        "",
        "### Stages",
        "",
        "- Role map: done: 1 project, 2 of 11 roles mapped (not mapped: feature, registry, core, platform, action, adapter, edge, wire-types, ui-kit)",
        "- The stack: not started: stack.json is missing",
        `- Check statuses: not done: ${String(CHECKS.length - 6)} IDs have no status, 2 other flags`,
        `- Applied text: in progress: 1 of ${String(SKILLS.length)} skills have an applied file`,
        "",
        "### Check IDs by status",
        "",
        `${String(CHECKS.length)} check IDs:`,
        "",
        "- applied: 3",
        "- pending: 2",
        "- not-applicable: 1",
        `- no status: ${String(CHECKS.length - 6)}`,
        "",
        `${String(CHECKS.length - 6 + 2)} flags in checks.json; \`/zita status\` lists them.`,
        "",
        "### Skills",
        "",
        "With an applied file (1): choose-the-right-state",
        "",
        `Without one (${String(OTHER_SKILLS.length)}): ${OTHER_SKILLS.join(", ")}`,
        "",
        "### Overrides",
        "",
        "Blocking overridden for 2 check IDs:",
        "",
        `- ${a!}: blocks`,
        `- ${b!}: does not block`,
        "",
        "No threshold overridden.",
        "",
        GENERATED_END,
      ].join("\n"),
    );
  });

  test("shows the stack stage: not done while a project has no entry or a TypeScript one no typeConfig, or an entry is ignored; done otherwise, with what is left out", async () => {
    const root = activeRepo();
    writeRoles(root, [
      { name: "web", root: "web", roles: { domain: { include: ["src/**"] } } },
      { name: "api", root: "api", roles: { domain: { include: ["app/**"] } } },
    ]);
    const stage = async (stack: unknown) => {
      write(root, ".zita/stack.json", typeof stack === "string" ? stack : JSON.stringify(stack));
      await runZita(root, "onboarding");
      return onboardingOf(root).split("\n").find((line) => line.startsWith("- The stack: "));
    };

    expect(await stage("{ nope")).toMatch(/^- The stack: not done: stack\.json is invalid \(not valid JSON/);
    expect(await stage({ version: 1, projects: { web: { language: "typescript" } } })).toBe("- The stack: not done: not set: projects.web.typeConfig, projects.api.language");
    expect(await stage({ version: 1, projects: { web: { language: "typescript", typeConfig: "tsconfig.json" }, api: { language: "python", runner: "pytest" } } })).toBe(
      "- The stack: not done: 1 entry flagged and ignored",
    );
    const web = { language: "typescript", typeConfig: "tsconfig.json", tests: { command: ["bin/test", "{junit}"] } };
    expect(await stage({ version: 1, projects: { web: { ...web, manifests: [], installed: [] }, api: { language: "python", manifests: [], installed: [".venv"] } }, files: { lockfiles: [] } })).toBe(
      "- The stack: done: 2 projects (web typescript, api python); not set: projects.api.tests, projects.api.types",
    );
    // The manifests, the installed folders and the lockfiles are listed while a project zita reads, or the repo, does not say them.
    expect(await stage({ version: 1, projects: { web, api: { language: "python", manifests: [] } } })).toBe(
      "- The stack: done: 2 projects (web typescript, api python); not set: projects.api.tests, projects.api.types, projects.web.manifests, projects.web.installed, projects.api.installed, files.lockfiles",
    );
    // An empty entry marks a project the developer has looked at, in a language zita does not read: the stage is done, and the language is still listed.
    expect(await stage({ version: 1, projects: { web: { language: "typescript", typeConfig: "tsconfig.json", manifests: [], installed: [] }, api: {} }, files: { lockfiles: [] } })).toBe(
      "- The stack: done: 2 projects (web typescript); not set: projects.api.language, projects.web.tests, projects.api.tests",
    );
  });

  test("shows the status stage done when every ID has a status and nothing is flagged", async () => {
    const root = activeRepo();
    write(root, ".zita/checks.json", JSON.stringify({ checks: allApplied() }));
    write(root, ".zita/skills/choose-the-right-state.md", "---\nbad: key\n---\nText.\n");
    await runZita(root, "onboarding");
    const text = onboardingOf(root);
    expect(text).toContain("- Check statuses: done: every check ID has a status, nothing flagged");
    expect(text).toContain(`- applied: ${String(CHECKS.length)}`);
    expect(text).toContain(`- Applied text: not started: 0 of ${String(SKILLS.length)} skills have an applied file`);
    expect(text).toMatch(/Without one \(\d+\): choose-the-right-state \(file invalid: .*"bad"\), /m);
    expect(text).not.toContain("flags in checks.json");
    expect(text).toContain("- Role map: not started: roles.json is missing");
    expect(text).toContain("No check ID overrides whether it blocks.");
  });

  test("an invalid checks.json counts every ID as having no status", async () => {
    const root = activeRepo();
    write(root, ".zita/checks.json", "{ nope");
    await runZita(root, "onboarding");
    const text = onboardingOf(root);
    expect(text).toMatch(/- Check statuses: not done: checks\.json is invalid \(not valid JSON/);
    expect(text).toContain(`- no status: ${String(CHECKS.length)}`);
  });

  test("regenerating updates the counts and keeps the skill's notes byte for byte", async () => {
    const root = activeRepo();
    await runZita(root, "onboarding");
    const notesBefore = "Intro the skill wrote above the counts.\n\n";
    const notesAfter = "\n\n## Decisions\n\n- Keep `apps/` as two projects.\n\n## Open questions\n\n- Is `lib/` shared code?\n";
    const first = onboardingOf(root);
    write(root, ".zita/onboarding.md", notesBefore + generatedOf(first) + notesAfter);

    writeFixtureManifest(root);
    const { ctx } = await runZita(root, "onboarding");
    const second = onboardingOf(root);
    expect(ctx.notifications).toEqual([{ message: `Updated the counts in ${join(root, ".zita/onboarding.md")}.`, level: "info" }]);
    expect(second).toBe(notesBefore + generatedOf(second) + notesAfter);
    expect(second).toContain("- applied: 3");

    const { ctx: again } = await runZita(root, "onboarding");
    expect(again.notifications[0]!.message).toBe(`The counts in ${join(root, ".zita/onboarding.md")} are up to date.`);
    expect(onboardingOf(root)).toBe(second);
  });

  test("a hand edit inside the generated part is overwritten", async () => {
    const root = activeRepo();
    await runZita(root, "onboarding");
    write(root, ".zita/onboarding.md", onboardingOf(root).replace(/- applied: \d+/, "- applied: 999"));
    await runZita(root, "onboarding");
    expect(onboardingOf(root)).toContain("- applied: 0");
    expect(onboardingOf(root)).not.toContain("999");
  });

  test("with its markers gone, the counts go on top and the old text is kept whole", async () => {
    const root = activeRepo();
    const old = "# My notes\n\n- applied: 999\n";
    write(root, ".zita/onboarding.md", old);
    await runZita(root, "onboarding");
    const text = onboardingOf(root);
    expect(text.startsWith(`# zita onboarding\n\n${GENERATED_START}`)).toBe(true);
    expect(text.endsWith(`${GENERATED_END}\n\n${old}`)).toBe(true);
  });

  test("/zita onboarding without a .zita/ says zita is off and writes nothing", async () => {
    const root = makeRepo();
    const { ctx } = await runZita(root, "onboarding");
    expect(ctx.notifications[0]!.message).toMatch(/^zita is off: no \.zita\/ directory/);
    expect(existsSync(join(root, ".zita"))).toBe(false);
  });

  test("is regenerated when a turn ends in a session where .zita/ is open, and only then", async () => {
    const root = activeRepo();
    const { commands, emit } = loadExtension(zita);
    const open = makeContext(root, "open");
    const closed = makeContext(root, "closed");
    await commands.get("zita")!("align-harness", open);
    expect(onboardingOf(root)).toContain("- applied: 0");

    writeFixtureManifest(root);
    await emit("turn_end", { type: "turn_end" }, closed);
    expect(onboardingOf(root)).toContain("- applied: 0");
    await emit("turn_end", { type: "turn_end" }, open);
    expect(onboardingOf(root)).toContain("- applied: 3");

    write(root, ".zita/checks.json", JSON.stringify({ checks: allApplied() }));
    await commands.get("zita")!("lock", open);
    await emit("turn_end", { type: "turn_end" }, open);
    expect(onboardingOf(root)).toContain("- applied: 3");
  });
});

describe("tool check", () => {
  const AST_GREP = { name: "ast-grep", package: "@ast-grep/cli", bin: "sg", why: "matches code" };

  /** A zita folder, with the security rule pack in its default place or empty. */
  function zitaHomeWith(pack: boolean): string {
    const dir = makeDir("zita-home-");
    if (pack) write(dir, "rules/opengrep.yaml", "rules: []\n");
    return dir;
  }

  /** A folder of fake executables, one per name. */
  function binDir(names: string[]): string {
    const dir = makeDir("zita-bin-");
    for (const name of names) chmodSync(write(dir, name, "#!/bin/sh\n"), 0o755);
    return dir;
  }

  const machine = (overrides: Partial<Machine> & { path: string[] }): Machine => ({
    env: { PATH: overrides.path.join(":"), ...(overrides.env ?? {}) },
    nodeVersion: overrides.nodeVersion ?? "24.1.0",
    packageRoot: overrides.packageRoot ?? makeDir("zita-bundled-"),
    bundled: overrides.bundled ?? [],
  });

  /** The settings of a repo whose one test command runs `program`. */
  const testsOf = (base: string, program: string) => ({
    base,
    stack: { ...emptyStack("/no-zita"), problem: null, projects: new Map([["unit", { ...UNSET_PROJECT, tests: { command: [program, "{junit}"] } }]]) },
    roles: mapOf([{ name: "unit", root: ".", roles: {} }]),
  });

  test("with every tool present, nothing is missing", async () => {
    const root = makeRepo();
    chmodSync(write(root, "bin/test", "#!/bin/sh\n"), 0o755);
    const bundled = makeDir("zita-package-");
    write(bundled, "node_modules/@ast-grep/cli/package.json", JSON.stringify({ bin: { sg: "sg.js" } }));
    write(bundled, "node_modules/@ast-grep/cli/sg.js", "");
    const env = { TYPESAFE_API_KEY: "k", ZITA_HOME: zitaHomeWith(true) };
    const checks = await checkTools(
      testsOf(root, "bin/test"),
      machine({
        path: [binDir(["git", "pi", "gitleaks", "opengrep"])],
        env,
        packageRoot: bundled,
        bundled: [AST_GREP],
      }),
    );
    expect(checks.map((check) => [check.kind, check.state])).toEqual([
      ["runtime", "ok"],
      ["git", "ok"],
      ["pi", "ok"],
      ["bundled", "ok"],
      ["machine", "ok"],
      ["machine", "ok"],
      ["machine", "ok"],
      ["key", "ok"],
      ["test-runner", "ok"],
    ]);
    expect(describeTools(checks).split("\n")[0]).toBe("Nothing is missing.");
  });

  test("lists each missing tool with how to install it", async () => {
    const root = makeRepo();
    const checks = await checkTools(
      testsOf(root, "pytest"),
      machine({ path: [makeDir("zita-empty-")], nodeVersion: "22.3.0", bundled: [AST_GREP], env: { ZITA_HOME: zitaHomeWith(false) } }),
    );
    const text = describeTools(checks);
    expect(text.split("\n\n")[0]!.split("\n")).toEqual([
      "Missing (9):",
      "- Node 24 or later: Node 22.3.0. Install: nvm install 24 (or https://nodejs.org)",
      "- git: not on PATH. Install: brew install git (or https://git-scm.com/downloads)",
      "- pi: not on PATH. Install: npm install -g @earendil-works/pi-coding-agent",
      expect.stringMatching(/^- ast-grep: not in zita's dependencies; matches code\. Install: reinstall zita: pi install \//),
      "- gitleaks: not found; scans staged changes for secrets (PRD-13). Install: brew install gitleaks (or https://github.com/gitleaks/gitleaks#installing)",
      "- opengrep: not found; runs the security rules (PRD-17). Install: put opengrep on PATH (https://github.com/opengrep/opengrep#installation)",
      expect.stringMatching(
        /^- opengrep rule pack: not found; the security rules opengrep runs \(PRD-17\); its licence keeps it out of zita\. Install: curl -fsSL --create-dirs -H 'Accept-Encoding: identity' -o '\/[^']*\/rules\/opengrep\.yaml' https:\/\/semgrep\.dev\/c\/p\/default \(the Semgrep registry's default pack, under the Semgrep Rules License\), or set ZITA_OPENGREP_RULES to a rule file$/,
      ),
      "- TYPESAFE_API_KEY: not set; reviews still run, but only exact duplicate findings are filtered. Install: export TYPESAFE_API_KEY=<key> before starting pi",
      "- tests.command of unit: the test command of unit: its program pytest is not found on PATH. Install: install it, or fix it in .zita/stack.json",
    ]);
  });

});
