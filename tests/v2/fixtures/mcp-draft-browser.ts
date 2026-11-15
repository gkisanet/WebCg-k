import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect as baseExpect, chromium } from "@playwright/test";
import { createServer } from "vite";

const expect = baseExpect.configure({ timeout: 30000 });

/** Existing Studio, real Auth and API. No route fixtures or application source changes. */
export async function inspectMcpDraft(input: {
  apiOrigin: string;
  authOrigin: string;
  publicKey: string;
  email: string;
  password: string;
  workspaceId: string;
  id: string;
  headline: string;
  out: string;
  publish?: boolean;
  automation?: {
    cuesheetId: string;
    projectId: string;
    headline?: string;
    titles?: string[];
    removedTitles?: string[];
    selectedTitle?: string;
    positionGu?: number;
  };
}) {
  const env = {
    WEBCG_V2_API_PROXY: input.apiOrigin,
    VITE_WEBCG_V2_AUTH_URL: input.authOrigin,
    VITE_WEBCG_V2_AUTH_PUBLIC_KEY: input.publicKey,
    VITE_WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
  };
  const previous = Object.fromEntries(
    Object.keys(env).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, env);
  const ui = await createServer({
    root: resolve("apps/studio"),
    configFile: resolve("apps/studio/vite.config.ts"),
    cacheDir: resolve(input.out, "vite-studio"),
    server: { host: "127.0.0.1", port: 5191, strictPort: true },
    define: Object.fromEntries(
      Object.entries(env)
        .filter(([key]) => key.startsWith("VITE_"))
        .map(([key, value]) => [
          `import.meta.env.${key}`,
          JSON.stringify(value),
        ]),
    ),
  });
  try {
    await ui.listen();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const origin = ui.resolvedUrls?.local[0];
  assert.ok(origin);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    const errors: string[] = [];
    const network: { path: string; status: number }[] = [];
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (url.pathname.startsWith("/auth/") || url.pathname.startsWith("/api/"))
        network.push({ path: url.pathname, status: response.status() });
    });
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(30000);
    await page.goto(`${origin}login/`);
    await page.getByLabel("이메일", { exact: true }).fill(input.email);
    await page.getByLabel("비밀번호", { exact: true }).fill(input.password);
    await page.getByRole("button", { name: "로그인", exact: true }).click();
    try {
      await expect(
        page.getByRole("heading", { name: "워크스페이스 확인" }),
      ).toBeVisible();
    } catch {
      await writeFile(
        resolve(input.out, "browser-network.json"),
        JSON.stringify({ network, errors }, null, 2),
      );
      throw new Error(
        "Studio login did not complete; see browser-network.json",
      );
    }
    if (input.automation) {
      for (const [kind, id] of [
        ["cuesheets", input.automation.cuesheetId],
        ["playout", input.automation.projectId],
      ] as const) {
        await page.goto(
          `${origin}${kind}/${encodeURIComponent(id)}/?workspace=${encodeURIComponent(input.workspaceId)}`,
        );
        for (const title of input.automation.titles ?? [
          "MCP 첫 사건",
          "MCP 두 번째 사건",
        ])
          await expect(
            page.getByText(title, { exact: true }).first(),
          ).toBeVisible();
        for (const title of input.automation.removedTitles ?? [])
          await expect(page.getByText(title, { exact: true })).toHaveCount(0);
        await page.reload();
        for (const title of input.automation.titles ?? [
          "MCP 첫 사건",
          "MCP 두 번째 사건",
        ])
          await expect(
            page.getByText(title, { exact: true }).first(),
          ).toBeVisible();
        for (const title of input.automation.removedTitles ?? [])
          await expect(page.getByText(title, { exact: true })).toHaveCount(0);
        if (kind === "cuesheets" && input.automation.selectedTitle)
          await page
            .getByText(input.automation.selectedTitle, { exact: true })
            .first()
            .click();
        if (kind === "playout" && input.automation.positionGu !== undefined)
          await page
            .getByRole("spinbutton", { name: "미리보기 위치", exact: true })
            .fill(String(input.automation.positionGu));
        if (
          kind === "playout" &&
          input.automation.removedTitles?.length &&
          input.automation.positionGu === undefined
        )
          await page
            .getByRole("button", { name: "미리보기 다음 위치", exact: true })
            .click();
        await expect(
          page
            .locator('.playout-preview[role="img"][data-status="ready"]')
            .first(),
        ).toBeVisible();
        if (kind === "cuesheets") {
          await expect(
            page.locator('.playout-preview[data-status="ready"]').first(),
          ).toBeVisible();
          await expect(
            page.getByRole("textbox", { name: "제목", exact: true }),
          ).toHaveValue(input.automation.headline ?? "첫 번째 입력");
        } else {
          await expect(
            page
              .frameLocator('iframe[title="프로젝트 HTML PVW"]')
              .getByText(input.automation.headline ?? "첫 번째 입력", {
                exact: true,
              }),
          ).toBeVisible();
          await expect(
            page.getByText("HTML 게시본 확인이 필요합니다.", { exact: true }),
          ).not.toBeVisible();
        }
        await page.screenshot({
          path: resolve(input.out, `automation-${kind}.png`),
          fullPage: true,
        });
      }
      assert.deepEqual(errors, []);
      await writeFile(
        resolve(input.out, "automation-browser.json"),
        JSON.stringify(
          {
            pageErrors: errors,
            checks: [
              "expected items visible and withdrawn items absent in Studio cuesheet and project",
              "reload retains generated IDs",
              "HTML preview renders the first pinned input",
            ],
          },
          null,
          2,
        ),
      );
      return;
    }
    await page.goto(
      `${origin}html-graphics/?workspace=${encodeURIComponent(input.workspaceId)}`,
    );
    await expect(
      page.locator(".resource-card-wrapper").filter({
        has: page.locator(`a[href*="/html-graphics/${input.id}/edit/"]`),
      }),
    ).toBeVisible();
    await page.screenshot({
      path: resolve(input.out, "html-library.png"),
      fullPage: true,
    });
    const editor = `${origin}html-graphics/${encodeURIComponent(input.id)}/edit/?workspace=${encodeURIComponent(input.workspaceId)}`;
    await page.goto(editor);
    await expect(
      page.getByRole("region", { name: "HTML 그래픽 제작 작업대" }),
    ).toBeVisible();
    await page.getByLabel("입력값 편집 대상").selectOption("defaults");
    await expect(page.getByLabel("제목", { exact: true })).toHaveValue(
      input.headline,
    );
    await expect(
      page
        .frameLocator('.hg-runtime-frame[data-active="true"]')
        .getByRole("heading", { name: input.headline, exact: true }),
    ).toBeVisible();
    await page.reload();
    await page.getByLabel("입력값 편집 대상").selectOption("defaults");
    await expect(page.getByLabel("제목", { exact: true })).toHaveValue(
      input.headline,
    );
    await page.screenshot({
      path: resolve(input.out, "html-editor.png"),
      fullPage: true,
    });
    await page
      .getByLabel("제목", { exact: true })
      .fill("Studio에서 이어서 수정");
    await page.getByLabel("제목", { exact: true }).press("Enter");
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().includes(`/catalog/html/${input.id}`),
    );
    await page.getByRole("button", { name: "저장", exact: true }).click();
    assert.equal((await saved).status(), 200);
    await expect(
      page.locator(".hg-save-state").filter({ hasText: "서버 저장본" }),
    ).toBeVisible();
    await page.reload();
    await page.getByLabel("입력값 편집 대상").selectOption("defaults");
    await expect(page.getByLabel("제목", { exact: true })).toHaveValue(
      "Studio에서 이어서 수정",
    );
    if (input.publish) {
      await page
        .getByRole("button", { name: "라이브러리에 게시", exact: true })
        .click();
      const dialog = page.getByRole("dialog", { name: "HTML 그래픽 게시" });
      await expect(dialog).toBeVisible();
      const publication = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          r.url().includes(`/catalog/html/${input.id}/publications`),
        { timeout: 60000 },
      );
      await dialog
        .getByRole("button", { name: "검사 후 게시", exact: true })
        .click();
      const response = await publication;
      assert.equal(response.status(), 200);
      const body = await response.json();
      assert.equal(body.sourceVersion, 3);
      assert.ok(body.validationId);
      await expect(dialog).not.toBeVisible({ timeout: 30000 });
      await page.screenshot({
        path: resolve(input.out, "html-published.png"),
        fullPage: true,
      });
      await writeFile(
        resolve(input.out, "publication.json"),
        JSON.stringify(
          {
            id: body.id,
            revision: body.revision,
            sourceVersion: body.sourceVersion,
            validationId: body.validationId,
          },
          null,
          2,
        ),
      );
    }
    assert.deepEqual(errors, []);
    await writeFile(
      resolve(input.out, "browser.json"),
      JSON.stringify(
        {
          id: input.id,
          workspaceId: input.workspaceId,
          checks: [
            "library ID visible",
            "editor default + rendered preview",
            "reload retains MCP draft",
            "Studio edit/save/reload",
            ...(input.publish
              ? [
                  "Server execution validation + human publication of revision 3",
                ]
              : []),
          ],
          pageErrors: errors,
        },
        null,
        2,
      ),
    );
  } finally {
    await browser.close();
    await ui.close();
  }
}
