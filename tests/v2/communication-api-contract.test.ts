import { communicationApiOperations } from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { automationRoutePath } from "../../apps/api/src/automation-contract";
import { registerCommunicationContract } from "../../apps/api/src/communication-contract";
import { communicationOpenApi } from "../../apps/api/src/communication-openapi";
import { createPool } from "../../apps/api/src/db";
import {
  communicationWireDocument,
  communicationWireSchema,
} from "./fixtures/communication-wire-contract";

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
it("documents all nineteen registered routes and existing 2 MiB limits", async () => {
  const app = api();
  await app.ready();
  expect(communicationWireDocument).toEqual(communicationOpenApi());
  expect(communicationApiOperations).toHaveLength(19);
  for (const op of communicationApiOperations) {
    expect(
      app.hasRoute({ method: op.method, url: automationRoutePath(op.path) }),
    ).toBe(true);
    const wire =
      communicationWireDocument.paths[op.path][op.method.toLowerCase()];
    expect(wire.security).toEqual([{ UserBearer: [] }]);
    expect(wire["x-body-limit-bytes"]).toBe(2 * 1024 * 1024);
    expect(wire.responses[op.status]).toBeDefined();
  }
});
it("rejects missing routes and new undocumented methods", async () => {
  const app = api();
  registerCommunicationContract(app);
  await expect(app.ready()).rejects.toThrow(
    "unregistered_communication_contract",
  );
  expect(() =>
    api().delete(
      "/api/v2/workspaces/:workspaceId/communication/news",
      () => ({}),
    ),
  ).toThrow("undocumented_communication_route");
});
it("preserves authentication/input validation and rejects malformed successful output", async () => {
  const app = api();
  const url = "/api/v2/workspaces/space/communication/commands";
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
    url: "/api/v2/workspaces/space/communication/news",
    headers: { authorization: "Bearer fixture" },
  });
  expect(response.statusCode, response.body).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
});
it("compiles every wire schema", () => {
  for (const name of Object.keys(communicationWireDocument.components.schemas))
    expect(communicationWireSchema(name)).toBeTypeOf("function");
});

it("does not accept a different action's receipt even when the generic union matches", async () => {
  const app = api();
  app.addHook("onRequest", async (_request, reply) =>
    reply.send({
      status: "committed",
      result: { threadId: "2b6d4692-7715-43b8-b16c-c601fd704a35", revision: 1 },
    }),
  );
  const response = await app.inject({
    url: "/api/v2/workspaces/space/operations/communication.notice.write/key",
    headers: { authorization: "Bearer fixture" },
  });
  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
});
