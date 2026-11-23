import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 60_000,
    // The tests never pick up the developer's own security scanner: a test that wants one brings a fake.
    env: { PI_LENS_HOME: "/nonexistent/zita-tests/pi-lens", ZITA_OPENGREP_RULES: "" },
  },
});
