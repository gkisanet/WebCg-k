import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/v2/product",
  outputDir: "./test-results/product",
  workers: 1,
  timeout: 30000,
  forbidOnly: !!process.env.CI,
  use: {
    baseURL: "http://127.0.0.1:4276",
    browserName: "chromium",
    viewport: { width: 1440, height: 1000 },
    screenshot: "only-on-failure",
  },
  webServer: {
    command:
      "corepack pnpm --filter @webcg/studio exec vite build --mode browser-test && corepack pnpm --filter @webcg/studio preview --mode browser-test",
    url: "http://127.0.0.1:4276",
    reuseExistingServer: false,
  },
});
