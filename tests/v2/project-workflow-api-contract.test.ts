import {
  playoutProjectSourceReviewSchema,
  projectWorkflowApiOperations,
} from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { automationRoutePath } from "../../apps/api/src/automation-contract";
import { createPool } from "../../apps/api/src/db";
import { PlayoutSourceStore } from "../../apps/api/src/playout-source";
import { registerProjectWorkflowContract } from "../../apps/api/src/project-workflow-contract";
import { projectWorkflowOpenApi } from "../../apps/api/src/project-workflow-openapi";
import {
  projectWorkflowWireDocument,
  projectWorkflowWireSchema,
} from "./fixtures/project-workflow-wire-contract";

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
it("documents all seven registered workflow routes without duplicating output preparation", async () => {
  const app = api();
  await app.ready();
  expect(projectWorkflowWireDocument).toEqual(projectWorkflowOpenApi());
  expect(projectWorkflowApiOperations).toHaveLength(7);
  for (const op of projectWorkflowApiOperations) {
    expect(
      app.hasRoute({ method: op.method, url: automationRoutePath(op.path) }),
    ).toBe(true);
    const wire =
      projectWorkflowWireDocument.paths[op.path][op.method.toLowerCase()];
    expect(wire.security).toEqual([{ UserBearer: [] }]);
    expect(wire["x-body-limit-bytes"]).toBe(2 * 1024 * 1024);
    expect(wire.responses[op.status]).toBeDefined();
  }
});
it("rejects missing routes and new undocumented methods", async () => {
  const app = api();
  registerProjectWorkflowContract(app);
  await expect(app.ready()).rejects.toThrow(
    "unregistered_project_workflow_contract",
  );
  expect(() =>
    api().delete(
      "/api/v2/workspaces/:workspaceId/rehearsal-operators",
      () => ({}),
    ),
  ).toThrow("undocumented_project_workflow_route");
});
it("preserves authentication ordering and hides invalid successful output", async () => {
  const app = api();
  const url = "/api/v2/workspaces/w/playout-projects/p/source-review";
  expect((await app.inject({ url })).statusCode).toBe(401);
  const headers = { authorization: "Bearer fixture" };
  expect((await app.inject({ url, headers })).statusCode).toBe(400);
  vi.spyOn(PlayoutSourceStore.prototype, "review").mockResolvedValue({
    secret: "hidden",
  } as never);
  const response = await app.inject({ url: `${url}?sequenceId=s`, headers });
  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
});
it("describes facet-dependent comparison cells concretely in runtime and independent wire schemas", () => {
  const row = {
    facet: { kind: "title" },
    baselineVersion: { cuesheetRevision: 1, itemRevision: 1 },
    baseline: { state: "value", value: "이전" },
    source: { state: "value", value: "현재" },
    project: { state: "value", value: "이전" },
    comparison: "source-only",
    requiresDesignReplacement: false,
  };
  const runtime =
    playoutProjectSourceReviewSchema.shape.blocks.element.shape.rows.element;
  const wire = projectWorkflowWireSchema(
    "Review/properties/review/properties/blocks/items/properties/rows/items",
  );
  expect(runtime.safeParse(row).success).toBe(true);
  expect(wire(row), JSON.stringify(wire.errors)).toBe(true);
  for (const source of [{ state: "value", value: 42 }, { state: "absent" }]) {
    expect(runtime.safeParse({ ...row, source }).success).toBe(false);
    expect(wire({ ...row, source })).toBe(false);
  }
});
