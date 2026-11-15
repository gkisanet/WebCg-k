import {
  contextProjectApiOperations,
  contextProjectApiSchemas,
  playoutSourceCheckpointSchema,
} from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { automationRoutePath } from "../../apps/api/src/automation-contract";
import { registerContextProjectContract } from "../../apps/api/src/context-project-contract";
import { contextProjectOpenApi } from "../../apps/api/src/context-project-openapi";
import { createPool } from "../../apps/api/src/db";
import { PlayoutProjectStore } from "../../apps/api/src/playout-projects";
import {
  contextProjectWireDocument,
  contextProjectWireSchema,
} from "./fixtures/context-project-wire-contract";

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
it("matches eight registered operations and keeps binary/execution routes outside this contract", async () => {
  const app = api();
  await app.ready();
  expect(contextProjectWireDocument).toEqual(contextProjectOpenApi());
  expect(contextProjectApiOperations).toHaveLength(8);
  for (const op of contextProjectApiOperations) {
    expect(
      app.hasRoute({ method: op.method, url: automationRoutePath(op.path) }),
    ).toBe(true);
    const wire =
      contextProjectWireDocument.paths[op.path][op.method.toLowerCase()];
    expect(wire.security).toEqual([{ UserBearer: [] }]);
    expect(wire.responses[op.status]).toBeDefined();
    expect(wire["x-body-limit-bytes"]).toBe(2 * 1024 * 1024);
  }
  expect(
    app.hasRoute({
      method: "GET",
      url: "/api/v2/workspaces/:workspaceId/playout-projects/:projectId/sessions",
    }),
  ).toBe(true);
});
it("rejects missing registrations and unexpected methods on declared surfaces", async () => {
  const missing = api();
  registerContextProjectContract(missing);
  await expect(missing.ready()).rejects.toThrow(
    "unregistered_context_project_contract",
  );
  expect(() => api().post("/api/v2/session", () => ({}))).toThrow(
    "undocumented_context_project_route",
  );
});
it("preserves authentication/input ordering and rejects malformed successful server output", async () => {
  const app = api();
  expect((await app.inject({ url: "/api/v2/session?after=" })).statusCode).toBe(
    401,
  );
  const headers = { authorization: "Bearer fixture" };
  expect(
    (await app.inject({ url: "/api/v2/session?after=", headers })).statusCode,
  ).toBe(400);
  expect(
    (
      await app.inject({
        url: "/api/v2/workspaces/w/playout-projects?limit=101",
        headers,
      })
    ).statusCode,
  ).toBe(400);
  vi.spyOn(PlayoutProjectStore.prototype, "get").mockResolvedValue({
    secret: "hidden",
  } as never);
  const result = await app.inject({
    url: "/api/v2/workspaces/w/playout-projects/p",
    headers,
  });
  expect(result.statusCode).toBe(503);
  expect(result.json()).toEqual({ error: { code: "temporarily_unavailable" } });
});
it("exports concrete field values and rejects invalid input in both the runtime and checked-in wire schema", () => {
  const validate = contextProjectWireSchema("Edit");
  for (const value of [
    "문구",
    "",
    { type: "asset", asset: { id: "image", revision: 1 } },
  ]) {
    const request = {
      expectedRevision: 1,
      edit: {
        kind: "block.input",
        sequenceId: "s",
        blockId: "b",
        fieldId: "f",
        value,
      },
    };
    expect(contextProjectApiSchemas.Edit.safeParse(request).success).toBe(true);
    expect(validate(request), JSON.stringify(validate.errors)).toBe(true);
  }
  const bad = {
    expectedRevision: 1,
    edit: {
      kind: "block.input",
      sequenceId: "s",
      blockId: "b",
      fieldId: "f",
      value: [],
    },
  };
  expect(contextProjectApiSchemas.Edit.safeParse(bad).success).toBe(false);
  expect(validate(bad)).toBe(false);
});

it("describes checkpoint facet-specific cell types without accepting unknown fixed values", () => {
  const validate = contextProjectWireSchema(
    "Project/properties/project/properties/sequences/items/properties/blocks/items/properties/sourceCheckpoint",
  );
  const checkpoint = {
    schemaVersion: 1,
    origin: { workspaceId: "w", cuesheetId: "c", sourceItemId: "i" },
    seed: { cuesheetRevision: 1, itemRevision: 1 },
    acknowledgements: [
      {
        facet: { kind: "title" },
        cell: { state: "value", value: "새 제목" },
        sourceVersion: { cuesheetRevision: 2, itemRevision: 2 },
      },
    ],
  };
  expect(playoutSourceCheckpointSchema.safeParse(checkpoint).success).toBe(
    true,
  );
  expect(validate(checkpoint), JSON.stringify(validate.errors)).toBe(true);
  for (const cell of [{ state: "absent" }, { state: "value", value: 42 }]) {
    const wrong = {
      ...checkpoint,
      acknowledgements: [{ ...checkpoint.acknowledgements[0], cell }],
    };
    expect(playoutSourceCheckpointSchema.safeParse(wrong).success).toBe(false);
    expect(validate(wrong)).toBe(false);
  }
});
