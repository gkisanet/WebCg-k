import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { productionApiOperations } from "@webcg/contracts";

const folder = new URL("../../.local/v2/production-contract/", import.meta.url);
const actual = new Set<string>();
const receipts = new Set<string>();
for (const name of ["programs", "cuesheets", "items", "production"]) {
  const evidence = JSON.parse(
    await readFile(new URL(`${name}.json`, folder), "utf8"),
  ) as { operations: unknown; receipts: string[] };
  assert.ok(
    Array.isArray(evidence.operations),
    `missing HTTP contract evidence: ${name}`,
  );
  for (const action of evidence.receipts) receipts.add(action);
  for (const operation of evidence.operations) {
    assert.equal(typeof operation, "string");
    actual.add(operation);
  }
}
const expected = new Set(productionApiOperations.map((op) => op.operationId));
const missing = [...expected].filter((id) => !actual.has(id)),
  extra = [...actual].filter((id) => !expected.has(id));
assert.deepEqual(
  missing,
  [],
  "Run programs, cuesheets, cuesheet-items and production-contract API integration files; every operation needs a successful HTTP sample.",
);
assert.deepEqual(
  extra,
  [],
  "HTTP evidence belongs to a different contract revision.",
);
assert.deepEqual([...receipts].sort(), [
  "cuesheet.append",
  "cuesheet.basic-info",
  "cuesheet.create",
  "cuesheet.duplicate",
  "cuesheet.event.apply",
  "cuesheet.items.save",
  "cuesheet.save",
  "program.create",
  "program.save",
]);
const evidence = {
  receiptActions: [...receipts].sort(),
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
