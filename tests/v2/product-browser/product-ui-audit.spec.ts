import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { AiSettingsService } from "../../../apps/api/src/ai-settings";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { RegisteredFonts } from "../../../apps/api/src/registered-fonts";
import { fixtureDatabaseUrl, fixtureHtmlValidator } from "../api/fixture-db";

// Real API routes and a disposable workspace. No live credentials or output devices.
process.env.WEBCG_V2_WORKLOAD_DOMAIN = `ui-audit-${randomUUID()}`;
const pool = createPool(fixtureDatabaseUrl());
const assetRoot = await mkdtemp(join(tmpdir(), "webcg-ui-audit-assets-"));
const actor = randomUUID();
const token = `${Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: actor, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.synthetic`;
const app = createApi({
  pool,
  authenticate: async (value) =>
    value === token ? { id: actor, label: "audit@example.test" } : null,
  htmlValidator: fixtureHtmlValidator,
  assetFiles: new LocalAssetFiles(assetRoot),
  registeredFonts: new RegisteredFonts(),
  aiSettings: new AiSettingsService(pool, {}, randomBytes(32), async () => {
    throw new Error("This UI audit must not contact an AI provider");
  }),
});
test.beforeAll(async () => {
  await migrate(pool);
  await app.ready();
});
test.afterAll(async () => {
  await app.close();
  await pool.end();
  await rm(assetRoot, { recursive: true, force: true });
});

test("product pages expose usable empty states and preferences without issuing document or output writes", async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  const created = await app.inject({
    method: "POST",
    url: "/api/v2/workspaces",
    headers: {
      authorization: `Bearer ${token}`,
      "idempotency-key": randomUUID(),
    },
    payload: { name: "UI 점검용 공간", outlet: "시험", jobRole: "producer" },
  });
  expect(created.statusCode, created.body).toBeLessThan(300);
  const workspace = created.json().workspaceId as string;
  const user = {
    id: actor,
    aud: "authenticated",
    role: "authenticated",
    email: "audit@example.test",
    app_metadata: {},
    user_metadata: {},
    created_at: new Date().toISOString(),
  };
  await page.route("https://auth.example.test/**", (route) =>
    route.fulfill({
      json: new URL(route.request().url()).pathname.endsWith("/user")
        ? user
        : {
            access_token: token,
            refresh_token: "synthetic-audit-refresh",
            token_type: "bearer",
            expires_in: 3600,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user,
          },
    }),
  );
  const writes: string[] = [],
    failures: Array<{ path: string; status: number }> = [],
    errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/v2/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      method = req.method() as "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    if (url.pathname.endsWith("/events")) return route.fulfill({ status: 204 });
    if (method !== "GET") writes.push(`${method} ${url.pathname}`);
    const result = await app.inject({
      method,
      url: url.pathname + url.search,
      headers: req.headers(),
      ...(req.postData() ? { payload: req.postData() ?? "" } : {}),
    });
    if (result.statusCode >= 500)
      failures.push({ path: url.pathname, status: result.statusCode });
    return route.fulfill({
      status: result.statusCode,
      contentType: "application/json",
      body: result.body,
    });
  });
  await page.goto("/login/");
  await page.getByLabel("이메일", { exact: true }).fill("audit@example.test");
  await page.getByLabel("비밀번호", { exact: true }).fill("synthetic-password");
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  const out = ".local/v2/ui-audit";
  await mkdir(out, { recursive: true });
  const inventory: unknown[] = [];
  for (const path of [
    "/dashboard/",
    "/programs/",
    "/grids/",
    "/graphics/",
    "/html-graphics/",
    "/assets/",
    "/fonts/",
    "/bundles/",
    "/cuesheets/",
    "/playout/",
    "/whiteboards/",
    "/archive/",
    "/communication/",
    "/preferences/",
    "/settings/members/",
    "/settings/ai/",
    "/settings/ai-models/",
    "/settings/api-keys/",
    "/settings/devices/",
    "/pages/",
  ]) {
    await page.goto(`${path}?workspace=${workspace}`);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const id = path.split("/").filter(Boolean).join("-");
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 720 });
      const state = await page.evaluate(() => ({
        heading: document.querySelector("h1")?.textContent?.trim(),
        width: innerWidth,
        overflow: document.documentElement.scrollWidth - innerWidth,
        buttons: [...document.querySelectorAll("button")]
          .filter(
            (el) =>
              el.getBoundingClientRect().width &&
              el.getBoundingClientRect().height,
          )
          .map((el) => ({
            text: el.textContent?.trim(),
            label: el.getAttribute("aria-label"),
            title: el.getAttribute("title"),
            disabled: el.disabled,
          })),
        paragraphs: [...document.querySelectorAll("main p")]
          .filter((el) => el.getBoundingClientRect().height)
          .map((el) => el.textContent?.trim()),
      }));
      inventory.push({ path, ...state });
      await page.screenshot({
        path: `${out}/${id}-${width}.png`,
        animations: "disabled",
      });
      expect
        .soft(state.overflow, `${path} at ${width}px`)
        .toBeLessThanOrEqual(1);
    }
  }
  await writeFile(
    `${out}/inventory.json`,
    JSON.stringify({ pages: inventory, writes, failures, errors }, null, 2),
  );
  await info.attach("page-inventory", {
    path: `${out}/inventory.json`,
    contentType: "application/json",
  });
  expect(writes).toEqual([]);
  expect(failures).toEqual([]);
  expect(errors).toEqual([]);
});
