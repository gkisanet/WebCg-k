import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import {
  lifecycleApiOperations,
  managedResourceKindSchema,
  resourceLifecycleActionSchema,
} from "@webcg/contracts";

const folder = new URL("../../.local/v2/lifecycle-contract/", import.meta.url);
const actual = new Set<string>();
for (const name of ["resources"]) {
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
const expected = new Set(lifecycleApiOperations.map((op) => op.operationId));
const missing = [...expected].filter((id) => !actual.has(id)),
  extra = [...actual].filter((id) => !expected.has(id));
assert.deepEqual(
  missing,
  [],
  "Run the resource-lifecycle API integration file; every operation needs a successful HTTP sample.",
);
assert.deepEqual(
  extra,
  [],
  "HTTP evidence belongs to a different contract revision.",
);
const variants = JSON.parse(
  await readFile(new URL("resources.json", folder), "utf8"),
) as { variants: string[]; receipts: string[] };
const expectedVariants = lifecycleApiOperations.flatMap((op) =>
  managedResourceKindSchema.options.map((kind) => `${op.operationId}:${kind}`),
);
assert.deepEqual(
  expectedVariants.filter((v) => !variants.variants.includes(v)),
  [],
  "Every operation needs success evidence for every resource kind.",
);
const expectedReceipts = managedResourceKindSchema.options.flatMap((kind) =>
  resourceLifecycleActionSchema.options.map((action) => `${kind}:${action}`),
);
assert.deepEqual(
  expectedReceipts.filter((v) => !variants.receipts.includes(v)),
  [],
  "Every kind/action needs a committed receipt sample.",
);
const evidence = {
  operations: expected.size,
  validatedHttpOperations: actual.size,
  missing,
  kindVariants: expectedVariants.length,
  committedReceiptVariants: expectedReceipts.length,
};
await writeFile(
  new URL("coverage.json", folder),
  `${JSON.stringify(evidence, null, 2)}\n`,
);
console.info(
  `Validated HTTP responses against checked-in OpenAPI: ${actual.size}/${expected.size} operations.`,
);
