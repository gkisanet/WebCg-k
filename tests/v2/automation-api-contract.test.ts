import {
  automationApiOperations,
  automationApiSchemas,
} from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { AutomationStore } from "../../apps/api/src/automation";
import {
  automationRoutePath,
  registerAutomationContract,
  validateAutomationResponse,
} from "../../apps/api/src/automation-contract";
import { automationOpenApi } from "../../apps/api/src/automation-openapi";
import { createPool } from "../../apps/api/src/db";
import {
  automationWireDocument,
  automationWireSchema,
} from "./fixtures/automation-wire-contract";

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
it("exports every registered automation operation with explicit auth, parameters and response schemas", async () => {
  const { app, query } = api();
  await app.ready();
  expect(automationWireDocument).toEqual(automationOpenApi());
  const operations = Object.values(automationWireDocument.paths).flatMap((p) =>
    Object.values(p as object),
  );
  expect(operations).toHaveLength(34);
  expect(new Set(automationApiOperations.map((o) => o.operationId)).size).toBe(
    34,
  );
  for (const op of automationApiOperations) {
    expect(
      app.hasRoute({ method: op.method, url: automationRoutePath(op.path) }),
    ).toBe(true);
    const wire = automationWireDocument.paths[op.path][op.method.toLowerCase()];
    expect(wire.security).toEqual([{ UserBearer: [] }]);
    expect(wire.responses[200].content["application/json"].schema.$ref).toBe(
      `#/components/schemas/${op.response}`,
    );
    expect(
      wire.parameters.some(
        (p: { name: string }) => p.name === "Idempotency-Key",
      ),
    ).toBe(!!op.idempotencyKey);
    expect(automationWireSchema(op.response)).toBeTypeOf("function");
  }
  expect(query).not.toHaveBeenCalled();
});
it("fails startup when an automation route or contract is omitted", async () => {
  const missing = api().app;
  registerAutomationContract(missing);
  await expect(missing.ready()).rejects.toThrow(
    "unregistered_automation_contract",
  );
  const extra = api().app;
  expect(() =>
    extra.get("/api/v2/workspaces/:workspaceId/automation/hidden", () => ({})),
  ).toThrow("undocumented_automation_route");
});
it("validates auth before contract input and rejects malformed queries/keys before database work", async () => {
  const { app, query } = api();
  const path = "/api/v2/workspaces/fixture/automation";
  expect(
    (await app.inject({ method: "GET", url: `${path}/runs?limit=100` }))
      .statusCode,
  ).toBe(401);
  const headers = { authorization: "Bearer fixture" };
  expect(
    (
      await app.inject({
        method: "GET",
        url: `${path}/runs?limit=100`,
        headers,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await app.inject({
        method: "POST",
        url: `${path}/grants/policy/revoke`,
        headers,
        payload: {},
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await app.inject({
        method: "GET",
        url: `${path}/recipes/id?revision=0`,
        headers,
      })
    ).statusCode,
  ).toBe(400);
  expect(query).not.toHaveBeenCalled();
});
it("treats a malformed committed response as uncertain server failure without leaking its payload", async () => {
  const { app } = api();
  vi.spyOn(AutomationStore.prototype, "getRecipe").mockResolvedValue({
    privateField: "must-not-leak",
  } as never);
  const response = await app.inject({
    method: "GET",
    url: "/api/v2/workspaces/fixture/automation/recipes/id?revision=1",
    headers: { authorization: "Bearer fixture" },
  });
  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
  expect(response.body).not.toContain("must-not-leak");
});
it("keeps bounded dynamic HTML values in JSON Schema instead of silently exporting any", () => {
  for (const name of ["StartRun", "Run", "IngestAlert"]) {
    const schema =
      automationWireDocument.components.schemas[name].properties.inputs;
    expect(schema).toMatchObject({
      type: "object",
      maxProperties: 200,
      propertyNames: { minLength: 1, maxLength: 160 },
      additionalProperties: { anyOf: expect.any(Array) },
    });
  }
  const value = JSON.parse(
    '{"__proto__":"preserved","constructor":12,"valid":true}',
  );
  const schema =
    automationWireDocument.components.schemas.StartRun.properties.inputs;
  const validate = automationWireSchema("StartRun/properties/inputs");
  expect(validate(value)).toBe(true);
  expect(validate({ bad: { notAnImage: true } })).toBe(false);
  expect(validate([])).toBe(false);
  expect(
    validate(
      Object.fromEntries(
        Array.from({ length: 201 }, (_, i) => [`field${i}`, "text"]),
      ),
    ),
  ).toBe(false);

  expect(
    schema.additionalProperties.anyOf.some(
      (s: { type: string }) => s.type === "string",
    ),
  ).toBe(true);
  // The response validator itself must fail closed on an absent output policy.
  const op = automationApiOperations.find(
    (o) => o.operationId === "getAutomationOutputGrant",
  );
  if (!op) throw Error("missing operation");
  expect(() => validateAutomationResponse(op, { occupancy: [] })).toThrow(
    "automation_response_contract",
  );
  expect(automationApiSchemas.IngestAlert.shape.inputs.parse(value)).toEqual(
    value,
  );
});
it("documents default pagination and optional retry bodies without making defaults required", () => {
  const base = "/workspaces/{workspaceId}/automation";
  const page = automationWireDocument.paths[`${base}/jobs`].get.parameters.find(
    (p: { name: string }) => p.name === "limit",
  );
  expect(page).toMatchObject({
    required: false,
    schema: { type: "integer", minimum: 1, maximum: 50, default: 20 },
  });
  expect(
    automationWireDocument.paths[`${base}/output-jobs/{id}/retry`].post
      .requestBody.required,
  ).toBe(false);
  expect(
    automationWireDocument.paths[`${base}/runs/{id}/resume`].post.requestBody
      .required,
  ).toBe(true);
});
