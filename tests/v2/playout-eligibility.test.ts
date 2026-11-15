import { describe, expect, it } from "vitest";
import { effectiveCapabilities } from "../../packages/contracts/src/access";

describe("job-based playout eligibility", () => {
  it.each(["designer", "operator"])(
    "lets a current %s operate without a stored grant",
    (role) => {
      const stored = ["draft.read", "asset.use"];
      expect(effectiveCapabilities(stored, role)).toEqual([
        ...stored,
        "playout.rehearse",
      ]);
      expect(stored).toEqual(["draft.read", "asset.use"]);
    },
  );
  it.each(["reporter", "producer", "engineer", "other"])(
    "keeps explicit qualification for %s",
    (role) => {
      expect(effectiveCapabilities(["draft.read"], role)).toEqual([
        "draft.read",
      ]);
      expect(
        effectiveCapabilities(["draft.read", "playout.rehearse"], role),
      ).toContain("playout.rehearse");
    },
  );
  it("requires current reading membership and does not duplicate existing grants", () => {
    expect(effectiveCapabilities([], "designer")).toEqual([]);
    expect(
      effectiveCapabilities(["draft.read", "playout.rehearse"], "operator"),
    ).toEqual(["draft.read", "playout.rehearse"]);
  });
});
