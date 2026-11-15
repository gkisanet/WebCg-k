import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  compileStaticEditor,
  normalizeSvg,
  type StaticEditorSource,
} from "@webcg/contracts";
import sharp from "sharp";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import { createPool, migrate } from "../../../apps/api/src/db";
import { createGraphicDocument } from "../../../apps/studio/src/features/graphic-editor/graphic-document";
import { fixtureDatabaseUrl } from "../api/fixture-db";
import { emptyAuthoringDraft } from "../fixtures/authoring";

const pool = createPool(fixtureDatabaseUrl());
const tokens = new Map<string, string>();
let app: ReturnType<typeof createApi>;
const raw =
  '<?xml version="1.0" encoding="UTF-8"?>\n<!-- original file -->\n<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90" viewBox="0 0 160 90"><rect x="5" y="5" width="150" height="80" rx="8" style="fill:rgb(130,223,202)"/></svg>\n';
const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
async function loadedImage(image: Locator) {
  await expect(image).toHaveAttribute("data-image-status", "ready");
  await expect
    .poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth))
    .toBeGreaterThan(0);
}
test.beforeAll(async () => {
  await migrate(pool);
  await mkdir(".local/v2/svg-assets", { recursive: true });
  app = createApi({
    pool,
    assetFiles: new LocalAssetFiles(
      await mkdtemp(join(tmpdir(), "webcg-svg-browser-")),
    ),
    authenticate: async (token) => {
      const id = tokens.get(token);
      return id ? { id, label: "svg-designer@example.test" } : null;
    },
  });
});
test.afterAll(async () => {
  await app?.close();
  await pool.end();
});

async function setup(page: Page) {
  const owner = randomUUID();
  const token = `${Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: owner, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.synthetic`;
  tokens.set(token, owner);
  const headers = { authorization: `Bearer ${token}` };
  const created = await app.inject({
    method: "POST",
    url: "/api/v2/workspaces",
    headers: { ...headers, "idempotency-key": randomUUID() },
    payload: {
      name: "SVG 제작 시험 공간",
      outlet: "시험",
      jobRole: "designer",
    },
  });
  expect(created.statusCode, created.body).toBe(200);
  const workspace = created.json().workspaceId as string,
    base = `/api/v2/workspaces/${workspace}`;
  await pool.query(
    "INSERT INTO v2_authoring.programs(workspace_id,id,title) VALUES($1,'svg-program','SVG 시험 프로그램')",
    [workspace],
  );
  const draft = emptyAuthoringDraft(workspace, "SVG 임포트 제작 검사");
  draft.metadata.programIds = ["svg-program"];
  const source: StaticEditorSource = {
    schemaVersion: 1,
    document: createGraphicDocument("empty"),
    fonts: [],
  };
  draft.editorSource = source;
  draft.scene = compileStaticEditor(source, draft.scene);
  const saved = await app.inject({
    method: "POST",
    url: `${base}/drafts`,
    headers: { ...headers, "idempotency-key": randomUUID() },
    payload: { draft, access: { scope: "workspace" } },
  });
  expect(saved.statusCode, saved.body).toBe(201);
  const user = {
    id: owner,
    aud: "authenticated",
    role: "authenticated",
    email: "svg-designer@example.test",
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
            refresh_token: "fixture-refresh",
            token_type: "bearer",
            expires_in: 3600,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user,
          },
    }),
  );
  const paths: string[] = [],
    uploadKeys: string[] = [],
    errors: string[] = [];
  let loseUpload = false,
    failContent = false;
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/v2/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    paths.push(url.pathname);
    if (url.pathname.endsWith("/events")) return route.fulfill({ status: 204 });
    if (
      failContent &&
      url.pathname.includes("/assets/") &&
      url.pathname.endsWith("/content")
    ) {
      failContent = false;
      return route.fulfill({
        status: 503,
        json: { error: { code: "asset_unavailable" } },
      });
    }
    const isUpload =
      req.method() === "POST" && url.pathname.endsWith("/assets/images");
    if (isUpload) uploadKeys.push(req.headers()["idempotency-key"] ?? "");
    const result = await app.inject({
      method: req.method() as "GET" | "POST" | "PATCH" | "PUT",
      url: url.pathname + url.search,
      headers: req.headers(),
      ...(req.postDataBuffer()
        ? { payload: req.postDataBuffer() ?? undefined }
        : {}),
    });
    if (loseUpload && isUpload && result.statusCode === 201) {
      loseUpload = false;
      return route.abort("failed");
    }
    return route.fulfill({
      status: result.statusCode,
      headers: Object.fromEntries(
        Object.entries(result.headers)
          .filter(([, value]) => value !== undefined)
          .map(([key, value]) => [key, String(value)]),
      ),
      body: result.rawPayload,
    });
  });
  await page.goto("/login/");
  await page
    .getByLabel("이메일", { exact: true })
    .fill("svg-designer@example.test");
  await page.getByLabel("비밀번호", { exact: true }).fill("fixture-password");
  await button(page, "로그인").click();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  const live = async () => {
    const result = await app.inject({
      url: `${base}/drafts/${draft.id}`,
      headers,
    });
    expect(result.statusCode).toBe(200);
    return result.json().draft;
  };
  const assets = async () => {
    const result = await app.inject({
      url: `${base}/assets?kind=image`,
      headers,
    });
    return result.json().items;
  };
  const editor = async () => {
    await page.goto(`/graphics/${draft.id}/edit/?workspace=${workspace}`);
    await expect(
      page.getByRole("region", { name: "그래픽 제작 작업대", exact: true }),
    ).toBeVisible();
  };
  return {
    workspace,
    owner,
    base,
    headers,
    draft,
    live,
    assets,
    editor,
    paths,
    uploadKeys,
    errors,
    loseUpload: () => {
      loseUpload = true;
    },
    failContent: () => {
      failContent = true;
    },
  };
}

