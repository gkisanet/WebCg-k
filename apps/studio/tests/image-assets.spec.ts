import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import sharp from "sharp";
import { imageQuality } from "../src/features/assets/image-quality";
import { openMenuPage } from "./workspace-navigation";

const fixture = (name: string) =>
  fileURLToPath(
    new URL(`../../../tests/v2/fixtures/assets/${name}`, import.meta.url),
  );
const screenshot = (name: string) =>
  fileURLToPath(
    new URL(
      `../../../.local/v2/navigation-preview/${name}.png`,
      import.meta.url,
    ),
  );
async function assetsPage(page: Page) {
  await openMenuPage(page, "이미지·자산");
}
async function designer(page: Page) {
  await page.goto("/assets/");
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await assetsPage(page);
}
async function upload(page: Page, name: string, scope = "private") {
  await page
    .getByRole("button", { name: "이미지 업로드", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "이미지 자산 업로드" });
  await dialog
    .getByLabel("이미지 파일", { exact: true })
    .setInputFiles(fixture("media-uhd.png"));
  await dialog.getByLabel("이름", { exact: true }).fill(name);
  await dialog
    .getByRole("combobox", { name: "공유 범위", exact: true })
    .selectOption(scope);
  await expect(
    dialog.getByRole("button", { name: "이미지 등록", exact: true }),
  ).toBeEnabled();
  return dialog;
}

test("원본 해상도를 고정 HD 기준으로 안내하고 화면 비율은 별도로 확인한다", () => {
  expect(imageQuality({ width: 1920, height: 1080 })).toMatchObject({
    level: "sufficient",
    sufficient: true,
    differentAspect: false,
  });
  expect(imageQuality({ width: 3840, height: 2160 })).toMatchObject({
    level: "roomy",
    sufficient: true,
    differentAspect: false,
  });
  expect(imageQuality({ width: 1280, height: 720 })).toMatchObject({
    level: "small",
    sufficient: false,
    differentAspect: false,
  });
  expect(imageQuality({ width: 2160, height: 3840 })).toMatchObject({
    level: "sufficient",
    sufficient: true,
    differentAspect: true,
  });
  expect(imageQuality({ width: 1080, height: 1920 })).toMatchObject({
    level: "small",
    sufficient: false,
    differentAspect: true,
  });
  // Total pixel count alone must not mark narrow or short images sufficient.
  expect(imageQuality({ width: 4000, height: 1000 }).sufficient).toBe(false);
  expect(imageQuality({ width: 1919, height: 1080 }).sufficient).toBe(false);
  expect(imageQuality({ width: 1920, height: 1079 }).sufficient).toBe(false);
});

test("UHD 업로드 원본 보존·취소 초안·목록/표·상세·공유 정보 왕복", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await designer(page);
  const dialog = await upload(page, "보존할 UHD 이미지");
  await expect(dialog.locator('[data-quality="ok"]')).toHaveCount(1);
  await expect(
    dialog.getByRole("region", { name: "HD 해상도 안내" }),
  ).toContainText("HD 기준 크기에 여유가 있습니다");
  await expect(
    dialog.locator('input[type="number"], input[type="range"]'),
  ).toHaveCount(0);
  await dialog
    .getByRole("textbox", { name: "설명", exact: true })
    .fill("투명 배경 포함 원본");
  await page.screenshot({ path: screenshot("image-upload-uhd") });
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "이미지 업로드", exact: true }),
  ).toBeFocused();
  await expect(page.locator(".resource-card")).toHaveCount(4);
  await page
    .getByRole("button", { name: "이미지 업로드", exact: true })
    .click();
  await expect(dialog.getByLabel("이름", { exact: true })).toHaveValue(
    "보존할 UHD 이미지",
  );
  await dialog
    .getByRole("button", { name: "이미지 등록", exact: true })
    .click();
  const detail = page.locator("#resource-detail");
  await expect(detail).toContainText("보존할 UHD 이미지");
  await detail.getByRole("button", { name: "자산 설명", exact: true }).focus();
  await expect(page.getByRole("tooltip")).toContainText("투명 배경 포함 원본");
  await page.keyboard.press("Escape");
  await expect(detail).toContainText("3840 × 2160px");
  const source = await detail
    .getByRole("link", { name: "원본 다운로드" })
    .getAttribute("href");
  const actual = await page.evaluate(async (url) => {
    const bytes = await (await fetch(url ?? "")).arrayBuffer();
    return Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    )
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("");
  }, source);
  expect(actual).toBe(
    createHash("sha256")
      .update(await readFile(fixture("media-uhd.png")))
      .digest("hex"),
  );
  await page.getByRole("button", { name: "목록 보기", exact: true }).click();
  const row = page.getByRole("row").filter({ hasText: "보존할 UHD 이미지" });
  await expect(row).toContainText("3840 × 2160");
  await page.getByRole("button", { name: "해상도 정렬", exact: true }).click();
  await expect(
    page.getByRole("columnheader", { name: "해상도", exact: true }),
  ).toHaveAttribute("aria-sort", "ascending");
  await detail.getByRole("link", { name: "관련 소통 보기" }).click();
  await page.getByRole("link", { name: "자료로 돌아가기" }).click();
  await expect(page.locator("#resource-detail")).toContainText(
    "보존할 UHD 이미지",
  );
  expect(errors).toEqual([]);
});

