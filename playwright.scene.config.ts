import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/v2/browser",
  outputDir: "./test-results/scene",
  timeout: 60_000,
  fullyParallel: false,
  workers: 2,
  retries: 0,
  forbidOnly: !!process.env.CI,
  use: {
    browserName: "chromium",
    headless: true,
    baseURL: "http://127.0.0.1:4276",
    viewport: { width: 1440, height: 1100 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command:
        "corepack pnpm exec vite --config tests/v2/scene-comparison/vite.config.ts",
      url: "http://127.0.0.1:4276",
      reuseExistingServer: false,
    },
    {
      command: "corepack pnpm --filter @webcg/renderer preview",
      url: "http://127.0.0.1:4277",
      reuseExistingServer: false,
    },
  ],
});
