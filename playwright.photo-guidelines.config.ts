import { defineConfig } from "@playwright/test";
import base from "./playwright.scene.config";

// Optional controlled study; the existing 100-sample CI gate stays unchanged.
export default defineConfig({
  ...base,
  testDir: "./tests/v2/benchmarks",
  workers: 1,
  timeout: 900000,
  outputDir: "test-results/photo-guidelines",
  reporter: [
    ["list"],
    [
      "html",
      { open: "never", outputFolder: "playwright-report/photo-guidelines" },
    ],
  ],
});
