import { assetApiOperations } from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { registerAssetContract } from "../../apps/api/src/asset-contract";
import { assetOpenApi } from "../../apps/api/src/asset-openapi";
import { AssetService } from "../../apps/api/src/assets";
import { automationRoutePath } from "../../apps/api/src/automation-contract";
import { createPool } from "../../apps/api/src/db";
import {
  assetWireDocument,
  assetWireSchema,
} from "./fixtures/asset-wire-contract";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});
function api() {
  const pool = createPool("postgresql://unused:unused@127.0.0.1:1/unused");
  const app = createApi({
    pool,
    authenticate: async (token) =>
      token === "fixture" ? { id: "actor" } : null,
    assetFiles: {
      put: async () => {
        throw Error("unexpected_storage");
      },
      read: async () => {
        throw Error("unexpected_storage");
      },
    },
  });
  cleanup.push(
    () => pool.end(),
    () => app.close(),
  );
  return app;
}
it("exports every asset route with exact status, MIME, headers and limits", async () => {
  const app = api();
  await app.ready();
  expect(assetWireDocument).toEqual(assetOpenApi());
  expect(assetApiOperations).toHaveLength(12);
  for (const op of assetApiOperations) {
    expect(
      app.hasRoute({ method: op.method, url: automationRoutePath(op.path) }),
    ).toBe(true);
    const wire = assetWireDocument.paths[op.path][op.method.toLowerCase()];
    expect(wire.security).toEqual([{ UserBearer: [] }]);
    expect(wire.responses[op.status]).toBeDefined();
    expect(wire["x-body-limit-bytes"]).toBe(op.bodyLimit ?? 2 * 1024 * 1024);
    if (op.response)
      expect(assetWireSchema(op.response)).toBeTypeOf("function");
    if (op.inputMime)
      expect(Object.keys(wire.requestBody.content)).toEqual(op.inputMime);
    if (op.outputMime) {
      expect(Object.keys(wire.responses[200].content)).toEqual(op.outputMime);
      expect(
        wire.responses[200].headers["X-Content-Type-Options"].schema.const,
      ).toBe("nosniff");
    }
  }
});
it("rejects missing and undocumented asset routes at startup", async () => {
  const missing = api();
  registerAssetContract(missing);
  await expect(missing.ready()).rejects.toThrow("unregistered_asset_contract");
  expect(() =>
    api().get("/api/v2/workspaces/:workspaceId/assets/hidden", () => ({})),
  ).toThrow("undocumented_asset_route");
});
it("keeps auth ahead of input parsing and enforces real binary upload limits", async () => {
  const app = api();
  const headers = {
    authorization: "Bearer fixture",
    "idempotency-key": "upload-key",
  };
  expect(
    (
      await app.inject({
        method: "GET",
        url: "/api/v2/workspaces/w/assets?limit=101",
      })
    ).statusCode,
  ).toBe(401);
  expect(
    (
      await app.inject({
        method: "GET",
        url: "/api/v2/workspaces/w/assets?limit=101",
        headers,
      })
    ).statusCode,
  ).toBe(400);
  for (const [path, limit] of [
    ["images?name=Image", 20],
    ["fonts/upload?name=Font&license=OFL&rightsConfirmed=true", 8],
  ] as const) {
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/v2/workspaces/w/assets/${path}`,
          headers: { ...headers, "content-type": "application/octet-stream" },
          payload: Buffer.alloc(limit * 1024 * 1024 + 1),
        })
      ).statusCode,
    ).toBe(413);
  }
});
it("returns redacted 503 for invalid successful asset output", async () => {
  vi.spyOn(AssetService.prototype, "get").mockResolvedValue({
    secret: "private",
  } as never);
  const result = await api().inject({
    method: "GET",
    url: "/api/v2/workspaces/w/assets/image/revisions/1",
    headers: { authorization: "Bearer fixture" },
  });
  expect(result.statusCode).toBe(503);
  expect(result.json()).toEqual({ error: { code: "temporarily_unavailable" } });
});
it("uses bounded request schemas and does not expose operator font paths", () => {
  const resolve = assetWireSchema("Resolve");
  expect(resolve({ images: [], fonts: [], usage: "workspace" })).toBe(true);
  expect(
    resolve({
      images: Array.from({ length: 129 }, (_, i) => ({
        id: `a${i}`,
        revision: 1,
      })),
      fonts: [],
    }),
  ).toBe(false);
  expect(resolve({ images: [], fonts: [{ id: "a", revision: 0 }] })).toBe(
    false,
  );
  const fonts = assetWireSchema("RegisteredFonts");
  expect(fonts({ items: [] })).toBe(true);
  expect(
    fonts({
      items: [
        {
          key: "f",
          name: "font",
          weight: 400,
          style: "normal",
          license: "OFL",
          source: "https://example.test/font",
          sha256: "a".repeat(64),
          file: "/private/operator/font.woff2",
        },
      ],
    }),
  ).toBe(false);
});
