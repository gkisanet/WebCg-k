/** Actual Auth/API/renderer checks; writes only a new project in the disposable execution fixture. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type { HtmlGraphicPublication, PlayoutProject } from "@webcg/contracts";
import { htmlTransitionFixture } from "./fixtures/html-transitions";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/playout-motion-gap-ui";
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
const id = `motion-gap-${randomUUID().slice(0, 8)}`;
const document = htmlTransitionFixture().publication.document;
document.playoutMotion = { in: true, out: false };
document.steps = document.steps.slice(0, 1);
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
  items: [usage, { ...usage, id: "second", title: "두 번째 그래픽" }],
});
let project = (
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
  out: { kind: "fade", durationMs: 300 },
});

const sequence = project.sequences[0],
  right = sequence?.blocks[1];
assert(sequence && right);
project = (
  await api<{ project: PlayoutProject }>(
    `/playout-projects/${id}/commands`,
    "POST",
    {
      expectedRevision: project.revision,
      edit: {
        kind: "blocks.place",
        sequenceId: sequence.id,
        placements: [
          {
            blockId: right.id,
            trackId: right.trackId,
            startGu: right.startGu + 4,
            widthGu: right.widthGu,
          },
        ],
      },
    },
  )
).project;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.addInitScript("globalThis.__name = value => value");
await page.routeWebSocket("**", (s) => s.close());
const errors: string[] = [],
  edits: unknown[] = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.route("**/api/v2/**", async (route) => {
  const req = route.request(),
    path = new URL(req.url()).pathname;
  assert(!/\/sessions\/.*\/commands/.test(path));
  if (req.method() !== "GET") {
    assert(path === `${base}/playout-projects/${id}/commands`);
    edits.push(req.postDataJSON());
  }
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
  const first = page.locator(`[data-block-id="${block.id}"]`),
    second = page.locator(`[data-block-id="${right.id}"]`);
  await first.locator(".playout-block").click();
  await second.locator(".playout-block").click({ modifiers: ["Control"] });
  await page
    .getByRole("button", { name: "선택 블록 편집", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "간격 닫기 검토", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "변경 1개 적용", exact: true })
    .click();
  await expect(first.locator(".playout-edge-out")).toHaveAttribute(
    "data-transition",
    "cut",
  );
  await expect(second.locator(".playout-edge-in")).toHaveAttribute(
    "data-transition",
    "cut",
  );
  await expect(first.locator(".playout-edge-in")).toHaveAttribute(
    "data-transition",
    "builtin",
  );
  await expect(second.locator(".playout-edge-out")).toHaveAttribute(
    "data-transition",
    "fade",
  );
  await page.screenshot({ path: ".local/v2/playout-motion-gap-ui/joined.png" });
  await page
    .getByRole("button", { name: "배치 실행 취소", exact: true })
    .click();
  await expect(first.locator(".playout-edge-out")).toHaveAttribute(
    "data-transition",
    "fade",
  );
  await expect(second.locator(".playout-edge-in")).toHaveAttribute(
    "data-transition",
    "builtin",
  );
  let saved = (
    await api<{ project: PlayoutProject }>(`/playout-projects/${id}`)
  ).project;
  assert.equal(saved.sequences[0]?.blocks[1]?.startGu, right.startGu + 4);
  await page
    .getByRole("button", { name: "배치 다시 실행", exact: true })
    .click();
  await expect(second.locator(".playout-edge-in")).toHaveAttribute(
    "data-transition",
    "cut",
  );
  await page.reload();
  await expect(first.locator(".playout-edge-out")).toHaveAttribute(
    "data-transition",
    "cut",
  );
  saved = (await api<{ project: PlayoutProject }>(`/playout-projects/${id}`))
    .project;
  assert.equal(
    saved.sequences[0]?.blocks[1]?.startGu,
    block.startGu + block.widthGu,
  );
  const outside = second.locator(".playout-edge-out");
  await outside.click();
  await expect(outside).toHaveAttribute("data-transition", "cut");
  await outside.focus();
  await outside.press("Enter");
  await expect(outside).toHaveAttribute("data-transition", "fade");
  for (const zoom of ["0.5", "1", "2"]) {
    await page.getByLabel("타임라인 확대", { exact: true }).fill(zoom);
    await expect(outside).toBeVisible();
    const a = await second.locator(".playout-edge-in").boundingBox(),
      b = await outside.boundingBox();
    assert(a && b && a.x + a.width <= b.x);
  }
  const trackName = sequence.tracks.find((t) => t.id === right.trackId)?.title;
  assert(trackName);
  const lock = page.getByRole("button", {
    name: `${trackName} 잠금`,
    exact: true,
  });
  await lock.click();
  await expect(outside).toBeDisabled();
  await expect(
    page.getByLabel("OUT 페이드 시간", { exact: true }),
  ).toBeDisabled();
  await lock.click();
  await expect(outside).toBeEnabled();
  assert.equal(edits.length, 7);

  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      {
        projectId: id,
        errors,
        editCount: edits.length,
        checks: [
          "close gap cuts touching faces only",
          "undo and redo restore position and motion",
          "reload persistence; zero output commands",
          "unsupported HTML direction cycles FADE/CUT with keyboard; 2-grid edges at 50/100/200%; track lock blocks motion and timing",
        ],
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ projectId: id, edits: edits.length, errors }));
} finally {
  await browser.close();
}
