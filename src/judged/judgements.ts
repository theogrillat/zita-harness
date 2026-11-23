import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { Judgements, Verdict } from "./judge.ts";
import { zitaHome } from "../home.ts";

/** The verdicts' file in zita's folder on the machine. A question is the same in every checkout. */
export const JUDGEMENTS_FILE = "judgements.json";

const StoredSchema = z.record(
  z.string(),
  z.object({
    violation: z.boolean(),
    reason: z.string(),
    fix: z.string().optional(),
  }),
);

/** The verdicts stored in `file`; none when it is missing or unreadable, so the questions are asked again. */
function readStored(file: string): Record<string, Verdict> {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return {};
  }
  try {
    const parsed = StoredSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return {};
    return Object.fromEntries(
      Object.entries(parsed.data).map(([key, verdict]) => [
        key,
        { violation: verdict.violation, reason: verdict.reason, ...(verdict.fix === undefined ? {} : { fix: verdict.fix }) },
      ]),
    );
  } catch {
    return {};
  }
}

/**
 * The verdicts kept on the machine, across runs and sessions: `judgements.json`
 * in zita's folder. The file is read again before each write, so two sessions
 * keep each other's verdicts, and written whole through a rename.
 */
export function fileJudgements(file: string = join(zitaHome(), JUDGEMENTS_FILE)): Judgements {
  const stored = readStored(file);
  return {
    get: (key) => stored[key] ?? null,
    set(key, verdict) {
      stored[key] = verdict;
      const merged = { ...readStored(file), [key]: verdict };
      mkdirSync(dirname(file), { recursive: true });
      const temporary = `${file}.${String(process.pid)}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(merged, null, 2)}\n`);
      renameSync(temporary, file);
    },
  };
}

/** Verdicts kept only as long as the object lives, for tests. */
export function memoryJudgements(): Judgements & { keys(): string[] } {
  const stored = new Map<string, Verdict>();
  return {
    get: (key) => stored.get(key) ?? null,
    set(key, verdict) {
      stored.set(key, verdict);
    },
    keys: () => [...stored.keys()],
  };
}
