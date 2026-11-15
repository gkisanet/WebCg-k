import { catalogApiOperations } from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { automationRoutePath } from "../../apps/api/src/automation-contract";
import { registerCatalogContract } from "../../apps/api/src/catalog-contract";
import { catalogOpenApi } from "../../apps/api/src/catalog-openapi";
import { CatalogStore } from "../../apps/api/src/catalog-resources";
import { createPool } from "../../apps/api/src/db";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import {
  catalogWireDocument,
  catalogWireSchema,
} from "./fixtures/catalog-wire-contract";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});
function api() {
  const pool = createPool("postgresql://unused:unused@127.0.0.1:1/unused");
  const query = vi
    .spyOn(pool, "query")
    .mockRejectedValue(Error("unexpected_database_access"));
  const app = createApi({
    pool,
    authenticate: async (token) =>
      token === "fixture" ? { id: "actor" } : null,
  });
  cleanup.push(
    () => pool.end(),
    () => app.close(),
  );
  return { app, query };
}
it("exports all 17 actual routes with user auth, true statuses, PNG and body limits", async () => {
  const { app, query } = api();
  await app.ready();
  expect(catalogWireDocument).toEqual(catalogOpenApi());
  expect(catalogApiOperations).toHaveLength(17);
  expect(new Set(catalogApiOperations.map((op) => op.operationId)).size).toBe(
    17,
  );
  for (const op of catalogApiOperations) {
    expect(
      app.hasRoute({ method: op.method, url: automationRoutePath(op.path) }),
    ).toBe(true);
    const wire = catalogWireDocument.paths[op.path][op.method.toLowerCase()];
    expect(wire.security).toEqual([{ UserBearer: [] }]);
    expect(wire.responses[op.status]).toBeDefined();
    expect(wire.responses[429]).toBeDefined();
    expect(wire["x-body-limit-bytes"]).toBe(op.bodyLimit ?? 2 * 1024 * 1024);
    if (op.response)
      expect(catalogWireSchema(op.response)).toBeTypeOf("function");
    else
      expect(Object.keys(wire.responses[200].content)).toEqual(["image/png"]);
  }
  expect(query).not.toHaveBeenCalled();
});
it("detects missing and undocumented catalog routes", async () => {
  const missing = api().app;
  registerCatalogContract(missing);
  await expect(missing.ready()).rejects.toThrow(
    "unregistered_catalog_contract",
  );
  expect(() =>
    api().app.get("/api/v2/workspaces/:workspaceId/catalog/hidden", () => ({})),
  ).toThrow("undocumented_catalog_route");
});
it("keeps authentication and grid publication rejection ahead of body interpretation", async () => {
  const { app, query } = api();
  const base = "/api/v2/workspaces/w";
  expect(
    (await app.inject({ method: "GET", url: `${base}/catalog/html?limit=100` }))
      .statusCode,
  ).toBe(401);
  const headers = { authorization: "Bearer fixture" };
  expect(
    (
      await app.inject({
        method: "GET",
        url: `${base}/catalog/html?limit=100`,
        headers,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await app.inject({
        method: "POST",
        url: `${base}/catalog/grid/source/publications`,
        headers,
        payload: {},
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await app.inject({
        method: "POST",
        url: `${base}/catalog/html/source/validations`,
        headers,
        payload: { requestId: "short" },
      })
    ).statusCode,
  ).toBe(400);
  expect(query).not.toHaveBeenCalled();
});
it("does not expose unexpected data from an invalid successful response", async () => {
  const { app } = api();
  vi.spyOn(CatalogStore.prototype, "get").mockResolvedValue({
    secret: "must-not-escape",
  } as never);
  const response = await app.inject({
    method: "GET",
    url: "/api/v2/workspaces/w/catalog/html/source",
    headers: { authorization: "Bearer fixture" },
  });
  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
});
it("gives HTML custom value maps bounded concrete schemas including prototype-like own keys", () => {
  const document = createHtmlDocument();
  document.fields = [];
  document.values = JSON.parse('{"__proto__":"text","constructor":3}');
  const body = {
    id: "html",
    scope: "private",
    value: {
      kind: "html",
      title: "HTML",
      description: "",
      width: document.layout.grid.width,
      height: document.layout.grid.height,
      html: document.html,
      document,
    },
  };
  const check = catalogWireSchema("Create");
  expect(check(body), JSON.stringify(check.errors)).toBe(true);
  expect(
    check({
      ...body,
      value: { ...body.value, document: { ...document, values: [] } },
    }),
  ).toBe(false);
  expect(
    check({
      ...body,
      value: {
        ...body.value,
        document: {
          ...document,
          values: Object.fromEntries(
            Array.from({ length: 201 }, (_, i) => [`k${i}`, "v"]),
          ),
        },
      },
    }),
  ).toBe(false);
  expect(
    check({
      ...body,
      value: { ...body.value, document: { ...document, values: { bad: {} } } },
    }),
  ).toBe(false);
});
