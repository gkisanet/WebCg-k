import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    setupFiles: ["tests/v2/api/workload-domain.setup.ts"],
    include: ["tests/v2/api/**/*.integration.ts"],
    passWithNoTests: false,
    // Worker-stall suites hold global DB advisory locks beyond client timeouts.
    // Serialize files; explicit multi-client concurrency remains inside suites.
    maxWorkers: 1,
    testTimeout: 15000,
    hookTimeout: 30000,
  },
});
