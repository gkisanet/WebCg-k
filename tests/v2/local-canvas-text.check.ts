/** Real isolated v2 Auth/API; creates only a new synthetic original. */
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
const out = `${root}.impeccable/review/canvas-text`;
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({
  viewport: { width: 1440, height: 1000 },
  colorScheme: "dark",
  reducedMotion: "reduce",
});
page.setDefaultTimeout(15000);
page.on("dialog", (dialog) => void dialog.accept());
const errors: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));
const editor = page.locator(".ge-canvas-text-editor");
const fixed = page.getByLabel("고정 문구", { exact: true });
async function ready() {
  await expect(page.locator(".ge-preview-status").first()).toContainText(
    "현재 편집 내용",
  );
  await expect(page.locator(".ge-render-message")).toHaveCount(0);
}
async function start() {
  await ready();
  const box = await page.locator(".ge-canvas-input").boundingBox();
  assert.ok(box);
  await page.mouse.dblclick(
    box.x + box.width * (350 / 1920),
    box.y + box.height * (815 / 1080),
  );
  await expect(editor).toBeFocused();
}
async function stored(): Promise<GraphicDraft> {
  return page.evaluate(async () => {
    const id = new URLSearchParams(location.search).get("draft");
    const { access_token } = JSON.parse(
      localStorage.getItem("webcg-v2:127.0.0.1:56441:auth") ?? "null",
    );
    const result = await fetch(
      `/api/v2/workspaces/webcg-v2-local/drafts/${id}`,
      {
        headers: { Authorization: `Bearer ${access_token}` },
      },
    );
    if (!result.ok) throw new Error(`Read failed: ${result.status}`);
    return (await result.json()).draft;
  });
}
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
    .fill(`직접 문자 검증 ${crypto.randomUUID().slice(0, 8)}`);
  await page.getByRole("button", { name: "원본 만들기", exact: true }).click();
  await page.getByRole("button", { name: "텍스트 추가", exact: true }).click();
  await page
    .locator(".ge-asset-list button")
    .filter({ hasText: "SUIT Regular" })
    .first()
    .click();
  await page.getByRole("button", { name: "데이터", exact: true }).click();
  await start();
  await editor.fill("방송 그래픽 직접 편집");
  await expect(fixed).toHaveValue("방송 그래픽 직접 편집");
  await editor.press("Tab");
  await page.getByRole("button", { name: "실행 취소", exact: true }).click();
  await expect(fixed).toHaveValue("텍스트");
  await page.getByRole("button", { name: "다시 실행", exact: true }).click();
  await expect(fixed).toHaveValue("방송 그래픽 직접 편집");

  await start();
  await editor.fill("취소할 입력");
  await editor.press("Escape");
  await expect(fixed).toHaveValue("방송 그래픽 직접 편집");
  await start();
  await editor.press("Control+Home");
  await editor.press("Shift+ArrowRight");
  await editor.press("Shift+ArrowRight");
  await page.getByLabel("선택 글자색", { exact: true }).fill("#ff0000");
  await ready();
  await start();
  await editor.dispatchEvent("compositionstart");
  await editor.dispatchEvent("keydown", {
    key: "Delete",
    code: "Delete",
    isComposing: true,
  });
  await editor.dispatchEvent("keydown", {
    key: "z",
    code: "KeyZ",
    ctrlKey: true,
    isComposing: true,
  });
  await editor.dispatchEvent("compositionend", { data: "방송" });
  await expect(page.locator(".ge-elements > li")).toHaveCount(1);
  await expect(fixed).toHaveValue("방송 그래픽 직접 편집");
  await editor.press("Tab");
  const response = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes("/drafts/"),
  );
  await page.getByRole("button", { name: "초안 저장", exact: true }).click();
  assert.equal((await response).status(), 200);
  const draft = await stored();
  const node = draft.scene.elements[0];
  assert.equal(node?.type, "text");
  assert.ok(
    node?.type === "text" &&
      node.textFormatting?.runs.some((run) => run.style.color === "#ff0000"),
  );
  await page.reload();
  await page.getByRole("button", { name: "데이터", exact: true }).click();
  await expect(fixed).toHaveValue("방송 그래픽 직접 편집");
  assert.deepEqual(await stored(), draft);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    if (width === 390)
      await page
        .getByRole("button", { name: "미리보기·시험", exact: true })
        .click();
    await start();
    await ready();
    await page.screenshot({
      path: `${out}/${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await editor.press("Escape");
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await start();
  await editor.fill("첫째 줄\n둘째 줄\n셋째 줄\n넷째 줄");
  await expect(editor).toHaveAttribute("data-edit-mode", "input");
  await ready();
  await page.screenshot({
    path: `${out}/overflow.png`,
    fullPage: true,
    animations: "disabled",
  });
  assert.notEqual(
    await editor.evaluate((el) => getComputedStyle(el).color),
    "rgba(0, 0, 0, 0)",
  );
  await editor.press("Escape");
  await expect(fixed).toHaveValue("방송 그래픽 직접 편집");

  // Two bound elements must recover every trial run after cancellation.
  await page.getByRole("button", { name: "입력 필드", exact: true }).click();
  await page
    .getByRole("button", { name: "문구 필드 추가", exact: true })
    .click();
  await page.getByLabel("필수 입력", { exact: true }).uncheck();
  await page.getByRole("button", { name: "요소", exact: true }).click();
  await page
    .getByLabel("입력 필드 연결", { exact: true })
    .selectOption({ label: "문구 입력" });
  await page.getByRole("button", { name: "복제", exact: true }).click();
  const trialInput = page.getByLabel("시험 문구 · 원본에 저장되지 않음", {
    exact: true,
  });
  await expect(trialInput).toHaveValue("방송 그래픽 직접 편집");
  await trialInput.focus();
  await trialInput.press("Control+Home");
  await trialInput.press("Shift+ArrowRight");
  await trialInput.press("Shift+ArrowRight");
  await page.getByLabel("선택 글자색", { exact: true }).fill("#00ff00");
  await ready();
  const pixels = () =>
    page
      .locator(".ge-viewport canvas")
      .first()
      .evaluate((el: HTMLCanvasElement) => el.toDataURL());
  const beforeCancel = await pixels();
  await page.locator(".ge-elements > li button").first().click();
  await page.locator(".ge-canvas-input").focus();
  await page.locator(".ge-canvas-input").press("Enter");
  await expect(editor).toBeFocused();
  await editor.fill("완전히 달라진 문구");
  await ready();
  await editor.press("Escape");
  await ready();
  assert.equal(
    await pixels(),
    beforeCancel,
    "Cancel restores all bound trial runs",
  );
  assert.deepEqual(
    await stored(),
    draft,
    "Trial edits never write the original",
  );
  await page.getByRole("button", { name: "입력 필드", exact: true }).click();
  await page.getByLabel("필수 입력", { exact: true }).check();
  await page.getByRole("button", { name: "요소", exact: true }).click();
  await page.locator(".ge-canvas-input").focus();
  await page.locator(".ge-canvas-input").press("Enter");
  await expect(editor).toBeFocused();
  await editor.fill("");
  await expect(editor).toBeFocused();
  await editor.fill("필수 문구를 다시 입력");
  await expect(trialInput).toHaveValue("필수 문구를 다시 입력");
  await editor.press("Escape");
  await expect(trialInput).toHaveValue("방송 그래픽 직접 편집");
  await page.locator(".ge-canvas-input").focus();
  await page.locator(".ge-canvas-input").press("Enter");
  await editor.fill("");
  await editor.press("Control+Enter");
  await expect(page.locator(".ge-preview-error")).toContainText(
    "시험 입력 필요",
  );
  assert.deepEqual(errors, []);
  console.info(
    "PASS: canvas typing, panel synchronization, undo/redo, Escape, shared selection formatting, composition shortcut protection, real save/reopen, desktop/mobile, overflow input fallback and shared-field formatting restoration. IME events are synthetic; physical OS IME is not certified.",
  );
} finally {
  await browser.close();
}
