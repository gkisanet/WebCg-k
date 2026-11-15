/** Reuses the current-graphic runner's disposable workspace and authenticated page. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { type GraphicPublication, isCuesheetGraphic } from "@webcg/contracts";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";

export async function verifyLinkedCueEditing({
  page,
  publication,
  request,
  url,
  out,
}: {
  page: Page;
  publication: GraphicPublication;
  request: <T>(path: string, method?: string, body?: unknown) => Promise<T>;
  url: (path: string) => string;
  out: string;
}) {
  const workspace = publication.workspaceId,
    id = `linked-${randomUUID()}`;
  const created = await request<CuesheetRecord>("/cuesheets", "POST", {
    id,
    title: "입력 연결 보정 검증",
    airDate: null,
  });
  const first = newUsage(
      id,
      workspace,
      publication,
      "first",
      "연결된 요소 수정",
    ),
    second = newUsage(
      id,
      workspace,
      publication,
      "second",
      "변경하지 않을 항목",
    );
  await request(`/cuesheets/${id}`, "PUT", {
    expectedRevision: created.cuesheet.revision,
    title: created.cuesheet.title,
    airDate: null,
    items: [newSection(id, workspace, "section", "입력 연결"), first, second],
  });
  const source = publication.definition.editorSource;
  assert(source);
  const text = source.document.elements.find(
      (n) => n.type === "text" && n.fieldId,
    ),
    photo = source.document.elements.find(
      (n) => n.type === "image" && n.fieldId,
    ),
    fixed = source.document.elements.find((n) => n.type === "rect");
  assert(text && photo && fixed);
  const read = () => request<CuesheetRecord>(`/cuesheets/${id}`);
  const original = await read();
  const publicationPath = `/publications/${publication.definition.id}/revisions/${publication.definition.revision}`;
  const open = async () => {
    await page.goto(url(`/cuesheets/${id}/`));
    await page.locator('[data-cue-select="first"]').click();
    await page
      .getByRole("button", { name: "이번만 편집", exact: true })
      .click();
  };
  await open();
  const dialog = page.getByRole("dialog", { name: "이번만 편집", exact: true });
  const select = async (name: string) =>
    dialog
      .getByRole("button", { name: `레이어 선택: ${name}`, exact: true })
      .click();
  await select(fixed.name);
  await expect(
    dialog.getByRole("spinbutton", { name: "X", exact: true }),
  ).toBeDisabled();
  await select(photo.name);
  await expect(
    dialog.getByRole("spinbutton", { name: "X", exact: true }),
  ).toBeEnabled();
  await expect(
    dialog.getByRole("button", { name: "크롭", exact: true }),
  ).toBeEnabled();
  await select(text.name);
  await expect(
    dialog.getByRole("combobox", { name: "서체", exact: true }),
  ).toBeEnabled();
  const x = dialog.getByRole("spinbutton", { name: "X", exact: true });
  await x.fill(String(text.x + 30));
  await x.press("Enter");
  await page.screenshot({
    path: `${out}/linked-cue-editing.png`,
    fullPage: true,
  });
  await dialog
    .getByRole("button", { name: "이번 항목에 적용", exact: true })
    .click();
  await page.getByRole("button", { name: "항목 저장", exact: true }).click();
  const xTarget = publication.definition.editorExposedProperties?.find(
    (p) => p.nodeId === text.id && p.property === "x",
  );
  assert(xTarget);
  await expect
    .poll(async () => {
      const item = (await read()).items.find((item) => item.id === "first");
      return item && isCuesheetGraphic(item)
        ? item.instance.editorOverrides?.[xTarget.id]
        : null;
    })
    .toBe(text.x + 30);
  const edited = await read();
  assert.deepEqual(
    edited.items.find((i) => i.id === "second"),
    original.items.find((i) => i.id === "second"),
  );
  assert.deepEqual(await request(publicationPath), publication);
  await open();
  await select(text.name);
  await expect(x).toHaveValue(String(text.x + 30));
  await dialog
    .getByRole("button", { name: "허용된 보정 초기화", exact: true })
    .click();
  await expect(x).toHaveValue(String(text.x));
  await dialog
    .getByRole("button", { name: "이번 항목에 적용", exact: true })
    .click();
  await page.getByRole("button", { name: "항목 저장", exact: true }).click();
  await expect
    .poll(async () => {
      const item = (await read()).items.find((item) => item.id === "first");
      return item && isCuesheetGraphic(item)
        ? Object.keys(item.instance.editorOverrides ?? {}).length
        : -1;
    })
    .toBe(0);
  assert.deepEqual(await request(publicationPath), publication);
  return [
    "Connected text/photo corrections work without checkboxes; fixed shapes stay read-only; save/reopen/reset preserve the pinned publication and the other cue item",
  ];
}
