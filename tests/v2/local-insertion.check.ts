/** Isolated v2 local stack only. Writes one new synthetic draft, never existing work. */
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type { GraphicDraft } from "../../packages/contracts/src/index";

const root = fileURLToPath(new URL("../../", import.meta.url));
const secrets = JSON.parse(
  await readFile(`${root}.local/v2/secrets.json`, "utf8"),
);
assert.equal(secrets.marker, "webcg-v2-local-v1");
const out = `${root}.impeccable/review/insertion`;
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({
  viewport: { width: 1440, height: 992 },
  colorScheme: "dark",
  reducedMotion: "reduce",
});
page.setDefaultTimeout(15000);
const errors: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("dialog", (dialog) => void dialog.accept());
const capture = async (name: string) => {
  await expect(page.locator(".ge-control-stack [role='status']")).toHaveCount(
    0,
  );
  await expect(
    page.locator(".ge-strip-image span").filter({ hasText: /^준비 중$/ }),
  ).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo(0, 0);
  });
  await page.screenshot({
    path: `${out}/${name}.png`,
    fullPage: true,
    animations: "disabled",
  });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
};
const preview = async () => {
  await expect(page.locator(".ge-preview-status").first()).toContainText(
    "현재 편집 내용",
  );
  await expect(page.locator(".ge-preview-error")).toHaveCount(0);
  await expect(page.locator(".ge-render-message")).toHaveCount(0);
};
try {
  await page.goto("http://127.0.0.1:5278/login/");
  await page.getByLabel("이메일", { exact: true }).fill("editor@webcg.local");
  await page.getByLabel("비밀번호", { exact: true }).fill(secrets.editor);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await page
    .getByRole("link", { name: "그래픽 원본 열기", exact: true })
    .click();
  await page
    .getByLabel("새 원본 이름", { exact: true })
    .fill(`첫 요소 검증 ${crypto.randomUUID().slice(0, 8)}`);
  await page.getByRole("button", { name: "원본 만들기", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "그래픽 원본 편집", exact: true }),
  ).toBeAttached();
  await preview();
  const url = page.url();
  await page.getByRole("button", { name: "텍스트 추가", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "텍스트에 사용할 폰트 선택" }),
  ).toBeFocused();
  await expect(page.locator(".ge-save")).toContainText("저장됨");
  await preview();
  await expect(page.locator(".ge-asset-list button").first()).toBeVisible();
  await capture("font-choice-desktop");
  const registeredFixture = await page.evaluate(async () => {
    const { access_token } = JSON.parse(
      localStorage.getItem("webcg-v2:127.0.0.1:56441:auth") ?? "null",
    );
    const r = await fetch("/api/v2/workspaces/webcg-v2-local/assets", {
      headers: { Authorization: `Bearer ${access_token}` },
    });
    const { items } = await r.json();
    return items.find(
      (a: { kind: string; name: string }) =>
        a.kind === "font" && a.name === "SUIT Regular",
    );
  });
  assert.ok(
    registeredFixture,
    "Existing approved local font fixture is required",
  );
  await page.getByRole("button", { name: "추가 취소", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "텍스트 추가", exact: true }),
  ).toBeFocused();
  await expect(page.locator(".ge-elements li")).toHaveCount(0);
  await preview();

  // Empty and failed listings do not invent a text node or dirty the document.
  await page.route("**/api/v2/workspaces/*/assets", (route) =>
    route.fulfill({ status: 503, json: { error: { code: "unavailable" } } }),
  );
  await page.reload();
  await page.getByRole("button", { name: "텍스트 추가", exact: true }).click();
  await expect(page.getByText(/목록을 불러오지 못했습니다/)).toBeVisible();
  await preview();
  await capture("font-choice-error");
  await page.unroute("**/api/v2/workspaces/*/assets");
  await page.route("**/api/v2/workspaces/*/assets", (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page
    .getByRole("button", { name: "자산 목록 다시 불러오기", exact: true })
    .click();
  await expect(
    page.getByText("이 목록에 사용할 폰트가 없습니다.", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".ge-save")).toContainText("저장됨");
  await preview();
  // Controlled delayed registration response uses a real authorized font descriptor.
  // Do not attempt to register an already-existing font in the actual database.
  let release!: () => void;
  let requested!: () => void;
  const requestedPromise = new Promise<void>((resolve) => {
    requested = resolve;
  });
  const releasePromise = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v2/workspaces/*/assets/fonts", async (route) => {
    requested();
    await releasePromise;
    await route.fulfill({ json: registeredFixture });
  });
  await page.getByRole("button", { name: /SUIT Regular.*등록$/ }).click();
  await requestedPromise;
  await page.getByRole("button", { name: "추가 취소", exact: true }).click();
  const registered = page.waitForResponse(
    (r) => r.url().endsWith("/assets/fonts") && r.request().method() === "POST",
  );
  release();
  assert.equal((await registered).status(), 200);
  await expect(
    page.getByText("자산을 확인하고 등록하고 있습니다…"),
  ).toHaveCount(0);
  await expect(page.locator(".ge-save")).toContainText("저장됨");
  await expect(page.locator(".ge-elements li")).toHaveCount(0);
  await page.unroute("**/api/v2/workspaces/*/assets/fonts");
  await page.unroute("**/api/v2/workspaces/*/assets");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "텍스트 추가", exact: true }).click();
  const refreshedAssets = page.waitForResponse(
    (r) => r.url().endsWith("/assets") && r.request().method() === "GET",
  );
  await page
    .getByRole("button", { name: "자산 목록 새로고침", exact: true })
    .click();
  assert.equal((await refreshedAssets).status(), 200);
  await expect(
    page.getByRole("button", { name: "자산 목록 새로고침", exact: true }),
  ).toBeEnabled();
  const font = page
    .locator(".ge-asset-list button")
    .filter({ hasText: "SUIT Regular" })
    .first();
  await expect(font).toBeVisible();
  await capture("font-choice-mobile");
  await font.click();
  await preview();
  await expect(
    page.getByRole("heading", { name: "텍스트에 사용할 폰트 선택" }),
  ).toHaveCount(0);
  await capture("inserted-mobile");
  await page.setViewportSize({ width: 1440, height: 992 });
  await expect(page.locator(".ge-elements li")).toHaveCount(1);
  await page.getByRole("button", { name: "실행 취소", exact: true }).click();
  await expect(page.locator(".ge-elements li")).toHaveCount(0);
  await expect(page.locator(".ge-document-meta")).toContainText("폰트 0");
  await preview();
  await page.getByRole("button", { name: "다시 실행", exact: true }).click();
  await expect(page.locator(".ge-elements li")).toHaveCount(1);
  await preview();
  await page.getByRole("button", { name: "텍스트 추가", exact: true }).click();
  await expect(page.locator(".ge-elements li")).toHaveCount(2);
  await expect(page.locator(".ge-insertion-guide")).toHaveCount(0);
  await page.getByRole("button", { name: "이미지 추가", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "추가할 이미지 선택" }),
  ).toBeVisible();
  await page
    .locator(".ge-asset-list button")
    .filter({ hasText: "guide-photo-640.png" })
    .first()
    .click();
  await preview();
  await expect(page.locator(".ge-elements li")).toHaveCount(3);
  await capture("inserted-desktop");
  await page.getByRole("button", { name: "초안 저장", exact: true }).click();
  await expect(page.locator(".ge-save")).toContainText("저장됨");
  const saved = await page.evaluate(async () => {
    const id = new URLSearchParams(location.search).get("draft");
    const { access_token } = JSON.parse(
      localStorage.getItem("webcg-v2:127.0.0.1:56441:auth") ?? "null",
    );
    const r = await fetch(`/api/v2/workspaces/webcg-v2-local/drafts/${id}`, {
      headers: { Authorization: `Bearer ${access_token}` },
    });
    return (await r.json()).draft as GraphicDraft;
  });
  assert.equal(saved.scene.elements.length, 3);
  assert.equal(saved.scene.fonts.length, 1);
  assert.equal(saved.scene.assets.length, 1);
  assert.ok(!JSON.stringify(saved).includes("font-missing"));
  assert.ok(!JSON.stringify(saved).includes("image-missing"));
  await page.goto(url);
  await preview();
  await expect(page.locator(".ge-elements li")).toHaveCount(3);
  assert.deepEqual(errors, []);
  console.log(
    "Insertion passed: blank canvas retained, failure/empty/cancel/late registration, mobile font selection, atomic undo/redo, subsequent text/image insertion, save/reopen.",
  );
} finally {
  await browser.close();
}
