import { expect, it } from "vitest";
import {
  jsonBytesWithin,
  storedBytes,
} from "../../apps/api/src/output-preparation-budget";

it("counts exact UTF-8 JSON bytes including escaping, sparse arrays and repeated objects", () => {
  const shared = { text: '한글😀\n\\"\u0000\ud800', omitted: undefined };
  const sparse = [undefined, shared];
  sparse.length = 3;
  for (const value of [
    null,
    true,
    -0,
    1e20,
    { __proto__: null, shared, again: shared, items: sparse },
    JSON.parse('{"__proto__":"kept","constructor":1}'),
    [],
  ]) {
    const exact = Buffer.byteLength(JSON.stringify(value));
    expect(jsonBytesWithin(value, exact)).toBe(exact);
    expect(() => jsonBytesWithin(value, exact - 1)).toThrow(
      "payload_too_large",
    );
  }
});
it("stops at overflow before visiting later data and rejects corrupt size metadata", () => {
  const cycle: unknown[] = [];
  cycle.push(cycle);
  expect(() => jsonBytesWithin(["한".repeat(10000), cycle], 100)).toThrow(
    "payload_too_large",
  );
  expect(() => jsonBytesWithin(cycle, 10000)).toThrow("json_budget_cycle");
  expect(storedBytes("8192", 8192)).toBe(8192);
  expect(() => storedBytes(8193, 8192)).toThrow("payload_too_large");
  for (const value of [null, undefined, -1, 0, NaN, Infinity, 1.5, "invalid"])
    expect(() => storedBytes(value, 8192)).toThrow("stored_size_integrity");
});
