import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/v2/api-browser",
  outputDir: "./test-results/api",
  timeout: 60000,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  use: {
    browserName: "chromium",
    headless: true,
    baseURL: "http://127.0.0.1:4178",
    trace: "retain-on-failure",
  },
  webServer: {
    command:
      "corepack pnpm exec vite --config tests/v2/api-browser/vite.config.ts",
    url: "http://127.0.0.1:4178",
    reuseExistingServer: false,
  },
});
