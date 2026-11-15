import { cueWorkflowApiOperations } from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { automationRoutePath } from "../../apps/api/src/automation-contract";
import { registerCueWorkflowContract } from "../../apps/api/src/cue-workflow-contract";
import { cueWorkflowOpenApi } from "../../apps/api/src/cue-workflow-openapi";
import { createPool } from "../../apps/api/src/db";
import { PlayoutMonitorStore } from "../../apps/api/src/playout-monitor";
import {
  cueWorkflowWireDocument,
  cueWorkflowWireSchema,
} from "./fixtures/cue-workflow-wire-contract";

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
it("documents all twelve registered routes and existing 2 MiB limits", async () => {
  const app = api();
  await app.ready();
  expect(cueWorkflowWireDocument).toEqual(cueWorkflowOpenApi());
  expect(cueWorkflowApiOperations).toHaveLength(12);
  for (const op of cueWorkflowApiOperations) {
    expect(
      app.hasRoute({ method: op.method, url: automationRoutePath(op.path) }),
    ).toBe(true);
    const wire =
      cueWorkflowWireDocument.paths[op.path][op.method.toLowerCase()];
    expect(wire.security).toEqual([{ UserBearer: [] }]);
    expect(wire["x-body-limit-bytes"]).toBe(2 * 1024 * 1024);
    expect(wire.responses[op.status]).toBeDefined();
  }
});
it("rejects missing routes and new undocumented methods", async () => {
  const app = api();
  registerCueWorkflowContract(app);
  await expect(app.ready()).rejects.toThrow(
    "unregistered_cue_workflow_contract",
  );
  expect(() =>
    api().delete(
      "/api/v2/workspaces/:workspaceId/playout-observations",
      () => ({}),
    ),
  ).toThrow("undocumented_cue_workflow_route");
});
it("preserves authentication ordering and hides invalid successful output", async () => {
  const app = api();
  const url = "/api/v2/workspaces/w/playout-observations?outlet=bad";
  expect((await app.inject({ url })).statusCode).toBe(401);
  const headers = { authorization: "Bearer fixture" };
  expect((await app.inject({ url, headers })).statusCode).toBe(400);
  vi.spyOn(PlayoutMonitorStore.prototype, "list").mockResolvedValue({
    secret: "hidden",
  } as never);
  const response = await app.inject({
    url: "/api/v2/workspaces/w/playout-observations?outlet=1TV",
    headers,
  });
  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
});

it("compiles every wire component without a self-referencing static document", () => {
  expect(
    cueWorkflowWireDocument.components.schemas.StaticDocument.$ref,
  ).toBeUndefined();
  for (const name of Object.keys(cueWorkflowWireDocument.components.schemas))
    expect(cueWorkflowWireSchema(name)).toBeTypeOf("function");
});
