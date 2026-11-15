import { aiApiOperations } from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { registerAiContract } from "../../apps/api/src/ai-contract";
import { aiOpenApi } from "../../apps/api/src/ai-openapi";
import { createApi } from "../../apps/api/src/app";
import { automationRoutePath } from "../../apps/api/src/automation-contract";
import { createPool } from "../../apps/api/src/db";
import { aiWireDocument, aiWireSchema } from "./fixtures/ai-wire-contract";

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
it("documents all ten registered routes and existing 2 MiB limits", async () => {
  const app = api();
  await app.ready();
  expect(aiWireDocument).toEqual(aiOpenApi());
  expect(aiApiOperations).toHaveLength(13);
  for (const op of aiApiOperations) {
    expect(
      app.hasRoute({ method: op.method, url: automationRoutePath(op.path) }),
    ).toBe(true);
    const wire = aiWireDocument.paths[op.path][op.method.toLowerCase()];
    expect(wire.security).toEqual([{ UserBearer: [] }]);
    expect(wire["x-body-limit-bytes"]).toBe(2 * 1024 * 1024);
    expect(wire.responses[op.status]).toBeDefined();
  }
});
it("rejects missing routes and new undocumented methods", async () => {
  const app = api();
  registerAiContract(app);
  await expect(app.ready()).rejects.toThrow("unregistered_ai_contract");
  expect(() =>
    api().delete("/api/v2/workspaces/:workspaceId/ai/config", () => ({})),
  ).toThrow("undocumented_ai_route");
});
it("preserves authentication/input validation and rejects malformed successful output", async () => {
  const app = api();
  const url = "/api/v2/workspaces/space/ai/cuesheets";
  expect(
    (await app.inject({ method: "POST", url, payload: {} })).statusCode,
  ).toBe(401);
  expect(
    (
      await app.inject({
        method: "POST",
        url,
        headers: { authorization: "Bearer fixture" },
        payload: {},
      })
    ).statusCode,
  ).toBe(400);
  const bypass = api();
  bypass.addHook("onRequest", async (_request, reply) =>
    reply.code(200).send({ secret: "hidden" }),
  );
  const response = await bypass.inject({
    url: "/api/v2/workspaces/space/ai/executions/key",
    headers: { authorization: "Bearer fixture" },
  });
  expect(response.statusCode, response.body).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
});
it("compiles every wire schema", () => {
  for (const name of Object.keys(aiWireDocument.components.schemas))
    expect(aiWireSchema(name)).toBeTypeOf("function");
});
