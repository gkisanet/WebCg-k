/** Disposable real HTTP/DB fixture. No operational login, data, or service. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  htmlPublicationSchema,
  type PlayoutExecutionSession,
  type PlayoutOutputPreparation,
  type PlayoutProject,
} from "@webcg/contracts";
import { createApi } from "../../../apps/api/src/app";
import { type AssetFiles, sha256 } from "../../../apps/api/src/asset-files";
import type { StoredAsset } from "../../../apps/api/src/assets";
import { createPool, migrate } from "../../../apps/api/src/db";
import { registerStudioAssets } from "../../../apps/api/src/studio-assets";
import { approvedFonts, imageFixture } from "../api/asset-fixtures";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "../api/fixture-db";
import type { PlayoutRequestTrace } from "../playout-request-trace";
import { htmlTransitionFixture } from "./html-transitions";

export async function localOutputSystem(
  options: { builtRenderer?: boolean; trace?: PlayoutRequestTrace } = {},
) {
  const pool = createPool(fixtureDatabaseUrl());
  await migrate(pool);
  const fixture = await seedWorkspace(pool);
  await pool.query(
    "UPDATE v2_authoring.memberships SET capabilities=capabilities || ARRAY['playout.rehearse','playout.edit'] WHERE workspace_id=$1 AND actor_id='editor'",
    [fixture.workspaceId],
  );
  const content = new Map<string, Buffer>();
  let fileReads = 0;
  const files: AssetFiles = {
    async put(bytes) {
      const hash = sha256(bytes);
      content.set(hash, Buffer.from(bytes));
      return hash;
    },
    async read(hash, length) {
      fileReads++;
      const bytes = content.get(hash);
      assert(bytes && bytes.length === length);
      return Buffer.from(bytes);
    },
  };
  const app = createApi({
    pool,
    metrics: options.trace,
    authenticate: fixtureAuthentication,
    assetFiles: files,
    registeredFonts: approvedFonts,
    // The fixture rebuilds the URL with the ephemeral listener origin; the token
    // is real and its scope/one-use/fencing checks are unchanged.
    publicRendererUrl: "http://127.0.0.1:1/",
  });
  options.trace?.attach(app);
  const rendererDir = fileURLToPath(
    new URL("../../../apps/renderer/dist/", import.meta.url),
  );
  if (options.builtRenderer !== false)
    await registerStudioAssets(app, {
      studio: rendererDir,
      renderer: rendererDir,
    });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const root = await mkdtemp(join(tmpdir(), "webcg-local-output-"));
  async function request<T>(
    path: string,
    method = "GET",
    body?: unknown,
    token = "fixture-editor",
  ) {
    const response = await fetch(origin + path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
    });
    const value = await response.json();
    assert(
      response.ok,
      `${method} ${path}: ${response.status} ${value.error?.code}`,
    );
    return value as T;
  }
  const api = <T>(path: string, method = "GET", body?: unknown) =>
    request<T>(fixture.base + path, method, body);
  const uploaded = await fetch(
    `${origin}${fixture.base}/assets/images?scope=workspace&name=local-test&fileName=source.png`,
    {
      method: "POST",
      headers: {
        authorization: "Bearer fixture-editor",
        "content-type": "image/png",
        "idempotency-key": randomUUID(),
      },
      body: new Uint8Array(await imageFixture()),
    },
  );
  assert(uploaded.ok);
  const image = (await uploaded.json()) as Extract<
    StoredAsset,
    { kind: "image" }
  >;
  const font = await api<Extract<StoredAsset, { kind: "font" }>>(
    "/assets/fonts",
    "POST",
    { registeredKey: "suit-regular-v1" },
  );
  const original = htmlTransitionFixture({
    in: { kind: "cut" },
    out: { kind: "cut" },
  });
  const data: typeof original = JSON.parse(
    JSON.stringify(original).replaceAll(
      original.project.workspaceId,
      fixture.workspaceId,
    ),
  );
  const project: PlayoutProject = data.project;
  project.id = randomUUID();
  const document = data.publication.document;
  document.fields.push({
    id: "photo",
    key: "photo",
    label: "사진",
    type: "image",
  });
  document.values.photo = {
    kind: "image-asset",
    asset: {
      id: image.id,
      revision: image.revision,
      url: image.descriptor.url,
    },
    sha256: image.sha256,
    byteLength: image.byteLength,
    width: image.width,
    height: image.height,
  };
  const family = `WebCGAsset-${font.sha256}-${font.descriptor.weight}-${font.descriptor.style}`;
  document.fonts = [
    {
      family,
      font: font.descriptor,
      sha256: font.sha256,
      byteLength: font.byteLength,
    },
  ];
  document.html =
    '<section><img data-field="photo"><h1 data-field="headline"></h1><span data-step></span></section>';
  document.css = `section{position:absolute;left:100px;bottom:100px;width:1500px;height:240px;background:#164ab5;color:white;display:flex;align-items:center;gap:32px}img{width:360px;height:240px;object-fit:cover}h1{font:52px "${family}";margin:0}span{font:32px "${family}"}`;
  document.values.headline = "로컬 사전 준비 · 방송 그래픽";
  document.playoutMotion = { in: false, out: false };
  document.js = `export default graphic => ({
    settle(){}, show(){}, out(){},
    goto(ctx){for(const {root} of graphic.targets)root.querySelector('[data-step]').textContent=ctx.step;},
    update(){}
  });`;
  const publication = htmlPublicationSchema.parse(data.publication);
  await pool.query(
    "INSERT INTO v2_authoring.catalog_resources(workspace_id,id,kind,revision,document,access_scope,owner_actor_id) VALUES($1,$2,'html',1,$3::jsonb,'workspace','editor')",
    [
      fixture.workspaceId,
      publication.id,
      JSON.stringify({ kind: "html", ...publication }),
    ],
  );
  await pool.query(
    "INSERT INTO v2_authoring.html_catalog_publications(workspace_id,id,revision,source_revision,document) VALUES($1,$2,1,1,$3::jsonb)",
    [fixture.workspaceId, publication.id, JSON.stringify(publication)],
  );
  await pool.query(
    "INSERT INTO v2_authoring.playout_preparations(workspace_id,id,revision,document) VALUES($1,$2,1,$3::jsonb)",
    [fixture.workspaceId, project.id, JSON.stringify(project)],
  );
  let session = (
    await api<{ session: PlayoutExecutionSession }>(
      `/playout-projects/${project.id}/sessions`,
      "POST",
      { expectedRevision: 1, profile: "hd" },
    )
  ).session;
  const sessionPath = `/playout-projects/${project.id}/sessions/${session.identity.sessionId}`;
  const clientId = randomUUID();
  const registration = (
    await api<{ credential: string }>("/output-clients", "POST", {
      id: clientId,
      label: "로컬 출력 검증",
      outlets: ["1TV"],
    })
  ).credential;
  await request(
    "/api/v2/output-client/binding",
    "PUT",
    {
      expectedRevision: 1,
      binding: {
        projectId: project.id,
        sessionId: session.identity.sessionId,
        outlet: "1TV",
        profile: "hd",
      },
    },
    registration,
  );
  const controllerId = "local-output-fixture";
  session = (
    await api<{ session: PlayoutExecutionSession }>(
      `${sessionPath}/lease`,
      "POST",
      { kind: "join", controllerId },
    )
  ).session;
  let heartbeatError: unknown;
  const heartbeat = setInterval(() => {
    void api(`${sessionPath}/lease`, "POST", {
      kind: "renew",
      controllerId,
      expectedEpoch: session.lease.epoch,
    }).catch((error: unknown) => {
      heartbeatError = error;
    });
  }, 3000);
  const refresh = async () => {
    if (heartbeatError) throw heartbeatError;
    session = (await api<{ session: PlayoutExecutionSession }>(sessionPath))
      .session;
    return session;
  };
  const sequence = project.sequences[0],
    block = sequence?.blocks[0];
  assert(sequence && block);
  const prepare = async () =>
    (
      await api<{ preparation: PlayoutOutputPreparation }>(
        `/playout-projects/${project.id}/output-preparations`,
        "POST",
        {
          expectedRevision: project.revision,
          sequenceId: sequence.id,
          positionGu: block.startGu,
          profile: "hd",
        },
      )
    ).preparation;
  const registrationKeyFile = join(root, "registration.key");
  await writeFile(registrationKeyFile, registration, { mode: 0o600 });
  return {
    pool,
    app,
    origin,
    root,
    rendererDir,
    fixture,
    api,
    request,
    project,
    block,
    sequence,
    sessionPath,
    registration,
    registrationKeyFile,
    controllerId,
    clientId,
    refresh,
    prepare,
    fileReads: () => fileReads,
    stopHeartbeat: () => clearInterval(heartbeat),
    async remoteBootstrap() {
      const access = await request<{ rendererGeneration: number }>(
        "/api/v2/output-client/access",
        "GET",
        undefined,
        registration,
      );
      const result = await request<{ rendererUrl: string }>(
        "/api/v2/output-client/renderer-bootstrap",
        "POST",
        {
          expectedRevision: 2,
          expectedRendererGeneration: access.rendererGeneration,
        },
        registration,
      );
      return `${origin}/?output=program${new URL(result.rendererUrl).hash}`;
    },
    async close() {
      clearInterval(heartbeat);
      app.server.closeAllConnections();
      await app.close();
      await pool.end();
      await rm(root, { recursive: true, force: true });
    },
  };
}
