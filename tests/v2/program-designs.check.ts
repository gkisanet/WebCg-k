/** Browser acceptance of the production program page with synthetic HTTP fixtures.
 * No database or external account is touched. Real API integration is checked separately. */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import type {
  ProgramDesignCatalog,
  ProgramDesignVersion,
} from "@webcg/contracts";

const studio = "http://127.0.0.1:5278";
const out = ".impeccable/review/program-designs";
await mkdir(out, { recursive: true });
const original: ProgramDesignVersion = {
  id: "design-default",
  programId: "program-a",
  title: "기본 디자인",
  revision: 2,
  publishedRevision: 1,
  mappings: [
    {
      key: "reporter",
      title: "기자 이름",
      graphicId: "graphic-a",
      revision: 1,
    },
  ],
};
const catalog: ProgramDesignCatalog = {
  versions: [original],
  defaultDesign: { id: original.id, revision: 1 },
  programRevision: 1,
};
const summary = (revision: number) => ({
  graphicId: "graphic-a",
  revision,
  metadata: {
    title: "기자 이름 그래픽",
    programIds: ["program-a"],
    purposeRef: null,
  },
  sourceDraft: { id: "draft-a", revision },
  sourceDraftAccessible: true,
  fieldCount: 2,
  width: 1920,
  height: 1080,
  createdAt: "2026-09-23T00:00:00Z",
});
const writes: { key: string | undefined; body: unknown }[] = [];
let loseSave = true,
  conflict = false,
  failPublication = false;
const operations = new Map<string, unknown>();
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  reducedMotion: "reduce",
});
await context.addInitScript("window.__name = value => value");
const page = await context.newPage();
page.setDefaultTimeout(20000);

