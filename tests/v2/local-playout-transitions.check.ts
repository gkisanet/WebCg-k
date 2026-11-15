/** Actual Auth/API/renderer checks; writes only a new project in the disposable execution fixture. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type { HtmlGraphicPublication, PlayoutProject } from "@webcg/contracts";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/playout-transitions-ui";
await mkdir(out, { recursive: true });
const fixture = JSON.parse(
  await readFile(".local/v2/playout-execution/browser/fixture.json", "utf8"),
) as {
  workspace: string;
  accounts: Record<"A" | "B", { email: string; password: string }>;
};
assert(/^execution-team-[a-f0-9]+$/.test(fixture.workspace));
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role: "anon", exp: Math.floor(Date.now() / 1000) + 3600 })}`;
const anon = `${jwt}.${createHmac("sha256", secrets.jwt).update(jwt).digest("base64url")}`;
const login = await fetch(
  "http://127.0.0.1:56441/auth/v1/token?grant_type=password",
  {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify(fixture.accounts.A),
  },
);
assert(login.ok);
const token = ((await login.json()) as { access_token: string }).access_token;
const base = `/api/v2/workspaces/${fixture.workspace}`;
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(`http://127.0.0.1:4280${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(method === "GET" ? {} : { "idempotency-key": randomUUID() }),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
  });
  assert(response.ok, `${method} ${path}: ${response.status}`);
  return response.json() as Promise<T>;
}
const id = `transitions-${randomUUID().slice(0, 8)}`;
const document = htmlTransitionFixture().publication.document;
await api("/catalog/html", "POST", {
  id,
  scope: "private",
  value: {
    kind: "html",
    title: "전환 검증 HTML",
    description: "",
    width: 1920,
    height: 1080,
    html: document.html,
    document,
  },
});
const publication = await api<HtmlGraphicPublication>(
  `/catalog/html/${id}/publications`,
  "POST",
  { expectedRevision: 1, programId: null },
);
await api("/cuesheets", "POST", {
  id,
  title: "전환 검증 큐시트",
  airDate: null,
});
const usage = {
  ...htmlTransitionFixture().block.usage,
  workspaceId: fixture.workspace,
  cuesheetId: id,
  ref: { id: publication.id, revision: publication.revision },
};
await api(`/cuesheets/${id}`, "PUT", {
  expectedRevision: 1,
  title: "전환 검증 큐시트",
  airDate: null,
  items: [usage],
});
const project = (
  await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
    id,
    title: "IN · OUT 전환 검증",
    outlet: "1TV",
    cuesheet: { id, expectedRevision: 2 },
    layout: {},
  })
).project;
const block = project.sequences[0]?.blocks[0];
assert(block);
assert.deepEqual(block.transitions, {
  in: { kind: "builtin" },
  out: { kind: "builtin" },
});
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.addInitScript("globalThis.__name = value => value");
const errors: string[] = [],
  writes: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.route("**/api/v2/**", async (route) => {
  const request = route.request(),
    path = new URL(request.url()).pathname;
  if (request.method() !== "GET") writes.push(path);
  assert(
    !/\/sessions\/.*\/commands/.test(path),
    "personal preview must never send output commands",
  );
  await route.continue();
});
try {
  await page.goto("http://127.0.0.1:5278/login/");
  await page
    .getByLabel("이메일", { exact: true })
    .fill(fixture.accounts.A.email);
  await page
    .getByLabel("비밀번호", { exact: true })
    .fill(fixture.accounts.A.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await page.getByRole("heading", { name: "워크스페이스 확인" }).waitFor();
  await page.goto(
    `http://127.0.0.1:5278/playout/${id}/?workspace=${fixture.workspace}`,
  );
  const shell = page.locator(
    `.playout-block-shell[data-block-id="${block.id}"]`,
  );
  await shell.waitFor();
  const left = shell.locator(".playout-edge-in"),
    right = shell.locator(".playout-edge-out");
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const l = await left.boundingBox(),
      r = await right.boundingBox();
    assert(l && r && l.width <= 24 && l.height >= 40 && r.x > l.x + l.width);
    await page.screenshot({ path: `${out}/strips-${width}.png` });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await left.click();
  await expect(left).toHaveAttribute("data-transition", "fade");
  await expect(page.getByRole("menu")).toHaveCount(0);
  const timing = page.getByRole("spinbutton", {
    name: "IN 페이드 시간",
    exact: true,
  });
  await expect(timing).toHaveValue("300");
  await timing.fill("725");
  await timing.press("Enter");
  await expect(timing).toHaveValue("725");
  await expect(left).toBeEnabled();
  await left.click();
  await expect(left).toHaveAttribute("data-transition", "cut");
  await expect(timing).toBeDisabled();
  await left.click();
  await expect(left).toHaveAttribute("data-transition", "builtin");
  await left.click();
  await expect(left).toHaveAttribute("data-transition", "fade");
  await expect(timing).toHaveValue("725");
  await timing.fill("49");
  await timing.press("Enter");
  await expect(timing).toHaveAttribute("aria-invalid", "true");
  await timing.press("Escape");
  await expect(timing).toHaveValue("725");
  await right.click();
  await expect(right).toHaveAttribute("data-transition", "fade");
  const outTime = page.getByRole("spinbutton", {
    name: "OUT 페이드 시간",
    exact: true,
  });
  await outTime.fill("1100");
  await outTime.press("Enter");
  await expect(right).toBeEnabled();
  await page.reload();
  await expect(left).toHaveAttribute("data-transition", "fade");
  await shell.locator(".playout-block").click();
  await expect(timing).toHaveValue("725");
  await expect(outTime).toHaveValue("1100");
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(timing).toBeVisible();
    assert(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.screenshot({ path: `${out}/timing-${width}.png` });
  }
  await left.click();
  await expect(left).toHaveAttribute("data-transition", "cut");
  await left.click();
  await expect(left).toHaveAttribute("data-transition", "builtin");
  await right.click();
  await expect(right).toHaveAttribute("data-transition", "cut");
  await right.click();
  await expect(right).toHaveAttribute("data-transition", "builtin");
  await page.getByRole("button", { name: "작업 설정", exact: true }).click();
  await page
    .getByRole("navigation", { name: "설정 분류" })
    .getByRole("button", { name: "패널·모니터", exact: true })
    .click();
  await page
    .getByRole("button", { name: "선택 그래픽 열기", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", {
      name: `${block.usage.title} IN 전환 속성`,
      exact: true,
    })
    .click();
  await page.getByRole("menuitem", { name: "개인 PVW에서 전환 시험" }).click();
  const dialog = page.getByRole("dialog");
  const enter = dialog.getByRole("button", { name: "IN 시험" }),
    leave = dialog.getByRole("button", { name: "OUT 시험" });
  await expect(enter).toBeEnabled({ timeout: 15000 });
  await leave.click();
  await expect(enter).toBeEnabled();
  await enter.click();
  await expect(leave).toBeEnabled();
  await page.screenshot({ path: `${out}/preview.png` });
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  assert.deepEqual(errors, []);
  assert.equal(writes.length, 11);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      {
        projectId: id,
        errors,
        writes,
        checks: [
          "new HTML defaults by direction",
          "single-click cycling and independent toolbar durations, invalid input and reload",
          "vertical strips at 3 desktop widths",
          "direction choices",
          "save and reload",
          "private IN/OUT test",
          "zero output commands",
        ],
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({ projectId: id, errors, writes: writes.length, out }),
  );
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png` });
  throw error;
} finally {
  await browser.close();
}
