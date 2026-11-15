import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { htmlDocumentSchema } from "@webcg/contracts";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import type { StoredAsset } from "../../../apps/api/src/assets";
import { createPool, migrate } from "../../../apps/api/src/db";
import { createHtmlDocument } from "../../../apps/studio/src/features/html-editor/html-graphic-document";
import {
  checkCatalogWire,
  writeCatalogWireCoverage,
} from "../fixtures/catalog-wire-contract";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  fixtureHtmlValidator,
  seedWorkspace,
} from "./fixture-db";

const pool = createPool(fixtureDatabaseUrl());
let root: string,
  app: ReturnType<typeof createApi>,
  fixture: Awaited<ReturnType<typeof seedWorkspace>>;
const request = async (
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: object,
  actor = "editor",
  key = randomUUID(),
) => {
  const response = await app.inject({
    method,
    url: fixture.base + path,
    payload,
    headers: {
      authorization: `Bearer fixture-${actor}`,
      "idempotency-key": key,
    },
  });
  checkCatalogWire(method, fixture.base + path, response);
  return response;
};
beforeAll(async () => {
  await migrate(pool);
  root = await mkdtemp(join(tmpdir(), "webcg-catalog-grants-"));
  app = createApi({
    htmlValidator: fixtureHtmlValidator,
    pool,
    authenticate: fixtureAuthentication,
    assetFiles: new LocalAssetFiles(root),
  });
});
beforeEach(async () => {
  fixture = await seedWorkspace(pool);
});
afterAll(async () => {
  writeCatalogWireCoverage("assets");
  await app.close();
  await pool.end();
  await rm(root, { recursive: true, force: true });
});

