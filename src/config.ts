import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

/** The one file zita reads from a repo's `.zita/` directory. */
export const CONFIG_FILE = "zita.json";

/** Strict schema for `.zita/zita.json`. Unknown keys are rejected. */
export const ConfigSchema = z.strictObject({
  version: z.literal(1),
});

export type ZitaConfig = z.infer<typeof ConfigSchema>;

export type ConfigResult =
  | { ok: true; file: string; config: ZitaConfig }
  | { ok: false; file: string; problem: string };

/** Reads and validates `<zitaDir>/zita.json`. Never throws. */
export async function readConfig(zitaDir: string): Promise<ConfigResult> {
  const file = join(zitaDir, CONFIG_FILE);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { ok: false, file, problem: code === "ENOENT" ? "missing" : `cannot be read (${code ?? String(error)})` };
  }

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { ok: false, file, problem: `not valid JSON: ${(error as Error).message}` };
  }

  const parsed = ConfigSchema.safeParse(data);
  if (!parsed.success) return { ok: false, file, problem: describeIssues(parsed.error) };
  return { ok: true, file, config: parsed.data };
}

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}
