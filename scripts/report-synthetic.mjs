// A seeded, made-up team for the report: its findings log over some weeks,
// and a baseline's history when no real one is given. The report's speed
// test and the screenshots of its states run on it. Every line is invented;
// the same seed gives the same data.
//
// It returns log lines as zita writes them (`findings.jsonl` records), a
// baseline history in the report's data shape (version 2), and puts them
// together as the report's data with the functions zita reads them with,
// which the caller passes in (from `src/` in a test, `dist/` in a script).

/** The size the report is tested at: 3 months of a team of 6 (about 6,500 runs, 20,000 finding lines, 6,500 decisions). */
export const THREE_MONTHS = { days: 65, developers: 6, runsPerDay: 17 };

/** A small seeded random source (mulberry32). */
export function seeded(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (low, high) => low + Math.floor(next() * (high - low + 1)), pick: (list) => list[Math.floor(next() * list.length)], chance: (p) => next() < p };
}

/** A random hex string of `length` digits, from the random source `r`. */
const hex = (r, length) => Array.from({ length }, () => "0123456789abcdef"[r.int(0, 15)]).join("");

const DEVELOPERS = [
  ["Maya Lindqvist", "maya"],
  ["Tomás Ferreira", "tomas"],
  ["Inès Haddad", "ines"],
  ["Jonah Okafor", "jonah"],
  ["Lea Brandt", "lea"],
  ["Ravi Menon", "ravi"],
  ["Ana Kowalski", "ana"],
  ["Sam Ito", "sam"],
];
const TOPICS = ["export", "sync", "undo", "retry", "webhooks", "upload", "review", "render", "list", "billing", "tools", "preview", "merge", "table", "search", "audit"];

/**
 * How each check behaves: `rate`, the chance a touched file brings a new
 * finding; `over`, the chance its decision is overruled; `blocking`; the
 * messages, flagged code and reasons to pick from.
 */
