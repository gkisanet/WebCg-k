import {
  lifecycleApiOperations,
  managedResourceKindSchema,
} from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { automationRoutePath } from "../../apps/api/src/automation-contract";
import { createPool } from "../../apps/api/src/db";
import { registerLifecycleContract } from "../../apps/api/src/lifecycle-contract";
import { checkedLifecycleStatus } from "../../apps/api/src/lifecycle-integrity";
import { lifecycleOpenApi } from "../../apps/api/src/lifecycle-openapi";
import {
  lifecycleCapabilities,
  ResourceLifecycle,
} from "../../apps/api/src/resource-lifecycle";
import {
  lifecycleWireDocument,
  lifecycleWireSchema,
} from "./fixtures/lifecycle-wire-contract";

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
it("documents all six resource routes and nine capability variants", async () => {
  const app = api();
  await app.ready();
  expect(lifecycleWireDocument).toEqual(lifecycleOpenApi());
  expect(lifecycleApiOperations).toHaveLength(7);
  for (const op of lifecycleApiOperations) {
    expect(
      app.hasRoute({ method: op.method, url: automationRoutePath(op.path) }),
    ).toBe(true);
    const wire = lifecycleWireDocument.paths[op.path][op.method.toLowerCase()];
    expect(wire.security).toEqual([{ UserBearer: [] }]);
    expect(wire.responses[200]).toBeDefined();
    expect(wire["x-body-limit-bytes"]).toBe(2 * 1024 * 1024);
    expect(lifecycleWireSchema(op.response)).toBeTypeOf("function");
  }
  for (const kind of managedResourceKindSchema.options)
    expect(lifecycleWireDocument["x-capabilities-by-kind"][kind]).toEqual(
      lifecycleCapabilities(kind),
    );
});
it("detects missing and undocumented lifecycle routes", async () => {
  const missing = api();
  registerLifecycleContract(missing);
  await expect(missing.ready()).rejects.toThrow(
    "unregistered_lifecycle_contract",
  );
  expect(() =>
    api().get("/api/v2/workspaces/:workspaceId/resources/hidden", () => ({})),
  ).toThrow("undocumented_lifecycle_route");
});
it("preserves authentication before kind/query/body parsing", async () => {
  const app = api(),
    headers = {
      authorization: "Bearer fixture",
      "idempotency-key": "lifecycle-key",
    };
  expect(
    (
      await app.inject({
        method: "GET",
        url: "/api/v2/workspaces/w/resources/unknown/trash",
      })
    ).statusCode,
  ).toBe(401);
  expect(
    (
      await app.inject({
        method: "GET",
        url: "/api/v2/workspaces/w/resources/unknown/trash",
        headers,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await app.inject({
        method: "GET",
        url: "/api/v2/workspaces/w/resources/grid/trash?limit=101",
        headers,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/api/v2/workspaces/w/resources/grid/g/archive",
        headers,
        payload: { expectedRevision: 1 },
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await app.inject({
        method: "GET",
        url: "/api/v2/workspaces/w/resources/grid/operations/auto-purge/lifecycle-key",
        headers,
      })
    ).statusCode,
  ).toBe(400);
});
it("rejects invalid server output without exposing details", async () => {
  vi.spyOn(ResourceLifecycle.prototype, "inspect").mockResolvedValue({
    secret: "private",
  } as never);
  const response = await api().inject({
    method: "GET",
    url: "/api/v2/workspaces/w/resources/grid/g/lifecycle",
    headers: { authorization: "Bearer fixture" },
  });
  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
});
it("bounds lifecycle values and rejects mismatched date/state/identity on stored results", () => {
  const state = {
    kind: "grid" as const,
    id: "grid",
    title: "Guide",
    revision: 1,
    lifecycleRevision: 1,
    archivedAt: "2026-01-01T00:00:00.000Z",
    purgeAfter: "2026-01-31T00:00:00.000Z",
    purgedAt: null,
    blockedReason: null,
  };
  const validate = lifecycleWireSchema("Status");
  expect(validate(state)).toBe(true);
  expect(validate({ ...state, archivedAt: "not-a-date" })).toBe(false);
  expect(
    validate({ ...state, lifecycleRevision: Number.MAX_SAFE_INTEGER + 1 }),
  ).toBe(false);
  expect(checkedLifecycleStatus(state, "grid", "grid", "archive")).toEqual(
    state,
  );
  for (const patch of [
    { id: "other" },
    { kind: "html" },
    { purgeAfter: state.archivedAt },
    { archivedAt: null },
    { lifecycleRevision: 0 },
    { purgedAt: state.archivedAt },
  ])
    expect(() =>
      checkedLifecycleStatus({ ...state, ...patch }, "grid", "grid", "archive"),
    ).toThrow();
});
