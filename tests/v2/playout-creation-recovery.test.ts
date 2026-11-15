import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  type CreationRequest,
  clearCreation,
  readCreation,
  saveCreation,
} from "../../apps/studio/src/features/playout/creation-recovery";

let values: Map<string, string>;
const request: CreationRequest = {
  action: "playout.create",
  path: "/playout-projects",
  key: "aaca0f23-2dcd-4567-a001-000000000001",
  body: {
    id: "project",
    title: "방송",
    outlet: "1TV",
    cuesheet: { id: "cue", expectedRevision: 2 },
    layout: { unit: "gu", blockGu: 2, gapGu: 1, paddingGu: 1 },
  },
};
beforeEach(() => {
  values = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());
it("isolates recoverable request IDs and keys by account and workspace", () => {
  saveCreation("a", "w", request);
  expect(readCreation("a", "w")).toMatchObject({ ...request, uncertain: true });
  expect(readCreation("b", "w")).toBeNull();
  expect(readCreation("a", "other")).toBeNull();
});
it("an old tab cannot clear a newer operation", () => {
  saveCreation("a", "w", request);
  clearCreation("a", "w", "other-key");
  expect(readCreation("a", "w")?.key).toBe(request.key);
  clearCreation("a", "w", request.key);
  expect(readCreation("a", "w")).toBeNull();
});
it("rejects corrupt and cross-account recovery without discarding it", () => {
  saveCreation("a", "w", request);
  const key = [...values.keys()][0];
  if (!key) throw Error("missing key");
  const value = JSON.parse(values.get(key) ?? "null");
  values.set(key, JSON.stringify({ ...value, owner: "b" }));
  expect(() => readCreation("a", "w")).toThrow();
  expect(values.size).toBe(1);
  values.set(key, "invalid json");
  expect(() => readCreation("a", "w")).toThrow();
});
it("reports storage denial instead of pretending a request was preserved", () => {
  vi.stubGlobal("localStorage", {
    setItem: () => {
      throw Error("quota");
    },
  });
  expect(() => saveCreation("a", "w", request)).toThrow("quota");
});
