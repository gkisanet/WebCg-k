import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import {
  compileStaticEditor,
  type GraphicUsage,
  prepareGraphicPublication,
} from "@webcg/contracts";
import { staticEditorOverrideFixture } from "../../../tests/v2/fixtures/static-editor-overrides";

async function setup(page: Page, mode = "") {
  const { draft, source, request } = staticEditorOverrideFixture();
  source.document.elements = source.document.elements.filter(
    (n) => n.id === "name" || n.id === "job",
  );
  source.document.fields = source.document.fields?.filter(
    (f) => f.type === "text",
  );
  draft.editorSource = source;
  draft.editorExposedProperties = draft.editorExposedProperties?.filter((p) =>
    source.document.elements.some((n) => n.id === p.nodeId),
  );
  if (mode === "legacy")
    draft.editorExposedProperties = draft.editorExposedProperties?.filter(
      (p) => p.property !== "textFormatting",
    );
  draft.scene = compileStaticEditor(source, draft.scene);
  for (const font of draft.scene.fonts)
    font.url = `/api/v2/workspaces/${draft.workspaceId}/assets/${font.id}/revisions/${font.revision}/content`;
  draft.form = draft.scene.fields.map((f) => ({
    fieldId: f.id,
    help: "",
    semanticId: null,
  }));
  draft.elementMetadata = draft.elementMetadata.filter((m) =>
    source.document.elements.some((n) => n.id === m.nodeId),
  );
  const publication = prepareGraphicPublication(draft, 1, 1);
  const usage: GraphicUsage = {
    schemaVersion: 1,
    workspaceId: publication.workspaceId,
    cuesheetId: "format-cue",
    id: "format-item",
    revision: 1,
    title: "부분 서식 항목",
    parentId: null,
    instance: request.instance,
    data: { revision: 1, values: { headline: "긴급 김민서", job: "기자" } },
  };
  await page.addInitScript(
    (value) => {
      window.cuePreviewData = value;
    },
    { publication, usage },
  );
  const font = await readFile(
    "../../tests/v2/fixtures/assets/SUIT-Regular.woff2",
  );
  await page.route(/\/(?:SUIT|GowunBatang)-.*\.woff2$/, (route) =>
    route.fulfill({ contentType: "font/woff2", body: font }),
  );
  await page.route(
    "**/api/v2/workspaces/*/assets/*/revisions/*/content",
    (route) => route.fulfill({ contentType: "font/woff2", body: font }),
  );
  await page.route(/\/cue-format-fixture\/(?:\?.*)?$/, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><body><div id="root"></div><script type="module" src="/tests/fixtures/cue-format.tsx"></script></body></html>',
    }),
  );
  await page.goto(
    `/cue-format-fixture/${mode === "readonly" ? "?readonly" : ""}`,
  );
  await page.getByRole("button", { name: "이번만 편집", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "이번만 편집", exact: true });
  await editor
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  return editor;
}
const format = (page: Page) =>
  page.getByRole("dialog", { name: "부분 문자 서식", exact: true });
async function selectText(page: Page) {
  const field = format(page).getByRole("textbox", { name: "서식 편집 문구" });
  await expect(field).toHaveValue("긴급 김민서");
  await expect(field).toHaveAttribute("readonly", "");
  await field.evaluate((node: HTMLTextAreaElement) => {
    node.focus();
    node.setSelectionRange(3, 4);
    document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
  });
  await expect
    .poll(() =>
      field.evaluate((node: HTMLTextAreaElement) => ({
        start: node.selectionStart,
        end: node.selectionEnd,
      })),
    )
    .toEqual({ start: 3, end: 4 });
  await expect(
    format(page).getByText("선택한 글자: 김", { exact: true }),
  ).toBeVisible();
  await format(page)
    .getByLabel("부분 글자 색", { exact: true })
    .fill("#ff0000");
}

test("제품 이번만 편집에서 부분 서식을 취소·적용·되돌림·저장 후 재열기한다", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const editor = await setup(page);
  const preview = editor.locator(".cue-item-canvas .playout-preview");
  await expect(preview).toHaveAttribute("data-status", "ready");
  const before = await preview
    .locator("canvas")
    .evaluate((node: HTMLCanvasElement) => node.toDataURL());
  const opener = editor.getByRole("button", { name: "부분 서식", exact: true });
  await opener.click();
  await selectText(page);
  await page.keyboard.press("Escape");
  await expect(format(page)).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(
    editor.getByRole("button", { name: "이번 편집 되돌리기", exact: true }),
  ).toBeDisabled();
  await opener.click();
  await selectText(page);
  await format(page).getByRole("button", { name: "밑줄", exact: true }).click();
  await page.screenshot({ path: info.outputPath("cue-partial-text.png") });
  await format(page).getByRole("button", { name: "적용", exact: true }).click();
  await expect(preview).toHaveAttribute("data-status", "ready");
  await expect
    .poll(() =>
      preview
        .locator("canvas")
        .evaluate((node: HTMLCanvasElement) => node.toDataURL()),
    )
    .not.toBe(before);
  const undo = editor.getByRole("button", {
    name: "이번 편집 되돌리기",
    exact: true,
  });
  await expect(undo).toBeEnabled();
  await undo.click();
  await opener.click();
  await selectText(page);
  await expect(
    format(page).getByRole("button", { name: "밑줄", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  await format(page).getByRole("button", { name: "취소", exact: true }).click();
  await editor
    .getByRole("button", { name: "이번 편집 다시 실행", exact: true })
    .click();
  await editor
    .getByRole("button", { name: "이번 항목에 적용", exact: true })
    .click();
  await expect(editor).toHaveCount(0);
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await page.getByRole("button", { name: "저장본 복원", exact: true }).click();
  const stored = JSON.parse(
    await page.getByLabel("저장된 항목").innerText(),
  ) as GraphicUsage;
  expect(
    stored.instance.editorOverrides?.["name.textFormatting"],
  ).toMatchObject({
    sourceText: "긴급 김민서",
    runs: [{ start: 3, end: 4, style: { color: "#ff0000", underline: true } }],
  });
  expect(stored.data.values.headline).toBe("긴급 김민서");
  await page.getByRole("button", { name: "이번만 편집", exact: true }).click();
  await editor
    .getByRole("button", { name: "레이어 선택: 이름", exact: true })
    .click();
  await opener.click();
  await selectText(page);
  await expect(
    format(page).getByRole("button", { name: "밑줄", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(errors).toEqual([]);
});

for (const mode of ["readonly", "legacy"])
  test(`부분 서식은 ${mode} 권한과 게시본 범위를 지킨다`, async ({ page }) => {
    const editor = await setup(page, mode);
    await expect(
      editor.getByRole("button", { name: "부분 서식", exact: true }),
    ).toBeDisabled();
  });
