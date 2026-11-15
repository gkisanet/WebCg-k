import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, type Page, test } from "@playwright/test";
import type {} from "./grid-recovery-fixture";

async function installFixture(page: Page) {
  await page.route(/\/grid-recovery-fixture\/(?:\?.*)?$/, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/grid-recovery-fixture.tsx"></script></body></html>',
    }),
  );
}

async function fixture(page: Page) {
  await installFixture(page);
  await page.goto("/grid-recovery-fixture/");
  await expect(page.getByLabel("영역 이름", { exact: true })).toBeEditable({
    timeout: 30000,
  });
}

async function storedCount(page: Page) {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open("webcg-grid-drafts-v1", 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction("drafts", "readonly");
          const count = tx.objectStore("drafts").count();
          tx.oncomplete = () => {
            resolve(count.result);
            db.close();
          };
          tx.onerror = () => {
            reject(tx.error);
            db.close();
          };
        };
      }),
  );
}

async function draft(page: Page, value: string) {
  await page.getByLabel("영역 이름", { exact: true }).fill(value);
  await expect(page.locator(".grid-editor-status")).toContainText(
    "미저장 · 초안 보관됨",
  );
}

test("제품 그리드 초안은 새로고침·탭 재열기 뒤 복구하고 저장 성공 시 정리한다", async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await fixture(page);
  await draft(page, "복구할 영역");
  expect(await storedCount(page)).toBe(1);
  let prompted = false;
  page.once("dialog", async (dialog) => {
    prompted = dialog.type() === "beforeunload";
    await dialog.accept();
  });
  await page.reload();
  await expect(
    page.getByRole("button", { name: "초안 복구", exact: true }),
  ).toBeVisible();
  expect(prompted).toBe(true);
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "왼쪽 화면",
  );
  await page.getByRole("button", { name: "초안 복구", exact: true }).click();
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "복구할 영역",
  );
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "왼쪽 화면",
  );
  await page.getByRole("button", { name: "다시 실행", exact: true }).click();
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "복구할 영역",
  );
  await expect.poll(() => storedCount(page)).toBe(1);
  await page.close();
  const reopened = await context.newPage();
  await installFixture(reopened);
  await reopened.goto("/grid-recovery-fixture/");
  await reopened
    .getByRole("button", { name: "초안 복구", exact: true })
    .click();
  await expect(reopened.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "복구할 영역",
  );
  await reopened.getByRole("button", { name: "저장", exact: true }).click();
  await expect.poll(() => storedCount(reopened)).toBe(0);
  await expect(
    reopened.getByRole("button", { name: "저장", exact: true }),
  ).toBeDisabled();
  expect(
    await reopened.evaluate(() =>
      window.gridFixture.saves.map((value) => value.expected),
    ),
  ).toEqual([1]);
  expect(errors).toEqual([]);
});

test("브라우저 프로필을 닫았다가 다시 열어도 보관된 제품 초안을 복구한다", async () => {
  const profile = await mkdtemp(join(tmpdir(), "webcg-grid-recovery-"));
  const launch = () =>
    chromium.launchPersistentContext(profile, {
      baseURL: "http://127.0.0.1:5280",
      viewport: { width: 1440, height: 900 },
    });
  let browser = await launch();
  try {
    const page = await browser.newPage();
    await fixture(page);
    await draft(page, "브라우저를 닫아도 남을 편집");
    expect(await storedCount(page)).toBe(1);
    await browser.close();
    browser = await launch();
    const reopened = await browser.newPage();
    await installFixture(reopened);
    await reopened.goto("/grid-recovery-fixture/");
    await reopened
      .getByRole("button", { name: "초안 복구", exact: true })
      .click();
    await expect(reopened.getByLabel("영역 이름", { exact: true })).toHaveValue(
      "브라우저를 닫아도 남을 편집",
    );
    expect(await reopened.evaluate(() => window.gridFixture.saves)).toEqual([]);
  } finally {
    await browser.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test("복구 후보를 버리면 서버 저장본을 유지하며 재열기에 다시 제안하지 않는다", async ({
  page,
}) => {
  await fixture(page);
  await draft(page, "버릴 영역");
  page.once("dialog", (dialog) => dialog.accept());
  await page.reload();
  await page.getByRole("button", { name: "초안 버리기", exact: true }).click();
  await expect.poll(() => storedCount(page)).toBe(0);
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "왼쪽 화면",
  );
  await page.reload();
  await expect(page.getByLabel("영역 이름", { exact: true })).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "초안 복구", exact: true }),
  ).toHaveCount(0);
  expect(await page.evaluate(() => window.gridFixture.saves)).toEqual([]);
});