const PROFILES = [
  { check: "TST-13", rate: 0.16, over: 0.62, blocking: false, messages: ["test has 11 assertions; split it by behaviour", "test covers 4 behaviours in one case"], code: ['it("edits the scope", async () => {', "def test_scope_flow(client):"], reasons: { reject: ["These assertions check one behaviour end to end; splitting them repeats the setup four times.", "It is one flow by design: the steps only make sense in order."], accept: ["Split into one test per behaviour."] } },
  { check: "DAT-6", rate: 0.22, over: 0.36, blocking: true, messages: ["a cast asserts the type: row as Quote", "a cast asserts the type: payload as unknown as Sync"], code: ["row as Quote", "payload as unknown as Sync", "data as ProjectScope"], reasons: { dispute: ["The value comes from our own schema, parsed one line above.", "The library's type is wrong here; the runtime value is checked."], accept: ["Parse it with the schema instead.", "Narrowed with a type guard."] }, settled: { waived: "The value is parsed by the schema just above; the cast restates a proven type.", upheld: "Nothing proves the type at this point; parse it." } },
  { check: "FEA-11", rate: 0.08, over: 0.47, blocking: false, messages: ["calls the server with fetch; the repo's way is the api client", "a second toast helper next to the shared one"], code: ["await fetch(`/api/projects/${id}`)", 'showToast("Saved")'], reasons: { reject: ["This is the upload endpoint, which the api client cannot stream to.", "This toast is the design system's own; the other one is legacy."], accept: ["Moved to the api client."] } },
  { check: "SIM-5", rate: 0.07, over: 0.4, blocking: false, messages: ["12 lines copied from services/export.py", "copy of a block in useProjectExport.ts"], code: ["for item in scope.items:", "const rows = items.map((item) => ({"], reasons: { reject: ["The two copies will diverge next sprint; the export one is being removed."], accept: ["Extracted the shared helper."] } },
  { check: "DES-4", rate: 0.09, over: 0.35, blocking: false, messages: ["projectId passed through 3 layers that never use it", "user is handed down unused through 2 calls"], code: ["projectId", "user"], reasons: { reject: ["The middle layer logs it; removing it loses the trace."], accept: ["Read it where it is used."] } },
  { check: "TST-4", rate: 0.12, over: 0.1, blocking: false, messages: ["the test mocks the module it tests", "assertion on a mock's calls, not on the output"], code: ['vi.mock("../useScope")', "mock.assert_called_once()"], reasons: { reject: ["The mock is the HTTP edge, not the code under test."], accept: ["Asserted on the result instead."] } },
  { check: "TST-3", rate: 0.1, over: 0.2, blocking: false, messages: ["test name says nothing about the behaviour", "test name repeats the function name"], code: ['it("works", () => {', "def test_save():"], reasons: { reject: ["Name matches the convention of the file."], accept: ["Renamed after the behaviour."] } },
  { check: "SIM-4", rate: 0.11, over: 0.05, blocking: false, messages: ["function is 94 lines long (limit 60)", "function has 7 branches (limit 5)"], code: ["def build_scope(self, project):", "function ScopeTable({ rows }) {"], reasons: { reject: ["Generated parser; left as is."], accept: ["Split in two.", "Extracted the row rendering."] } },
  { check: "DES-18", rate: 0.06, over: 0.12, blocking: false, messages: ["module exports 14 names; most are used once", "interface grew by 3 parameters"], code: ["export { a, b, c }", "def export(project, user, fmt, lang, tz):"], reasons: { reject: ["The exports are the public API of the package."], accept: ["Hid the helpers."] } },
  { check: "ARC-1", rate: 0.05, over: 0.08, blocking: true, messages: ["an adapter imports a feature", "core imports from a feature's internals"], code: ["from generation import draft", 'import { useDraft } from "../hooks"'], reasons: { dispute: ["The import is a type only."], accept: ["Moved the type to core."] }, settled: { waived: "A type-only import adds no dependency at run time.", upheld: "The adapter still names the feature's module: move the type down." } },
  { check: "BLD-1", rate: 0.07, over: 0, blocking: true, messages: ["Type error: Property 'total' does not exist on type 'Quote'", 'error: Argument of type "str | None" cannot be assigned'], code: ["quote.total", "build(name)"], reasons: { accept: ["Fixed the type."] }, settled: { waived: "The type checker is wrong about this overload; it is reported upstream.", upheld: "The property does not exist on the type: fix the code." } },
  { check: "DAT-5", rate: 0.06, over: 0.18, blocking: false, messages: ["empty string stands for no value", '0 used as "no id"'], code: ['return ""', "id ?? 0"], reasons: { reject: ["The API contract uses an empty string here."], accept: ["Returned null."] } },
  { check: "ARC-10", rate: 0.07, over: 0.28, blocking: false, messages: ["magic number 86400", 'magic string "pending_review"'], code: ["86400", '"pending_review"'], reasons: { reject: ["It is a unit conversion, clear in place."], accept: ["Named the constant."] } },
  { check: "PRD-13", rate: 0.004, over: 0, blocking: true, messages: ["a secret is staged: an API key"], code: ["API_SECRET="], reasons: { accept: ["Removed and rotated."] }, settled: { waived: "It is a test key with no access.", upheld: "A key in the repo leaks: remove it and rotate it." } },
  { check: "FEA-1", rate: 0.04, over: 0.22, blocking: false, messages: ["reaches into a feature's internals"], code: ["from generation.steps import"], reasons: { reject: ["This is the feature's own test."], accept: ["Went through the registry."] } },
];
/** Reviewer findings, decided right after an edit. */
const REVIEWED = [
  { check: "DAT-1", by: "cardinality", over: 0.3, title: "state allows 16 combinations; 4 can happen", reasons: { reject: ["The combinations are all reachable through the import flow."], accept: ["Replaced the flags with a union."] } },
  { check: "DES-20", by: "names", over: 0.45, title: "the name `data` says nothing", reasons: { reject: ["`data` is the library's own name for this field."], accept: ["Renamed to `quoteRows`."] } },
  { check: "SIM-4", by: "code-entropy", over: 0.25, title: "nested ternaries are hard to follow", reasons: { reject: ["Two levels only, read fine."], accept: ["Turned into a lookup."] } },
  { check: "DAT-10", by: "state-home", over: 0.33, title: "the open tab is kept in local state", reasons: { reject: ["The tab is a modal's, not a page's; it should not survive a reload."], accept: ["Moved it into the address."] } },
  { check: "TST-15", by: "test-intent", over: 0.5, title: "the test checks how, not what", reasons: { reject: ["The order of calls is the behaviour here."], accept: ["Asserted on the outcome."] } },
];

