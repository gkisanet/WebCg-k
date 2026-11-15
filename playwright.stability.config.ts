import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/v2/stability",
  outputDir: "./test-results/stability",
  timeout: 60000,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  use: {
    browserName: "chromium",
    headless: true,
    baseURL: "http://127.0.0.1:4188",
    viewport: { width: 1440, height: 1000 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command:
      "corepack pnpm exec vite --config tests/v2/stability/vite.config.ts",
    url: "http://127.0.0.1:4188",
    reuseExistingServer: false,
  },
});
