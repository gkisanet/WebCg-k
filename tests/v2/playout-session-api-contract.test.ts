import {
  playoutSessionApiOperations,
  playoutSessionApiSchemas,
} from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { automationRoutePath } from "../../apps/api/src/automation-contract";
import { createPool } from "../../apps/api/src/db";
import { registerPlayoutSessionContract } from "../../apps/api/src/playout-session-contract";
import { playoutSessionOpenApi } from "../../apps/api/src/playout-session-openapi";
import { PlayoutSessionStore } from "../../apps/api/src/playout-sessions";
import { playoutWireJsonSchema } from "../../apps/api/src/playout-wire-json-schema";
import { authoringFixture } from "./fixtures/authoring";
import {
  playoutSessionWireDocument,
  playoutSessionWireSchema,
} from "./fixtures/playout-session-wire-contract";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});
function api(isReady?: () => boolean) {
  const pool = createPool("postgresql://unused:unused@127.0.0.1:1/unused");
  const query = vi
    .spyOn(pool, "query")
    .mockRejectedValue(Error("unexpected_database_access"));
  const app = createApi({
    pool,
    isReady,
    authenticate: async (token) =>
      token === "fixture" ? { id: "actor" } : null,
  });
  cleanup.push(
    () => pool.end(),
    () => app.close(),
  );
  return { app, query };
}
it("holds controller and renderer requests until startup recovery commits", async () => {
  let ready = false;
  const { app, query } = api(() => ready);
  for (const url of [
    "/api/v2/session",
    "/api/v2/playout-renderer/sync",
    "/api/v2/workspaces/space/playout-projects/project/sessions",
  ]) {
    const response = await app.inject({ method: "GET", url });
    expect(response.statusCode, response.body).toBe(503);
    expect(response.json().error.code).toBe("temporarily_unavailable");
  }
  expect(query).not.toHaveBeenCalled();
  ready = true;
  expect(
    (await app.inject({ method: "GET", url: "/api/v2/session" })).statusCode,
  ).toBe(401);
});
it("documents all registered session/preparation/renderer routes, statuses and credential boundaries", async () => {
  const { app, query } = api();
  await app.ready();
  expect(playoutSessionOpenApi()).toEqual(playoutSessionWireDocument);
  expect(playoutSessionApiOperations).toHaveLength(38);
  expect(
    new Set(playoutSessionApiOperations.map((o) => o.operationId)).size,
  ).toBe(38);
  for (const op of playoutSessionApiOperations) {
    expect(
      app.hasRoute({ method: op.method, url: automationRoutePath(op.path) }),
    ).toBe(true);
    const wire =
      playoutSessionWireDocument.paths[op.path][op.method.toLowerCase()];
    expect(wire.security).toEqual(
      op.auth === "bootstrap"
        ? []
        : [{ [op.auth === "user" ? "UserBearer" : "RendererBearer"]: [] }],
    );
    expect(wire.responses[op.status]).toBeDefined();
    if (op.response)
      expect(playoutSessionWireSchema(op.response)).toBeTypeOf("function");
    else
      expect(Object.keys(wire.responses[200].content)).toEqual([
        "application/octet-stream",
        "font/woff2",
      ]);
  }
  expect(query).not.toHaveBeenCalled();
}, 20_000);
it("rejects undocumented and missing routes at startup", async () => {
  const missing = api().app;
  registerPlayoutSessionContract(missing);
  await expect(missing.ready()).rejects.toThrow(
    "unregistered_playout_session_contract",
  );
  expect(() =>
    api().app.get("/api/v2/playout-renderer/hidden", () => ({})),
  ).toThrow("undocumented_playout_session_route");
});
it("preserves authentication before malformed input and validates history without database access", async () => {
  const { app, query } = api();
  const url =
    "/api/v2/workspaces/w/playout-projects/p/sessions/s/commands?limit=26";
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
        url: "/api/v2/playout-renderer/ready",
        payload: {},
      })
    ).statusCode,
  ).toBe(401);
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/api/v2/playout-renderer/ready",
        headers: { authorization: `Bearer ${"x".repeat(32)}` },
        payload: {},
      })
    ).statusCode,
  ).toBe(400);
  expect(query).not.toHaveBeenCalled();
});
it("redacts invalid successful server responses as uncertain 503 outcomes", async () => {
  const { app } = api();
  vi.spyOn(PlayoutSessionStore.prototype, "get").mockResolvedValue({
    leakedSecret: "must-not-escape",
  } as never);
  const response = await app.inject({
    method: "GET",
    url: "/api/v2/workspaces/w/playout-projects/p/sessions/s",
    headers: { authorization: "Bearer fixture" },
  });
  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
});
it("exports a recursive concrete scene schema instead of an untyped transform", () => {
  const check = playoutSessionWireSchema("StaticDocument");
  const scene = structuredClone(authoringFixture().publication.definition.base);
  expect(check(scene), JSON.stringify(check.errors)).toBe(true);
  expect(
    check({ ...scene, elements: [{ type: "group", children: [{}] }] }),
  ).toBe(false);
  expect(check({ ...scene, width: "1920" })).toBe(false);
  expect(check({ ...scene, extra: true })).toBe(false);
});

it("fails export for an unknown transform instead of publishing an untyped response", () => {
  expect(() =>
    playoutWireJsonSchema(
      playoutSessionApiSchemas.ApiError.transform(() => ({})),
      "Unsupported",
    ),
  ).toThrow("Transforms cannot be represented");
});
