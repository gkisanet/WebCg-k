import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  timeout: 60_000,
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: [
    ["list"],
    ["json", { outputFile: "../../.local/v2/navigation-preview/results.json" }],
  ],
  use: {
    baseURL: "http://127.0.0.1:5280",
    browserName: "chromium",
    viewport: { width: 1440, height: 1000 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "corepack pnpm dev:reference",
    url: "http://127.0.0.1:5280",
    reuseExistingServer: !process.env.CI,
  },
});
