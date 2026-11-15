import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";

// Uses only the fresh local development environment created by local:setup.
const root = fileURLToPath(new URL("../", import.meta.url));
const out = `${root}.local/public-smoke`;
const secrets = JSON.parse(await readFile(`${root}.local/v2/secrets.json`, "utf8"));
assert.equal(secrets.marker, "webcg-v2-local-v1");
assert.equal((await fetch("http://127.0.0.1:4280/api/v2/session")).status, 401);
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ headless: true });
const errors = [];
const checks = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://127.0.0.1:5278/login/");
  await page.getByLabel("이메일", { exact: true }).fill("editor@webcg.local");
  await page.getByLabel("비밀번호", { exact: true }).fill(secrets.editor);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(page.getByRole("link", { name: "작업공간 열기" })).toBeVisible({ timeout: 30_000 });
  checks.push("Fresh local Auth login and provisioned workspace discovery");
  await page.getByRole("link", { name: "작업공간 열기" }).click();
  await page.waitForURL("**/dashboard/**");
  await expect(page.getByRole("contentinfo")).toContainText("webcg-v2-local");
  await page.screenshot({ path: `${out}/studio.png` });
  await page.reload();
  await expect(page.getByRole("contentinfo")).toContainText("webcg-v2-local");
  checks.push("Studio dashboard and authenticated reload on the independent API");

  const renderer = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  renderer.on("pageerror", error => errors.push(error.message));
  await renderer.goto("http://127.0.0.1:5277/");
  await expect(renderer.locator("#scene")).toHaveAttribute("data-status", "ready", { timeout: 30_000 });
  await renderer.screenshot({ path: `${out}/renderer.png` });
  checks.push("Independent renderer decodes bundled font/image fixtures and reaches ready");
  const response = await fetch("http://127.0.0.1:5277/api/v2/program-output/invalid-public-smoke");
  assert.match(response.headers.get("content-type") ?? "", /application\/json/);
  assert(response.status >= 400);
  checks.push("Renderer API requests reach the API proxy, rather than Vite HTML fallback");
  assert.deepEqual(errors, []);
  const result = { passed: true, checks, pageErrors: errors, scope: "Local software only; renderer uses synthetic fixture, not physical output" };
  await writeFile(`${out}/result.json`, `${JSON.stringify(result, null, 2)}\n`);
  console.info(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}