/**
 * The team's log: `days` working days from `start`, `developers` people,
 * about `runsPerDay` runs each a day. `files` are the paths touched;
 * `oldIn(file, check)` is how many old findings the baseline holds there;
 * `ran` the IDs whose checks run. `reviewRate` is the chance a turn end
 * follows a reviewer's finding decided after an edit.
 */
export function syntheticLog({ seed = 457, start = "2026-09-07", days = 65, developers = 6, runsPerDay = 17, reviewRate = 0.1, files, oldIn = () => 0, ran, repo = { name: "acme", url: null } }) {
  const r = seeded(seed);
  const people = DEVELOPERS.slice(0, developers).map(([name, handle]) => ({ name, email: `${handle}@example.com`, handle }));
  const lines = [];
  const workDays = [];
  for (let day = new Date(`${start}T07:30:00Z`); workDays.length < days; day = new Date(day.getTime() + 86_400_000)) if (day.getUTCDay() % 6 !== 0) workDays.push(day);
  let ticket = 500;
  let subject = 0;
  const branches = new Map();
  const newBranch = (who) => {
    ticket += r.int(1, 4);
    const topic = r.pick(TOPICS);
    const near = files.filter((file) => file.includes(topic)).slice(0, 40);
    const pool = near.length >= 6 ? near : Array.from({ length: 12 }, () => r.pick(files));
    return { name: `${who.handle}/tech-${String(ticket)}-${topic}`, left: r.int(2, 5), files: Array.from({ length: 8 }, () => r.pick(pool)), open: new Map() };
  };
  for (const day of workDays)
    for (const who of people) {
      let branch = branches.get(who.handle);
      if (branch === undefined || branch.left <= 0) {
        branch = newBranch(who);
        branches.set(who.handle, branch);
      }
      branch.left -= 1;
      const runs = Math.max(1, Math.round(runsPerDay * (0.6 + r.next() * 0.8)));
      let minute = r.int(0, 30);
      for (let k = 0; k < runs; k += 1) {
        minute += r.int(8, 36);
        const time = new Date(day.getTime() + minute * 60_000).toISOString();
        const stage = k === runs - 1 && r.chance(0.5) ? "push" : r.chance(0.2) ? "commit" : "turn-end";
        const where = { branch: r.chance(0.003) ? null : branch.name, commit: hex(r, 40), base: hex(r, 40), repo, developer: { name: who.name, email: who.email } };
        const touched = Array.from({ length: r.int(1, 4) }, () => r.pick(branch.files));
        for (const [key, open] of [...branch.open]) if (open.fixed || r.chance(0.08)) branch.open.delete(key);
        for (const profile of PROFILES)
          for (const file of touched) {
            if (!r.chance(profile.rate / 3.4)) continue;
            subject += 1;
            branch.open.set(`${profile.check} ${file} ${String(subject)}`, { profile, file, line: r.int(8, 420), message: r.pick(profile.messages), code: `${r.pick(profile.code)} // ${String(subject)}`, state: "new", fixed: false });
          }
        // A rejected finding stands: the runs after show it again, and nobody decides it again.
        const shown = [...branch.open.values()].filter((finding) => finding.state !== "waived");
        const counts = new Map();
        const count = (check) => {
          let one = counts.get(check);
          if (one === undefined) {
            one = { check, old: 0, new: 0, drift: 0 };
            counts.set(check, one);
          }
          return one;
        };
        for (const file of new Set(touched))
          for (const profile of PROFILES) {
            const old = oldIn(file, profile.check);
            if (old > 0) count(profile.check).old += old;
          }
        for (const finding of shown) count(finding.profile.check).new += 1;
        if (r.chance(0.15)) count(r.pick(PROFILES).check).drift += r.int(1, 3);
        const outcome =
          stage === "turn-end"
            ? shown.length === 0 ? "clean" : shown.some((finding) => finding.state === "new") ? "sent-back" : "left-standing"
            : shown.some((finding) => finding.profile.blocking && finding.state === "new") ? "blocked" : shown.length === 0 ? "clean" : "recorded";
        lines.push({ type: "run", time, stage, files: new Set(touched).size, lines: r.int(4, 380), outcome, ran, findings: shown.length, baseline: { state: "used", counts: [...counts.values()] }, ...where });
        for (const finding of shown)
          lines.push({ type: "finding", time, stage, check: finding.profile.check, file: finding.file, line: finding.line, message: finding.message, blocking: finding.profile.blocking, source: "turn-end", subject: { kind: "code", text: finding.code }, ...where });
        if (stage !== "turn-end") continue;
        const decided = new Date(Date.parse(time) + r.int(20, 240) * 1000).toISOString();
        for (const finding of shown.filter((one) => one.state === "new")) {
          const kind = r.chance(finding.profile.over) ? (finding.profile.blocking ? "dispute" : "reject") : "accept";
          const title = `${finding.profile.check} · ${finding.message}`;
          lines.push({ type: "decision", time: decided, stage: "turn-end", source: "turn-end", check: finding.profile.check, blocking: finding.profile.blocking, decision: kind, reason: r.pick(finding.profile.reasons[kind] ?? finding.profile.reasons.accept), title, file: finding.file, line: finding.line, ...where });
          if (kind === "accept") finding.fixed = true;
          else if (kind === "reject") finding.state = "rejected";
          else {
            const waived = r.chance(0.7);
            const settled = new Date(Date.parse(decided) + r.int(1, 30) * 60_000).toISOString();
            lines.push({ type: "settlement", time: settled, check: finding.profile.check, state: waived ? "waived" : "upheld", id: hex(r, 8), settledBy: r.chance(0.85) ? "judge" : "person", reason: finding.profile.settled[waived ? "waived" : "upheld"], title, file: finding.file, ...where });
            finding.state = waived ? "waived" : "disputed";
            finding.fixed = !waived;
          }
        }
        if (r.chance(reviewRate)) {
          const review = r.pick(REVIEWED);
          const kind = r.chance(review.over) ? "reject" : "accept";
          const at = new Date(Date.parse(time) - r.int(60, 600) * 1000).toISOString();
          lines.push({ type: "decision", time: at, stage: "edit", source: "reviewer", by: review.by, check: review.check, blocking: false, decision: kind, reason: r.pick(review.reasons[kind]), title: `${review.check} · ${review.title}`, file: r.pick(branch.files), line: r.int(5, 300), ...where });
        }
      }
    }
  return lines.toSorted((left, right) => left.time.localeCompare(right.time));
}