test("서버 revision 충돌은 명시적 선택 전 저장하지 않고 서버본 채택 뒤에도 내 초안을 되돌린다", async ({
  page,
}) => {
  await fixture(page);
  await draft(page, "내 영역");
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 16;
    canvas.height = 9;
    const drawing = canvas.getContext("2d");
    if (!drawing) throw new Error("Missing comparison image context");
    drawing.fillStyle = "#5b8dee";
    drawing.fillRect(0, 0, 16, 9);
    const encoded = canvas.toDataURL("image/png").split(",")[1];
    if (!encoded) throw new Error("Missing comparison image data");
    return encoded;
  });
  await page.getByLabel("참고 이미지 파일", { exact: true }).setInputFiles({
    name: "comparison.png",
    mimeType: "image/png",
    buffer: Buffer.concat([
      Buffer.from(image, "base64"),
      Buffer.alloc(1024 * 1024),
    ]),
  });
  await expect(
    page.getByRole("img", { name: "참고 이미지: comparison.png", exact: true }),
  ).toBeVisible();
  await page.evaluate(() => window.gridFixture.source("동료의 그리드", 2));
  await expect(page.getByRole("alert")).toContainText("기준 r1");
  await expect(page.getByRole("alert")).toContainText("r2");
  await expect(
    page.getByRole("button", { name: "저장", exact: true }),
  ).toBeDisabled();
  await page.getByText("그리드 내용 비교", { exact: true }).click();
  const comparison = page.getByLabel("내 초안 상세 비교", { exact: true });
  await expect(
    comparison.getByRole("img", {
      name: "내 초안 참고 이미지: comparison.png",
    }),
  ).toBeVisible();
  await expect(comparison.locator("pre")).toContainText(
    '"name": "comparison.png"',
  );
  await expect(comparison.locator("pre")).not.toContainText("data:image/");
  expect((await comparison.locator("pre").innerText()).length).toBeLessThan(
    10000,
  );
  await expect(comparison.locator("pre")).toHaveCSS("max-height", "240px");
  await page.screenshot({
    path: "../../.local/v2/workflow-improvements/grid-conflict-comparison.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "저장본 불러오기", exact: true })
    .click();
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "왼쪽 화면",
  );
  await page.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "내 영역",
  );
  await page.evaluate(() => window.gridFixture.source("동료의 그리드", 3));
  await expect(page.getByRole("alert")).toContainText("r3");
  await page.evaluate(() => window.gridFixture.blocked(true));
  await expect(
    page.getByRole("button", { name: "내 초안으로 계속", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "저장본 불러오기", exact: true }),
  ).toBeDisabled();
  await page.evaluate(() => window.gridFixture.blocked(false));
  await page
    .getByRole("button", { name: "내 초안으로 계속", exact: true })
    .click();
  expect(await page.evaluate(() => window.gridFixture.saves)).toEqual([]);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  expect(
    await page.evaluate(() =>
      window.gridFixture.saves.map((value) => value.expected),
    ),
  ).toEqual([3]);
});

test("권한 회수·계정·작업공간 전환 시 개인 초안은 숨기고 같은 사용자 복귀에만 복원한다", async ({
  page,
}) => {
  await fixture(page);
  await draft(page, "개인 편집");
  await page.evaluate(() => window.gridFixture.editable(false));
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "왼쪽 화면",
  );
  await expect(
    page.getByLabel("영역 이름", { exact: true }),
  ).not.toBeEditable();
  await expect(page.getByText("개인 편집", { exact: true })).toHaveCount(0);
  await page
    .getByRole("button", { name: "영역 선택: 오른쪽 화면", exact: true })
    .click();
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "오른쪽 화면",
  );
  await expect(
    page.getByLabel("영역 이름", { exact: true }),
  ).not.toBeEditable();
  await page.evaluate(() => {
    window.gridFixture.actor("other-actor");
    window.gridFixture.editable(true);
  });
  await expect(page.getByLabel("영역 이름", { exact: true })).toBeEnabled();
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "왼쪽 화면",
  );
  await page.evaluate(() => {
    window.gridFixture.actor("fixture-actor");
    window.gridFixture.workspace("other-workspace");
  });
  await expect(page.getByLabel("영역 이름", { exact: true })).toBeEnabled();
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "왼쪽 화면",
  );
  await page.evaluate(() => window.gridFixture.workspace("fixture-workspace"));
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "개인 편집",
  );
  expect(await page.evaluate(() => window.gridFixture.saves)).toEqual([]);
});

