/** Real API/Runtime checks for the promoted current cue item editor.
 * The caller owns authentication, pages, servers and their cleanup. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import {
  compileStaticEditor,
  type EditorExposedProperty,
  type GraphicDraft,
  type GraphicPublication,
  type GraphicUsage,
  isCuesheetGraphic,
  type PlayoutProject,
  parseGraphicDraft,
  staticEditorNodeLocked,
  staticEditorRegisteredFace,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { newGraphicElement } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import type {
  CuesheetRecord,
  StoredAsset,
} from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";

type Options = {
  a: Page;
  c: Page;
  readOnly?: Page;
  api: <T>(
    path: string,
    method?: string,
    body?: unknown,
    role?: string,
  ) => Promise<T>;
  workspace: string;
  font: Extract<StoredAsset, { kind: "font" }>;
  draft: GraphicDraft;
  out: string;
  url: (path: string) => string;
  check: (label: string) => void;
  reauthenticate: (page: Page) => Promise<void>;
};

export async function verifyCurrentCueItemEditor({
  a,
  c,
  readOnly,
  api,
  workspace,
  font,
  draft,
  out,
  url,
  check,
  reauthenticate,
}: Options) {
  await mkdir(out, { recursive: true });
  assert(font.sha256, "actual registered font SHA is required");
  const storedFont = await api<StoredAsset>(
    `/assets/${font.id}/revisions/${font.revision}`,
  );
  assert.equal(storedFont.kind, "font");
  assert.equal(storedFont.workspaceId, workspace);
  assert.equal(storedFont.sha256, font.sha256);
  assert.deepEqual(storedFont.descriptor, font.descriptor);
  const reporterFont = await api<StoredAsset>(
    `/assets/${font.id}/revisions/${font.revision}`,
    "GET",
    undefined,
    "C",
  );
  assert.equal(reporterFont.sha256, font.sha256);

  const seed = structuredClone(draft);
  seed.id = randomUUID();
  seed.graphicId = randomUUID();
  seed.revision = 1;
  seed.basePublication = null;
  seed.workspaceId = workspace;
  seed.metadata = {
    ...seed.metadata,
    title: "실제 섹션 항목 편집 검증",
    programIds: [],
  };
  delete seed.editorSource;
  delete seed.editorExposedProperties;
  seed.exposedProperties = [];
  seed.scene.elements = seed.scene.elements.filter(
    (node) => node.type === "rect" || node.type === "text",
  );
  seed.scene.fields = seed.scene.fields.filter(
    (field) => field.type === "string",
  );
  seed.scene.assets = [];
  seed.scene.assetFamilies = [];
  seed.scene.fonts = [structuredClone(font.descriptor)];
  const fieldIds = new Set(seed.scene.fields.map((field) => field.id));
  seed.form = seed.form.filter((entry) => fieldIds.has(entry.fieldId));
  const face = staticEditorRegisteredFace({
    ...font.descriptor,
    sha256: font.sha256,
  });
  assert(face, "the actual registered face must be verified");
  const source = staticEditorSourceSchema.parse({
    schemaVersion: 1,
    document: {
      width: seed.scene.width,
      height: seed.scene.height,
      background: seed.scene.background,
      groups: [],
      fields: seed.scene.fields.map((field) => ({ ...field, type: "text" })),
      elements: seed.scene.elements.map((node) => {
        assert(node.type === "rect" || node.type === "text");
        return {
          ...newGraphicElement(node.type),
          id: node.id,
          name: node.id,
          x: node.x,
          y: node.y,
          width: node.width,
          height: node.height,
          color: node.type === "text" ? node.color : node.fill,
          ...(node.type === "text"
            ? {
                fieldId: node.fieldId,
                text: node.text,
                fontSize: node.fontSize,
                fontFamily: face.family,
                fontWeight: face.weight,
                bold: false,
                lineHeight: 120,
                letterSpacing: 0,
              }
            : {}),
        };
      }),
    },
    fonts: [
      {
        family: face.family,
        weight: face.weight,
        font: { id: font.id, revision: font.revision },
      },
    ],
  });
  const titleNode = source.document.elements.find(
    (node) => node.type === "text" && node.fieldId === "title-field",
  );
  const rect = source.document.elements.find(
    (node) => node.type === "rect" && !node.compound && !node.locked,
  );
  assert(titleNode && !staticEditorNodeLocked(source.document, titleNode));
  assert(rect);
  const headlineField = seed.scene.fields.find(
    (field) => field.id === titleNode.fieldId,
  );
  const otherField = seed.scene.fields.find(
    (field) => field.type === "string" && field.id !== headlineField?.id,
  );
  assert(headlineField?.type === "string" && otherField?.type === "string");
  for (const node of source.document.elements) {
    node.exposed = staticEditorNodeLocked(source.document, node)
      ? []
      : node.type === "text"
        ? ["x", "y", "fontSize", "letterSpacing", "opacity", "align"]
        : node.type === "rect" && !node.compound
          ? ["fill", "stroke", "radius"]
          : [];
  }
  const catalog: EditorExposedProperty[] = source.document.elements.flatMap(
    (node) =>
      (node.exposed ?? []).map((property) => ({
        id: `cue-editor-${node.id}-${property}`,
        nodeId: node.id,
        property,
      })),
  );
  const editorDraft = parseGraphicDraft({
    ...seed,
    editorSource: source,
    scene: compileStaticEditor(source, seed.scene),
    editorExposedProperties: catalog,
    elementMetadata: source.document.elements.map((node) => ({
      nodeId: node.id,
      label: node.name,
      locked: staticEditorNodeLocked(source.document, node),
    })),
  });
  await api("/drafts", "POST", { draft: editorDraft });
  const { publication, draft: publishedDraft } = await api<{
    publication: GraphicPublication;
    draft: GraphicDraft;
  }>(`/drafts/${editorDraft.id}/publish`, "POST", { expectedRevision: 1 });
  assert.deepEqual(publication.definition.exposedProperties, []);
  assert.deepEqual(publication.definition.editorExposedProperties, catalog);
  assert.deepEqual(publication.definition.base.fonts, [font.descriptor]);
  const originalDraft = structuredClone(publishedDraft);
  const originalPublication = structuredClone(publication);
  const cueId = randomUUID();
  const cueTitle = "실제 이번만 편집 검증";
  await api("/cuesheets", "POST", {
    id: cueId,
    title: cueTitle,
    airDate: null,
  });
  const section = newSection(cueId, workspace, randomUUID(), "검증 섹션");
  const otherSection = newSection(cueId, workspace, randomUUID(), "별도 섹션");
  const first = newUsage(
    cueId,
    workspace,
    publication,
    randomUUID(),
    "편집 첫 항목",
  );
  const second = newUsage(
    cueId,
    workspace,
    publication,
    randomUUID(),
    "편집 둘째 항목",
  );
  const outside = newUsage(
    cueId,
    workspace,
    publication,
    randomUUID(),
    "별도 섹션 항목",
  );
  first.data.values[headlineField.id] = "첫 항목 서버 문구";
  second.data.values[headlineField.id] = "둘째 항목 서버 문구";
  outside.data.values[headlineField.id] = "다른 섹션 서버 문구";
  const read = () => api<CuesheetRecord>(`/cuesheets/${cueId}`);
  const created = await read();
  await api(`/cuesheets/${cueId}`, "PUT", {
    expectedRevision: created.cuesheet.revision,
    title: cueTitle,
    airDate: null,
    items: [section, first, second, otherSection, outside],
  });
  const initial = await read();
  const projectId = randomUUID();
  const { project } = await api<{ project: PlayoutProject }>(
    "/playout-projects",
    "POST",
    {
      id: projectId,
      title: "항목 편집 전 송출 고정본",
      outlet: "1TV",
      cuesheet: { id: cueId, expectedRevision: initial.cuesheet.revision },
      layout: {},
    },
  );
  const originalProject = structuredClone(project);
  const usage = (record: CuesheetRecord, id: string): GraphicUsage => {
    const value = record.items.find((item) => item.id === id);
    assert(value && isCuesheetGraphic(value));
    return value;
  };
  const originalOutside = structuredClone(usage(initial, outside.id));
  const gridId = randomUUID();
  const gridTitle = "실제 보정용 그리드";
  const gridRecord = await api("/catalog/grid", "POST", {
    id: gridId,
    scope: "workspace",
    value: {
      kind: "grid",
      title: gridTitle,
      description: "게시본에 포함되지 않는 실제 편집 가이드",
      width: 1920,
      height: 1080,
      columns: 4,
      rows: 3,
      safePercent: 5,
    },
  });
  const key = (property: "x" | "fontSize") => {
    const target = catalog.find(
      (entry) => entry.nodeId === titleNode.id && entry.property === property,
    );
    assert(target);
    return target.id;
  };
  const dialog = (page: Page) =>
    page.getByRole("dialog", { name: "이번만 편집", exact: true });
  const modalReady = (page: Page) =>
    expect(dialog(page).locator(".playout-preview")).toHaveAttribute(
      "data-status",
      "ready",
    );
  const field = (page: Page, label = headlineField.label) =>
    page.getByLabel(`방송 문구 ${label}`, { exact: true });
  const modalField = (page: Page) =>
    dialog(page).getByLabel(`방송 문구 ${headlineField.label}`, {
      exact: true,
    });
  const select = async (page: Page, item = first) => {
    await page
      .getByRole("button", { name: `그래픽 ${item.title}`, exact: true })
      .click();
    await expect(field(page)).toBeVisible();
  };
  const open = async (page: Page, item = first) => {
    await page.goto(url(`cuesheets/${cueId}`));
    await expect(
      page.getByRole("heading", { name: cueTitle, exact: true }),
    ).toBeVisible();
    await expect
      .poll(
        async () =>
          (await page
            .getByRole("button", { name: `그래픽 ${item.title}`, exact: true })
            .isEnabled()
            .catch(() => false)) ||
          !!(await page
            .getByRole("button", { name: "저장 결과 확인", exact: true })
            .count()),
      )
      .toBe(true);
    if (
      await page
        .getByRole("button", { name: "저장 결과 확인", exact: true })
        .count()
    )
      await page
        .getByRole("button", { name: "저장 결과 확인", exact: true })
        .click();
    await select(page, item);
    await expect(
      page.locator(".cue-work-inspector .playout-preview"),
    ).toHaveAttribute("data-status", "ready");
  };
  const openEditor = async (page: Page) => {
    await page
      .getByRole("button", { name: "이번만 편집", exact: true })
      .click();
    await expect(dialog(page)).toBeVisible();
    await modalReady(page);
    await expect(
      dialog(page).getByRole("button", {
        name: `편집 항목 1: ${first.title}`,
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      dialog(page).getByRole("button", {
        name: `편집 항목 2: ${second.title}`,
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      dialog(page).getByRole("button", { name: /편집 항목 3:/ }),
    ).toHaveCount(0);
  };
  const layer = async (page: Page) => {
    await dialog(page)
      .getByRole("button", {
        name: `레이어 선택: ${titleNode.name}`,
        exact: true,
      })
      .click();
  };
  const number = (page: Page, name: string) =>
    dialog(page).getByRole("spinbutton", { name, exact: true });
  const changeNumber = async (page: Page, name: string, value: number) => {
    await number(page, name).fill(String(value));
    await number(page, name).press("Enter");
    await expect(number(page, name)).toHaveValue(String(value));
    await modalReady(page);
  };
  const closeEditor = async (page: Page) => {
    await dialog(page)
      .getByRole("button", { name: "닫기", exact: true })
      .click();
    await expect(dialog(page)).toHaveCount(0);
  };
  const apply = async (page: Page, count = 1) => {
    await dialog(page)
      .getByRole("button", {
        name: count > 1 ? `변경한 ${count}개 적용` : "이번 항목에 적용",
        exact: true,
      })
      .click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(
      page.getByText(
        "편집 초안을 적용했습니다. 변경한 항목을 저장하세요. 송출 고정본은 유지됩니다.",
        { exact: true },
      ),
    ).toBeVisible();
  };
  const itemResponse = (page: Page) =>
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith(
          `/cuesheets/${cueId}/items`,
        ) && response.request().method() === "PUT",
    );
  const saved = (page: Page) =>
    expect(
      page.getByText(
        "항목을 저장했습니다. 기존 송출 프로젝트의 고정본은 유지됩니다.",
        { exact: true },
      ),
    ).toBeVisible();
  const save = async (page: Page) => {
    const response = itemResponse(page);
    await page.getByRole("button", { name: "항목 저장", exact: true }).click();
    assert.equal((await response).status(), 200);
    await saved(page);
  };

  await open(a);
  await openEditor(a);
  await dialog(a)
    .getByRole("button", {
      name: `레이어 선택: ${rect.name}`,
      exact: true,
    })
    .click();
  await expect(number(a, "모서리")).toBeEnabled();
  await expect(number(a, "불투명도 (%)")).toBeDisabled();
  await layer(a);
  await expect(number(a, "글자 크기")).toBeEnabled();
  await expect(number(a, "회전")).toBeDisabled();
  await expect(number(a, "너비")).toBeDisabled();
  await expect(dialog(a).getByLabel("서체", { exact: true })).toBeDisabled();
  await expect(
    dialog(a).getByLabel("문자 정렬", { exact: true }),
  ).toBeEnabled();
  const canvas = dialog(a).locator(".playout-preview canvas");
  assert(
    await canvas.evaluate((node) => {
      const value = node as HTMLCanvasElement;
      const context = value.getContext("2d");
      if (!context) throw Error("actual Runtime canvas is missing");
      const pixels = context.getImageData(0, 0, value.width, value.height).data;
      return pixels.some((channel, index) => index % 4 === 3 && channel > 0);
    }),
    "real publication must paint the Runtime canvas",
  );
  check(
    "Current item dialog uses the real pinned font/Runtime and only explicitly public properties",
  );

  await dialog(a)
    .getByRole("button", { name: "그리드 선택", exact: true })
    .click();
  const gridDialog = a.getByRole("dialog", {
    name: "그리드 선택",
    exact: true,
  });
  await gridDialog.getByRole("button", { name: new RegExp(gridTitle) }).click();
  await gridDialog
    .getByRole("button", { name: "그리드 적용", exact: true })
    .click();
  await expect(gridDialog).toHaveCount(0);
  await expect(
    dialog(a).getByLabel("그리드 투명도", { exact: true }),
  ).toBeVisible();
  assert.deepEqual(await api(`/catalog/grid/${gridId}`), gridRecord);
  assert.deepEqual(await read(), initial);
  check(
    "The existing grid selector loads an actual saved guide without modifying the cue or pinned graphic",
  );

  await modalField(a).fill("첫 항목 편집 초안");
  await changeNumber(a, "글자 크기", 80);
  await dialog(a)
    .getByRole("button", { name: "이번 편집 되돌리기", exact: true })
    .click();
  await expect(number(a, "글자 크기")).toHaveValue(String(titleNode.fontSize));
  await expect(modalField(a)).toHaveValue("첫 항목 편집 초안");
  await dialog(a)
    .getByRole("button", { name: "이번 편집 다시 실행", exact: true })
    .click();
  await expect(number(a, "글자 크기")).toHaveValue("80");
  await modalReady(a);
  await closeEditor(a);
  await expect(field(a)).toHaveValue("첫 항목 서버 문구");
  assert.deepEqual(await read(), initial);
  await openEditor(a);
  await layer(a);
  await expect(modalField(a)).toHaveValue("첫 항목 편집 초안");
  await expect(number(a, "글자 크기")).toHaveValue("80");
  await dialog(a)
    .getByRole("button", { name: `편집 항목 2: ${second.title}`, exact: true })
    .click();
  await modalField(a).fill("둘째 항목 편집 초안");
  await layer(a);
  await changeNumber(a, "글자 크기", 44);
  await dialog(a)
    .getByRole("button", { name: `편집 항목 1: ${first.title}`, exact: true })
    .click();
  await layer(a);
  await expect(modalField(a)).toHaveValue("첫 항목 편집 초안");
  await expect(number(a, "글자 크기")).toHaveValue("80");
  assert.deepEqual(await read(), initial);
  await apply(a, 2);
  await expect(field(a)).toHaveValue("첫 항목 편집 초안");
  await select(a, second);
  await expect(field(a)).toHaveValue("둘째 항목 편집 초안");
  await select(a);
  assert.deepEqual(await read(), initial);
  check(
    "Section switching, undo/redo and close/reopen retain detached drafts; multi-item apply only dirties parent items",
  );

  await save(a);
  let record = await read();
  assert.equal(
    usage(record, first.id).data.values[headlineField.id],
    "첫 항목 편집 초안",
  );
  assert.equal(
    usage(record, first.id).instance.editorOverrides?.[key("fontSize")],
    80,
  );
  assert.deepEqual(usage(record, second.id), usage(initial, second.id));
  await select(a, second);
  await expect(field(a)).toHaveValue("둘째 항목 편집 초안");
  await save(a);
  await open(a);
  await openEditor(a);
  await layer(a);
  await expect(modalField(a)).toHaveValue("첫 항목 편집 초안");
  await expect(number(a, "글자 크기")).toHaveValue("80");
  await dialog(a)
    .getByRole("button", { name: "허용된 보정 초기화", exact: true })
    .click();
  await expect(number(a, "글자 크기")).toHaveValue(String(titleNode.fontSize));
  await expect(modalField(a)).toHaveValue("첫 항목 편집 초안");
  await modalReady(a);
  await apply(a);
  await save(a);
  record = await read();
  assert.deepEqual(usage(record, first.id).instance.editorOverrides ?? {}, {});
  assert.equal(
    usage(record, first.id).data.values[headlineField.id],
    "첫 항목 편집 초안",
  );
  assert.equal(
    usage(record, second.id).instance.editorOverrides?.[key("fontSize")],
    44,
  );
  assert.deepEqual(usage(record, outside.id), originalOutside);
  check(
    "Each applied item saves separately and reopens; design reset preserves input, other items and other sections",
  );

  await field(a).fill("나중에 취소할 부모 초안");
  await select(a, second);
  await field(a).fill("다른 항목의 최신 저장 문구");
  await save(a);
  const afterSiblingSave = await read();
  await select(a);
  await openEditor(a);
  await modalField(a).fill("첫 항목 편집 초안");
  await apply(a);
  await expect(
    a.getByRole("button", { name: "항목 저장", exact: true }),
  ).toBeDisabled();
  await expect(a.locator(".connected-cue-state")).toHaveText("저장됨");
  await expect(a.locator(".connected-cue-state")).toHaveAttribute(
    "title",
    `저장 r${afterSiblingSave.cuesheet.revision}`,
  );
  await select(a, second);
  await expect(field(a)).toHaveValue("다른 항목의 최신 저장 문구");
  assert.deepEqual(await read(), afterSiblingSave);
  check(
    "Cancelling every pending parent edit removes the draft without rewinding another item's latest saved values or cue revision",
  );

  await open(a);
  await openEditor(a);
  await modalField(a).fill("재인증 중 숨길 편집 초안");
  await layer(a);
  await changeNumber(a, "글자 크기", 100);
  const beforeReauth = await read();
  const cueRoute = new RegExp(
    `/api/v2/workspaces/${workspace}/cuesheets/${cueId}/playout-status(?:\\?.*)?$`,
  );
  await a.route(cueRoute, (route) =>
    route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "authentication_required" } }),
    }),
  );
  // The read-only output poll can expire authentication while the editor is open.
  await expect(
    a.getByRole("heading", { name: "다시 로그인", exact: true }),
  ).toBeVisible();
  await expect(dialog(a)).toHaveCount(0);
  await expect(
    a.getByText("재인증 중 숨길 편집 초안", { exact: true }),
  ).toHaveCount(0);
  await a.unroute(cueRoute);
  await reauthenticate(a);
  await expect(dialog(a)).toBeVisible();
  await expect(modalField(a)).toHaveValue("재인증 중 숨길 편집 초안");
  await layer(a);
  await expect(number(a, "글자 크기")).toHaveValue("100");
  await modalReady(a);
  assert.deepEqual(await read(), beforeReauth);
  await dialog(a)
    .getByRole("button", { name: "초안 버리기", exact: true })
    .click();
  await closeEditor(a);
  check(
    "An open portal hides on 401 and restores only the same actor's detached drafts after reauthentication without server writes",
  );

  await open(a);
  await open(c);
  await openEditor(a);
  await layer(a);
  await changeNumber(a, "X", 250);
  await apply(a);
  await field(c, otherField.label).fill("기자가 동시에 저장한 직함");
  await openEditor(c);
  await layer(c);
  await expect(number(c, "글자 크기")).toBeEnabled();
  await expect(number(c, "회전")).toBeDisabled();
  await changeNumber(c, "글자 크기", 92);
  await apply(c);
  await save(c);
  await save(a);
  record = await read();
  assert.equal(
    usage(record, first.id).instance.editorOverrides?.[key("x")],
    250,
  );
  assert.equal(
    usage(record, first.id).instance.editorOverrides?.[key("fontSize")],
    92,
  );
  assert.equal(
    usage(record, first.id).data.values[otherField.id],
    "기자가 동시에 저장한 직함",
  );
  check(
    "Reporter C shares the same public adjustment scope; independent data and editor properties merge through real API",
  );

  await open(a);
  await open(c);
  await openEditor(a);
  await layer(a);
  await changeNumber(a, "X", 300);
  await modalField(a).fill("충돌 검토 후 선택한 입력");
  await apply(a);
  await openEditor(c);
  await layer(c);
  await changeNumber(c, "X", 320);
  await apply(c);
  await save(c);
  const conflict = itemResponse(a);
  await a.getByRole("button", { name: "항목 저장", exact: true }).click();
  assert.equal((await conflict).status(), 409);
  await expect(field(a)).toHaveValue("충돌 검토 후 선택한 입력");
  await a.getByRole("button", { name: "최신본 비교", exact: true }).click();
  const adjustmentChoice = a.getByLabel(
    `${titleNode.name} · 가로 위치 보정 선택`,
    { exact: true },
  );
  await expect(adjustmentChoice).not.toBeChecked();
  await expect(
    a.getByText("수정 시작 보정: 250", { exact: true }),
  ).toBeVisible();
  await expect(a.getByText("서버 보정: 320", { exact: true })).toBeVisible();
  await expect(a.getByText("내 보정: 300", { exact: true })).toBeVisible();
  assert.equal(
    usage(await read(), first.id).instance.editorOverrides?.[key("x")],
    320,
  );
  await adjustmentChoice.check();
  await a
    .getByLabel(`${headlineField.label} 변경 선택`, { exact: true })
    .check();
  const reviewed = itemResponse(a);
  await a
    .getByRole("button", { name: "선택 입력 다시 저장", exact: true })
    .click();
  assert.equal((await reviewed).status(), 200);
  await saved(a);
  record = await read();
  assert.equal(
    usage(record, first.id).instance.editorOverrides?.[key("x")],
    300,
  );
  assert.equal(
    usage(record, first.id).instance.editorOverrides?.[key("fontSize")],
    92,
  );
  assert.equal(
    usage(record, first.id).data.values[headlineField.id],
    "충돌 검토 후 선택한 입력",
  );
  assert.equal(
    usage(record, first.id).data.values[otherField.id],
    "기자가 동시에 저장한 직함",
  );
  check(
    "Same editor property returns 409 and preserves the draft until explicit baseline/server/local review and selected save",
  );

  if (readOnly) {
    await open(readOnly);
    await expect(field(readOnly)).toBeDisabled();
    await expect(
      readOnly.getByRole("button", { name: "항목 저장", exact: true }),
    ).toHaveCount(0);
    await openEditor(readOnly);
    await layer(readOnly);
    await expect(modalField(readOnly)).toBeDisabled();
    await expect(number(readOnly, "글자 크기")).toBeDisabled();
    await expect(number(readOnly, "X")).toBeDisabled();
    await expect(
      dialog(readOnly).getByRole("button", {
        name: "이번 편집 되돌리기",
        exact: true,
      }),
    ).toBeDisabled();
    await expect(
      dialog(readOnly).getByRole("button", {
        name: "이번 항목에 적용",
        exact: true,
      }),
    ).toBeDisabled();
    await closeEditor(readOnly);
    assert.deepEqual(await read(), record);
    check(
      "Read-only B can inspect the section dialog while input, adjustments, history and apply remain disabled",
    );
  }

  await open(a);
  await openEditor(a);
  await layer(a);
  await a.setViewportSize({ width: 1440, height: 1000 });
  await expect(
    dialog(a).getByRole("complementary", {
      name: "섹션 편집 항목",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    dialog(a).getByRole("complementary", {
      name: "이번 항목 속성",
      exact: true,
    }),
  ).toBeVisible();
  const noOverflow = async () => {
    assert(
      await a.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert(
      await dialog(a).evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        return (
          bounds.left >= -1 &&
          bounds.right <= innerWidth + 1 &&
          node.scrollWidth <= node.clientWidth + 1
        );
      }),
    );
  };
  await noOverflow();
  await a.screenshot({
    path: `${out}/cue-item-editor-1440.png`,
    fullPage: true,
  });
  await a.setViewportSize({ width: 390, height: 1000 });
  const tabs = dialog(a).getByRole("navigation", {
    name: "이번 편집 패널",
    exact: true,
  });
  for (const [label, panel] of [
    ["항목·레이어", "layers"],
    ["캔버스·입력", "canvas"],
    ["속성", "properties"],
  ] as const) {
    await tabs.getByRole("button", { name: label, exact: true }).click();
    await expect(dialog(a).locator(".cue-item-layout")).toHaveAttribute(
      "data-panel",
      panel,
    );
    if (panel === "layers")
      await expect(
        dialog(a).getByRole("button", {
          name: `편집 항목 2: ${second.title}`,
          exact: true,
        }),
      ).toBeVisible();
    if (panel === "canvas") await expect(modalField(a)).toBeVisible();
    if (panel === "properties")
      await expect(number(a, "글자 크기")).toBeVisible();
    await noOverflow();
    await expect(
      dialog(a).getByRole("button", { name: "닫기", exact: true }),
    ).toBeVisible();
    await a.screenshot({
      path: `${out}/cue-item-editor-390-${panel}.png`,
      fullPage: true,
    });
  }
  await closeEditor(a);
  await a.setViewportSize({ width: 1440, height: 1000 });
  check(
    "Current dialog keeps desktop panels and 390px section/canvas/properties tabs within the viewport",
  );

  const storedPublication = await api<GraphicPublication>(
    `/publications/${editorDraft.graphicId}/revisions/1`,
  );
  const storedDraft = await api<{ draft: GraphicDraft }>(
    `/drafts/${editorDraft.id}`,
  );
  const storedProject = await api<{ project: PlayoutProject }>(
    `/playout-projects/${projectId}`,
  );
  assert.deepEqual(storedPublication, originalPublication);
  assert.deepEqual(storedDraft.draft, originalDraft);
  assert.deepEqual(storedProject.project, originalProject);
  assert.deepEqual(usage(await read(), outside.id), originalOutside);
  await writeFile(
    `${out}/cue-item-editor-fixture.json`,
    JSON.stringify(
      {
        workspace,
        draftId: editorDraft.id,
        graphicId: editorDraft.graphicId,
        cuesheetId: cueId,
        projectId,
        sectionId: section.id,
        itemIds: [first.id, second.id, outside.id],
        editorCatalog: catalog,
        font: { id: font.id, revision: font.revision, sha256: font.sha256 },
      },
      null,
      2,
    ),
  );
  check(
    "Item edits leave the original graphic draft/publication and captured playout project unchanged",
  );
}
