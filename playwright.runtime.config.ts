import { defineConfig } from "@playwright/test";

// Compositor lifecycle fixtures import source modules through Vite. Keep these
// separate from the built-renderer transport/permit tests.
export default defineConfig({
  testDir: "./tests/v2/renderer",
  testMatch: [
    "managed-webgl.spec.ts",
    "preparation-assets.spec.ts",
    "title-motion.spec.ts",
  ],
  outputDir: "./test-results/runtime",
  workers: 1,
  timeout: 30_000,
  forbidOnly: !!process.env.CI,
  use: {
    baseURL: "http://127.0.0.1:4323",
    browserName: "chromium",
    viewport: { width: 640, height: 360 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command:
      "node node_modules/vite/bin/vite.js apps/renderer --config apps/renderer/vite.config.ts --host 127.0.0.1 --port 4323 --strictPort",
    url: "http://127.0.0.1:4323",
    reuseExistingServer: false,
  },
});
