import {
  cueFieldVersionsSchema,
  newItemSourcesSchema,
  productionApiOperations,
  productionApiSchemas,
} from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { automationRoutePath } from "../../apps/api/src/automation-contract";
import { CuesheetStore } from "../../apps/api/src/cuesheets";
import { createPool } from "../../apps/api/src/db";
import { registerProductionContract } from "../../apps/api/src/production-contract";
import { productionOpenApi } from "../../apps/api/src/production-openapi";
import {
  productionWireDocument,
  productionWireSchema,
} from "./fixtures/production-wire-contract";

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
it("matches all eleven routes and their original request limits", async () => {
  const app = api();
  await app.ready();
  expect(productionWireDocument).toEqual(productionOpenApi());
  expect(productionApiOperations).toHaveLength(11);
  for (const op of productionApiOperations) {
    expect(
      app.hasRoute({ method: op.method, url: automationRoutePath(op.path) }),
    ).toBe(true);
    const wire = productionWireDocument.paths[op.path][op.method.toLowerCase()];
    expect(wire.security).toEqual([{ UserBearer: [] }]);
    expect(wire.responses[op.status]).toBeDefined();
    expect(wire["x-body-limit-bytes"]).toBe(op.bodyLimit ?? 2 * 1024 * 1024);
  }
});
it("rejects missing registrations and undocumented methods", async () => {
  const missing = api();
  registerProductionContract(missing);
  await expect(missing.ready()).rejects.toThrow(
    "unregistered_production_contract",
  );
  expect(() =>
    api().delete("/api/v2/workspaces/:workspaceId/programs", () => ({})),
  ).toThrow("undocumented_production_route");
});
it("preserves authentication/input ordering, body limits and redacted invalid-success failures", async () => {
  const app = api();
  const headers = { authorization: "Bearer fixture" };
  const url = "/api/v2/workspaces/w/cuesheets?limit=101";
  expect((await app.inject({ url })).statusCode).toBe(401);
  expect((await app.inject({ url, headers })).statusCode).toBe(400);
  vi.spyOn(CuesheetStore.prototype, "get").mockResolvedValue({
    secret: "hidden",
  } as never);
  const r = await app.inject({
    url: "/api/v2/workspaces/w/cuesheets/c",
    headers,
  });
  expect(r.statusCode).toBe(503);
  expect(r.json()).toEqual({ error: { code: "temporarily_unavailable" } });
  const large = { title: "x".repeat(2 * 1024 * 1024) };
  expect(
    (
      await app.inject({
        method: "PATCH",
        url: "/api/v2/workspaces/w/cuesheets/c/basic-info",
        headers,
        payload: large,
      })
    ).statusCode,
  ).toBe(413);
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/api/v2/workspaces/w/cuesheets",
        headers: { ...headers, "idempotency-key": "fixture-key" },
        payload: large,
      })
    ).statusCode,
  ).toBe(400);
});
it("preserves own prototype keys and rejects invalid nested revision values in both contracts", () => {
  const versions = JSON.parse(
    '{"__proto__":{"baseline":1,"context":1,"data":{"__proto__":1},"overrides":{}}}',
  );
  expect(
    Object.hasOwn(cueFieldVersionsSchema.parse(versions), "__proto__"),
  ).toBe(true);
  const value = {
    cuesheet: {
      schemaVersion: 1,
      workspaceId: "w",
      id: "c",
      revision: 1,
      title: "표",
      airDate: null,
      programId: null,
      fieldVersions: versions,
    },
    items: [],
  };
  const validate = productionWireSchema("Cuesheet");
  expect(validate(value), JSON.stringify(validate.errors)).toBe(true);
  Object.defineProperty(
    Object.getOwnPropertyDescriptor(versions, "__proto__")?.value.data,
    "__proto__",
    { value: 0 },
  );
  expect(cueFieldVersionsSchema.safeParse(versions).success).toBe(false);
  expect(validate(value)).toBe(false);
  const source = JSON.parse('{"__proto__":"unknown"}');
  expect(Object.hasOwn(newItemSourcesSchema.parse(source), "__proto__")).toBe(
    true,
  );
  const request = {
    id: "c",
    title: "표",
    airDate: null,
    items: [],
    itemDesignSources: source,
  };
  expect(productionApiSchemas.CreateCuesheet.safeParse(request).success).toBe(
    true,
  );
  expect(productionWireSchema("CreateCuesheet")(request)).toBe(true);
  Object.defineProperty(source, "__proto__", { value: 42 });
  expect(productionApiSchemas.CreateCuesheet.safeParse(request).success).toBe(
    false,
  );
  expect(productionWireSchema("CreateCuesheet")(request)).toBe(false);
});
