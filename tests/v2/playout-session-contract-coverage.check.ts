import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { playoutSessionApiOperations } from "@webcg/contracts";

const folder = new URL(
  "../../.local/v2/playout-session-contract/",
  import.meta.url,
);
const actual = new Set<string>();
for (const name of ["sessions", "preparations"]) {
  const evidence = JSON.parse(
    await readFile(new URL(`${name}.json`, folder), "utf8"),
  ) as { operations: unknown };
  assert.ok(
    Array.isArray(evidence.operations),
    `missing HTTP contract evidence: ${name}`,
  );
  for (const operation of evidence.operations) {
    assert.equal(typeof operation, "string");
    actual.add(operation);
  }
}
const expected = new Set(
  playoutSessionApiOperations.map((op) => op.operationId),
);
const missing = [...expected].filter((id) => !actual.has(id)),
  extra = [...actual].filter((id) => !expected.has(id));
assert.deepEqual(
  missing,
  [],
  "Run both complete session/preparation API integration files; every operation needs a successful HTTP sample.",
);
assert.deepEqual(
  extra,
  [],
  "HTTP evidence belongs to a different contract revision.",
);
const evidence = {
  operations: expected.size,
  validatedHttpOperations: actual.size,
  missing,
};
await writeFile(
  new URL("coverage.json", folder),
  `${JSON.stringify(evidence, null, 2)}\n`,
);
console.info(
  `Validated HTTP responses against checked-in OpenAPI: ${actual.size}/${expected.size} operations.`,
);
