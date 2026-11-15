/** CPU-only, identical payload/schema semantics. No server/DB/listen/output commands. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { playoutRendererSyncSchema } from "@webcg/contracts";
import { createApi } from "../../apps/api/src/app";
import { createPool } from "../../apps/api/src/db";
import {
  playoutStaticDocumentWireSchema,
  playoutWireJsonSchema,
} from "../../apps/api/src/playout-wire-json-schema";
import { fixtureDatabaseUrl } from "./api/fixture-db";
import { rendererSyncFixture } from "./fixtures/renderer-sync";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = ".local/v2/fastify-followup/serialization";
await mkdir(out, { recursive: true });
const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: async () => null });
const object = playoutRendererSyncSchema.extend({
  directive: playoutRendererSyncSchema.shape.directive.options[2],
});
const schema = JSON.parse(
  JSON.stringify(
    {
      $ref: "#/definitions/Response",
      definitions: {
        Response: playoutWireJsonSchema(object, "Response"),
        StaticDocument: playoutWireJsonSchema(
          playoutStaticDocumentWireSchema,
          "StaticDocument",
        ),
      },
    },
    (key, value: unknown) =>
      key === "$ref" && typeof value === "string"
        ? value.replace("#/components/schemas/", "#/definitions/")
        : value,
  ),
);
let compiled: ((payload: Record<string, unknown>) => string) | undefined;
app.get(
  "/serialization-probe",
  { config: { rendererAuth: true } },
  (_request, reply) => {
    compiled = reply.compileSerializationSchema(schema);
    return { ok: true };
  },
);
try {
  const compilationAt = performance.now();
  const probe = await app.inject("/serialization-probe");
  assert.equal(probe.statusCode, 200, probe.body);
  assert(compiled);
  const compilationMs = performance.now() - compilationAt;
  const results = [];
  for (const cssBytes of [0, 16 * 1024, 128 * 1024]) {
    const { sync } = rendererSyncFixture(cssBytes);
    const expected = JSON.stringify(sync);
    assert.deepEqual(
      JSON.parse(compiled(sync)),
      JSON.parse(expected),
      "Compiled schema changed the payload",
    );
    const repetitions = cssBytes ? 200 : 1000;
    const rounds = [];
    for (const fn of [JSON.stringify, compiled])
      for (let i = 0; i < 20; i++) fn(sync);
    let bytes = 0;
    for (const [label, fn] of [
      ["native", JSON.stringify],
      ["compiled", compiled],
      ["compiled", compiled],
      ["native", JSON.stringify],
    ] as const) {
      const at = performance.now();
      for (let i = 0; i < repetitions; i++) bytes += fn(sync).length;
      rounds.push({
        label,
        msPerResponse: (performance.now() - at) / repetitions,
      });
    }
    assert(bytes > 0);
    results.push({
      cssBytes,
      payloadBytes: Buffer.byteLength(expected),
      repetitions,
      rounds,
    });
  }
  await writeFile(
    `${out}/result.json`,
    JSON.stringify({ compilationMs, results }, null, 2),
  );
  console.info(JSON.stringify({ compilationMs, results }));
} finally {
  await app.close();
  await pool.end();
}