test("uploads a raw SVG with metadata, recovers a lost response once, previews PNG and downloads the exact original", async ({
  page,
}) => {
  const s = await setup(page);
  await page.goto(`/assets/?workspace=${s.workspace}`);
  await button(page, "이미지 업로드").click();
  const dialog = page.getByRole("dialog", { name: "이미지 자산 업로드" });
  await dialog.getByLabel("이미지 파일", { exact: true }).setInputFiles({
    name: "logo.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(raw),
  });
  await expect(dialog.locator('[data-quality="vector"]')).toContainText(
    "확대 가능한 SVG",
  );
  await dialog.getByLabel("이름", { exact: true }).fill("공유 SVG 로고");
  await dialog
    .getByLabel("프로그램", { exact: true })
    .selectOption({ label: "SVG 시험 프로그램" });
  await dialog
    .getByLabel("공유 범위", { exact: true })
    .selectOption("workspace");
  await dialog.getByLabel("설명", { exact: true }).fill("원본을 보존하는 로고");
  s.loseUpload();
  await button(dialog, "이미지 등록").click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(button(dialog, "이미지 등록")).toBeEnabled();
  await button(dialog, "이미지 등록").click();
  await expect(dialog).not.toBeVisible();
  expect(s.uploadKeys).toHaveLength(2);
  expect(s.uploadKeys[0]).toBe(s.uploadKeys[1]);
  const assets = await s.assets();
  expect(assets).toHaveLength(1);
  expect(assets[0].metadata).toMatchObject({
    programId: "svg-program",
    description: "원본을 보존하는 로고",
  });
  const card = page
    .locator(".resource-card")
    .filter({ hasText: "공유 SVG 로고" });
  await loadedImage(card.locator("img"));
  const detail = page.locator("#resource-detail");
  await loadedImage(detail.locator('img[alt="원본 이미지 미리보기"]'));
  await expect(page.locator(".resource-card img")).toHaveCSS(
    "object-fit",
    "contain",
  );
  await expect(detail).toContainText("벡터 기준 크기");
  await expect(detail).toContainText("160 × 90");
  await expect(detail).toContainText("PNG · 320 × 180px");
  await expect(detail).not.toContainText("HD 크기 확인");
  const downloadPromise = page.waitForEvent("download");
  await button(detail, "원본 다운로드").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("logo.svg");
  expect(await readFile((await download.path()) ?? "")).toEqual(
    Buffer.from(raw),
  );
  await page.screenshot({ path: ".local/v2/svg-assets/asset-detail.png" });
  await page.reload();
  await loadedImage(
    page
      .locator(".resource-card")
      .filter({ hasText: "공유 SVG 로고" })
      .locator("img"),
  );
  expect(s.errors).toEqual([]);
});

