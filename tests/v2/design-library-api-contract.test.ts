import {
  designLibraryApiOperations,
  designLibraryApiSchemas,
  graphicBundleSlotKeysSchema,
  programDesignMappingSchema,
} from "@webcg/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../../apps/api/src/app";
import { automationRoutePath } from "../../apps/api/src/automation-contract";
import { createPool } from "../../apps/api/src/db";
import { registerDesignLibraryContract } from "../../apps/api/src/design-library-contract";
import { designLibraryOpenApi } from "../../apps/api/src/design-library-openapi";
import { ProgramDesignStore } from "../../apps/api/src/program-designs";
import {
  designLibraryWireDocument,
  designLibraryWireSchema,
} from "./fixtures/design-library-wire-contract";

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
it("documents all seventeen registered routes and existing 2 MiB limits", async () => {
  const app = api();
  await app.ready();
  expect(designLibraryWireDocument).toEqual(designLibraryOpenApi());
  expect(designLibraryApiOperations).toHaveLength(17);
  for (const op of designLibraryApiOperations) {
    expect(
      app.hasRoute({ method: op.method, url: automationRoutePath(op.path) }),
    ).toBe(true);
    const wire =
      designLibraryWireDocument.paths[op.path][op.method.toLowerCase()];
    expect(wire.security).toEqual([{ UserBearer: [] }]);
    expect(wire["x-body-limit-bytes"]).toBe(2 * 1024 * 1024);
    expect(wire.responses[op.status]).toBeDefined();
  }
});
it("rejects missing routes and new undocumented methods", async () => {
  const app = api();
  registerDesignLibraryContract(app);
  await expect(app.ready()).rejects.toThrow(
    "unregistered_design_library_contract",
  );
  expect(() =>
    api().delete("/api/v2/workspaces/:workspaceId/bundles", () => ({})),
  ).toThrow("undocumented_design_library_route");
});
it("preserves authentication ordering and hides invalid successful output", async () => {
  const app = api();
  const url = "/api/v2/workspaces/w/programs/p/designs/d/releases?limit=101";
  expect((await app.inject({ url })).statusCode).toBe(401);
  const headers = { authorization: "Bearer fixture" };
  expect((await app.inject({ url, headers })).statusCode).toBe(400);
  vi.spyOn(ProgramDesignStore.prototype, "list").mockResolvedValue({
    secret: "hidden",
  } as never);
  const response = await app.inject({
    url: "/api/v2/workspaces/w/programs/p/designs",
    headers,
  });
  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({
    error: { code: "temporarily_unavailable" },
  });
});
it("preserves prototype-named map keys and rejects invalid mapping types in runtime and wire contracts", () => {
  const fieldBindings = JSON.parse('{"__proto__":"headline"}');
  const mapping = {
    key: "title",
    title: "제목",
    graphicId: "g",
    revision: 1,
    fieldBindings,
  };
  expect(
    Object.hasOwn(
      programDesignMappingSchema.parse(mapping).fieldBindings ?? {},
      "__proto__",
    ),
  ).toBe(true);
  const body = { expectedRevision: 1, title: "테마", mappings: [mapping] };
  const wire = designLibraryWireSchema("SaveDesign");
  expect(wire(body), JSON.stringify(wire.errors)).toBe(true);
  Object.defineProperty(fieldBindings, "__proto__", { value: 42 });
  expect(designLibraryApiSchemas.SaveDesign.safeParse(body).success).toBe(
    false,
  );
  expect(wire(body)).toBe(false);
  expect(
    Object.hasOwn(
      graphicBundleSlotKeysSchema.parse(JSON.parse('{"__proto__":"title"}')),
      "__proto__",
    ),
  ).toBe(true);
  const plan = {
    cuesheetId: "c",
    revision: 1,
    design: {
      id: "d",
      programId: "p",
      title: "테마",
      revision: 1,
      mappings: [],
    },
    rows: [],
    sourceIssues: JSON.parse('{"__proto__":"출처 확인"}'),
    itemSourceDesigns: JSON.parse('{"__proto__":null}'),
  };
  expect(designLibraryApiSchemas.Planned.safeParse(plan).success).toBe(true);
  expect(designLibraryWireSchema("Planned")(plan)).toBe(true);
  Object.defineProperty(plan.itemSourceDesigns, "__proto__", { value: 42 });
  expect(designLibraryApiSchemas.Planned.safeParse(plan).success).toBe(false);
  expect(designLibraryWireSchema("Planned")(plan)).toBe(false);
});

it("emits a concrete static document schema rather than a self-reference", () => {
  expect(
    designLibraryWireDocument.components.schemas.StaticDocument.$ref,
  ).toBeUndefined();
  for (const name of Object.keys(designLibraryWireDocument.components.schemas))
    expect(designLibraryWireSchema(name)).toBeTypeOf("function");
});