/**
 * A baseline's history in the report's data shape: recorded over a few
 * commits as more checks are measured, then shrunk week by week, with an
 * entry or two added by hand. `checks` are the IDs it measures; its files
 * are made-up paths, `folders` deep.
 */
export function syntheticBaseline({ seed = 4570, checks, files: fileCount = 4300, entries = 23000, start = "2026-09-01" }) {
  const r = seeded(seed);
  const parts = ["app", "server", "web", "jobs", "lib"];
  const files = Array.from({ length: fileCount }, (_, index) => {
    const topic = TOPICS[index % TOPICS.length];
    return `${r.pick(parts)}/${topic}/${r.pick(["core", "ui", "api", "tests", "domain"])}/${topic}-${String(index)}.${r.chance(0.5) ? "ts" : "py"}`;
  });
  // Entries per check: a few large, most small.
  const weights = checks.map((_, index) => 1 / (index + 1.5));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const held = new Map(checks.map((check, index) => [check, Math.max(1, Math.round((weights[index] / total) * entries))]));
  const perFile = new Map(checks.map((check) => [check, new Map()]));
  for (const check of checks) {
    const map = perFile.get(check);
    for (let left = held.get(check); left > 0; left -= 1) {
      const file = files[Math.min(files.length - 1, Math.floor(Math.pow(r.next(), 2.2) * files.length))];
      map.set(file, (map.get(file) ?? 0) + 1);
    }
  }
  const day = (offset) => new Date(Date.parse(`${start}T10:00:00Z`) + offset * 86_400_000).toISOString();
  const points = [];
  const batches = [checks.slice(0, Math.ceil(checks.length * 0.6)), checks.slice(Math.ceil(checks.length * 0.6), Math.ceil(checks.length * 0.8)), checks.slice(Math.ceil(checks.length * 0.8))];
  const now = new Map();
  const point = (offset, message, change) => {
    const out = {};
    for (const [check, entriesNow] of now) out[check] = { entries: entriesNow, findings: entriesNow + Math.round(entriesNow * 0.4), recordedAt: null, fingerprint: "0123456789abcdef", change: change(check) };
    points.push({ commit: hex(r, 40), date: day(offset), message, state: "valid", checks: out, dropped: [] });
  };
  batches.forEach((batch, index) => {
    for (const check of batch) now.set(check, held.get(check));
    point(index, `record the baseline of ${String(batch.length)} checks`, (check) => (batch.includes(check) ? { kind: "first" } : { kind: "same", removed: 0, added: 0, withReason: 0 }));
  });
  for (let week = 1; week <= 12; week += 1) {
    const fixed = new Map();
    for (const check of checks.slice(0, 8)) if (r.chance(0.5)) fixed.set(check, Math.min(now.get(check), r.int(10, 120)));
    const added = week % 5 === 0 ? checks[r.int(0, 5)] : null;
    for (const [check, removed] of fixed) now.set(check, now.get(check) - removed);
    if (added !== null) now.set(added, now.get(added) + 3);
    point(2 + week * 7, `chore: shrink the baseline (week ${String(week)})`, (check) => ({ kind: "same", removed: fixed.get(check) ?? 0, added: check === added ? 3 : 0, withReason: check === added ? 3 : 0 }));
  }
  const counts = [];
  const index = new Map(files.map((file, at) => [file, at]));
  for (const check of checks) {
    const scale = now.get(check) / held.get(check);
    for (const [file, n] of perFile.get(check)) {
      const kept = Math.round(n * scale);
      if (kept > 0) counts.push([index.get(file), check, kept]);
    }
  }
  return { state: "history", file: ".zita/baseline.json", points, latest: { commit: points.at(-1).commit, files, counts } };
}