test("고정 HD 안내와 손상/위장 파일 차단, 세로 JPEG 방향 및 모바일", async ({
  page,
}) => {
  await designer(page);
  const dialog = await upload(page, "작게 사용할 이미지");
  await dialog
    .getByLabel("이미지 파일", { exact: true })
    .setInputFiles(fixture("guide-photo-1280.png"));
  const guide = dialog.getByRole("region", { name: "HD 해상도 안내" });
  await expect(guide.locator('[data-quality="low"]')).toHaveCount(1);
  await expect(guide).toContainText("HD 전체 화면에는 작습니다");
  await expect(guide).toContainText(
    "작은 영역의 사진으로는 사용할 수 있습니다",
  );
  await expect(guide.locator("input, select, button")).toHaveCount(0);
  await page.screenshot({ path: screenshot("image-upload-hd-small") });
  await expect(
    dialog.getByRole("button", { name: "이미지 등록", exact: true }),
  ).toBeEnabled();
  await dialog.getByLabel("이미지 파일", { exact: true }).setInputFiles({
    name: "fake.png",
    mimeType: "image/png",
    buffer: Buffer.from("<svg><script>0</script></svg>"),
  });
  await expect(dialog.getByRole("alert")).toContainText("형식");
  await expect(
    dialog.getByRole("button", { name: "이미지 등록", exact: true }),
  ).toBeDisabled();
  const jpeg = await sharp({
    create: { width: 800, height: 400, channels: 3, background: "#887744" },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  await dialog.getByLabel("이미지 파일", { exact: true }).setInputFiles({
    name: "portrait.jpg",
    mimeType: "image/jpeg",
    buffer: jpeg,
  });
  await expect(dialog.locator(".image-upload-file-info")).toContainText(
    "400 × 800px",
  );
  await expect(guide).toContainText("HD 화면과 비율이 다릅니다");
  await expect(guide.getByRole("img")).toHaveCSS("object-fit", "contain");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await dialog
    .getByRole("button", { name: "이미지 등록", exact: true })
    .scrollIntoViewIfNeeded();
  await dialog
    .getByRole("button", { name: "이미지 등록", exact: true })
    .click();
  await expect(page.locator("#resource-detail")).toBeVisible();
  await page.screenshot({ path: screenshot("image-asset-mobile") });
  await page.keyboard.press("Escape");
  await expect(
    page.locator('.resource-card[aria-pressed="false"]').first(),
  ).toBeVisible();
});

test("자산 공개 범위·역할·작업공간 격리와 그래픽 선택창 연결", async ({
  page,
}) => {
  await designer(page);
  const dialog = await upload(page, "내 개인 이미지");
  await dialog
    .getByRole("button", { name: "이미지 등록", exact: true })
    .click();
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /김하늘/ }).click();
  await assetsPage(page);
  await expect(
    page.locator(".resource-card").filter({ hasText: "내 개인 이미지" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await assetsPage(page);
  await page
    .locator(".resource-card")
    .filter({ hasText: "내 개인 이미지" })
    .click();
  await page
    .locator("#resource-detail")
    .getByRole("button", { name: "이미지 정보 수정", exact: true })
    .click();
  const edit = page.getByRole("dialog", {
    name: "이미지 정보 수정",
    exact: true,
  });
  await edit
    .getByRole("combobox", { name: "공유 범위", exact: true })
    .selectOption("workspace");
  await edit.getByRole("button", { name: "저장", exact: true }).click();
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /박서윤/ }).click();
  await assetsPage(page);
  await expect(
    page.locator(".resource-card").filter({ hasText: "내 개인 이미지" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "이미지 업로드", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "예시 사용자 전환" }).click();
  await page.getByRole("menuitem", { name: /이지안/ }).click();
  await assetsPage(page);
  await page
    .getByRole("button", { name: "작업공간 선택", exact: true })
    .click();
  await page.getByRole("menuitem", { name: /새 작업공간/ }).click();
  await assetsPage(page);
  await expect(page.locator(".resource-card")).toHaveCount(0);
  await page
    .getByRole("button", { name: "작업공간 선택", exact: true })
    .click();
  await page.getByRole("menuitem", { name: /보도 제작팀/ }).click();
  await assetsPage(page);
  await page
    .getByRole("navigation", { name: "업무 메뉴" })
    .getByRole("link", { name: "그래픽 원본", exact: true })
    .click();
  await page.locator(".resource-card").first().click();
  await page
    .locator(
      ".resource-card-wrapper:has(> .resource-card[aria-pressed=true]), tr[data-state=selected]",
    )
    .getByRole("link", { name: "그래픽 에디터 열기" })
    .click();
  await page.getByRole("button", { name: "이미지", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "이미지 선택" });
  await picker.getByRole("button", { name: /내 개인 이미지/ }).click();
  await picker
    .getByRole("button", { name: "이미지 적용", exact: true })
    .click();
  await expect(
    page.getByRole("button", {
      name: "레이어 선택: 내 개인 이미지 1",
      exact: true,
    }),
  ).toBeVisible();
});

test("파일 드롭은 실제 픽셀을 읽고 다중 파일과 용량 초과를 안내한다", async ({
  page,
}) => {
  await designer(page);
  await page
    .getByRole("button", { name: "이미지 업로드", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "이미지 자산 업로드" });
  const contents = Array.from(await readFile(fixture("media-hd.png")));
  const transfer = await page.evaluateHandle((bytes) => {
    const data = new DataTransfer();
    data.items.add(
      new File([new Uint8Array(bytes)], "drop.png", { type: "image/png" }),
    );
    return data;
  }, contents);
  await dialog
    .locator(".image-file-drop")
    .dispatchEvent("drop", { dataTransfer: transfer });
  await expect(dialog.locator(".image-upload-file-info")).toContainText(
    "1920 × 1080px",
  );
  await expect(dialog.locator('[data-quality="ok"]')).toHaveCount(1);
  const oversized = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(
      new File([new Uint8Array(20 * 1024 * 1024 + 1)], "large.png", {
        type: "image/png",
      }),
    );
    return data;
  });
  await dialog
    .locator(".image-file-drop")
    .dispatchEvent("drop", { dataTransfer: oversized });
  await oversized.dispose();
  await expect(dialog.getByRole("alert")).toContainText("20MB 이하");
  await transfer.evaluate((data) =>
    data.items.add(new File(["extra"], "extra.png", { type: "image/png" })),
  );
  await dialog
    .locator(".image-file-drop")
    .dispatchEvent("drop", { dataTransfer: transfer });
  await expect(dialog.getByRole("alert")).toContainText("한 번에 한 개");
  await transfer.dispose();
});