test("bounds SVG cards regardless of image dimensions and desktop viewport width", async ({
  page,
}) => {
  const s = await setup(page);
  for (const [name, width, height] of [
    ["Tall SVG", 64, 4096],
    ["Wide SVG", 4096, 64],
  ] as const) {
    const response = await app.inject({
      method: "POST",
      url: `${s.base}/assets/images?name=${encodeURIComponent(name)}&scope=workspace&fileName=test.svg`,
      headers: {
        ...s.headers,
        "idempotency-key": randomUUID(),
        "content-type": "image/svg+xml",
      },
      payload: `<svg viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#1469ac"/></svg>`,
    });
    expect(response.statusCode, response.body).toBe(201);
  }
  await page.goto(`/assets/?workspace=${s.workspace}`);
  for (const width of [1280, 1920, 3840]) {
    await page.setViewportSize({ width, height: 1000 });
    const cards = page.locator(".image-assets-grid .resource-card");
    await expect(cards).toHaveCount(2);
    for (const card of await cards.all()) {
      await loadedImage(card.locator("img"));
      await expect(card.locator("img")).toHaveCSS("object-fit", "contain");
      const bounds = await card.evaluate((el) => {
        const image = el.querySelector("img");
        const preview = el.querySelector(".graphic-preview");
        return {
          card: el.getBoundingClientRect().toJSON(),
          preview: preview?.getBoundingClientRect().toJSON(),
          image: image?.getBoundingClientRect().toJSON(),
        };
      });
      expect(bounds.card.width).toBeLessThanOrEqual(320);
      expect(bounds.card.height).toBeLessThanOrEqual(330);
      expect(bounds.preview?.height).toBeLessThanOrEqual(180);
      expect(bounds.image?.height).toBeLessThanOrEqual(180);
      expect(bounds.image?.width).toBeLessThanOrEqual(320);
    }
  }
  await page.screenshot({
    path: ".local/v2/svg-assets/bounded-cards-3840.png",
  });
  expect(s.errors).toEqual([]);
});

test("drops an SVG into the editor, saves/reopens and reuses its vector, and undoes SVG/PNG replacements without changing geometry", async ({
  page,
}) => {
  const s = await setup(page);
  await s.editor();
  await button(page, "이미지").click();
  let dialog = page.getByRole("dialog", { name: "이미지 선택", exact: true });
  const transfer = await page.evaluateHandle((svg) => {
    const data = new DataTransfer();
    data.items.add(new File([svg], "imported.svg", { type: "" }));
    return data;
  }, raw);
  await dialog
    .locator(".image-file-drop")
    .dispatchEvent("drop", { dataTransfer: transfer });
  await transfer.dispose();
  await expect(dialog.locator("figcaption")).toHaveText("imported.svg");
  await button(dialog, "이미지 적용").click();
  await expect(dialog).not.toBeVisible();
  await expect(
    page.locator('.ga-board [data-image-status="ready"] image'),
  ).toHaveCount(1);
  const save = async (count: number) => {
    const revision = (await s.live()).revision;
    await expect(button(page, "저장")).toBeEnabled();
    await button(page, "저장").click();
    await expect
      .poll(async () => (await s.live()).revision)
      .toBeGreaterThan(revision);
    expect((await s.live()).editorSource.document.elements).toHaveLength(count);
    await expect(button(page, "저장")).toBeDisabled();
  };
  await save(1);
  let draft = await s.live();
  expect(draft.editorSource.document.elements[0].vector).toMatchObject({
    origin: "asset",
    width: 160,
    height: 90,
  });
  await page.reload();
  await expect(
    page.getByRole("region", { name: "그래픽 제작 작업대", exact: true }),
  ).toBeVisible();
  await button(page, "자산").click();
  await button(page, "imported.svg").click();
  await expect(
    page.locator('.ga-board [data-image-status="ready"] image'),
  ).toHaveCount(2);
  await save(2);
  draft = await s.live();
  const before = draft.editorSource.document.elements[1];
  await button(page, "SVG 바꾸기").click();
  dialog = page.getByRole("dialog", { name: "이미지 선택", exact: true });
  await dialog.getByLabel("내 이미지 파일", { exact: true }).setInputFiles({
    name: "replacement.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(raw.replace("130,223,202", "20,105,172")),
  });
  await expect(dialog.locator("figcaption")).toHaveText("replacement.svg");
  await button(dialog, "이미지 적용").click();
  await expect(dialog).not.toBeVisible();
  await button(page, "되돌리기").click();
  await button(page, "SVG 바꾸기").click();
  dialog = page.getByRole("dialog", { name: "이미지 선택", exact: true });
  const png = await sharp({
    create: { width: 160, height: 90, channels: 4, background: "#1469ac" },
  })
    .png()
    .toBuffer();
  await dialog.getByLabel("내 이미지 파일", { exact: true }).setInputFiles({
    name: "replacement.png",
    mimeType: "image/png",
    buffer: png,
  });
  await expect(dialog.locator("figcaption")).toHaveText("replacement.png");
  await button(dialog, "이미지 적용").click();
  await expect(dialog).not.toBeVisible();
  await expect(
    page.getByRole("heading", { name: "이미지", exact: true }),
  ).toBeVisible();
  await button(page, "되돌리기").click();
  await expect(
    page.getByRole("heading", { name: "SVG 벡터", exact: true }),
  ).toBeVisible();
  // Undo returns to the last saved state; move once to verify the restored vector persists.
  await page
    .getByRole("spinbutton", { name: "X", exact: true })
    .fill(String(before.x + 1));
  await page.getByRole("spinbutton", { name: "X", exact: true }).press("Enter");
  await save(2);
  const after = (await s.live()).editorSource.document.elements[1];
  expect(after).toMatchObject({
    id: before.id,
    x: before.x + 1,
    y: before.y,
    width: before.width,
    height: before.height,
    source: before.source,
    vector: before.vector,
  });
  await page.screenshot({
    path: ".local/v2/svg-assets/editor-reused-vector.png",
  });
  expect(s.errors).toEqual([]);
});