async function personalSource() {
  const png = await sharp({
    create: { width: 64, height: 36, channels: 4, background: "#2468ac" },
  })
    .png()
    .toBuffer();
  const imageResponse = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/images?name=Private-photo&scope=private`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
      "content-type": "image/png",
    },
    payload: png,
  });
  expect(imageResponse.statusCode).toBe(201);
  const image = imageResponse.json<Extract<StoredAsset, { kind: "image" }>>();
  const fontBytes = await readFile(
    new URL("../fixtures/assets/SUIT-Regular.woff2", import.meta.url),
  );
  const fontResponse = await app.inject({
    method: "POST",
    url: `${fixture.base}/assets/fonts/upload?name=Private-font&scope=private&license=SIL%20OFL%201.1&rightsConfirmed=true`,
    headers: {
      authorization: "Bearer fixture-editor",
      "idempotency-key": randomUUID(),
      "content-type": "application/octet-stream",
    },
    payload: fontBytes,
  });
  expect(fontResponse.statusCode).toBe(201);
  const font = fontResponse.json<Extract<StoredAsset, { kind: "font" }>>();
  const document = createHtmlDocument();
  document.html =
    '<article><h1 data-field="headline"></h1><img data-field="photo"></article>';
  document.fields = [
    { id: "headline", key: "headline", label: "제목", type: "text" },
    { id: "photo", key: "photo", label: "사진", type: "image" },
  ];
  document.values = {
    headline: "개인 자산",
    photo: {
      kind: "image-asset",
      asset: image.descriptor,
      sha256: image.sha256,
      byteLength: image.byteLength,
      width: image.width,
      height: image.height,
    },
  };
  document.fonts = [
    {
      family: `WebCGAsset-${font.sha256}-${font.descriptor.weight}-${font.descriptor.style}`,
      font: font.descriptor,
      sha256: font.sha256,
      byteLength: font.byteLength,
    },
  ];
  document.defaultFont = document.fonts[0]?.family;
  const id = randomUUID(),
    value = {
      kind: "html",
      title: "Private HTML",
      description: "",
      width: 1920,
      height: 1080,
      html: document.html,
      document: htmlDocumentSchema.parse(document),
    };
  const created = await request("POST", "/catalog/html", {
    id,
    scope: "private",
    value,
  });
  expect(created.statusCode).toBe(201);
  return { id, image, font, value };
}

for (const purpose of ["publication", "share"] as const)
  it(`requires an exact ${purpose} asset review and grants only immutable output files`, async () => {
    const source = await personalSource();
    const target =
      purpose === "publication"
        ? `/catalog/html/${source.id}/publications`
        : `/catalog/html/${source.id}/shares`;
    const base =
      purpose === "publication"
        ? { expectedRevision: 1, programId: null }
        : { expectedRevision: 1, id: randomUUID() };
    for (const asset of [source.image, source.font])
      expect(
        (
          await request(
            "GET",
            `/assets/${asset.id}/revisions/1`,
            undefined,
            "other-editor",
          )
        ).statusCode,
      ).toBe(404);
    expect((await request("POST", target, base)).statusCode).toBe(409);
    const preview = await request(
      "GET",
      `/catalog/html/${source.id}/assets-review?expectedRevision=1&purpose=${purpose}`,
    );
    expect(preview.statusCode).toBe(200);
    const review = preview.json();
    expect(review.assets).toHaveLength(2);
    expect(
      review.assets.every(
        (a: { workspaceUsable: boolean }) => !a.workspaceUsable,
      ),
    ).toBe(true);
    expect(
      review.assets.find((a: { kind: string }) => a.kind === "font").license,
    ).toContain("OFL");
    expect(
      (
        await request(
          "GET",
          `/catalog/html/${source.id}/assets-review?expectedRevision=1&purpose=${purpose}`,
          undefined,
          "other-editor",
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await request("POST", target, {
          ...base,
          disclosure: { candidateDigest: "0".repeat(64), confirmed: true },
        })
      ).statusCode,
    ).toBe(409);
    const revised = await request("PUT", `/catalog/html/${source.id}`, {
      expectedRevision: 1,
      value: { ...source.value, title: "Revised private HTML" },
    });
    expect(revised.statusCode).toBe(200);
    expect(
      (
        await request("POST", target, {
          ...base,
          expectedRevision: 2,
          disclosure: {
            candidateDigest: review.candidateDigest,
            confirmed: true,
          },
        })
      ).statusCode,
    ).toBe(409);
    for (const asset of [source.image, source.font])
      expect(
        (
          await request(
            "GET",
            `/assets/${asset.id}/revisions/1/content`,
            undefined,
            "other-editor",
          )
        ).statusCode,
      ).toBe(404);
    const fresh = (
      await request(
        "GET",
        `/catalog/html/${source.id}/assets-review?expectedRevision=2&purpose=${purpose}`,
      )
    ).json();
    const body = {
        ...base,
        expectedRevision: 2,
        disclosure: { candidateDigest: fresh.candidateDigest, confirmed: true },
      },
      key = randomUUID();
    const committed = await request("POST", target, body, "editor", key);
    expect(committed.statusCode).toBe(200);
    expect((await request("POST", target, body, "editor", key)).json()).toEqual(
      committed.json(),
    );
    expect(
      (
        await request(
          "POST",
          target,
          {
            ...body,
            disclosure: { candidateDigest: "0".repeat(64), confirmed: true },
          },
          "editor",
          key,
        )
      ).statusCode,
    ).toBe(409);
    const action =
      purpose === "publication" ? "catalog.html.publish" : "catalog.share";
    expect(
      (await request("GET", `/operations/${action}/${key}`)).json(),
    ).toMatchObject({ status: "committed", result: committed.json() });
    expect(
      (
        await request(
          "GET",
          `/operations/${action}/${key}`,
          undefined,
          "other-editor",
        )
      ).json().status,
    ).toBe("unknown");
    for (const asset of [source.image, source.font]) {
      const metadata = (
        await request(
          "GET",
          `/assets/${asset.id}/revisions/1`,
          undefined,
          "other-editor",
        )
      ).json();
      expect(metadata.access.workspaceUsable).toBe(true);
      expect(
        (
          await request(
            "GET",
            `/assets/${asset.id}/revisions/1/content`,
            undefined,
            "other-editor",
          )
        ).statusCode,
      ).toBe(200);
    }
    const photo = (
      await request(
        "GET",
        `/assets/${source.image.id}/revisions/1`,
        undefined,
        "other-editor",
      )
    ).json();
    expect(photo).not.toHaveProperty("original");
    expect(
      (
        await request(
          "GET",
          `/assets/${source.image.id}/revisions/1/original`,
          undefined,
          "other-editor",
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (await request("GET", `/assets/${source.image.id}/revisions/1/original`))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await request(
          "GET",
          `/catalog/html/${source.id}`,
          undefined,
          "other-editor",
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (await request("GET", `/catalog/html/${source.id}`)).json().access.scope,
    ).toBe("private");
    const outputPath =
      purpose === "publication"
        ? `/html-publications/${source.id}/revisions/1`
        : `/catalog/html/${committed.json().id}`;
    expect(
      (await request("GET", outputPath, undefined, "other-editor")).statusCode,
    ).toBe(200);
    const table =
      purpose === "publication"
        ? "html_publication_assets"
        : "catalog_snapshot_assets";
    expect(
      (
        await pool.query(
          `SELECT count(*)::int AS count FROM v2_authoring.${table} WHERE workspace_id=$1`,
          [fixture.workspaceId],
        )
      ).rows[0].count,
    ).toBe(2);
    await expect(
      pool.query(
        `UPDATE v2_authoring.${table} SET sha256=$2 WHERE workspace_id=$1`,
        [fixture.workspaceId, "1".repeat(64)],
      ),
    ).rejects.toThrow();
    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=ARRAY['draft.read','draft.edit','graphic.publish'] WHERE workspace_id=$1 AND actor_id='editor'",
      [fixture.workspaceId],
    );
    expect(
      (await request("POST", target, body, "editor", key)).statusCode,
    ).toBe(403);
    expect(
      (await request("GET", `/operations/${action}/${key}`)).statusCode,
    ).toBe(403);
  });
