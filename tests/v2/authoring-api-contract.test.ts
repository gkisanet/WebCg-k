import { authoringApiOperations } from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { registerAuthoringContract } from "../../apps/api/src/authoring-contract";
import { authoringOpenApi } from "../../apps/api/src/authoring-openapi";
import { automationRoutePath } from "../../apps/api/src/automation-contract";
import { createPool } from "../../apps/api/src/db";
import { DraftStore } from "../../apps/api/src/drafts";
import { authoringRect, emptyAuthoringDraft } from "./fixtures/authoring";
import {
  authoringWireDocument,
  authoringWireSchema,
} from "./fixtures/authoring-wire-contract";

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
it("documents every native route with exact status, auth and concrete schemas", async () => {
  const app = api();
  await app.ready();
  expect(authoringWireDocument).toEqual(authoringOpenApi());
  expect(authoringApiOperations).toHaveLength(22);
  for (const op of authoringApiOperations) {
    expect(
      app.hasRoute({ method: op.method, url: automationRoutePath(op.path) }),
    ).toBe(true);
    const wire = authoringWireDocument.paths[op.path][op.method.toLowerCase()];
    expect(wire.security).toEqual([{ UserBearer: [] }]);
    expect(wire.responses[op.status]).toBeDefined();
    expect(wire["x-body-limit-bytes"]).toBe(2 * 1024 * 1024);
    expect(authoringWireSchema(op.response)).toBeTypeOf("function");
  }
}, 30000);
it("detects missing and undocumented routes at startup", async () => {
  const missing = api();
  registerAuthoringContract(missing);
  await expect(missing.ready()).rejects.toThrow(
    "unregistered_authoring_contract",
  );
  expect(() =>
    api().get("/api/v2/workspaces/:workspaceId/drafts/hidden", () => ({})),
  ).toThrow("undocumented_authoring_route");
});
it("preserves authentication before validation and rejects bad authenticated inputs", async () => {
  const app = api(),
    url = "/api/v2/workspaces/w/drafts?limit=101";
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
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/api/v2/workspaces/w/drafts/d/inspect",
        headers: { authorization: "Bearer fixture" },
        payload: { revision: 0 },
      })
    ).statusCode,
  ).toBe(400);
});
it("redacts invalid successful server output instead of stripping it", async () => {
  vi.spyOn(DraftStore.prototype, "get").mockResolvedValue({
    secret: "private",
  } as never);
  const result = await api().inject({
    method: "GET",
    url: "/api/v2/workspaces/w/drafts/d",
    headers: { authorization: "Bearer fixture" },
  });
  expect(result.statusCode).toBe(503);
  expect(result.json()).toEqual({ error: { code: "temporarily_unavailable" } });
});
it("rejects malformed recursive scenes through checked-in input JSON Schema", () => {
  const draft = emptyAuthoringDraft("w", "구조 검사");
  draft.scene.elements.push(authoringRect());
  const check = authoringWireSchema("Create");
  expect(check({ draft }), JSON.stringify(check.errors)).toBe(true);
  expect(check({ draft: { ...draft, scene: {} } })).toBe(false);
  expect(
    check({
      draft: {
        ...draft,
        scene: {
          ...draft.scene,
          elements: [{ type: "group", children: [{}] }],
        },
      },
    }),
  ).toBe(false);
  expect(check({ draft, unexpected: "private" })).toBe(false);
});