test("rejects unsupported content with conversion instructions and preserves a cancelled SVG selection without creating an asset", async ({
  page,
}) => {
  const s = await setup(page);
  await page.goto(`/assets/?workspace=${s.workspace}`);
  await button(page, "이미지 업로드").click();
  const dialog = page.getByRole("dialog", { name: "이미지 자산 업로드" });
  await dialog.getByLabel("이미지 파일", { exact: true }).setInputFiles({
    name: "text.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from('<svg viewBox="0 0 100 100"><text>News</text></svg>'),
  });
  await expect(dialog.getByRole("alert")).toContainText("윤곽선");
  await expect(button(dialog, "이미지 등록")).toBeDisabled();
  await dialog.getByLabel("이미지 파일", { exact: true }).setInputFiles({
    name: "valid.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(raw),
  });
  await expect(button(dialog, "이미지 등록")).toBeEnabled();
  await page.keyboard.press("Escape");
  expect(await s.assets()).toHaveLength(0);
  await button(page, "이미지 업로드").click();
  await expect(dialog.locator(".image-upload-file-info")).toContainText(
    "valid.svg",
  );
  await page.keyboard.press("Escape");
  await s.editor();
  await button(page, "이미지").click();
  const image = page.getByRole("dialog", { name: "이미지 선택", exact: true });
  await image.getByLabel("내 이미지 파일", { exact: true }).setInputFiles({
    name: "html.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(
      '<svg viewBox="0 0 100 100"><foreignObject width="100" height="100"/></svg>',
    ),
  });
  await expect(image.getByRole("alert")).toContainText(
    "HTML 내용을 SVG 도형으로 변환",
  );
  expect(await s.assets()).toHaveLength(0);
  expect(s.uploadKeys).toHaveLength(0);
  expect(s.errors).toEqual([]);
});

test("restores a legacy SVG asset's thumbnail through PNG with retry and inserts it with verified legacy source data", async ({
  page,
}) => {
  const s = await setup(page),
    svg = normalizeSvg(
      '<svg viewBox="0 0 130 136"><rect width="130" height="136" fill="#1469ac"/></svg>',
    ).svg;
  const response = await app.inject({
    method: "POST",
    url: `${s.base}/assets/images?name=Legacy%20News7&scope=workspace&fileName=news7.svg`,
    headers: {
      ...s.headers,
      "idempotency-key": randomUUID(),
      "content-type": "image/svg+xml",
    },
    payload: svg,
  });
  expect(response.statusCode, response.body).toBe(201);
  const asset = response.json();
  await pool.query(
    "UPDATE v2_authoring.assets SET document=document-'vector' WHERE workspace_id=$1 AND id=$2",
    [s.workspace, asset.id],
  );
  s.failContent();
  await page.goto(`/assets/?workspace=${s.workspace}&item=${asset.id}`);
  const detail = page.locator("#resource-detail");
  await expect(button(detail, "미리보기 다시 시도")).toBeVisible();
  await button(detail, "미리보기 다시 시도").click();
  await loadedImage(detail.locator('img[alt="원본 이미지 미리보기"]'));
  expect(s.paths.filter((path) => path.endsWith("/original"))).toHaveLength(0);
  await s.editor();
  await button(page, "자산").click();
  await expect(button(page, "Legacy News7").locator("img")).toHaveCSS(
    "object-fit",
    "contain",
  );
  await button(page, "Legacy News7").click();
  await expect(
    page.getByRole("heading", { name: "SVG 벡터", exact: true }),
  ).toBeVisible();
  await button(page, "저장").click();
  await expect
    .poll(
      async () =>
        (await s.live()).editorSource.document.elements[0]?.vector?.svg,
    )
    .toBe(svg);
  expect(s.paths.filter((path) => path.endsWith("/original"))).toHaveLength(1);
  expect(s.errors).toEqual([]);
});
