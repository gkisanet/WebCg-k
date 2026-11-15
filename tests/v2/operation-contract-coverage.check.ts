import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { workspaceOperationActions } from "@webcg/contracts";

const folder = new URL("../../.local/v2/operation-contract/", import.meta.url);
const actual = new Set<string>();
const unknown = new Set<string>();
for (const file of await readdir(new URL("actions/", folder))) {
  if (!file.endsWith(".committed.json") && !file.endsWith(".unknown.json"))
    continue;
  const value = JSON.parse(
    await readFile(new URL(`actions/${file}`, folder), "utf8"),
  );
  assert.equal(
    value.status,
    file.endsWith(".committed.json") ? "committed" : "unknown",
  );
  assert.equal(value.validatedHttp, true);
  (value.status === "committed" ? actual : unknown).add(value.action);
}
const expected = new Set(workspaceOperationActions);
const missing = [...expected].filter((action) => !actual.has(action));
const missingUnknown = [...expected].filter((action) => !unknown.has(action));
const extra = [...actual].filter(
  (action) =>
    !expected.has(action as (typeof workspaceOperationActions)[number]),
);
console.info(
  JSON.stringify(
    {
      expected: expected.size,
      committedHttpActions: actual.size,
      missing,
      missingUnknown,
      extra,
    },
    null,
    2,
  ),
);
assert.deepEqual(
  missing,
  [],
  "Every workspace operation action requires a committed HTTP sample from a real write.",
);
assert.deepEqual(extra, []);
assert.deepEqual(
  missingUnknown,
  [],
  "Every action requires an unknown HTTP sample.",
);
const transferModes = new Set<string>();
for (const file of await readdir(new URL("transfers/", folder))) {
  const evidence = JSON.parse(
    await readFile(new URL(`transfers/${file}`, folder), "utf8"),
  );
  assert.equal(evidence.validatedHttp, true);
  if (evidence.status === "committed") transferModes.add(evidence.mode);
}
assert.deepEqual(
  [...transferModes].sort(),
  ["chunk", "manifest"],
  "Both transfer routes require a committed HTTP sample.",
);
const preparationModes = new Set<string>();
for (const file of await readdir(new URL("preparations/", folder))) {
  const evidence = JSON.parse(
    await readFile(new URL(`preparations/${file}`, folder), "utf8"),
  );
  assert.equal(evidence.validatedHttp, true);
  preparationModes.add(evidence.mode);
}
assert.deepEqual(
  [...preparationModes].sort(),
  ["cancel", "get", "start"],
  "All preparation routes require successful HTTP evidence.",
);
await writeFile(
  new URL("coverage.json", folder),
  `${JSON.stringify(
    {
      operations: 6,
      preparationRoutes: [...preparationModes].sort(),
      transferRoutes: [...transferModes].sort(),
      actions: expected.size,
      committedHttpActions: actual.size,
      unknownHttpActions: unknown.size,
      missing,
      missingUnknown,
      extra,
    },
    null,
    2,
  )}\n`,
);
