import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 60_000,
    setupFiles: ["test/setup.ts"],
    // The tests never pick up the developer's own security rule pack, so never run their opengrep: a test that wants either brings a fake.
    env: { ZITA_OPENGREP_RULES: "/nonexistent/zita-tests/opengrep.yaml" },
  },
});