/**
 * The report's data for a made-up repo: `baseline` (else a synthetic one
 * over the measurable checks) and the team's log, in one repo named `name`.
 * `zita` holds the functions zita reads them with: `parseLog`,
 * `reportRecords`, `checkRows`, `silentChecks`, `noFilter` and
 * `REPORT_VERSION`; `checks` and `zones` are the report's, with statuses and
 * measures.
 */
export function syntheticReport(zita, { name = "acme", checks, zones, setup = { state: "read" }, baseline = null, log = {}, generatedAt = null }) {
  const measured = checks.filter((check) => check.measure === "measurable").map((check) => check.id);
  const history = baseline ?? syntheticBaseline({ checks: measured });
  const latest = history.state === "history" ? history.latest : null;
  const files = latest === null ? ["src/a.ts"] : latest.files;
  const old = new Map();
  if (latest !== null) for (const [file, check, n] of latest.counts) old.set(`${latest.files[file]} ${check}`, n);
  // The team's 3 months end where the baseline's history ends, so both share one time axis.
  const end = history.state === "history" ? history.points.at(-1)?.date : undefined;
  const start = end === undefined ? {} : { start: new Date(Date.parse(end) - 13 * 7 * 86_400_000).toISOString().slice(0, 10) };
  const lines = syntheticLog({ ...THREE_MONTHS, ...start, ...log, files, oldIn: (file, check) => old.get(`${file} ${check}`) ?? 0, ran: checks.filter((check) => check.status === "applied").map((check) => check.id), repo: { name, url: null } });
  const { records } = zita.parseLog(lines.map((line) => JSON.stringify(line)).join("\n"));
  const key = `name:${name}`;
  const repos = [{ key, name, url: null, folders: [`${name}-0123456789ab`], unreadable: 0, ...zita.reportRecords(records) }];
  const rows = zita.checkRows({ repos }, zita.noFilter());
  const last = lines.at(-1)?.time ?? "2026-12-01T00:00:00.000Z";
  return {
    version: zita.REPORT_VERSION,
    generatedAt: generatedAt ?? new Date(Date.parse(last) + 3_600_000).toISOString(),
    since: null,
    here: key,
    zones,
    checks,
    setup,
    repos,
    baseline: history,
    totals: { checks: rows, ...zita.silentChecks({ repos, checks }, rows, zita.noFilter()) },
  };
}