test("브라우저 초안 보관 실패는 입력을 유지하고 이탈 취소 후 다시 보관할 수 있다", async ({
  page,
}) => {
  await fixture(page);
  await page.evaluate(() => {
    const original = indexedDB.open.bind(indexedDB);
    Object.assign(window, {
      restoreGridStorage: () => {
        indexedDB.open = original;
      },
    });
    indexedDB.open = () => {
      throw new DOMException("quota", "QuotaExceededError");
    };
  });
  await page
    .getByLabel("영역 이름", { exact: true })
    .fill("아직 보관하지 못한 영역");
  await expect(page.getByRole("alert")).toContainText(
    "초안을 이 브라우저에 보관하지 못했습니다",
  );
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("link", { name: "그리드 목록으로 돌아가기" }).click();
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "아직 보관하지 못한 영역",
  );
  await page.evaluate(() =>
    (
      window as unknown as { restoreGridStorage: () => void }
    ).restoreGridStorage(),
  );
  await page
    .getByRole("button", { name: "초안 보관 다시 시도", exact: true })
    .click();
  await expect(page.locator(".grid-editor-status")).toContainText(
    "미저장 · 초안 보관됨",
  );
  expect(await storedCount(page)).toBe(1);
});

test("읽기 전용 재진입 뒤 편집 권한을 얻어도 복구 선택 전에는 보관본을 지우지 않는다", async ({
  page,
}) => {
  await fixture(page);
  await draft(page, "권한 복귀 뒤 복구할 영역");
  page.once("dialog", (dialog) => dialog.accept());
  await page.goto("/grid-recovery-fixture/?readonly=1");
  await expect(
    page.getByLabel("영역 이름", { exact: true }),
  ).not.toBeEditable();
  await expect(
    page.getByRole("button", { name: "초안 복구", exact: true }),
  ).toHaveCount(0);
  expect(await storedCount(page)).toBe(1);
  await page.evaluate(() => window.gridFixture.editable(true));
  await expect(
    page.getByRole("button", { name: "초안 복구", exact: true }),
  ).toBeVisible();
  expect(await storedCount(page)).toBe(1);
  await page.goto("/grid-recovery-fixture/");
  await page.getByRole("button", { name: "초안 복구", exact: true }).click();
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "권한 복귀 뒤 복구할 영역",
  );
});

test("다른 탭의 선택·편집·저장이 먼저 보관한 초안을 지우거나 덮지 않는다", async ({
  page,
  context,
}) => {
  await fixture(page);
  const other = await context.newPage();
  await fixture(other);
  await draft(page, "먼저 보관한 탭의 영역");
  await other
    .getByRole("button", { name: "영역 선택: 오른쪽 화면", exact: true })
    .click();
  await expect(other.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "오른쪽 화면",
  );
  expect(await storedCount(other)).toBe(1);
  await other.getByLabel("영역 이름", { exact: true }).fill("다른 탭의 편집");
  await expect(other.getByRole("alert")).toContainText("다른 탭에 보관된 초안");
  await expect(other.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "다른 탭의 편집",
  );
  let warned = false;
  other.once("dialog", async (dialog) => {
    warned = true;
    await dialog.dismiss();
  });
  await other.getByRole("link", { name: "그리드 목록으로 돌아가기" }).click();
  expect(warned).toBe(true);
  await other.getByRole("button", { name: "저장", exact: true }).click();
  await expect(
    other.getByRole("button", { name: "저장", exact: true }),
  ).toBeDisabled();
  expect(await other.evaluate(() => window.gridFixture.saves.length)).toBe(1);
  expect(await storedCount(other)).toBe(1);
  page.once("dialog", (dialog) => dialog.accept());
  await page.reload();
  await page.getByRole("button", { name: "초안 복구", exact: true }).click();
  await expect(page.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "먼저 보관한 탭의 영역",
  );
});

test("서버 저장본과 같은 잔여 보관본을 정리한 뒤에도 새 편집을 보관하고 복구한다", async ({
  page,
  context,
}) => {
  await fixture(page);
  await draft(page, "임시 보관본");
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("webcg-grid-drafts-v1", 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction("drafts", "readwrite");
          const store = tx.objectStore("drafts");
          const read = store.openCursor();
          read.onsuccess = () => {
            const cursor = read.result;
            if (!cursor) throw new Error("Missing fixture draft");
            cursor.update({ ...cursor.value, present: cursor.value.base });
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        };
      }),
  );
  await page.close();
  const reopened = await context.newPage();
  await fixture(reopened);
  await expect.poll(() => storedCount(reopened)).toBe(0);
  await expect(
    reopened.getByRole("button", { name: "초안 복구", exact: true }),
  ).toHaveCount(0);
  await draft(reopened, "잔여 보관본 정리 뒤 새 영역");
  reopened.once("dialog", (dialog) => dialog.accept());
  await reopened.reload();
  await reopened
    .getByRole("button", { name: "초안 복구", exact: true })
    .click();
  await expect(reopened.getByLabel("영역 이름", { exact: true })).toHaveValue(
    "잔여 보관본 정리 뒤 새 영역",
  );
});
