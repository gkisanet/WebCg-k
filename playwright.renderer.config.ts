import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/v2/renderer",
  // Source-import fixtures run through playwright.runtime.config.ts.
  testIgnore: [
    "**/managed-webgl.spec.ts",
    "**/preparation-assets.spec.ts",
    "**/title-motion.spec.ts",
  ],
  outputDir: "./test-results/renderer",
  workers: 1,
  timeout: 30_000,
  forbidOnly: !!process.env.CI,
  use: {
    baseURL: "http://127.0.0.1:4277",
    browserName: "chromium",
    viewport: { width: 640, height: 360 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "corepack pnpm --filter @webcg/renderer preview",
    url: "http://127.0.0.1:4277",
    reuseExistingServer: false,
  },
});
