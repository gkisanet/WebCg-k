import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/v2/product-browser",
  outputDir: "./test-results/entry",
  timeout: 60000,
  expect: { timeout: 10000 },
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: [
    ["list"],
    ["json", { outputFile: ".local/v2/playout-entry/results.json" }],
  ],
  use: {
    baseURL: "http://127.0.0.1:5198",
    browserName: "chromium",
    viewport: { width: 1440, height: 1000 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command:
      "corepack pnpm exec vite --mode entry-test --host 127.0.0.1 --port 5198 --strictPort",
    cwd: "./apps/studio",
    url: "http://127.0.0.1:5198",
    reuseExistingServer: false,
    env: {
      VITE_WEBCG_V2_AUTH_URL: "https://auth.example.test",
      VITE_WEBCG_V2_AUTH_PUBLIC_KEY: "sb_publishable_fixture_only",
    },
  },
});
