/** Real Auth/API/browser acceptance. Only resources in a new disposable workspace are deleted. */
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import {
  type Capability,
  type ManagedResourceKind,
  managedResourceKindSchema,
  managedResourceLabels,
} from "@webcg/contracts";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import { newUsage } from "../../apps/studio/src/services/usage";
import { fixtureDatabaseUrl } from "./api/fixture-db";
import { emptyAuthoringDraft } from "./fixtures/authoring";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const databaseUrl = fixtureDatabaseUrl();
const out = ".local/v2/resource-archive/browser";
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
async function availablePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}
// The local Auth gateway explicitly allows this acceptance origin.
const studioPort = 5191;
let apiPort = await availablePort();
while (apiPort === studioPort) apiPort = await availablePort();
const auth = "http://127.0.0.1:56441",
  origin = `http://127.0.0.1:${studioPort}`,
  endpoint = `http://127.0.0.1:${apiPort}`;
const jwt = (role: string) => {
  const encode = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const message = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${message}.${createHmac("sha256", secrets.jwt).update(message).digest("base64url")}`;
};
const anon = jwt("anon"),
  admin = jwt("service_role"),
  run = randomUUID().slice(0, 8),
  workspace = `archive-browser-${run}`;
const email = `archive-${run}@webcg.local`,
  password = randomBytes(20).toString("base64url");
const created = await fetch(`${auth}/auth/v1/admin/users`, {
  method: "POST",
  headers: {
    apikey: anon,
    authorization: `Bearer ${admin}`,
    "content-type": "application/json",
  },
  body: JSON.stringify({ email, password, email_confirm: true }),
});
assert.equal(created.status, 200);
const actor = ((await created.json()) as { id: string }).id;
const signed = await fetch(`${auth}/auth/v1/token?grant_type=password`, {
  method: "POST",
  headers: { apikey: anon, "content-type": "application/json" },
  body: JSON.stringify({ email, password }),
});
assert.equal(signed.status, 200);
const token = ((await signed.json()) as { access_token: string }).access_token;
const pool = createPool(databaseUrl);
const assetRoot = await mkdtemp(join(tmpdir(), "webcg-archive-browser-"));
const children: ChildProcess[] = [],
  logs: string[] = [];
const start = (args: string[], cwd: string, env: NodeJS.ProcessEnv) => {
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (data) => logs.push(String(data)));
  child.stderr?.on("data", (data) => logs.push(String(data)));
  children.push(child);
  return child;
};
async function ready(url: string, status: number, child: ChildProcess) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error("Local process exited");
    try {
      if ((await fetch(url)).status === status) return;
    } catch {
      /*Starting.*/
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Local process readiness timeout");
}
const capabilities: Capability[] = [
  "draft.read",
  "draft.edit",
  "graphic.publish",
  "cuesheet.edit",
  "asset.use",
  "asset.upload",
  "font.register",
  "playout.edit",
  "playout.rehearse",
];
const base = `/api/v2/workspaces/${workspace}`;
async function api(path: string, method = "GET", body?: unknown) {
  const response = await fetch(endpoint + base + path, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "idempotency-key": randomUUID(),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.ok(response.ok, `${method} ${path}: ${response.status}`);
  return response.json();
}
type Resource = {
  kind: ManagedResourceKind;
  id: string;
  title: string;
  path: string;
  family?: string;
};
const resources: Resource[] = [],
  checks: string[] = [],
  errors: string[] = [];
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  await migrate(pool);
  await bootstrapWorkspace(pool, {
    workspaceId: workspace,
    actorId: actor,
    jobRole: "designer",
    capabilities,
  });
  await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id=$2 WHERE id=$1",
    [workspace, actor],
  );
  const server = start(
    ["--import", "tsx", "src/server.ts"],
    `${process.cwd()}/apps/api`,
    {
      ...process.env,
      WEBCG_V2_DATABASE_URL: databaseUrl,
      WEBCG_V2_AUTH_URL: auth,
      WEBCG_V2_AUTH_PUBLIC_KEY: anon,
      WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
      WEBCG_V2_API_PORT: String(apiPort),
      WEBCG_V2_ASSET_ROOT: assetRoot,
      WEBCG_V2_FONT_CATALOG: `${process.cwd()}/.local/v2/registered-fonts.json`,
    },
  );
  await ready(`${endpoint}/api/v2/session`, 401, server);
  const studio = start(
    [
      "../../node_modules/vite/bin/vite.js",
      "--host",
      "127.0.0.1",
      "--port",
      String(studioPort),
      "--strictPort",
    ],
    `${process.cwd()}/apps/studio`,
    {
      ...process.env,
      WEBCG_V2_API_PROXY: endpoint,
      VITE_WEBCG_V2_AUTH_URL: auth,
      VITE_WEBCG_V2_AUTH_PUBLIC_KEY: anon,
      VITE_WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
    },
  );
  await ready(origin, 200, studio);
  const paths = {
    graphic: "/graphics/",
    image: "/assets/",
    font: "/fonts/",
    grid: "/grids/",
    html: "/html-graphics/",
    bundle: "/bundles/",
    cuesheet: "/cuesheets/",
    program: "/programs/",
    project: "/playout/",
  };
  const draft = emptyAuthoringDraft(workspace, `아카이브 그래픽 ${run}`);
  await api("/drafts", "POST", { draft });
  const publication = (
    await api(`/drafts/${draft.id}/publish`, "POST", { expectedRevision: 1 })
  ).publication;
  for (const kind of managedResourceKindSchema.options) {
    let id: string = randomUUID(),
      title = `아카이브 ${kind} ${run}`;
    let family: string | undefined;
    if (kind === "graphic") {
      id = draft.id;
      title = draft.metadata.title;
    }
    if (kind === "grid" || kind === "html")
      await api(`/catalog/${kind}`, "POST", {
        id,
        scope: "private",
        value:
          kind === "grid"
            ? {
                kind,
                title,
                description: "",
                width: 1920,
                height: 1080,
                columns: 12,
                rows: 8,
                safePercent: 5,
              }
            : {
                kind,
                title,
                description: "",
                width: 1920,
                height: 1080,
                html: "<p>아카이브 검증</p>",
              },
      });
    if (kind === "image") {
      const image = await readFile("tests/v2/fixtures/assets/alternate-hd.png");
      const response = await fetch(
        `${endpoint}${base}/assets/images?name=${encodeURIComponent(title)}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "idempotency-key": randomUUID(),
            "content-type": "image/png",
          },
          body: image,
        },
      );
      assert.equal(response.status, 201);
      id = ((await response.json()) as { id: string }).id;
    }
    if (kind === "font") {
      const catalog = await api("/registered-fonts");
      const font =
        catalog.items.find(
          (f: { name: string }) => f.name === "SUIT Regular",
        ) ?? catalog.items[0];
      assert.ok(font);
      const stored = await api("/assets/fonts", "POST", {
        registeredKey: font.key,
      });
      id = stored.id;
      title = stored.name;
      family = font.editorFace?.family ?? font.name;
    }
    if (kind === "cuesheet")
      await api("/cuesheets", "POST", { id, title, airDate: null });
    if (kind === "program") await api("/programs", "POST", { id, title });
    if (kind === "project") {
      const cue = randomUUID();
      await api("/cuesheets", "POST", {
        id: cue,
        title: "아카이브 검증 원천",
        airDate: null,
      });
      await api("/playout-projects", "POST", {
        id,
        title,
        outlet: "1TV",
        cuesheet: { id: cue, expectedRevision: 1 },
        layout: {},
      });
    }
    if (kind === "bundle")
      await api("/bundles", "POST", {
        id,
        title,
        programId: null,
        designRef: null,
        slotKeys: {},
        items: [
          newUsage(
            randomUUID(),
            workspace,
            publication,
            randomUUID(),
            "묶음 검증",
          ),
        ],
      });
    resources.push({ kind, id, title, path: paths[kind], family });
  }
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (response) => {
    if (response.status() >= 400)
      logs.push(
        `HTTP ${response.status()} ${new URL(response.url()).pathname}\n`,
      );
  });
  page.on("requestfailed", (request) =>
    logs.push(
      `Request failed ${new URL(request.url()).pathname}: ${request.failure()?.errorText}\n`,
    ),
  );
  const url = (path: string, kind?: string) =>
    `${origin}${path}?workspace=${workspace}${kind ? `&kind=${kind}` : ""}`;
  async function navigate(path: string, kind?: string) {
    if (!page.url().startsWith(origin)) {
      await page.goto(url(path));
      return;
    }
    // Follow the product's links without restarting Auth on every interaction.
    await expect(page.locator(".app-shell")).toBeVisible();
    await page
      .locator(`a[href="${path}?workspace=${workspace}"]`)
      .first()
      .click();
    await expect(page).toHaveURL(url(path));
    if (kind) {
      await page
        .getByRole("navigation", { name: "아카이브 유형" })
        .getByRole("link", {
          name: managedResourceLabels[managedResourceKindSchema.parse(kind)],
          exact: true,
        })
        .click();
      await expect(page).toHaveURL(url(path, kind));
    }
  }
  await navigate("/graphics/");
  await page.getByLabel("이메일", { exact: true }).fill(email);
  await page.getByLabel("비밀번호", { exact: true }).fill(password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(page.locator(".app-shell")).toBeVisible();
  let lost = false,
    archiveRequests = 0;
  await context.route("**/api/v2/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (
      path ===
        `${base}/resources/grid/${resources.find((r) => r.kind === "grid")?.id}/archive` &&
      route.request().method() === "POST"
    ) {
      archiveRequests++;
      if (!lost) {
        lost = true;
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort("failed");
        return;
      }
    }
    await route.continue();
  });
  async function archiveResource(resource: Resource) {
    console.info(`Checking archive: ${resource.kind}`);
    const recoverLost = resource.kind === "grid" && !lost;
    await navigate(resource.path);
    const trigger = page.getByRole("button", {
      name: `${resource.title} 아카이브로 이동`,
      exact: true,
    });
    const menu = page.getByRole("button", {
      name: `${resource.title} 더보기`,
      exact: true,
    });
    if (
      !["cuesheet", "program", "project"].includes(resource.kind) &&
      !(await trigger.or(menu).count())
    )
      await page
        .getByText(resource.family ?? resource.title, { exact: true })
        .first()
        .click();
    await expect(trigger.or(menu).first()).toBeVisible();
    if (await trigger.count()) await trigger.first().click();
    else {
      await menu.first().click();
      await page
        .getByRole("menuitem", { name: "아카이브로 이동", exact: true })
        .click();
    }
    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("button", { name: "아카이브로 이동", exact: true }),
    ).toBeEnabled();
    await dialog
      .getByRole("button", { name: "아카이브로 이동", exact: true })
      .click();
    if (recoverLost) {
      await expect(
        dialog.getByRole("button", { name: "결과 다시 확인", exact: true }),
      ).toBeEnabled();
      await dialog
        .getByRole("button", { name: "결과 다시 확인", exact: true })
        .click();
    }
    await expect(dialog).toBeHidden();
    checks.push(`${resource.kind}: archive`);
  }
  for (const resource of resources) await archiveResource(resource);
  assert.equal(
    archiveRequests,
    1,
    "Lost response recovery queries the existing receipt",
  );
  // Age only a new fixture, then observe the server's actual minute timer.
  const expired = randomUUID();
  await api("/catalog/grid", "POST", {
    id: expired,
    scope: "private",
    value: {
      kind: "grid",
      title: "자동 삭제 검증",
      description: "",
      width: 1920,
      height: 1080,
      columns: 12,
      rows: 8,
      safePercent: 5,
    },
  });
  await api(`/resources/grid/${expired}/trash`, "POST", {
    expectedRevision: 1,
    lifecycleRevision: 0,
  });
  await pool.query(
    "UPDATE v2_authoring.resource_lifecycle SET deletion_requested_at=now()-interval '31 days' WHERE workspace_id=$1 AND resource_id=$2",
    [workspace, expired],
  );
  await expect
    .poll(
      async () => {
        const result = await pool.query(
          "SELECT 1 FROM v2_authoring.resource_lifecycle WHERE workspace_id=$1 AND resource_id=$2 AND purged_at IS NOT NULL",
          [workspace, expired],
        );
        return result.rowCount;
      },
      { timeout: 70000, intervals: [500] },
    )
    .toBe(1);
  assert.equal(
    (
      await pool.query(
        "SELECT 1 FROM v2_authoring.audit WHERE workspace_id=$1 AND target_id=$2 AND actor_id='system.archive' AND action='resource.grid.auto-purge'",
        [workspace, expired],
      )
    ).rowCount,
    1,
  );
  checks.push("actual server timer: expired fixture auto-purged and audited");
  await navigate("/archive/");
  await expect(
    page.getByRole("table", { name: "아카이브 목록" }),
  ).toBeVisible();
  for (const resource of resources)
    await expect(
      page.getByRole("row").filter({ hasText: resource.title }),
    ).toBeVisible();
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      `Archive fits ${width}`,
    );
    await page.screenshot({
      path: `${out}/archive-${width}.png`,
      fullPage: true,
    });
    checks.push(`archive desktop ${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  for (const resource of resources) {
    await navigate("/archive/", resource.kind);
    const row = page.getByRole("row").filter({ hasText: resource.title });
    await expect(row).toBeVisible();
    await row
      .getByRole("button", { name: `${resource.title} 복원`, exact: true })
      .click();
    let dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("button", { name: "복원", exact: true }),
    ).toBeEnabled();
    await dialog.getByRole("button", { name: "복원", exact: true }).click();
    await expect(row).toHaveCount(0);
    await expect(dialog).toBeHidden();
    await archiveResource(resource);
    await navigate("/archive/", resource.kind);
    await row
      .getByRole("button", { name: `${resource.title} 삭제 예약`, exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "삭제 예약", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await page.getByRole("button", { name: "삭제 대기", exact: true }).click();
    await row
      .getByRole("button", { name: `${resource.title} 영구 삭제`, exact: true })
      .click();
    dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("button", { name: "영구 삭제", exact: true }),
    ).toBeEnabled();
    await dialog
      .getByRole("button", { name: "영구 삭제", exact: true })
      .click();
    await expect(row).toHaveCount(0);
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(
      page.getByRole("table", { name: "아카이브 목록" }),
    ).toBeVisible();
    await expect(row).toHaveCount(0);
    const stored = await pool.query<{ purged_at: Date | null }>(
      "SELECT purged_at FROM v2_authoring.resource_lifecycle WHERE workspace_id=$1 AND kind=$2 AND resource_id=$3",
      [workspace, resource.kind, resource.id],
    );
    assert.ok(stored.rows[0]?.purged_at);
    checks.push(`${resource.kind}: restore, purge and reload`);
  }
  await navigate("/archive/");
  await expect(
    page.getByRole("table", { name: "아카이브 목록" }),
  ).toBeVisible();
  await page.screenshot({ path: `${out}/archive-empty.png`, fullPage: true });
  assert.equal(errors.length, 0, errors.join("\n"));
  await writeFile(
    `${out}/result.json`,
    JSON.stringify(
      {
        workspace,
        checks,
        errors,
        lostResponsePostCount: 1,
        archivePostCount: archiveRequests,
      },
      null,
      2,
    ),
  );
  console.info(`Archive browser passed: ${checks.length} checks`);
} catch (error) {
  // Playwright's default error object can include password input snapshots.
  throw new Error(
    error instanceof Error
      ? error.message.replaceAll(password, "[redacted]")
      : "Archive browser failed",
  );
} finally {
  const lastPage = browser?.contexts()[0]?.pages()[0];
  if (lastPage)
    await lastPage
      .screenshot({ path: `${out}/last-screen.png`, fullPage: true })
      .catch(() => {});
  await browser?.close();
  await Promise.all(
    children.map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const closed = new Promise<void>((resolve) =>
        child.once("close", () => resolve()),
      );
      child.kill("SIGTERM");
      const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
      try {
        await closed;
      } finally {
        clearTimeout(timeout);
      }
    }),
  );
  await rm(assetRoot, { recursive: true, force: true });
  await pool.end();
  const removed = await fetch(`${auth}/auth/v1/admin/users/${actor}`, {
    method: "DELETE",
    headers: { apikey: anon, authorization: `Bearer ${admin}` },
  });
  assert.ok(removed.ok, "Disposable Auth user cleanup failed");
  await writeFile(`${out}/process.log`, logs.join(""));
}