test("상세는 요약만 표시하고 정보 수정은 모달의 저장 때만 반영한다", async ({
  page,
}) => {
  await designer(page);
  await page.locator(".resource-card").first().click();
  const detail = page.locator("#resource-detail");
  await expect(detail.locator("input, select, textarea")).toHaveCount(0);
  await detail
    .getByRole("button", { name: "이미지 정보 수정", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "이미지 정보 수정",
    exact: true,
  });
  await dialog.getByLabel("이름", { exact: true }).fill("수정한 이미지 이름");
  await dialog
    .getByRole("textbox", { name: "설명", exact: true })
    .fill("수정 모달에서 저장한 설명");
  const guide = dialog.getByRole("region", { name: "HD 해상도 안내" });
  await expect(guide).toContainText("방송 화면 1920 × 1080px");
  await expect(guide.locator("input, select, button")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(detail.getByRole("heading", { level: 2 })).toHaveText(
    "UHD 방송 배경 · 예시",
  );
  await expect(
    detail.getByRole("button", { name: "이미지 정보 수정", exact: true }),
  ).toBeFocused();
  await detail
    .getByRole("button", { name: "이미지 정보 수정", exact: true })
    .click();
  await expect(dialog.getByLabel("이름", { exact: true })).toHaveValue(
    "수정한 이미지 이름",
  );
  await page.screenshot({ path: screenshot("image-edit-modal") });
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await expect(detail.getByRole("heading", { level: 2 })).toHaveText(
    "수정한 이미지 이름",
  );
  await detail.getByRole("button", { name: "자산 설명", exact: true }).focus();
  await expect(page.getByRole("tooltip")).toContainText(
    "수정 모달에서 저장한 설명",
  );
  await page.keyboard.press("Escape");
  await expect(detail.locator("input, select, textarea")).toHaveCount(0);
  await page.screenshot({ path: screenshot("image-detail-compact") });
});