const errors: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.route("**/api/v2/**", async (route) => {
  const request = route.request(),
    url = new URL(request.url()),
    path = url.pathname;
  const reply = (body: unknown, status = 200) =>
    route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  if (request.method() === "GET") {
    if (path.endsWith("/programs"))
      return reply({
        items: [
          {
            id: "program-a",
            title: "저녁 뉴스",
            workspaceId: "fixture",
            revision: 1,
            updatedAt: "2026-09-23T00:00:00Z",
          },
        ],
        nextCursor: null,
      });
    if (path.endsWith("/designs")) return reply(catalog);
    if (path.endsWith("/publications"))
      return reply({ items: [summary(2)], nextCursor: null });
    if (path.endsWith("/revisions"))
      return reply({
        items: url.searchParams.has("after") ? [summary(1)] : [summary(2)],
        nextCursor: url.searchParams.has("after") ? null : "2",
      });
    if (path.includes("/revisions/")) {
      if (failPublication)
        return reply({ error: { code: "unavailable" } }, 503);
      return reply({
        metadata: summary(1).metadata,
        definition: {
          base: {
            fields: [
              {
                id: path.endsWith("/1") ? "legacy-name" : "guest-name",
                label: "이름",
                type: "string",
                required: true,
              },
              {
                id: "portrait",
                label: "인물 사진",
                type: "image",
                required: false,
                default: { assetId: "fixture-photo" },
              },
            ],
          },
          variants: [{ id: "compact", label: "짧은 구도" }],
        },
      });
    }
    throw new Error(`Unexpected read ${path}`);
  }
  const key = request.headers()["idempotency-key"];
  assert.ok(key, "Mutations carry an idempotency key");
  const body = request.postDataJSON();
  writes.push({ key, body });
  if (operations.has(key)) return reply(operations.get(key));
  let result: unknown;
  if (path === "/api/v2/workspaces/fixture/programs/program-a/design-default") {
    catalog.defaultDesign = body.design;
    catalog.programRevision++;
    result = {
      defaultDesign: catalog.defaultDesign,
      programRevision: catalog.programRevision,
    };
  } else if (path.endsWith("/designs") && request.method() === "POST") {
    const design = {
      ...body,
      programId: "program-a",
      revision: 1,
      publishedRevision: null,
      mappings: [],
    };
    catalog.versions.push(design);
    result = { design };
  } else {
    const id = path.split("/designs/")[1]?.split("/")[0];
    const design = catalog.versions.find((item) => item.id === id);
    assert.ok(design);
    if (conflict) return reply({ error: { code: "revision_conflict" } }, 409);
    assert.equal(body.expectedRevision, design.revision);
    design.revision++;
    if (path.endsWith("/releases"))
      design.publishedRevision = (design.publishedRevision ?? 0) + 1;
    else {
      design.title = body.title;
      design.mappings = body.mappings;
    }
    result = { design: structuredClone(design) };
    operations.set(key, result);
    if (loseSave && request.method() === "PUT") {
      loseSave = false;
      return route.abort("failed");
    }
  }
  operations.set(key, result);
  return reply(result);
});
await page.route("**/programs-fixture/", (route) =>
  route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><html lang="ko"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="fixture"></div><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type; window.__vite_plugin_react_preamble_installed__=true;</script></body></html>',
  }),
);
async function mount(edit = true) {
  await page.goto(`${studio}/programs-fixture/`);
  await page.evaluate(async (editable) => {
    const load = (path: string) => import(path);
    const react = await load("/node_modules/.vite/deps/react.js"),
      React = react.default ?? react;
    const dom = await load("/node_modules/.vite/deps/react-dom_client.js"),
      { createRoot } = dom.default ?? dom;
    // Use the exact dependency URL emitted by Vite. After another agent edits the
    // API module, its HMR timestamp creates a distinct RequestError constructor.
    const source = await (await fetch("/src/programs/ProgramsPage.tsx")).text();
    const apiPath = source.match(
      /from\s+["']([^"']*\/graphics\/api\.ts[^"']*)["']/,
    )?.[1];
    if (!apiPath) throw new Error("Missing ProgramsPage API dependency");
    const { GraphicApi } = await load(apiPath);
    const { ProgramsPage } = await load("/src/programs/ProgramsPage.tsx");
    await Promise.all([
      load("/src/programs/program-designs.css"),
      load("/src/appearance/tokens.css"),
      load("/src/appearance/appearance.css"),
      load("/src/shell/shell.css"),
      load("/src/auth/auth.css"),
    ]);
    const api = new GraphicApi(
      {
        snapshot: () => ({
          phase: "ready",
          ownerId: "fixture",
          access: {
            workspaces: [
              {
                id: "fixture",
                capabilities: editable
                  ? ["draft.read", "draft.edit", "graphic.publish"]
                  : ["draft.read"],
              },
            ],
          },
        }),
        subscribe: () => () => {},
        accessToken: async () => "fixture",
        lock: () => {},
      },
      "fixture",
      "fixture",
    );
    const target = document.getElementById("fixture");
    if (!target) throw new Error("Missing root");
    target.className = "studio-appearance studio-shell";
    createRoot(target).render(React.createElement(ProgramsPage, { api }));
  }, edit);
  await page
    .getByLabel("관리할 프로그램", { exact: true })
    .selectOption("program-a");
  await expect(
    page.getByLabel("디자인 테마 이름", { exact: true }),
  ).toBeVisible();
}
try {
  await mount();
  await expect(page.getByLabel("항목 1 그래픽", { exact: true })).toHaveValue(
    "graphic-a",
  );
  await expect(
    page.getByLabel("항목 1 게시 버전", { exact: true }),
  ).toBeEnabled();
  assert.equal(
    await page
      .getByLabel("항목 1 게시 버전", { exact: true })
      .locator("option")
      .count(),
    2,
    "All revision pages are available",
  );
  await page.getByText("항목 1 입력 연결 · 2개", { exact: true }).click();
  const nameBinding = page.getByLabel("항목 1 이름 공통 입력 이름", {
    exact: true,
  });
  const photoBinding = page.getByLabel("항목 1 인물 사진 공통 입력 이름", {
    exact: true,
  });
  await expect(nameBinding).toHaveAttribute("placeholder", "legacy-name");
  await expect(page.getByText("문구 · 필수", { exact: true })).toBeVisible();
  await expect(page.getByText("사진 · 선택", { exact: true })).toBeVisible();
  await nameBinding.fill("출연자 이름");
  await page.getByLabel("항목 1 게시 버전", { exact: true }).selectOption("2");
  await expect(nameBinding).toHaveAttribute("placeholder", "guest-name");
  await expect(nameBinding).toHaveValue("");
  await expect(
    page.getByText(/게시 그래픽이 바뀌어 이전 입력 연결을 비웠습니다/),
  ).toBeVisible();
  // Blank fields retain their ID, so explicit names must not collide with them.
  await nameBinding.fill("portrait");
  await expect(
    page.getByRole("button", { name: "디자인 저장", exact: true }),
  ).toBeDisabled();
  await expect(page.getByText(/공통 입력 이름이 겹칩니다/)).toBeVisible();
  await nameBinding.fill("출연자 이름");
  await photoBinding.fill("출연자 이름");
  await expect(
    page.getByRole("button", { name: "디자인 저장", exact: true }),
  ).toBeDisabled();
  await photoBinding.fill("사진");
  await expect(page.getByLabel("항목 1 구도", { exact: true })).toBeEnabled();
  await page.getByLabel("항목 1 구도", { exact: true }).selectOption("compact");
  await expect(
    page.getByLabel("관리할 프로그램", { exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "디자인 게시", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "디자인 저장", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "같은 요청 다시 시도", exact: true }),
  ).toBeVisible({ timeout: 20000 });
  await expect(
    page.getByLabel("디자인 테마 이름", { exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "같은 요청 다시 시도", exact: true })
    .click();
  await expect(
    page.getByText("디자인 초안을 저장했습니다.", { exact: true }),
  ).toBeVisible();
  assert.deepEqual(
    writes[0],
    writes[1],
    "Lost-reply retry reuses exact body and key",
  );
  assert.equal(catalog.versions[0]?.revision, 3, "Retry does not repeat save");
  assert.deepEqual(catalog.versions[0]?.mappings[0]?.fieldBindings, {
    "guest-name": "출연자 이름",
    portrait: "사진",
  });
  await page.getByRole("button", { name: "디자인 게시", exact: true }).click();
  await expect(
    page.getByText(
      "디자인을 게시했습니다. 새 큐시트의 기본 디자인으로 선택할 수 있습니다.",
      { exact: true },
    ),
  ).toBeVisible();
  assert.equal(
    catalog.defaultDesign?.revision,
    1,
    "Publishing does not move default",
  );
  await expect(
    page.getByRole("button", {
      name: "기본 디자인 게시 2 · 기본 게시 1",
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "새 큐시트 기본으로 설정", exact: true })
    .click();
  await expect(
    page.getByText("기본 디자인 · 게시 2", { exact: true }),
  ).toBeVisible();
  await page
    .getByLabel("새 디자인 테마 이름", { exact: true })
    .fill("추석 특집");
  await page
    .getByRole("button", { name: "디자인 테마 만들기", exact: true })
    .click();
  await expect(
    page.getByLabel("디자인 테마 이름", { exact: true }),
  ).toHaveValue("추석 특집");
  await expect(
    page.getByLabel("항목 1 게시 버전", { exact: true }),
  ).toHaveValue("2");
  await page.getByRole("button", { name: "디자인 저장", exact: true }).click();
  await expect(
    page.getByText("디자인 초안을 저장했습니다.", { exact: true }),
  ).toBeVisible();
  assert.equal(
    catalog.versions[1]?.mappings[0]?.key,
    "reporter",
    "Copied versions retain correspondence keys",
  );
  assert.equal(catalog.versions[1]?.mappings[0]?.variantId, "compact");
  assert.deepEqual(catalog.versions[1]?.mappings[0]?.fieldBindings, {
    "guest-name": "출연자 이름",
    portrait: "사진",
  });
  const details = page.locator(".program-designs-bindings");
  await details.evaluate((element) => {
    (element as HTMLDetailsElement).open = true;
  });
  await expect(nameBinding).toHaveValue("출연자 이름");
  await expect(photoBinding).toHaveValue("사진");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    if (width === 390) {
      await expect(page.locator("#program-designs-scroll-hint")).toBeVisible();
      const table = page.getByRole("region", {
        name: "항목별 게시 그래픽 설정 표",
        exact: true,
      });
      await table.focus();
      await table.press("ArrowRight");
      await expect
        .poll(() => table.evaluate((element) => element.scrollLeft))
        .toBeGreaterThan(0);
      await table.evaluate((element) => {
        element.scrollLeft = 0;
      });
    }
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      `${width}: page does not overflow`,
    );
    await page.screenshot({ path: `${out}/${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  conflict = true;
  await page
    .getByLabel("디자인 테마 이름", { exact: true })
    .fill("보존할 변경");
  await page.getByRole("button", { name: "디자인 저장", exact: true }).click();
  await expect(
    page.getByLabel("디자인 테마 이름", { exact: true }),
  ).toHaveValue("보존할 변경");
  await expect(
    page.getByRole("button", {
      name: "내 변경을 버리고 서버 내용 다시 불러오기",
    }),
  ).toBeVisible();
  conflict = false;
  await page
    .getByRole("button", { name: "내 변경을 버리고 서버 내용 다시 불러오기" })
    .click();
  await expect(
    page.getByLabel("디자인 테마 이름", { exact: true }),
  ).toHaveValue("기본 디자인");
  const count = writes.length;
  failPublication = true;
  await mount(false);
  await expect(
    page.getByRole("button", { name: "게시 정보 다시 불러오기" }),
  ).toBeVisible();
  failPublication = false;
  await page.getByRole("button", { name: "게시 정보 다시 불러오기" }).click();
  await expect(
    page.getByRole("button", { name: "게시 정보 다시 불러오기" }),
  ).toHaveCount(0);
  await expect(
    page.getByLabel("디자인 테마 이름", { exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "디자인 저장", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "디자인 게시", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "새 큐시트 기본으로 설정", exact: true }),
  ).toBeDisabled();
  await page.locator(".program-designs-bindings").evaluate((element) => {
    (element as HTMLDetailsElement).open = true;
  });
  await expect(nameBinding).toBeDisabled();
  await expect(photoBinding).toBeDisabled();
  assert.equal(writes.length, count, "Read-only browsing does not write");
  assert.deepEqual(errors, []);
  console.info(
    "Program designs browser passed: all publication revisions, variants, save/publish/default separation, exact lost-reply retry, arbitrary event version copying, stable correspondence and common input bindings, implicit-ID duplicate rejection, revision replacement clears old bindings, conflict preservation, read-only retry and 390/1440 layout. Synthetic HTTP only.",
  );
} catch (error) {
  console.error({ errors, writes });
  console.error(
    await page.evaluate(() =>
      Array.from(document.querySelectorAll("*"))
        .filter((e) => e.getBoundingClientRect().right > innerWidth)
        .map((e) => ({
          tag: e.tagName,
          cls: e.className,
          width: e.getBoundingClientRect().width,
          right: e.getBoundingClientRect().right,
        })),
    ),
  );
  await page.screenshot({ path: `${out}/failure.png`, fullPage: true });
  throw error;
} finally {
  await browser.close();
}
