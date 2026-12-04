/**
 * Reading the findings log (`findings.jsonl` in zita's folder for a
 * checkout): its lines as records. The summary (`zita findings`) and the
 * report (`zita report`) both read it through here. It never writes.
 *
 * A line an older zita wrote lacks the fields added since: each such field
 * reads as unknown (undefined), and the line still counts. A line that is not
 * one of the log's records is counted and left out.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { VERDICTS } from "./turn-end/disputes.ts";
import { FINDINGS_LOG } from "./turn-end/log.ts";

/** A field a line may lack, or hold in another shape: it reads as unknown, and the rest of the line still counts. */
const maybe = <Schema extends z.ZodType>(schema: Schema) => schema.optional().catch(undefined);

/** Where a line comes from: its branch (null with HEAD detached), commit, base commit, repo and developer. Unknown on older lines. */
const WHERE = {
  branch: maybe(z.string().nullable()),
  commit: maybe(z.string().nullable()),
  base: maybe(z.string().nullable()),
  repo: maybe(z.object({ name: maybe(z.string().nullable()), url: maybe(z.string().nullable()) })),
  developer: maybe(z.object({ name: maybe(z.string().nullable()), email: maybe(z.string().nullable()) })),
};

/** What the baseline did in a run: its state, and per check how many findings were old, new and drift. */
const LoggedBaselineSchema = z.object({
  state: z.string(),
  counts: maybe(z.array(z.object({ check: z.string(), old: z.number(), new: z.number(), drift: z.number() }))),
});

/** A finding's subject, as `subjectKey` hashes it. */
const SubjectSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("code"), text: z.string() }),
  z.object({ kind: z.literal("measure"), name: z.string(), value: z.number() }),
  z.object({ kind: z.literal("named"), names: z.array(z.string()) }),
]);

const RunSchema = z.object({
  type: z.literal("run"),
  time: z.string(),
  stage: z.string(),
  outcome: maybe(z.string()),
  files: maybe(z.number()),
  lines: maybe(z.number()),
  findings: maybe(z.number()),
  /** The IDs whose check ran. */
  ran: maybe(z.array(z.string())),
  baseline: maybe(LoggedBaselineSchema),
  ...WHERE,
});
const FindingSchema = z.object({
  type: z.literal("finding"),
  time: z.string(),
  stage: z.string(),
  check: z.string(),
  file: z.string().optional(),
  line: maybe(z.number()),
  message: maybe(z.string()),
  blocking: maybe(z.boolean()),
  source: maybe(z.string()),
  by: maybe(z.string()),
  subject: maybe(SubjectSchema),
  /** The flagged code, on lines logged before findings had a subject. */
  quote: maybe(z.string()),
  ...WHERE,
});
const DecisionSchema = z.object({
  type: z.literal("decision"),
  time: z.string(),
  stage: z.string(),
  check: z.string().nullable(),
  decision: z.enum(["accept", "reject", "dispute"]),
  reason: z.string(),
  source: maybe(z.string()),
  by: maybe(z.string()),
  blocking: maybe(z.boolean()),
  title: maybe(z.string()),
  file: maybe(z.string()),
  line: maybe(z.number()),
  ...WHERE,
});
const SettlementSchema = z.object({
  type: z.literal("settlement"),
  time: z.string(),
  check: z.string(),
  state: z.enum(VERDICTS),
  id: maybe(z.string()),
  settledBy: maybe(z.string()),
  reason: maybe(z.string()),
  title: maybe(z.string()),
  file: maybe(z.string()),
  ...WHERE,
});
/** One line of the findings log: a run, a finding of that run, the agent's decision on a finding, or a dispute's settlement. */
const LogRecordSchema = z.discriminatedUnion("type", [RunSchema, FindingSchema, DecisionSchema, SettlementSchema]);
export type LogRecord = z.infer<typeof LogRecordSchema>;
export type LoggedRunRecord = z.infer<typeof RunSchema>;
export type LoggedFinding = z.infer<typeof FindingSchema>;
export type LoggedDecision = z.infer<typeof DecisionSchema>;
export type LoggedSettlement = z.infer<typeof SettlementSchema>;

/** Reads the log's text into records. A line that is not one of the log's records is counted and left out. */
export function parseLog(text: string): { records: LogRecord[]; unreadable: number } {
  const records: LogRecord[] = [];
  let unreadable = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      unreadable += 1;
      continue;
    }
    const parsed = LogRecordSchema.safeParse(value);
    if (parsed.success) records.push(parsed.data);
    else unreadable += 1;
  }
  return { records, unreadable };
}

/** Reads the findings log in `stateDir`, zita's folder for one checkout. A missing log reads as empty. */
export async function readLog(stateDir: string): Promise<{ records: LogRecord[]; unreadable: number }> {
  try {
    return parseLog(await readFile(join(stateDir, FINDINGS_LOG), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { records: [], unreadable: 0 };
    throw error;
  }
}
