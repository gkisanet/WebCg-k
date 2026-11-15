/** Real local Auth/Studio/renderer rehearsal acceptance. Creates only new fixtures. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { chromium, expect, type Page, type Response } from "@playwright/test";
import {
  type Capability,
  type CuesheetPlayoutStatus,
  cuesheetPlayoutStatusSchema,
  findElement,
  type GraphicPublication,
  PLAYOUT_OBSERVATION_TTL_MS,
  type PlayoutExecutionCommand,
  type PlayoutExecutionSession,
  type PlayoutOutputPreparation,
  type PlayoutProject,
  type PlayoutRendererCredential,
} from "@webcg/contracts";
import { bootstrapWorkspace } from "../../apps/api/src/bootstrap-workspace";
import { createPool, migrate } from "../../apps/api/src/db";
import type { StoredAsset } from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";
import { nativePlayoutUsage } from "./helpers/native-playout";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out =
  process.env.WEBCG_V2_EXECUTION_OUTPUT_DIR ??
  ".local/v2/playout-execution/browser";
await mkdir(out, { recursive: true });
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as {
  marker: string;
  jwt: string;
  apiDb: string;
};
assert.equal(secrets.marker, "webcg-v2-local-v1");
const studio = "http://127.0.0.1:5278";
const rendererPort = Number(
  process.env.WEBCG_V2_EXECUTION_RENDERER_PORT ?? 5277,
);
assert(
  Number.isInteger(rendererPort) &&
    rendererPort >= 1024 &&
    rendererPort <= 65535,
);
const rendererOrigin = `http://127.0.0.1:${rendererPort}`;
const reuseRenderer = process.env.WEBCG_V2_EXECUTION_REUSE_RENDERER === "1";
const endpoint = "http://127.0.0.1:4184";
const auth = "http://127.0.0.1:56441/auth/v1";
const run = randomUUID().slice(0, 8);
const workspace = `execution-team-${run}`;
const title = "정적 웹 리허설";
type Account = { id: string; email: string; password: string; token: string };
const accounts: Record<string, Account> = {};
const jwt = (role: string) => {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${body}.${createHmac("sha256", secrets.jwt).update(body).digest("base64url")}`;
};
const anon = jwt("anon");
const grants: Record<string, Capability[]> = {
  A: [
    "draft.read",
    "draft.edit",
    "graphic.publish",
    "cuesheet.edit",
    "asset.use",
    "font.register",
    "playout.edit",
  ],
  B: ["draft.read", "asset.use"],
  C: ["draft.read", "asset.use"],
};
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);
const processes: Array<{ close: () => Promise<void> }> = [];
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const checks: string[] = [];
const errors: string[] = [];
const measurements: Array<{ label: string; frames: unknown }> = [];
const check = (name: string) => {
  checks.push(name);
  console.log(name);
};
const clean = (message: string) => {
  let value = message.replace(/([?#]bootstrap=)[^\s]+/g, "$1[redacted]");
  for (const account of Object.values(accounts))
    for (const secret of [account.token, account.password])
      value = value.replaceAll(secret, "[redacted]");
  return value;
};
async function ownProcess(
  port: number,
  name: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  ready: () => Promise<boolean>,
) {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(port, "127.0.0.1", () =>
      probe.close((error) => (error ? reject(error) : resolve())),
    );
  });
  const log = createWriteStream(`${out}/${name}-process.log`, {
    flags: "a",
    mode: 0o600,
  });
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(child, "close");
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
      try {
        await closed;
      } finally {
        clearTimeout(timer);
      }
    }
    await closed;
    log.end();
    await finished(log);
  };
  processes.push({ close });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(`${name} exited; see process log`);
    try {
      if (await ready()) return;
    } catch {
      /* Starting. */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${name} readiness timeout`);
}
async function request(
  path: string,
  method = "GET",
  body?: unknown,
  actor = "A",
  key: string = randomUUID(),
) {
  return fetch(`${endpoint}/api/v2/workspaces/${workspace}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${accounts[actor]?.token}`,
      "content-type": "application/json",
      "idempotency-key": key,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20000),
  });
}
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  actor = "A",
  key?: string,
): Promise<T> {
  const response = await request(path, method, body, actor, key);
  assert(
    response.ok,
    clean(
      `${method} ${path}: ${response.status} ${response.ok ? "" : await response.text()}`,
    ),
  );
  return response.json() as Promise<T>;
}
const url = (id: string) =>
  `${studio}/playout/${encodeURIComponent(id)}/?workspace=${workspace}`;
async function actor(role: string) {
  assert(browser);
  const account = accounts[role];
  assert(account);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
  });
  await context.route("**/api/v2/**", (route) => {
    const original = new URL(route.request().url());
    // Native popups share this fixture context and must use the same owned API
    // as the controller, even when the review renderer has a different proxy.
    return route.continue({
      url: `${endpoint}${original.pathname}${original.search}`,
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(clean(error.message)));
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(`${studio}/login/`);
  await page.getByLabel("이메일", { exact: true }).fill(account.email);
  await page.getByLabel("비밀번호", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "워크스페이스 확인" }),
  ).toBeVisible();
  return page;
}
async function connection(page: Page) {
  await page
    .getByRole("button", { name: "리허설 연결 설정", exact: true })
    .click();
  return page.getByRole("dialog", {
    name: "리허설 연결과 조작권",
    exact: true,
  });
}
async function pixels(page: Page, name?: string) {
  const result = await page.locator("#scene").evaluate((node) => {
    if (!(node instanceof HTMLCanvasElement))
      throw new Error("Native output canvas missing");
    const context = node.getContext("2d");
    if (!context) throw new Error("Native output context missing");
    const image = context.getImageData(0, 0, node.width, node.height).data;
    let nontransparent = 0;
    for (let index = 3; index < image.length; index += 4)
      if (image[index]) nontransparent++;
    const scale = node.width / 1920;
    return {
      width: node.width,
      height: node.height,
      nontransparent,
      corner: Array.from(context.getImageData(0, 0, 1, 1).data),
      band: Array.from(
        context.getImageData(110 * scale, 700 * scale, 1, 1).data,
      ),
      digest: node.dataset.digest,
      png: node.toDataURL("image/png").split(",")[1],
    };
  });
  assert(result.png);
  const bytes = Buffer.from(result.png, "base64");
  if (name) await writeFile(`${out}/${name}.png`, bytes);
  return {
    ...result,
    png: undefined,
    hash: createHash("sha256").update(bytes).digest("hex"),
  };
}
async function programPixels(
  page: Page,
  observedHash: string,
  name = "controller-pgm-confirmed",
) {
  const preview = page.locator(".playout-monitor.pgm .playout-preview");
  await expect(preview).toHaveAttribute("data-status", "ready");
  await expect(preview).toHaveAttribute("data-observed-hash", observedHash);
  const canvas = preview.locator("canvas");
  await expect(canvas).toBeVisible();
  const result = await canvas.evaluate((node) => {
    if (!(node instanceof HTMLCanvasElement))
      throw new Error("Controller PGM reconstruction canvas missing");
    const context = node.getContext("2d");
    if (!context) throw new Error("Controller PGM context missing");
    const image = context.getImageData(0, 0, node.width, node.height).data;
    let nontransparent = 0;
    for (let index = 3; index < image.length; index += 4)
      if (image[index]) nontransparent++;
    return {
      width: node.width,
      height: node.height,
      nontransparent,
      png: node.toDataURL("image/png").split(",")[1],
    };
  });
  assert(result.width > 0 && result.height > 0);
  assert(result.nontransparent > 0, "Confirmed controller PGM has real pixels");
  assert(result.png);
  await writeFile(`${out}/${name}.png`, Buffer.from(result.png, "base64"));
  return {
    kind: "controller-reconstruction",
    observedHash,
    width: result.width,
    height: result.height,
    nontransparent: result.nontransparent,
  };
}
async function assertFrames(page: Page, label: string) {
  const frames = page.locator(".playout-monitor-frame");
  await expect(frames).toHaveCount(2);
  const measure = () =>
    frames.evaluateAll((nodes) =>
      nodes.map((node) => {
        const frame = node.getBoundingClientRect();
        const viewport = node.parentElement?.getBoundingClientRect();
        return {
          width: frame.width,
          height: frame.height,
          valid:
            !!viewport &&
            frame.width > 0 &&
            frame.height > 0 &&
            Math.abs(frame.width - (frame.height * 16) / 9) < 1 &&
            frame.left >= viewport.left - 1 &&
            frame.right <= viewport.right + 1 &&
            frame.top >= viewport.top - 1 &&
            frame.bottom <= viewport.bottom + 1,
        };
      }),
    );
  await expect
    .poll(async () => (await measure()).map((frame) => frame.valid))
    .toEqual([true, true]);
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  measurements.push({ label, frames: await measure() });
}
async function received(response: Promise<Response>, status: number) {
  const value = await response;
  assert.equal(value.status(), status);
  return value.json();
}

try {
  await migrate(pool);
  for (const role of Object.keys(grants)) {
    const email = `execution-${run}-${role.toLowerCase()}@webcg.local`;
    const password = randomBytes(20).toString("base64url");
    const created = await fetch(`${auth}/admin/users`, {
      method: "POST",
      headers: {
        apikey: anon,
        authorization: `Bearer ${jwt("service_role")}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ email, password, email_confirm: true }),
    });
    assert.equal(created.status, 200);
    const id = ((await created.json()) as { id: string }).id;
    const login = await fetch(`${auth}/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: anon, "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(login.status, 200);
    accounts[role] = {
      id,
      email,
      password,
      token: ((await login.json()) as { access_token: string }).access_token,
    };
  }
  const members = Object.entries(grants).map(([role, capabilities]) => ({
    workspaceId: workspace,
    actorId: accounts[role]?.id,
    capabilities,
    jobRole: role === "B" ? "designer" : "other",
  }));
  await bootstrapWorkspace(pool, members[0], members.slice(1));
  // Only the brand-new fixture's owner is assigned; bootstrap does not assign ownership.
  const owner = await pool.query(
    "UPDATE v2_authoring.workspaces SET owner_actor_id=$2 WHERE id=$1 AND owner_actor_id IS NULL RETURNING id",
    [workspace, accounts.A?.id],
  );
  assert.equal(owner.rowCount, 1);
  await writeFile(
    `${out}/fixture.json`,
    JSON.stringify({ workspace, accounts }, null, 2),
    { mode: 0o600 },
  );
  await ownProcess(
    4184,
    "api",
    ["--import", "tsx", "src/server.ts"],
    `${process.cwd()}/apps/api`,
    {
      ...process.env,
      WEBCG_V2_DATABASE_URL: `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
      WEBCG_V2_AUTH_URL: "http://127.0.0.1:56441",
      WEBCG_V2_AUTH_PUBLIC_KEY: anon,
      WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
      WEBCG_V2_API_PORT: "4184",
      WEBCG_V2_ASSET_ROOT: `${process.cwd()}/.local/v2/assets`,
      WEBCG_V2_FONT_CATALOG: `${process.cwd()}/.local/v2/registered-fonts.json`,
    },
    async () =>
      (
        await fetch(`${endpoint}/api/v2/session`, {
          signal: AbortSignal.timeout(1000),
        })
      ).status === 401,
  );
  if (!reuseRenderer)
    await ownProcess(
      rendererPort,
      "renderer",
      [
        fileURLToPath(
          new URL("../../node_modules/vite/bin/vite.js", import.meta.url),
        ),
        "--host",
        "127.0.0.1",
        "--port",
        String(rendererPort),
        "--strictPort",
      ],
      `${process.cwd()}/apps/renderer`,
      { ...process.env, WEBCG_V2_API_PROXY: endpoint },
      async () =>
        (
          await fetch(`${rendererOrigin}/`, {
            signal: AbortSignal.timeout(1000),
          })
        ).ok,
    );
  else
    assert(
      (await fetch(`${rendererOrigin}/`, { signal: AbortSignal.timeout(2000) }))
        .ok,
      "The explicit existing local renderer must be running",
    );
  assert(
    (await fetch(studio, { signal: AbortSignal.timeout(2000) })).ok,
    "Existing Studio 5278 must be running",
  );
  browser = await chromium.launch({ headless: true });

  const catalog = await api<{ items: Array<{ key: string }> }>(
    "/registered-fonts",
  );
  const fontKey =
    catalog.items.find(
      (item) => item.key.includes("suit") && item.key.includes("400"),
    )?.key ?? catalog.items[0]?.key;
  assert(fontKey);
  const font = await api<StoredAsset>("/assets/fonts", "POST", {
    registeredKey: fontKey,
  });
  assert.equal(font.kind, "font");
  const publications: Record<string, GraphicPublication> = {};
  for (const kind of ["hold", "child", "persistent"]) {
    const draft = authoringFixture().draft;
    draft.workspaceId = workspace;
    draft.id = `draft-${kind}`;
    draft.graphicId = `graphic-${kind}`;
    draft.metadata = { ...draft.metadata, title: kind, programIds: [] };
    const text = findElement(draft.scene.elements, "title");
    assert(text?.type === "text");
    text.font = { id: font.id, revision: font.revision };
    text.x = kind === "child" ? 160 : kind === "persistent" ? 1400 : 140;
    text.y = kind === "persistent" ? 100 : kind === "child" ? 755 : 720;
    text.fontSize = kind === "hold" ? 68 : 42;
    draft.scene.elements = [
      {
        type: "rect",
        id: "band",
        x: kind === "persistent" ? 1370 : kind === "child" ? 140 : 100,
        y: kind === "persistent" ? 80 : kind === "child" ? 740 : 695,
        width: kind === "persistent" ? 440 : kind === "child" ? 700 : 1640,
        height: kind === "hold" ? 190 : 100,
        fill:
          kind === "child"
            ? "#983251"
            : kind === "persistent"
              ? "#b46300"
              : "#165f57",
        rotationDeg: 0,
        origin: { x: 0, y: 0 },
        clip: null,
        opacity: kind === "hold" ? 0.55 : 0.75,
        blendMode: "normal",
        mask: null,
        effects: [],
        layoutItem: null,
      },
      text,
    ];
    draft.scene.fonts = [font.descriptor as (typeof draft.scene.fonts)[number]];
    draft.scene.assets = [];
    draft.scene.assetFamilies = [];
    draft.scene.background = "#00000000";
    draft.scene.fields = draft.scene.fields.filter(
      (field) => field.id === "title-field",
    );
    draft.form = draft.form.filter((field) => field.fieldId === "title-field");
    draft.exposedProperties = [];
    await api("/drafts", "POST", { draft });
    publications[kind] = (
      await api<{ publication: GraphicPublication }>(
        `/drafts/${draft.id}/publish`,
        "POST",
        { expectedRevision: 1 },
      )
    ).publication;
  }
  await api("/cuesheets", "POST", { id: "cue", title, airDate: "2026-10-03" });
  const publication = (kind: string) => {
    const item = publications[kind];
    assert(item);
    return item;
  };
  const hold = newUsage(
    "cue",
    workspace,
    publication("hold"),
    "hold",
    "현장 연결",
  );
  const first = newUsage(
    "cue",
    workspace,
    publication("child"),
    "first",
    "앵커 이름",
  );
  const next = newUsage(
    "cue",
    workspace,
    publication("child"),
    "next",
    "기자 이름",
  );
  const persistent = newUsage(
    "cue",
    workspace,
    publication("persistent"),
    "persistent",
    "방송 표식",
  );
  hold.data.values["title-field"] = "현장 연결";
  first.parentId = next.parentId = hold.id;
  first.data.values["title-field"] = "김민수 · 앵커";
  next.data.values["title-field"] = "박지연 · 기자";
  persistent.data.values["title-field"] = "생방송";
  await api("/cuesheets/cue", "PUT", {
    expectedRevision: 1,
    title,
    airDate: "2026-10-03",
    items: [
      newSection("cue", workspace, "section", "오늘의 현장"),
      hold,
      first,
      next,
      persistent,
    ],
  });
  let project = (
    await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
      id: "hd",
      title,
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: 2 },
      layout: {},
    })
  ).project;
  const sequence = project.sequences[0];
  assert(sequence?.tracks[1]);
  const block = (name: string) => {
    const item = sequence.blocks.find((item) => item.usage.title === name);
    assert(item);
    return item;
  };
  const holdBlock = block("현장 연결"),
    firstBlock = block("앵커 이름"),
    nextBlock = block("기자 이름"),
    persistentBlock = block("방송 표식");
  project = (
    await api<{ project: PlayoutProject }>(
      "/playout-projects/hd/commands",
      "POST",
      {
        expectedRevision: project.revision,
        edit: {
          kind: "block.place",
          sequenceId: sequence.id,
          blockId: persistentBlock.id,
          trackId: sequence.tracks[1].id,
          startGu: persistentBlock.startGu,
          widthGu: persistentBlock.widthGu,
        },
      },
    )
  ).project;
  assert.equal(
    project.sequences[0]?.blocks.find((item) => item.id === persistentBlock.id)
      ?.parentBlockId,
    null,
  );
  const base = "/playout-projects/hd/sessions";
  for (const role of ["A", "B", "C"])
    assert.equal(
      (
        await request(
          base,
          "POST",
          { profile: "hd", expectedRevision: project.revision },
          role,
        )
      ).status,
      403,
    );
  await api(
    "/my-job",
    "POST",
    { jobRole: "designer", expectedRevision: 0 },
    "C",
  );
  assert.equal(
    (
      await request(
        base,
        "POST",
        { profile: "hd", expectedRevision: project.revision },
        "C",
      )
    ).status,
    403,
  );

  const a = await actor("A");
  await a.goto(url("hd"));
  await expect(
    a.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
  let dialog = await connection(a);
  await expect(
    dialog.getByRole("button", { name: "리허설 시작", exact: true }),
  ).toBeDisabled();
  for (const role of ["A", "B"]) {
    await dialog
      .getByLabel("리허설 자격 참여자")
      .selectOption(accounts[role]?.id ?? "");
    const grantResponse = () =>
      a.waitForResponse(
        (response) =>
          response
            .url()
            .endsWith(`/rehearsal-operators/${accounts[role]?.id}`) &&
          response.request().method() === "PUT",
      );
    if (role === "A") {
      const pattern = `**/rehearsal-operators/${accounts[role]?.id}`;
      let firstGrantKey: string | undefined;
      let firstGrantBody: string | null = null;
      let serverCommitted = false;
      await a.route(pattern, async (route) => {
        if (route.request().method() !== "PUT") {
          await route.continue({
            url: route.request().url().replace(studio, endpoint),
          });
          return;
        }
        if (!serverCommitted) {
          firstGrantKey = route.request().headers()["idempotency-key"];
          firstGrantBody = route.request().postData();
          const response = await route.fetch({
            url: route.request().url().replace(studio, endpoint),
          });
          assert.equal(response.status(), 200);
          serverCommitted = true;
          // The server stores the grant, but the controller does not receive its receipt.
          await route.abort("failed");
          return;
        }
        assert.equal(
          route.request().headers()["idempotency-key"],
          firstGrantKey,
        );
        assert.equal(route.request().postData(), firstGrantBody);
        await route.continue({
          url: route.request().url().replace(studio, endpoint),
        });
      });
      try {
        await dialog
          .getByRole("button", { name: "리허설 자격 허용", exact: true })
          .click();
        await expect(
          dialog.getByRole("button", { name: "결과 확인", exact: true }),
        ).toBeVisible();
        assert(serverCommitted);
        await expect(
          dialog.getByRole("button", { name: "리허설 시작", exact: true }),
        ).toBeDisabled();
        const recovered = grantResponse();
        await dialog
          .getByRole("button", { name: "결과 확인", exact: true })
          .click();
        await received(recovered, 200);
        assert(firstGrantKey);
        const audits = await pool.query<{ count: string }>(
          "SELECT count(*) FROM v2_authoring.audit WHERE workspace_id=$1 AND actor_id=$2 AND action='membership.rehearsal' AND key=$3",
          [workspace, accounts.A?.id, firstGrantKey],
        );
        assert.equal(audits.rows[0]?.count, "1");
        check(
          "A committed qualification with a lost response recovers through the existing result button using the identical PUT key/body and one audit entry",
        );
      } finally {
        await a.unroute(pattern);
      }
    } else {
      const granted = grantResponse();
      await dialog
        .getByRole("button", { name: "리허설 자격 허용", exact: true })
        .click();
      await received(granted, 200);
    }
    await expect(
      dialog.getByText("웹 리허설 허용됨", { exact: true }),
    ).toBeVisible();
  }
  const qualification = await pool.query<{
    actor_id: string;
    capabilities: string[];
  }>(
    "SELECT actor_id,capabilities FROM v2_authoring.memberships WHERE workspace_id=$1 ORDER BY actor_id",
    [workspace],
  );
  assert(
    qualification.rows
      .find((row) => row.actor_id === accounts.A?.id)
      ?.capabilities.includes("playout.rehearse"),
  );
  assert.deepEqual(
    qualification.rows.find((row) => row.actor_id === accounts.B?.id)
      ?.capabilities,
    [...(grants.B ?? []), "playout.rehearse"],
  );
  assert(
    !qualification.rows
      .find((row) => row.actor_id === accounts.C?.id)
      ?.capabilities.includes("playout.rehearse"),
  );
  check(
    "Owner grants A/B rehearsal explicitly; designer self-selection and default authoring grants confer no execution authority",
  );
  await expect(
    dialog.getByRole("button", { name: "리허설 시작", exact: true }),
  ).toBeEnabled();
  await dialog
    .getByRole("button", { name: "리허설 시작", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "조작권 갱신", exact: true }),
  ).toBeVisible();
  const sessionList = await api<{ sessions: PlayoutExecutionSession[] }>(base);
  let session = sessionList.sessions[0];
  assert(session?.lease.holder);
  const initialController = session.lease.holder.controllerId;
  const sessionPath = `${base}/${session.identity.sessionId}`;
  const hdSessionIdentity = structuredClone(session.identity);
  const readSession = async () =>
    (await api<{ session: PlayoutExecutionSession }>(sessionPath)).session;
  const readCueStatus = async () => {
    const page = cuesheetPlayoutStatusSchema.parse(
      await api<CuesheetPlayoutStatus>(
        "/cuesheets/cue/playout-status",
        "GET",
        undefined,
        "C",
      ),
    );
    assert.equal(page.workspaceId, workspace);
    assert.equal(page.cuesheetId, "cue");
    assert.equal(page.cuesheetRevision, 2);
    assert(Number.isSafeInteger(page.serverNowMs) && page.serverNowMs > 0);
    const observed = page.sessions.find(
      (item) => item.identity.sessionId === hdSessionIdentity.sessionId,
    );
    assert(observed, "The cuesheet projection includes its actual HD session");
    assert.deepEqual(observed.identity, hdSessionIdentity);
    assert.equal(observed.project.id, "hd");
    assert.equal(observed.project.sourceCuesheetId, "cue");
    assert.equal(observed.project.importedCuesheetRevision, 2);
    return { page, observed };
  };
  const readCommand = async (id: string) =>
    (
      await api<{ command: PlayoutExecutionCommand }>(
        `${sessionPath}/commands/${id}`,
      )
    ).command;
  const outputPromise = a.context().waitForEvent("page");
  await dialog
    .getByRole("button", { name: "출력 창 열기", exact: true })
    .click();
  const output = await outputPromise;
  output.on("pageerror", (error) => errors.push(clean(error.message)));
  output.setDefaultTimeout(20000);
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-output",
    "committed",
  );
  assert.equal(new URL(output.url()).hash, "");
  await expect
    .poll(async () => (await readSession()).renderer?.restored)
    .toBe(true);
  const blank = await pixels(output, "native-hd-blank");
  assert.deepEqual(
    [blank.width, blank.height, blank.nontransparent],
    [1920, 1080, 0],
  );
  await dialog.getByRole("button", { name: "닫기", exact: true }).click();
  check(
    "Main opens a one-use scoped renderer popup; native HD starts with verified fully transparent output",
  );

  async function prepare(page: Page, name: string) {
    await page
      .getByRole("button", { name: `타임라인 ${name}`, exact: true })
      .click();
    // Handle response timeouts immediately so failure still reaches cleanup.
    const [value] = (await Promise.all([
      received(
        page.waitForResponse(
          (response) =>
            response.url().endsWith("/output-preparations") &&
            response.request().method() === "POST",
        ),
        201,
      ),
      page.getByRole("button", { name: "송출 후보 준비", exact: true }).click(),
    ])) as [
      {
        preparation: PlayoutOutputPreparation;
      },
      unknown,
    ];
    await expect(
      page.getByText(`TAKE 대상: ${name}`, { exact: true }),
    ).toBeVisible();
    return value.preparation;
  }
  async function clickCommand(page: Page, name: string) {
    const receipt = page.waitForResponse(
      (response) =>
        /\/sessions\/[^/]+\/commands$/.test(new URL(response.url()).pathname) &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name, exact: true }).click();
    const value = (await received(receipt, 202)) as {
      command: PlayoutExecutionCommand;
    };
    return value.command;
  }
  async function applied(command: PlayoutExecutionCommand) {
    await expect
      .poll(async () => (await readCommand(command.id)).status, {
        timeout: 20000,
      })
      .toBe("applied");
    await expect(output.locator("#scene")).toHaveAttribute(
      "data-digest",
      command.snapshotHash,
    );
    session = await readSession();
    assert.equal(session.progress, command.sequence);
    assert.equal(session.observed.hash, command.snapshotHash);
    return session;
  }
  await prepare(a, "앵커 이름");
  // Selecting a saved block now prepares the personal PVW automatically.
  await expect(
    a.getByRole("img", { name: "프로젝트 PVW 합성 미리보기", exact: true }),
  ).toHaveAttribute("data-status", "ready");
  assert.equal((await pixels(output)).hash, blank.hash);
  const firstTake = await clickCommand(a, "TAKE");
  await applied(firstTake);
  assert.deepEqual(
    session.observed.snapshot.layers.map((layer) => layer.blockId),
    [holdBlock.id, firstBlock.id],
  );
  const firstFrame = await pixels(output, "native-hd-parent-child");
  assert(firstFrame.nontransparent > 10000);
  assert.equal(firstFrame.corner[3], 0);
  assert((firstFrame.band[3] ?? 0) > 120 && (firstFrame.band[3] ?? 0) < 160);
  const firstCueStatus = await readCueStatus();
  const firstObserved = (await readSession()).observed;
  assert.equal(firstCueStatus.observed.observed.hash, firstFrame.digest);
  assert.equal(firstCueStatus.observed.observed.hash, firstObserved.hash);
  assert.equal(firstCueStatus.observed.progress, firstTake.sequence);
  assert.equal(
    firstCueStatus.observed.observed.sequence,
    firstObserved.sequence,
  );
  assert.equal(firstCueStatus.observed.confirmation.state, "confirmed");
  const firstConfirmedAt =
    firstCueStatus.observed.confirmation.lastConfirmedAtMs;
  assert(firstConfirmedAt !== null);
  assert(firstCueStatus.page.serverNowMs >= firstConfirmedAt);
  assert(
    firstCueStatus.page.serverNowMs - firstConfirmedAt <=
      PLAYOUT_OBSERVATION_TTL_MS,
  );
  // Idle renderer heartbeats may refresh confirmation between these two reads.
  assert(
    firstObserved.confirmedAtMs !== null &&
      firstObserved.confirmedAtMs >= firstConfirmedAt,
  );
  assert.deepEqual(
    new Set(
      firstCueStatus.observed.observed.layers.map(
        (layer) => layer.sourceItemId,
      ),
    ),
    new Set([hold.id, first.id]),
  );
  for (const [source, frozen] of [
    [hold, holdBlock],
    [first, firstBlock],
  ] as const) {
    const observed = firstCueStatus.observed.observed.layers.find(
      (layer) => layer.sourceItemId === source.id,
    );
    assert(observed);
    assert.equal(observed.blockId, frozen.id);
    assert.equal(
      observed.instanceId,
      nativePlayoutUsage(frozen.usage).instance.id,
    );
    assert.notEqual(observed.blockId, source.id);
    assert.notEqual(observed.instanceId, source.instance.id);
    assert.equal(observed.title, source.title);
    assert.equal(observed.currentTitle, source.title);
    assert.equal(observed.sourceSectionId, "section");
    assert.equal(observed.sourcePresent, true);
    assert.equal(observed.sourceChanged, false);
    assert.equal(observed.sourceSectionPresent, true);
  }
  const privateKeys = new Set([
    "rendererToken",
    "token",
    "bootstrap",
    "authorization",
    "password",
    "jwt",
    "input",
    "inputs",
    "document",
    "documents",
    "assets",
    "data",
    "scene",
    "snapshot",
    "snapshotHash",
    "digest",
    "lease",
    "actorId",
    "controllerId",
  ]);
  const assertMinimalCuePayload = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) assertMinimalCuePayload(item);
    } else if (value !== null && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        assert(
          !privateKeys.has(key),
          "Cue status contains only observation display metadata",
        );
        assertMinimalCuePayload(child);
      }
    }
  };
  assertMinimalCuePayload(firstCueStatus.page);
  const cuePayload = JSON.stringify(firstCueStatus.page);
  for (const account of Object.values(accounts))
    for (const secret of [account.token, account.password])
      assert(
        !cuePayload.includes(secret),
        "Cue status excludes account credentials",
      );
  assert(
    !cuePayload.includes(String(first.data.values["title-field"])),
    "Cue status excludes the complete broadcast field text",
  );
  for (const asset of firstObserved.snapshot.assets)
    assert(
      !cuePayload.includes(asset.descriptor.url),
      "Cue status excludes asset URLs",
    );
  assert.deepEqual(
    qualification.rows.find((row) => row.actor_id === accounts.C?.id)
      ?.capabilities,
    grants.C,
  );
  assert.equal(
    (
      await request(
        `${sessionPath}/commands`,
        "POST",
        {
          controllerId: initialController,
          epoch: session.lease.epoch,
          expectedProgress: session.progress,
          expectedObservedHash: session.observed.hash,
          expiresAtMs: firstCueStatus.page.serverNowMs + 15_000,
          command: { kind: "cut" },
        },
        "C",
      )
    ).status,
    403,
  );
  check(
    "Cuesheet playout status: read-only C sees confirmed native HD hash and original source names through distinct frozen blocks/instances, without execution authority, credentials, full field text or assets",
  );
  const readerCue = await actor("C");
  await readerCue.goto(`${studio}/cuesheets/cue/?workspace=${workspace}`);
  await expect(
    readerCue.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
  const cueSummary = readerCue.locator(".connected-cue-playout-summary");
  await expect(cueSummary).toHaveText("리허설 출력 1개");
  await expect(
    readerCue.locator('.cue-tree-playout[data-confirmed="true"]'),
  ).toHaveCount(2);
  await readerCue.locator('[data-cue-select="first"]').click();
  await expect(
    readerCue.getByLabel("방송 문구 제목", { exact: true }),
  ).toBeDisabled();
  for (const width of [1280, 390]) {
    await readerCue.setViewportSize({ width, height: 1000 });
    await cueSummary.click();
    const cueDialog = readerCue.getByRole("dialog", {
      name: "연결된 리허설 출력",
      exact: true,
    });
    const projectLink = new URL(
      (await cueDialog
        .getByRole("link", {
          name: `${title} 송출 프로젝트 확인`,
          exact: true,
        })
        .getAttribute("href")) ?? "",
      studio,
    );
    assert.equal(projectLink.pathname.replace(/\/$/, ""), "/playout/hd");
    assert.equal(projectLink.searchParams.get("workspace"), workspace);
    await expect(
      cueDialog.getByRole("list", {
        name: `${title} 관측된 큐시트 항목`,
        exact: true,
      }),
    ).toContainText("앵커 이름");
    await expect(
      cueDialog.getByText("마지막 화면 확인", { exact: false }),
    ).toBeVisible();
    const bounds = await cueDialog.boundingBox();
    assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
    await readerCue.screenshot({
      path: `${out}/cue-output-${width}.png`,
      fullPage: true,
    });
    await readerCue.keyboard.press("Escape");
    await expect(cueDialog).toBeHidden();
  }
  await readerCue.setViewportSize({ width: 1440, height: 1000 });
  const sourceReadFailure = "**/cuesheets/cue/playout-status";
  const nativeBeforeCueReadFailure = (await pixels(output)).hash;
  await readerCue.route(sourceReadFailure, (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "auth_unavailable" } }),
    }),
  );
  await expect(cueSummary).toContainText("확인 중단");
  await expect(
    readerCue.locator('.cue-tree-playout[data-confirmed="true"]'),
  ).toHaveCount(0);
  await expect(readerCue.locator(".cue-tree-playout")).toHaveCount(2);
  await cueSummary.click();
  const failedCueDialog = readerCue.getByRole("dialog", {
    name: "연결된 리허설 출력",
    exact: true,
  });
  await expect(failedCueDialog.getByRole("alert")).toContainText(
    "마지막 관측 내용은 유지",
  );
  await expect(failedCueDialog.getByRole("list")).toContainText("앵커 이름");
  assert.equal((await pixels(output)).hash, nativeBeforeCueReadFailure);
  await readerCue.screenshot({
    path: `${out}/cue-output-unconfirmed.png`,
    fullPage: true,
  });
  await readerCue.keyboard.press("Escape");
  await readerCue.unroute(sourceReadFailure);
  await expect(cueSummary).toHaveText("리허설 출력 1개");
  check(
    "Cuesheet output UI: read-only reporter sees two source markers and project details at 1280/390px; failed reads retain the last items as unconfirmed without changing native output",
  );
  const editorCue = await actor("A");
  await editorCue.goto(`${studio}/cuesheets/cue/?workspace=${workspace}`);
  await editorCue.locator('[data-cue-select="first"]').click();
  const dirtySourceText = editorCue.getByLabel("방송 문구 제목", {
    exact: true,
  });
  await dirtySourceText.fill("큐시트 미저장 입력 보존 검사");
  await editorCue.waitForResponse(
    (response) =>
      response.url().endsWith("/cuesheets/cue/playout-status") &&
      response.status() === 200,
  );
  await expect(dirtySourceText).toHaveValue("큐시트 미저장 입력 보존 검사");
  await expect(editorCue.locator(".connected-cue-state")).toContainText(
    "미저장 1개",
  );
  assert.equal(
    (await readSession()).progress,
    firstCueStatus.observed.progress,
  );
  assert.equal((await pixels(output)).hash, nativeBeforeCueReadFailure);
  await editorCue.context().close();
  check(
    "Cuesheet output polling preserves a reporter's unsaved field draft and never sends a command or changes the pinned native output",
  );
  await expect(a.locator('.playout-block[data-active="true"]')).toHaveCount(2);
  const controllerProgramMonitor = await programPixels(
    a,
    session.observed.hash,
  );
  await a.screenshot({
    path: `${out}/workspace-main-live.png`,
    fullPage: true,
  });
  await prepare(a, "방송 표식");
  await applied(await clickCommand(a, "TAKE"));
  assert(
    session.observed.snapshot.layers.some(
      (layer) => layer.blockId === persistentBlock.id,
    ),
  );
  await prepare(a, "기자 이름");
  await applied(await clickCommand(a, "TAKE"));
  assert.deepEqual(
    new Set(session.observed.snapshot.layers.map((layer) => layer.blockId)),
    new Set([holdBlock.id, nextBlock.id, persistentBlock.id]),
  );
  await applied(await clickCommand(a, "기자 이름 OUT"));
  assert.deepEqual(
    new Set(session.observed.snapshot.layers.map((layer) => layer.blockId)),
    new Set([holdBlock.id, persistentBlock.id]),
  );
  check(
    "Prepare leaves output unchanged; applied TAKE uses native font/partial alpha and preserves parent plus unrelated root; child OUT preserves its parent",
  );

  const liveHash = (await pixels(output)).hash;
  const liveProgress = session.progress;
  // Selecting a saved block now prepares the personal PVW automatically.
  await expect(
    a.getByRole("img", { name: "프로젝트 PVW 합성 미리보기", exact: true }),
  ).toHaveAttribute("data-status", "ready");
  const nav = a.getByRole("navigation", { name: "프로젝트 시퀀스" });
  await a.getByRole("button", { name: "시퀀스 추가", exact: true }).click();
  await a.getByLabel("새 시퀀스 이름").fill("긴급 대체안");
  await a.getByRole("button", { name: "복제 만들기", exact: true }).click();
  await expect(
    nav.getByRole("tab", { name: "긴급 대체안", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  assert.equal((await pixels(output)).hash, liveHash);
  assert.equal((await readSession()).armedSequence.id, sequence.id);
  await nav.getByRole("tab", { name: title, exact: true }).click();
  await a.getByLabel("작업공간 프리셋").selectOption("작업 수정");
  await a
    .getByRole("button", { name: "타임라인 앵커 이름", exact: true })
    .click();
  const field = a.getByLabel("프로젝트 문구 제목", { exact: true });
  await field.fill("아직 반영하지 않은 급한 문구");
  await a.waitForTimeout(2500); // Pass at least one actual session poll.
  await expect(field).toHaveValue("아직 반영하지 않은 급한 문구");
  assert.equal((await readSession()).progress, liveProgress);
  assert.equal((await pixels(output)).hash, liveHash);
  await a.getByRole("button", { name: "초안 버리기", exact: true }).click();
  check(
    "Private PVW, copied-sequence tab selection and editable dirty text do not send output; polling preserves the dirty field",
  );

  // Hold an already committed frame's ACK; reception of CUT must remain independent.
  let releaseAck: (() => void) | undefined;
  const ackGate = new Promise<void>((resolve) => {
    releaseAck = resolve;
  });
  let lateReport: { body: Record<string, unknown>; token: string } | undefined;
  let heldCommandId: string | undefined;
  await output.route("**/api/v2/playout-renderer/applied", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    if (
      body.kind === "command" &&
      (!heldCommandId || body.commandId === heldCommandId)
    ) {
      heldCommandId = String(body.commandId);
      lateReport = {
        body,
        token: route.request().headers().authorization?.slice(7) ?? "",
      };
      await ackGate;
    }
    try {
      await route.continue();
    } catch {
      /* CUT aborts the old ACK request. */
    }
  });
  try {
    const beforeHeldCueStatus = await readCueStatus();
    await prepare(a, "앵커 이름");
    const delayed = await clickCommand(a, "TAKE");
    await expect.poll(() => heldCommandId).toBe(delayed.id);
    await expect(output.locator("#scene")).toHaveAttribute(
      "data-digest",
      delayed.snapshotHash,
    );
    assert.equal((await readSession()).progress, liveProgress);
    assert.equal((await readCommand(delayed.id)).status, "preparing");
    const heldCueStatus = await readCueStatus();
    assert.equal(
      heldCueStatus.observed.observed.hash,
      beforeHeldCueStatus.observed.observed.hash,
    );
    assert.equal(
      heldCueStatus.observed.progress,
      beforeHeldCueStatus.observed.progress,
    );
    assert.equal(
      heldCueStatus.observed.observed.sequence,
      beforeHeldCueStatus.observed.observed.sequence,
    );
    assert.deepEqual(
      heldCueStatus.observed.observed.layers,
      beforeHeldCueStatus.observed.observed.layers,
    );
    assert.equal(heldCueStatus.observed.pending?.id, delayed.id);
    assert.equal(heldCueStatus.observed.pending?.sequence, delayed.sequence);
    assert.equal(heldCueStatus.observed.pending?.kind, "take");
    assert.equal(heldCueStatus.observed.pending?.status, "preparing");
    assert.notEqual(
      heldCueStatus.observed.observed.hash,
      await output.locator("#scene").getAttribute("data-digest"),
      "A committed frame whose ACK is held does not replace the last confirmed observation",
    );
    await expect(
      a.getByRole("button", { name: "TAKE", exact: true }),
    ).toBeDisabled();
    const cut = await clickCommand(a, "송출중단");
    await applied(cut);
    assert.equal(
      (await pixels(output, "native-cut-during-delayed-ack")).nontransparent,
      0,
    );
    const cutCueStatus = await readCueStatus();
    assert.deepEqual(cutCueStatus.observed.observed.layers, []);
    assert.equal(cutCueStatus.observed.observed.totalOutputCount, 0);
    assert.equal(cutCueStatus.observed.observed.hash, cut.snapshotHash);
    assert.equal(cutCueStatus.observed.progress, cut.sequence);
    assert.equal(cutCueStatus.observed.confirmation.state, "confirmed");
    assert.equal(cutCueStatus.observed.pending, null);
    check(
      "Cuesheet playout status: delayed TAKE ACK keeps the last observed layers/hash/progress with a preparing receipt; applied CUT confirms an empty active set",
    );
    // The old frame really committed before CUT, but its receipt was held. The
    // ledger retains that uncertainty instead of claiming it never reached PGM.
    assert.equal((await readCommand(delayed.id)).status, "unconfirmed");
    releaseAck?.();
    assert(lateReport?.token);
    const reportRequest = (path: string, body: unknown) =>
      fetch(`${endpoint}/api/v2/playout-renderer/${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${lateReport?.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
    assert.equal((await reportRequest("applied", lateReport.body)).status, 409);
    // An applied receipt also carries motion samples; a ready report has neither field.
    const { kind: _kind, motion: _motion, ...ready } = lateReport.body;
    assert.equal((await reportRequest("ready", ready)).status, 409);
    const malformed = await reportRequest("ready", {
      ...ready,
      assetReady: true,
    });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).error.code, "invalid_request");
    assert.equal((await readSession()).observed.hash, cut.snapshotHash);
    check(
      "Command acceptance and native commit remain distinct from applied receipt; independent sync receives CUT during delayed ACK, and stale/extra-property reports cannot revive superseded TAKE",
    );
  } finally {
    releaseAck?.();
    await output.unroute("**/api/v2/playout-renderer/applied");
  }

  await prepare(a, "앵커 이름");
  await applied(await clickCommand(a, "TAKE"));
  const beforeReset = await readSession();
  const resetPixels = await pixels(output);
  const oldCredential = (await output.evaluate(() =>
    JSON.parse(sessionStorage.getItem("webcg:renderer:rehearsal") ?? "null"),
  )) as PlayoutRendererCredential;
  assert(oldCredential.rendererToken, "A scoped renderer credential exists");
  assert(beforeReset.renderer);
  const nextGeneration = beforeReset.renderer.generation + 1;
  const invalidReply = output.waitForResponse(
    (response) =>
      response.url().endsWith("/api/v2/playout-renderer/invalid") &&
      response.request().method() === "POST",
  );
  const restoredReply = output.waitForResponse(
    (response) =>
      response.url().endsWith("/api/v2/playout-renderer/applied") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON().kind === "restore" &&
      response.request().postDataJSON().generation === nextGeneration,
  );
  const erasedAlpha = await output.locator("#scene").evaluate((node) => {
    if (!(node instanceof HTMLCanvasElement))
      throw new Error("Native output canvas missing");
    // An actual same-size width assignment resets native pixels and context.
    const resetWidth = node.width;
    node.width = resetWidth;
    return node.getContext("2d")?.getImageData(110, 700, 1, 1).data[3];
  });
  assert.equal(erasedAlpha, 0);
  const rotated = (await received(
    invalidReply,
    200,
  )) as PlayoutRendererCredential;
  assert(
    rotated.rendererToken !== oldCredential.rendererToken,
    "Canvas reset rotates the scoped credential",
  );
  assert.equal(rotated.session.renderer?.bootId, beforeReset.renderer.bootId);
  assert.equal(rotated.session.renderer?.generation, nextGeneration);
  assert.equal(rotated.session.renderer?.restored, false);
  assert.equal(rotated.session.observed.confirmedAtMs, null);
  assert.equal(rotated.session.reconciliationRequired, true);
  await received(restoredReply, 200);
  await expect
    .poll(async () => (await readSession()).renderer?.restored)
    .toBe(true);
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-digest",
    beforeReset.observed.hash,
  );
  const resetRestored = await readSession();
  assert.equal(resetRestored.sequence, beforeReset.sequence);
  assert.equal(resetRestored.progress, beforeReset.progress);
  assert.equal(
    (await pixels(output, "native-canvas-reset-restored")).hash,
    resetPixels.hash,
  );
  const oldResetAck = {
    kind: "restore",
    bootId: beforeReset.renderer.bootId,
    generation: beforeReset.renderer.generation,
    sequence: beforeReset.progress,
    snapshotHash: beforeReset.observed.hash,
  };
  const resetAck = (token: string) =>
    fetch(`${endpoint}/api/v2/playout-renderer/applied`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(oldResetAck),
      signal: AbortSignal.timeout(5000),
    });
  assert.equal((await resetAck(oldCredential.rendererToken)).status, 401);
  assert.equal((await resetAck(rotated.rendererToken)).status, 409);
  assert.equal((await readSession()).observed.hash, beforeReset.observed.hash);
  check(
    "A native same-size canvas reset clears pixels, invalidates confirmation, rotates its scoped credential and restores only the last confirmed frame; both old-token and old-generation ACKs are fenced",
  );

  const beforeReload = await readSession();
  const beforePixels = await pixels(output);
  await output.reload();
  await expect
    .poll(async () => (await readSession()).renderer?.bootId)
    .not.toBe(beforeReload.renderer?.bootId);
  await expect
    .poll(async () => (await readSession()).renderer?.restored)
    .toBe(true);
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-digest",
    beforeReload.observed.hash,
  );
  const afterReload = await readSession();
  assert.equal(afterReload.sequence, beforeReload.sequence);
  assert.equal(afterReload.progress, beforeReload.progress);
  assert.equal(
    (await pixels(output, "native-renderer-restart-restored")).hash,
    beforePixels.hash,
  );
  check(
    "Renderer reload obtains a new fenced boot and restores the last confirmed native frame without replaying TAKE",
  );

  // Hold real participant responses after a committed CUT. They are auxiliary
  // reads: another TAKE and priority CUT must stay usable before they arrive.
  await prepare(a, "앵커 이름");
  let holdControllers = false;
  let heldControllers = 0;
  let releaseControllers: (() => void) | undefined;
  const controllersGate = new Promise<void>((resolve) => {
    releaseControllers = resolve;
  });
  const controllersPattern = `**${sessionPath}/controllers`;
  const commandsPattern = `**${sessionPath}/commands`;
  await a.route(controllersPattern, async (route) => {
    if (route.request().method() === "GET" && holdControllers) {
      heldControllers++;
      await controllersGate;
    }
    await route.continue({
      url: route.request().url().replace(studio, endpoint),
    });
  });
  await a.route(commandsPattern, async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue({
        url: route.request().url().replace(studio, endpoint),
      });
      return;
    }
    const response = await route.fetch({
      url: route.request().url().replace(studio, endpoint),
    });
    if (response.ok()) {
      const value = (await response.json()) as {
        command: PlayoutExecutionCommand;
      };
      // Wait for the actual independent renderer, then deliver the untouched
      // server response. The following session GET can confirm output even
      // though its participant GET is held below.
      await expect
        .poll(async () => (await readCommand(value.command.id)).status)
        .toBe("applied");
      if (value.command.action.kind === "cut") holdControllers = true;
    }
    await route.fulfill({ response });
  });
  try {
    await applied(await clickCommand(a, "송출중단"));
    await expect.poll(() => heldControllers).toBeGreaterThan(0);
    await expect(
      a.getByRole("button", { name: "TAKE", exact: true }),
    ).toBeEnabled();
    await applied(await clickCommand(a, "TAKE"));
    assert((await pixels(output)).nontransparent > 10000);
    await expect(
      a.getByRole("button", { name: "송출 중단", exact: true }),
    ).toBeEnabled();
    await applied(await clickCommand(a, "송출중단"));
    assert.equal((await pixels(output)).nontransparent, 0);
    assert(holdControllers && heldControllers > 0);
    check(
      "Delayed real controller-directory responses do not retain CUT locks: a new TAKE and another applied priority CUT succeed before those auxiliary responses are released",
    );
  } finally {
    holdControllers = false;
    releaseControllers?.();
    await a.unroute(controllersPattern);
    await a.unroute(commandsPattern);
  }

  const a2 = await a.context().newPage();
  a2.setDefaultTimeout(20000);
  a2.on("pageerror", (error) => errors.push(clean(error.message)));
  await a2.goto(url("hd"));
  let backupDialog = await connection(a2);
  const a2Joined = a2.waitForResponse(
    (response) =>
      response.url().endsWith(`${sessionPath}/lease`) &&
      response.request().method() === "POST" &&
      response.request().postDataJSON().kind === "join",
  );
  await backupDialog
    .getByRole("button", { name: "리허설 참여", exact: true })
    .click();
  await received(a2Joined, 200);
  await expect(
    backupDialog.getByRole("button", { name: "메인 조작권 인수", exact: true }),
  ).toBeDisabled();
  assert.equal(
    (await readSession()).lease.holder?.controllerId,
    initialController,
  );
  await expect(
    backupDialog.getByRole("button", { name: "출력 창 열기", exact: true }),
  ).toBeDisabled();
  await backupDialog.getByRole("button", { name: "닫기", exact: true }).click();
  const b = await actor("B");
  await b.goto(url("hd"));
  backupDialog = await connection(b);
  const bJoined = b.waitForResponse(
    (response) =>
      response.url().endsWith(`${sessionPath}/lease`) &&
      response.request().method() === "POST" &&
      response.request().postDataJSON().kind === "join",
  );
  await backupDialog
    .getByRole("button", { name: "리허설 참여", exact: true })
    .click();
  await received(bJoined, 200);
  const participants = await api<{
    controllers: Array<{ controllerId: string; actorId: string }>;
  }>(`${sessionPath}/controllers`);
  const bController = participants.controllers.find(
    (item) => item.actorId === accounts.B?.id,
  )?.controllerId;
  assert(bController);
  await backupDialog.getByRole("button", { name: "닫기", exact: true }).click();
  await a.bringToFront();
  dialog = await connection(a);
  const beforeReturningMain = await readSession();
  const beforeReturningPixels = (await pixels(output)).hash;
  await dialog
    .getByRole("button", { name: "리허설 상태 새로 확인", exact: true })
    .click();
  const takeBack = dialog.getByRole("button", {
    name: "메인 조작권 인수",
    exact: true,
  });
  // A long/backgrounded browser may let its lease expire. Returning to it must
  // explicitly reacquire, rather than treating a stale role as a live main.
  if (await takeBack.isVisible()) {
    await expect(takeBack).toBeEnabled({ timeout: 20000 });
    const takeoverReply = a.waitForResponse(
      (response) =>
        response.url().endsWith(`${sessionPath}/lease`) &&
        response.request().method() === "POST" &&
        response.request().postDataJSON().kind === "takeover",
    );
    await takeBack.click();
    await received(takeoverReply, 200);
  }
  const renewMain = dialog.getByRole("button", {
    name: "조작권 갱신",
    exact: true,
  });
  await expect(renewMain).toBeVisible();
  const renewedReply = a.waitForResponse(
    (response) =>
      response.url().endsWith(`${sessionPath}/lease`) &&
      response.request().method() === "POST" &&
      response.request().postDataJSON().kind === "renew",
  );
  await renewMain.click();
  await received(renewedReply, 200);
  const returnedMain = await readSession();
  assert.equal(returnedMain.lease.holder?.controllerId, initialController);
  assert.equal(returnedMain.observed.hash, beforeReturningMain.observed.hash);
  assert.equal(returnedMain.progress, beforeReturningMain.progress);
  assert.equal((await pixels(output)).hash, beforeReturningPixels);
  check(
    "Returning to the main explicitly takes back an expired lease when needed, then renews before handoff; this changes no observed graphic or native pixel",
  );
  await expect
    .poll(
      async () =>
        dialog
          .getByLabel("인계할 백업 조작창")
          .locator(`option[value="${bController}"]`)
          .count(),
      { timeout: 20000 },
    )
    .toBe(1);
  await dialog.getByLabel("인계할 백업 조작창").selectOption(bController);
  const oldMain = await readSession();
  await dialog
    .getByRole("button", { name: "선택한 백업에 조작권 인계", exact: true })
    .click();
  await expect
    .poll(async () => (await readSession()).lease.holder?.controllerId)
    .toBe(bController);
  await dialog.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(
    a.getByRole("button", { name: "리허설 연결 설정", exact: true }),
  ).toContainText("백업");
  await b.bringToFront();
  await expect(
    b.getByRole("button", { name: "리허설 연결 설정", exact: true }),
  ).toContainText("메인");
  const oldCommand = {
    controllerId: initialController,
    epoch: oldMain.lease.epoch,
    expectedProgress: oldMain.progress,
    expectedObservedHash: oldMain.observed.hash,
    expiresAtMs: Date.now() + 15000,
    command: { kind: "cut" },
  };
  assert.equal(
    (await request(`${sessionPath}/commands`, "POST", oldCommand)).status,
    409,
  );
  check(
    "Same-account second tab remains backup; an explicitly joined B can receive handoff without project-edit permission, and the old main's epoch is fenced",
  );

  await prepare(b, "기자 이름");
  await applied(await clickCommand(b, "TAKE"));
  assert(
    session.observed.snapshot.layers.some(
      (layer) => layer.blockId === nextBlock.id,
    ),
  );
  await b.getByLabel("작업공간 프리셋").selectOption("작업 수정");
  await expect(
    b.getByLabel("프로젝트 문구 제목", { exact: true }),
  ).toBeDisabled();
  check(
    "Qualified B prepares and takes actual output with no project-edit grant; project text editing remains read-only",
  );

  const copiedProject = (
    await api<{ project: PlayoutProject }>(
      "/playout-projects/hd",
      "GET",
      undefined,
      "B",
    )
  ).project;
  const emergencySequence = copiedProject.sequences.find(
    (item) => item.title === "긴급 대체안",
  );
  assert(emergencySequence);
  const emergencyAnchor = emergencySequence.blocks.find(
    (item) => item.usage.title === "앵커 이름",
  );
  assert(emergencyAnchor);
  const beforeArm = await readSession();
  const beforeArmPixels = await pixels(output);
  await b
    .getByRole("navigation", { name: "프로젝트 시퀀스" })
    .getByRole("tab", { name: "긴급 대체안", exact: true })
    .click();
  const selectedEmergency = await readSession();
  assert.equal(selectedEmergency.armedSequence.id, beforeArm.armedSequence.id);
  assert.equal(selectedEmergency.progress, beforeArm.progress);
  assert.equal(selectedEmergency.sequence, beforeArm.sequence);
  assert.equal(selectedEmergency.observed.hash, beforeArm.observed.hash);
  assert.equal((await pixels(output)).hash, beforeArmPixels.hash);
  const armedReply = b.waitForResponse(
    (response) =>
      response.url().endsWith(`${sessionPath}/arm`) &&
      response.request().method() === "POST",
  );
  await b
    .getByRole("button", { name: "다음 TAKE부터 사용", exact: true })
    .click();
  const armedReceipt = (await received(armedReply, 200)) as {
    session: PlayoutExecutionSession;
  };
  assert.equal(armedReceipt.session.armedSequence.id, emergencySequence.id);
  const armedSession = await readSession();
  assert.deepEqual(armedSession.armedSequence, {
    id: emergencySequence.id,
    revision: emergencySequence.revision,
    projectRevision: copiedProject.revision,
  });
  assert.equal(armedSession.progress, beforeArm.progress);
  assert.equal(armedSession.sequence, beforeArm.sequence);
  assert.equal(armedSession.observed.hash, beforeArm.observed.hash);
  assert.equal((await pixels(output)).hash, beforeArmPixels.hash);
  await prepare(b, "앵커 이름");
  await applied(await clickCommand(b, "TAKE"));
  assert(
    session.observed.snapshot.layers.some(
      (layer) =>
        layer.blockId === emergencyAnchor.id &&
        layer.sequenceRef.id === emergencySequence.id,
    ),
    "The explicitly armed copy supplies the actual applied graphic",
  );
  for (const previous of beforeArm.observed.snapshot.layers)
    assert(
      session.observed.snapshot.layers.some(
        (layer) => layer.blockId === previous.blockId,
      ),
      "Sequence switch and default TAKE keep previously active graphics",
    );
  const copiedCueStatus = await readCueStatus();
  const copiedReadSession = await readSession();
  assert.equal(
    copiedCueStatus.observed.observed.hash,
    copiedReadSession.observed.hash,
  );
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-digest",
    copiedCueStatus.observed.observed.hash,
  );
  assert.equal(copiedCueStatus.observed.confirmation.state, "confirmed");
  const sourceHoldLayers = copiedCueStatus.observed.observed.layers.filter(
    (layer) => layer.sourceItemId === hold.id,
  );
  const copiedHold = emergencySequence.blocks.find(
    (item) => item.sourceItemId === hold.id,
  );
  assert(copiedHold);
  assert.equal(sourceHoldLayers.length, 2);
  assert.deepEqual(
    new Set(sourceHoldLayers.map((layer) => layer.blockId)),
    new Set([holdBlock.id, copiedHold.id]),
  );
  assert.equal(
    new Set(sourceHoldLayers.map((layer) => layer.instanceId)).size,
    2,
  );
  assert.deepEqual(
    new Set(sourceHoldLayers.map((layer) => layer.sequenceRef.id)),
    new Set([sequence.id, emergencySequence.id]),
  );
  for (const layer of sourceHoldLayers) {
    assert.equal(layer.currentTitle, hold.title);
    assert.equal(layer.sourcePresent, true);
    assert.notEqual(layer.instanceId, hold.instance.id);
  }
  assertMinimalCuePayload(copiedCueStatus.page);
  check(
    "Cuesheet playout status: explicitly taken sequence copies retain two distinct frozen blocks/instances for the same original hold item and identify each active sequence",
  );
  check(
    "Qualified main B selects a copied sequence without changing output, explicitly arms it through the timeline header, then applies its copied anchor while preserving the previously active graphics",
  );

  const beforeDuplicate = await readSession();
  const retryKey = randomUUID();
  const cutBody = {
    controllerId: bController,
    epoch: beforeDuplicate.lease.epoch,
    expectedProgress: beforeDuplicate.progress,
    expectedObservedHash: beforeDuplicate.observed.hash,
    expiresAtMs: Date.now() + 15000,
    command: { kind: "cut" },
  };
  const duplicate = await Promise.all([
    api<{ command: PlayoutExecutionCommand }>(
      `${sessionPath}/commands`,
      "POST",
      cutBody,
      "B",
      retryKey,
    ),
    api<{ command: PlayoutExecutionCommand }>(
      `${sessionPath}/commands`,
      "POST",
      cutBody,
      "B",
      retryKey,
    ),
  ]);
  assert.equal(duplicate[0]?.command.id, duplicate[1]?.command.id);
  assert.equal(duplicate[0]?.command.sequence, beforeDuplicate.sequence + 1);
  assert(duplicate[0]);
  await applied(duplicate[0].command);
  const duplicateRows = await pool.query<{ count: string }>(
    "SELECT count(*) FROM v2_authoring.playout_execution_commands WHERE workspace_id=$1 AND session_id=$2 AND id=$3",
    [workspace, session.identity.sessionId, duplicate[0].command.id],
  );
  assert.equal(duplicateRows.rows[0]?.count, "1");
  const retry = await api<{ command: PlayoutExecutionCommand }>(
    `${sessionPath}/commands`,
    "POST",
    cutBody,
    "B",
    retryKey,
  );
  assert.equal(retry.command.id, duplicate[0].command.id);
  assert.equal((await readSession()).sequence, beforeDuplicate.sequence + 1);
  check(
    "Concurrent and post-application retries use the same idempotency key and produce one durable command/sequence",
  );

  for (const width of [1280, 390]) {
    await b.setViewportSize({ width, height: 1000 });
    await assertFrames(b, `qualified operator ${width}px`);
    const pgm = b.locator(".playout-monitor.pgm .playout-preview");
    await expect(pgm).toHaveAttribute("data-status", "ready");
    await expect(pgm).toHaveAttribute(
      "data-observed-hash",
      session.observed.hash,
    );
    await b.screenshot({
      path: `${out}/workspace-${width}.png`,
      fullPage: true,
    });
  }
  check(
    "Live operator UI keeps both PVW/PGM at 16:9 and confines horizontal overflow at 1280px and 390px",
  );

  // A second native HD output proves watch tabs do not redirect commands.
  let overlay = (
    await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
      id: "overlay-hd",
      title: "동시 HD · 방송 표식",
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: 2 },
      layout: {},
    })
  ).project;
  const overlaySequence = overlay.sequences[0];
  const overlayMark = overlaySequence?.blocks.find(
    (item) => item.usage.title === "방송 표식",
  );
  assert(overlaySequence?.tracks[1] && overlayMark);
  overlay = (
    await api<{ project: PlayoutProject }>(
      "/playout-projects/overlay-hd/commands",
      "POST",
      {
        expectedRevision: overlay.revision,
        edit: {
          kind: "block.place",
          sequenceId: overlaySequence.id,
          blockId: overlayMark.id,
          trackId: overlaySequence.tracks[1].id,
          startGu: overlayMark.startGu,
          widthGu: overlayMark.widthGu,
        },
      },
    )
  ).project;
  const o = await a.context().newPage();
  o.setDefaultTimeout(20000);
  o.on("pageerror", (error) => errors.push(clean(error.message)));
  await o.goto(url(overlay.id));
  const oDialog = await connection(o);
  await oDialog
    .getByRole("button", { name: "리허설 시작", exact: true })
    .click();
  await expect(
    oDialog.getByRole("button", { name: "조작권 갱신", exact: true }),
  ).toBeVisible();
  const oSession = (
    await api<{ sessions: PlayoutExecutionSession[] }>(
      `/playout-projects/${overlay.id}/sessions`,
    )
  ).sessions[0];
  assert(oSession);
  const oSessionPath = `/playout-projects/${overlay.id}/sessions/${oSession.identity.sessionId}`;
  const readOverlay = async () =>
    (await api<{ session: PlayoutExecutionSession }>(oSessionPath)).session;
  const oOutputPromise = o.context().waitForEvent("page");
  await oDialog
    .getByRole("button", { name: "출력 창 열기", exact: true })
    .click();
  const oOutput = await oOutputPromise;
  oOutput.on("pageerror", (error) => errors.push(clean(error.message)));
  await expect(oOutput.locator("#scene")).toHaveAttribute(
    "data-output",
    "committed",
  );
  await oDialog.getByRole("button", { name: "닫기", exact: true }).click();
  await prepare(o, "방송 표식");
  const oTake = await clickCommand(o, "TAKE");
  await expect
    .poll(async () => (await readOverlay()).progress, { timeout: 20000 })
    .toBe(oTake.sequence);
  await expect(oOutput.locator("#scene")).toHaveAttribute(
    "data-digest",
    oTake.snapshotHash,
  );
  assert.deepEqual(
    (await readOverlay()).observed.snapshot.layers.map(
      (layer) => layer.blockId,
    ),
    [overlayMark.id],
  );
  await prepare(b, "앵커 이름");
  await applied(await clickCommand(b, "TAKE"));
  await b.bringToFront();
  const pgmTabs = b.getByRole("combobox", { name: "PGM 보기", exact: true });
  const hdTab = pgmTabs.locator('[data-project-id="hd"]');
  const overlayTab = pgmTabs.locator('[data-project-id="overlay-hd"]');

  const pgm = b.locator(".playout-monitor.pgm .playout-preview");
  await expect(pgmTabs.locator("option")).toHaveCount(3);
  await expect(hdTab).toContainText(title);
  await expect(overlayTab).toContainText(overlay.title);
  await expect(pgmTabs).toHaveValue("current");
  const beforeWatching = await readSession();
  const beforeOverlayWatching = await readOverlay();
  const beforeWatchHdPixels = await pixels(output);
  const beforeWatchOverlayPixels = await pixels(oOutput);
  await pgmTabs.selectOption("project:overlay-hd");
  await programPixels(b, oTake.snapshotHash, "pgm-project-overlay");
  await expect(pgm).toHaveAttribute("data-confirmation", "confirmed");
  await expect(pgm).toHaveAttribute("data-project-ids", '["overlay-hd"]');
  await expect(b.locator('[data-command-project-id="hd"]')).toContainText(
    title,
  );
  const unchanged = await readSession();
  assert.equal(unchanged.sequence, beforeWatching.sequence);
  assert.equal(unchanged.progress, beforeWatching.progress);
  assert.equal(unchanged.observed.hash, beforeWatching.observed.hash);
  assert.deepEqual(unchanged.lease.holder, beforeWatching.lease.holder);
  assert.equal(unchanged.lease.epoch, beforeWatching.lease.epoch);
  assert.equal((await readOverlay()).sequence, beforeOverlayWatching.sequence);
  assert.equal((await pixels(output)).hash, beforeWatchHdPixels.hash);
  assert.equal((await pixels(oOutput)).hash, beforeWatchOverlayPixels.hash);
  check(
    "PGM project-name tabs watch either actual HD output without switching the opened project, lease, command sequence or either native renderer",
  );
  await pgmTabs.selectOption("combined");
  await expect(pgm).toHaveAttribute("data-status", "ready");
  await expect(pgm).toHaveAttribute("data-watch-kind", "composite");
  await expect(pgm).toHaveAttribute("data-confirmation", "confirmed");
  await expect(pgm).toHaveAttribute("data-project-ids", '["hd","overlay-hd"]');
  await expect(pgm).toHaveAttribute("data-layer-count", "3");
  const compositePixels = await pgm.locator("canvas").evaluate((node) => {
    if (!(node instanceof HTMLCanvasElement)) throw new Error("PGM missing");
    const context = node.getContext("2d");
    if (!context) throw new Error("PGM context missing");
    const scale = node.width / 1920;
    // Sample the interior of each band. At a narrow viewport the old sample,
    // only 5 scene pixels below the edge, can land on an antialiased pixel.
    const samples = [
      [0, 0],
      [1100, 800],
      [1750, 150],
      [110, 700],
    ].map(([x = 0, y = 0]) =>
      Array.from(context.getImageData(x * scale, y * scale, 1, 1).data),
    );
    return {
      width: node.width,
      height: node.height,
      corner: samples[0] ?? [],
      hold: samples[1] ?? [],
      mark: samples[2] ?? [],
      edgeHold: samples[3] ?? [],
    };
  });
  await writeFile(
    `${out}/pgm-composite-samples.json`,
    JSON.stringify(compositePixels, null, 2),
  );
  await b.screenshot({ path: `${out}/pgm-composite-1280.png`, fullPage: true });
  assert.equal(compositePixels.corner[3], 0);
  assert((compositePixels.hold[3] ?? 0) > 120);
  assert((compositePixels.mark[3] ?? 0) > 180);
  assert((compositePixels.hold[1] ?? 0) > (compositePixels.hold[0] ?? 0));
  assert((compositePixels.mark[0] ?? 0) > (compositePixels.mark[1] ?? 0));
  check(
    "Composite PGM reconstructs all three frozen layers in project-tab order, preserving both outputs' colors and transparency without changing either native output",
  );
  await applied(await clickCommand(b, "송출중단"));
  await expect(pgm).toHaveAttribute("data-layer-count", "1");
  assert.equal((await pixels(output)).nontransparent, 0);
  assert.equal((await readOverlay()).progress, oTake.sequence);
  assert.equal((await pixels(oOutput)).hash, beforeWatchOverlayPixels.hash);
  await prepare(b, "앵커 이름");
  await applied(await clickCommand(b, "TAKE"));
  await expect(pgm).toHaveAttribute("data-layer-count", "3");
  check(
    "TAKE and project CUT from a composite watch still affect only the opened HD project; the concurrently watched overlay stays on air",
  );

  const monitorListPattern = "**/playout-observations?*";
  await expect(pgm).toHaveAttribute("data-status", "ready");
  await expect(pgm).toHaveAttribute("data-confirmation", "confirmed");
  const lastComposite = await pgm
    .locator("canvas")
    .evaluate((node) => (node as HTMLCanvasElement).toDataURL());
  assert.notEqual(lastComposite, "data:,");
  await b.route(monitorListPattern, (route) =>
    route.fulfill({ status: 503, contentType: "application/json", body: "{}" }),
  );
  await expect(pgm).toHaveAttribute("data-confirmation", "unconfirmed");
  await expect(pgm).toHaveAttribute("data-status", "ready");
  await expect(
    b.getByText("확인 중단 · 마지막 관측 화면", { exact: true }),
  ).toBeVisible();
  assert.equal(
    createHash("sha256")
      .update(
        await pgm
          .locator("canvas")
          .evaluate((node) => (node as HTMLCanvasElement).toDataURL()),
      )
      .digest("hex"),
    createHash("sha256").update(lastComposite).digest("hex"),
  );
  await b.unroute(monitorListPattern);
  await b
    .getByRole("button", { name: "PGM 상태 새로고침", exact: true })
    .click();
  await expect(pgm).toHaveAttribute("data-confirmation", "confirmed");
  check(
    "A failed watch read retains only the selected last composite with an explicit unconfirmed warning; fresh GET confirmation recovers it",
  );
  await pgm
    .locator("canvas")
    .evaluate((node) => node.dispatchEvent(new Event("contextlost")));
  await expect(pgm).toHaveAttribute("data-status", "waiting");
  await b
    .getByRole("button", { name: "PGM 상태 새로고침", exact: true })
    .click();
  await expect(pgm).toHaveAttribute("data-status", "ready");
  await expect(pgm).toHaveAttribute("data-confirmation", "confirmed");
  assert.equal(
    createHash("sha256")
      .update(
        await pgm
          .locator("canvas")
          .evaluate((node) => (node as HTMLCanvasElement).toDataURL()),
      )
      .digest("hex"),
    createHash("sha256").update(lastComposite).digest("hex"),
  );
  check(
    "Explicit PGM refresh recovers an identical frozen composition after watch-canvas context loss without reissuing a native output command",
  );

  let releaseOldWatch: (() => void) | undefined;
  const oldWatchGate = new Promise<void>((resolve) => {
    releaseOldWatch = resolve;
  });
  let oldWatchHeld = false;
  const overlayDetailPattern = `**/playout-observations/${oSession.identity.sessionId}`;
  await b.route(overlayDetailPattern, async (route) => {
    const reply = await route.fetch({
      url: route.request().url().replace(studio, endpoint),
    });
    oldWatchHeld = true;
    await oldWatchGate;
    try {
      await route.fulfill({ response: reply });
    } catch {
      /* old tab aborted */
    }
  });
  try {
    await pgmTabs.selectOption("project:overlay-hd");
    await expect.poll(() => oldWatchHeld).toBe(true);
    await pgmTabs.selectOption("current");
    await programPixels(b, session.observed.hash, "pgm-project-current");
    releaseOldWatch?.();
    await b.waitForTimeout(200);
    await expect(pgm).toHaveAttribute("data-project-ids", '["hd"]');
    await expect(pgm).toHaveAttribute(
      "data-observed-hash",
      session.observed.hash,
    );
    check(
      "A delayed previously selected project's read cannot replace the current PGM tab after rapid tab switching",
    );
  } finally {
    releaseOldWatch?.();
    await b.unroute(overlayDetailPattern);
  }
  await pgmTabs.focus();
  await pgmTabs.press("End");
  await expect(pgmTabs).toHaveValue("combined");
  await pgmTabs.press("Home");
  await expect(pgmTabs).toHaveValue("current");
  await pgmTabs.selectOption("combined");
  await expect(pgm).toHaveAttribute("data-status", "ready");
  const initialBacking = await pgm
    .locator("canvas")
    .evaluate((node) => (node as HTMLCanvasElement).width);
  const dprSession = await b.context().newCDPSession(b);
  await dprSession.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 1000,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await expect.poll(() => b.evaluate(() => devicePixelRatio)).toBe(2);
  await expect(pgm).toHaveAttribute("data-status", "ready");
  await expect
    .poll(() =>
      pgm
        .locator("canvas")
        .evaluate((node) => (node as HTMLCanvasElement).width),
    )
    .toBe(initialBacking * 2);
  await assertFrames(b, "PGM watch DPR 2 with unchanged CSS viewport");
  await dprSession.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await expect.poll(() => b.evaluate(() => devicePixelRatio)).toBe(1);
  await expect(pgm).toHaveAttribute("data-status", "ready");
  await expect
    .poll(() =>
      pgm
        .locator("canvas")
        .evaluate((node) => (node as HTMLCanvasElement).width),
    )
    .toBe(initialBacking);
  await dprSession.send("Emulation.clearDeviceMetricsOverride");
  await dprSession.detach();
  check(
    "Changing the browser DPR while CSS size is fixed re-prepares the personal PGM canvas and preserves 16:9 without touching native outputs",
  );
  for (const width of [1280, 390]) {
    await b.setViewportSize({ width, height: 1000 });
    await pgmTabs.selectOption("combined");
    await expect(pgm).toHaveAttribute("data-status", "ready");
    await assertFrames(b, `multiple PGM tabs ${width}px`);
    await b.screenshot({
      path: `${out}/pgm-tabs-${width}.png`,
      fullPage: true,
    });
  }
  check(
    "Project/composite tabs support Home/End and preserve PVW/PGM 16:9 with contained horizontal scrolling at 1280px and 390px",
  );
  await pgmTabs.selectOption("current");
  await applied(await clickCommand(b, "송출중단"));
  await o.bringToFront();
  const oCut = await clickCommand(o, "송출중단");
  await expect
    .poll(async () => (await readOverlay()).progress, { timeout: 20000 })
    .toBe(oCut.sequence);
  await expect(oOutput.locator("#scene")).toHaveAttribute(
    "data-digest",
    oCut.snapshotHash,
  );
  assert.equal((await pixels(oOutput)).nontransparent, 0);
  await b.bringToFront();

  const uhd = (
    await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
      id: "uhd",
      title: "UHD 별도 리허설",
      outlet: "1TV",
      cuesheet: { id: "cue", expectedRevision: 2 },
      layout: {},
    })
  ).project;
  const u = await a.context().newPage();
  u.setDefaultTimeout(20000);
  u.on("pageerror", (error) => errors.push(clean(error.message)));
  await u.goto(url(uhd.id));
  const uDialog = await connection(u);
  await uDialog.getByLabel("리허설 출력 크기").selectOption("uhd");
  await uDialog
    .getByRole("button", { name: "리허설 시작", exact: true })
    .click();
  await expect(
    uDialog.getByRole("button", { name: "조작권 갱신", exact: true }),
  ).toBeVisible();
  const uOutputPromise = u.context().waitForEvent("page");
  await uDialog
    .getByRole("button", { name: "출력 창 열기", exact: true })
    .click();
  const uOutput = await uOutputPromise;
  uOutput.on("pageerror", (error) => errors.push(clean(error.message)));
  await expect(uOutput.locator("#scene")).toHaveAttribute(
    "data-output",
    "committed",
  );
  assert.deepEqual(
    [(await pixels(uOutput)).width, (await pixels(uOutput)).height],
    [3840, 2160],
  );
  await uDialog.getByRole("button", { name: "닫기", exact: true }).click();
  await prepare(u, "앵커 이름");
  const uCommand = await clickCommand(u, "TAKE");
  const uSession = (
    await api<{ sessions: PlayoutExecutionSession[] }>(
      `/playout-projects/${uhd.id}/sessions`,
    )
  ).sessions[0];
  assert(uSession);
  const uSessionPath = `/playout-projects/${uhd.id}/sessions/${uSession.identity.sessionId}`;
  await expect
    .poll(
      async () =>
        (
          await api<{ command: PlayoutExecutionCommand }>(
            `${uSessionPath}/commands/${uCommand.id}`,
          )
        ).command.status,
      { timeout: 20000 },
    )
    .toBe("applied");
  const uConfirmed = (
    await api<{ session: PlayoutExecutionSession }>(uSessionPath)
  ).session;
  assert.equal(uConfirmed.progress, uCommand.sequence);
  assert.equal(uConfirmed.observed.hash, uCommand.snapshotHash);
  await expect(uOutput.locator("#scene")).toHaveAttribute(
    "data-digest",
    uCommand.snapshotHash,
  );
  const uPixels = await pixels(uOutput, "native-uhd-parent-child");
  assert(uPixels.nontransparent > 40000);
  assert.equal(uPixels.corner[3], 0);
  assert.equal((await pixels(output)).nontransparent, 0);
  check(
    "A separate UHD session outputs at native 3840×2160 with transparent composition while the HD session remains unchanged",
  );
  await prepare(b, "앵커 이름");
  await applied(await clickCommand(b, "TAKE"));
  await b.bringToFront();
  await expect(pgmTabs.locator("option")).toHaveCount(4);
  await pgmTabs.selectOption("project:uhd");
  await programPixels(b, uConfirmed.observed.hash, "pgm-project-uhd");
  await expect(pgm).toHaveAttribute("data-project-ids", '["uhd"]');
  const beforeMixedHd = await pixels(output);
  const beforeMixedUhd = await pixels(uOutput);
  await pgmTabs.selectOption("combined");
  await expect(pgm).toHaveAttribute("data-status", "waiting");
  await expect(pgm.locator("canvas")).toBeHidden();
  await expect(
    b.getByText(
      "출력 해상도가 다른 프로젝트는 함께 재현할 수 없습니다. 프로젝트 탭에서 각각 확인해 주세요.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(pgm).toHaveAttribute("data-layer-count", "0");
  assert.equal((await pixels(output)).hash, beforeMixedHd.hash);
  assert.equal((await pixels(uOutput)).hash, beforeMixedUhd.hash);
  await pgmTabs.selectOption("current");
  await programPixels(
    b,
    session.observed.hash,
    "pgm-project-current-after-uhd",
  );
  check(
    "PGM can individually watch another native UHD output; an incompatible HD/UHD composite fails as a whole without silently omitting a project or changing native outputs",
  );

  const readOnlyPgm = await readerCue.context().newPage();
  readOnlyPgm.setDefaultTimeout(20000);
  readOnlyPgm.on("pageerror", (error) => errors.push(clean(error.message)));
  await readOnlyPgm.goto(url("hd"));
  await readOnlyPgm.bringToFront();
  await programPixels(readOnlyPgm, session.observed.hash, "pgm-read-only");
  const readonlyPreview = readOnlyPgm.locator(
    ".playout-monitor.pgm .playout-preview",
  );
  let releaseRevokedWatch: (() => void) | undefined;
  const revokedWatchGate = new Promise<void>((resolve) => {
    releaseRevokedWatch = resolve;
  });
  let revokedWatchHeld = false;
  let revokedReadStarted = false;
  const hdDetailPattern = `**/playout-observations/${session.identity.sessionId}`;
  await readOnlyPgm.route(hdDetailPattern, async (route) => {
    if (revokedReadStarted) {
      await route.continue({
        url: route.request().url().replace(studio, endpoint),
      });
      return;
    }
    revokedReadStarted = true;
    const reply = await route.fetch({
      url: route.request().url().replace(studio, endpoint),
    });
    assert.equal(reply.status(), 200);
    revokedWatchHeld = true;
    await revokedWatchGate;
    try {
      await route.fulfill({ response: reply });
    } catch {
      /* revoked watch aborted */
    }
  });
  try {
    await expect.poll(() => revokedWatchHeld).toBe(true);
    const revokedAssetAccess = await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=$3,authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id=$2 RETURNING actor_id",
      [workspace, accounts.C?.id, ["draft.read"]],
    );
    assert.equal(revokedAssetAccess.rowCount, 1);
    assert.equal(
      (
        await request(
          `/playout-observations/${session.identity.sessionId}`,
          "GET",
          undefined,
          "C",
        )
      ).status,
      403,
    );
    await readOnlyPgm.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(readonlyPreview).toHaveAttribute("data-layer-count", "0");
    await expect(readonlyPreview.locator("canvas")).toBeHidden();
    releaseRevokedWatch?.();
    await readOnlyPgm.waitForTimeout(200);
    await expect(readonlyPreview).toHaveAttribute("data-layer-count", "0");
    assert.equal(
      await readonlyPreview
        .locator("canvas")
        .evaluate((node) => (node as HTMLCanvasElement).width),
      0,
    );
    assert.equal((await pixels(output)).hash, beforeMixedHd.hash);
    assert.equal((await pixels(uOutput)).hash, beforeMixedUhd.hash);
    check(
      "A read-only PGM viewer loses cached frames and canvas resources when asset-use is revoked; a delayed previously authorized detail cannot restore the private pixels or affect native outputs",
    );
  } finally {
    releaseRevokedWatch?.();
    await readOnlyPgm.unroute(hdDetailPattern);
    await readOnlyPgm.close();
  }
  await readerCue.bringToFront();
  await expect(cueSummary).toHaveText("리허설 출력 2개");
  await expect(
    readerCue.locator('.cue-tree-playout[data-confirmed="true"]'),
  ).toHaveCount(2);
  for (const marker of await readerCue.locator(".cue-tree-playout").all())
    await expect(marker).toContainText("리허설 2");
  await cueSummary.click();
  const multipleCueDialog = readerCue.getByRole("dialog", {
    name: "연결된 리허설 출력",
    exact: true,
  });
  await expect(
    multipleCueDialog.locator(".connected-cue-playout-projects > div"),
  ).toHaveCount(3);
  await expect(multipleCueDialog).toContainText(overlay.title);
  await readerCue.screenshot({
    path: `${out}/cue-output-multiple-projects.png`,
    fullPage: true,
  });
  const retainedHdPixels = (await pixels(output)).hash;
  const retainedUhdPixels = (await pixels(uOutput)).hash;
  check(
    "Cuesheet output UI keeps concurrently applied HD/UHD projects distinct, counts each project once and maps both frozen outputs to the same original source rows",
  );
  let releaseOldCueRead: (() => void) | undefined;
  let sourceReadStarted = false;
  let sourceReadHeld = false;
  const oldCueReadGate = new Promise<void>((resolve) => {
    releaseOldCueRead = resolve;
  });
  await readerCue.route(sourceReadFailure, async (route) => {
    if (sourceReadStarted) {
      await route.continue({
        url: route.request().url().replace(studio, endpoint),
      });
      return;
    }
    sourceReadStarted = true;
    const reply = await route.fetch({
      url: route.request().url().replace(studio, endpoint),
    });
    assert.equal(reply.status(), 200);
    sourceReadHeld = true;
    await oldCueReadGate;
    try {
      await route.fulfill({ response: reply });
    } catch {
      /* Revoked access cancels the earlier request. */
    }
  });
  try {
    await expect.poll(() => sourceReadHeld).toBe(true);
    const revoked = await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities='{}',authority_revision=authority_revision+1 WHERE workspace_id=$1 AND actor_id=$2 RETURNING actor_id",
      [workspace, accounts.C?.id],
    );
    assert.equal(revoked.rowCount, 1);
    assert.equal(
      (await request("/cuesheets/cue/playout-status", "GET", undefined, "C"))
        .status,
      403,
    );
    await readerCue.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(multipleCueDialog).toBeHidden();
    await expect(readerCue.locator(".cue-tree-playout")).toHaveCount(0);
    releaseOldCueRead?.();
    await readerCue.waitForTimeout(3000);
    await expect(multipleCueDialog).toBeHidden();
    await expect(readerCue.locator(".cue-tree-playout")).toHaveCount(0);
    assert.equal((await pixels(output)).hash, retainedHdPixels);
    assert.equal((await pixels(uOutput)).hash, retainedUhdPixels);
    check(
      "Revoked source-reading authority closes the output dialog and clears markers; a delayed previously authorized response cannot restore them or change either native output",
    );
  } finally {
    releaseOldCueRead?.();
    await readerCue.unroute(sourceReadFailure);
  }
  assert.deepEqual(errors, []);
  await writeFile(
    `${out}/acceptance.json`,
    JSON.stringify(
      {
        workspace,
        projects: ["hd", "overlay-hd", "uhd"],
        checks,
        errors,
        measurements,
        controllerProgramMonitor,
        nativeOutput: {
          hd: {
            width: firstFrame.width,
            height: firstFrame.height,
            partialAlpha: firstFrame.band[3],
            cornerAlpha: firstFrame.corner[3],
          },
          uhd: {
            width: uPixels.width,
            height: uPixels.height,
            cornerAlpha: uPixels.corner[3],
          },
        },
      },
      null,
      2,
    ),
  );
  console.log(`Passed ${checks.length} actual-browser rehearsal scenarios.`);
} catch (error) {
  for (const [index, context] of (browser?.contexts() ?? []).entries())
    for (const [pageIndex, page] of context.pages().entries())
      await page
        .screenshot({
          path: `${out}/failure-${index}-${pageIndex}.png`,
          fullPage: true,
        })
        .catch(() => {});
  await writeFile(
    `${out}/failure.json`,
    JSON.stringify(
      {
        checks,
        errors,
        error: clean(error instanceof Error ? error.message : String(error)),
      },
      null,
      2,
    ),
  );
  throw new Error(
    clean(error instanceof Error ? error.message : String(error)),
  );
} finally {
  const closures = await Promise.allSettled([
    browser?.close(),
    ...processes.reverse().map((process) => process.close()),
    pool.end(),
  ]);
  for (const result of closures)
    if (result.status === "rejected")
      console.error("Fixture cleanup failed:", clean(String(result.reason)));
}
