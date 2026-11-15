import { thumbnailApiOperations } from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { automationRoutePath } from "../../apps/api/src/automation-contract";
import { createPool } from "../../apps/api/src/db";
import { registerThumbnailContract } from "../../apps/api/src/thumbnail-contract";
import { thumbnailOpenApi } from "../../apps/api/src/thumbnail-openapi";
import {
  thumbnailWireDocument,
  thumbnailWireSchema,
} from "./fixtures/thumbnail-wire-contract";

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
  });
  cleanup.push(
    () => pool.end(),
    () => app.close(),
  );
  return app;
}
it("documents all three registered routes and existing 2 MiB limits", async () => {
  const app = api();
  await app.ready();
  expect(thumbnailWireDocument).toEqual(thumbnailOpenApi());
  expect(thumbnailApiOperations).toHaveLength(3);
  for (const op of thumbnailApiOperations) {
    expect(
      app.hasRoute({ method: op.method, url: automationRoutePath(op.path) }),
    ).toBe(true);
    const wire = thumbnailWireDocument.paths[op.path][op.method.toLowerCase()];
    expect(wire.security).toEqual([{ UserBearer: [] }]);
    expect(wire["x-body-limit-bytes"]).toBe(2 * 1024 * 1024);
    expect(wire.responses[op.status]).toBeDefined();
  }
});
it("rejects missing routes and new undocumented methods", async () => {
  const app = api();
  registerThumbnailContract(app);
  await expect(app.ready()).rejects.toThrow("unregistered_thumbnail_contract");
  expect(() =>
    api().delete(
      "/api/v2/workspaces/:workspaceId/thumbnails/:kind/:id/revisions/:revision",
      () => ({}),
    ),
  ).toThrow("undocumented_thumbnail_route");
});
it("preserves authentication/input validation and rejects malformed successful output", async () => {
  const app = api();
  const url =
    "/api/v2/workspaces/space/thumbnails/native/graphic/revisions/invalid";
  expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
  expect(
    (
      await app.inject({
        method: "GET",
        url,
        headers: { authorization: "Bearer fixture" },
      })
    ).statusCode,
  ).toBe(400);
  const bypass = api();
  bypass.addHook("onRequest", async (_request, reply) =>
    reply.code(200).send({ secret: "hidden" }),
  );
  const response = await bypass.inject({
    url: "/api/v2/workspaces/space/thumbnails/native/graphic/revisions/1",
    headers: { authorization: "Bearer fixture" },
  });
  expect(response.statusCode, response.body).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
});
it("compiles every wire schema", () => {
  for (const name of Object.keys(thumbnailWireDocument.components.schemas))
    expect(thumbnailWireSchema(name)).toBeTypeOf("function");
});

it.each(["mime", "empty", "oversized", "status"])(
  "rejects a malformed binary success (%s) before transmission",
  async (damage) => {
    const app = api();
    app.addHook("onRequest", async (_request, reply) =>
      reply
        .header("cache-control", "private, no-store")
        .header("x-content-type-options", "nosniff")
        .header("cross-origin-resource-policy", "same-origin")
        .type(damage === "mime" ? "text/plain" : "image/png")
        .code(damage === "status" ? 206 : 200)
        .send(
          Buffer.alloc(
            damage === "empty"
              ? 0
              : damage === "oversized"
                ? 8 * 1024 * 1024 + 1
                : 1,
          ),
        ),
    );
    const response = await app.inject({
      url:
        "/api/v2/workspaces/space/thumbnails/native/graphic/revisions/1/poster?key=" +
        "0".repeat(64),
      headers: { authorization: "Bearer fixture" },
    });
    expect(response.statusCode).toBe(503);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(response.json()).toEqual({
      error: { code: "temporarily_unavailable" },
    });
  },
);
