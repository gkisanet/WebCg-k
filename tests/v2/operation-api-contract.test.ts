import {
  operationPreparationActionSchema,
  workspaceOperationActions,
  workspaceOperationApiOperations,
} from "@webcg/contracts";
import { afterEach, expect, it } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { cachedContextualActions } from "../../apps/api/src/contextual-operation-result";
import { isCachedCuesheetAction } from "../../apps/api/src/cuesheet-operation-result";
import {
  CUESHEET_SCAN_HEAD_BYTES,
  CUESHEET_SCAN_ITEM_BYTES,
} from "../../apps/api/src/cuesheet-result-scan";
import { createPool } from "../../apps/api/src/db";
import { isCachedDesignLibraryAction } from "../../apps/api/src/design-library-operation-result";
import { registerWorkspaceOperationContract } from "../../apps/api/src/operation-contract";
import { workspaceOperationOpenApi } from "../../apps/api/src/operation-openapi";
import { isCachedProjectAction } from "../../apps/api/src/project-operation-result";
import {
  operationWireDocument,
  operationWireSchema,
} from "./fixtures/operation-wire-contract";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
function api(payload?: object) {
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
  if (payload)
    app.addHook("onRequest", async (_request, reply) =>
      reply.code(200).send(payload),
    );
  return app;
}
const url =
  "/api/v2/workspaces/workspace/operations/workspace.create/original-key";
it("publishes six registered routes and all 54 independently compilable action contracts", async () => {
  await api().ready();
  expect(operationWireDocument).toEqual(workspaceOperationOpenApi());
  const contract =
    operationWireDocument.paths[
      "/workspaces/{workspaceId}/operations/{action}/{key}"
    ].get;
  expect(workspaceOperationActions).toHaveLength(54);
  expect(operationPreparationActionSchema.options.slice().sort()).toEqual(
    workspaceOperationActions.filter(isCachedCuesheetAction).sort(),
  );
  expect(workspaceOperationApiOperations).toHaveLength(6);
  for (const op of workspaceOperationApiOperations)
    expect(
      operationWireDocument.paths[op.path][op.method.toLowerCase()].operationId,
    ).toBe(op.operationId);
  expect(
    operationWireDocument.paths[
      "/workspaces/{workspaceId}/operations/{action}/{key}/result"
    ].get["x-cuesheet-transfer-cache"].actions
      .slice()
      .sort(),
  ).toEqual(workspaceOperationActions.filter(isCachedCuesheetAction).sort());
  expect(
    operationWireDocument.paths[
      "/workspaces/{workspaceId}/operations/{action}/{key}/result"
    ].get["x-project-transfer-cache"].actions
      .slice()
      .sort(),
  ).toEqual(workspaceOperationActions.filter(isCachedProjectAction).sort());
  expect(
    operationWireDocument.paths[
      "/workspaces/{workspaceId}/operations/{action}/{key}/result"
    ].get["x-design-library-transfer-cache"].actions
      .slice()
      .sort(),
  ).toEqual(
    workspaceOperationActions.filter(isCachedDesignLibraryAction).sort(),
  );
  expect(
    operationWireDocument.paths[
      "/workspaces/{workspaceId}/operations/{action}/{key}/result"
    ].get["x-contextual-transfer-cache"].actions,
  ).toEqual(cachedContextualActions);
  expect(
    operationWireDocument.paths[
      "/workspaces/{workspaceId}/operations/{action}/{key}/result"
    ].get["x-cuesheet-transfer-cache"].overflowIndex,
  ).toMatchObject({
    maxHeadBytes: CUESHEET_SCAN_HEAD_BYTES,
    maxItemBytes: CUESHEET_SCAN_ITEM_BYTES,
    extraBodyCacheBytes: 0,
    segmented: {
      migration: 59,
      format: "segments-v1",
      maxEntryMetadataBytes: 2 * 1024 * 1024,
      maxParts: 16384,
      fieldBatch: {
        maxFields: 8,
        maxInlineFieldBytes: 128 * 1024,
        maxInlineValuesBytes: 1024 * 1024,
        maxWarmPrefetchBytes: 1024 * 1024,
      },
      maxProjectionBytes: 1024 * 1024,
      stringWindowCodePoints: 262144,
      arrayWindowItems: 1000,
      nativeStringCodePoints: 20000,
      htmlStringCodePoints: 20000000,
    },
  });
  expect(Object.keys(contract["x-action-contracts"])).toEqual(
    workspaceOperationActions,
  );
  for (const name of Object.keys(operationWireDocument.components.schemas))
    expect(operationWireSchema(name)).toBeTypeOf("function");
}, 30000);
it("rejects missing registrations and undocumented sibling routes", async () => {
  const app = api();
  registerWorkspaceOperationContract(app);
  await expect(app.ready()).rejects.toThrow("unregistered_operation_contract");
  expect(() =>
    api().post(
      "/api/v2/workspaces/:workspaceId/operations/:action/:key",
      () => ({}),
    ),
  ).toThrow("undocumented_operation_route");
});
it.each([
  {
    status: "committed",
    action: "membership.job",
    key: "original-key",
    result: { workspaceId: "workspace" },
  },
  {
    status: "committed",
    action: "workspace.create",
    key: "wrong-key",
    result: { workspaceId: "workspace" },
  },
  {
    status: "committed",
    action: "workspace.create",
    key: "original-key",
    result: { secret: "hidden" },
  },
])(
  "redacts valid sibling actions, wrong keys and malformed results: %j",
  async (payload) => {
    const response = await api(payload).inject({
      url,
      headers: { authorization: "Bearer fixture" },
    });
    expect(response.statusCode, response.body).toBe(503);
    expect(response.json()).toEqual({
      error: { code: "temporarily_unavailable" },
    });
  },
);
it("accepts the matching receipt and unknown, and preserves authentication and invalid-action errors", async () => {
  for (const payload of [
    { status: "unknown" },
    {
      status: "committed",
      action: "workspace.create",
      key: "original-key",
      result: { workspaceId: "workspace" },
    },
  ]) {
    const response = await api(payload).inject({
      url,
      headers: { authorization: "Bearer fixture" },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual(payload);
  }
  const app = api();
  expect((await app.inject({ url })).statusCode).toBe(401);
  expect(
    (
      await app.inject({
        url: url.replace("workspace.create", "unsupported.action"),
        headers: { authorization: "Bearer fixture" },
      })
    ).statusCode,
  ).toBe(400);
});

it("binds result-transfer descriptors to the exact lookup identity", async () => {
  const manifest = {
    workspaceId: "workspace",
    action: "workspace.create",
    key: "wrong-key",
    status: "committed",
    encoding: "canonical-json-utf8",
    sha256: "0".repeat(64),
    byteLength: 2,
    chunkBytes: 4 * 1024 * 1024,
  };
  const response = await api(manifest).inject({
    url: `${url}/result`,
    headers: { authorization: "Bearer fixture" },
  });
  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
});
