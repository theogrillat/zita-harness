/**
 * Each test file gets a zita home of its own, whatever the shell exports; a
 * test may still set another. A test never takes a run slot in the
 * developer's real zita folder, so it never waits behind real runs on this
 * machine, nor holds them up.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env["ZITA_HOME"] = mkdtempSync(join(tmpdir(), "zita-test-home-"));
