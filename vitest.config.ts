import { defineConfig } from "vitest/config";
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    include: ["tests/v2/**/*.test.ts"],
    passWithNoTests: false,
    maxWorkers: 2,
  },
});
