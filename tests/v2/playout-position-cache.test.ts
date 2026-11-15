import { createPlayoutOutputSnapshot } from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { PreparedPositionCache } from "../../apps/api/src/playout-position-cache";

const frame = () =>
  createPlayoutOutputSnapshot({
    workspaceId: "w",
    projectId: "p",
    profile: "hd",
  });

describe("validated prepared-position reuse", () => {
  it("reuses the exact content and returns private snapshots", () => {
    const cache = new PreparedPositionCache();
    let builds = 0;
    const build = () => {
      builds++;
      return frame();
    };
    const binding = [
      { revision: 1, document: { title: "original" } },
      "observed-hash",
    ];
    const first = cache.resolve(binding, build);
    first.projectId = "mutated";
    const second = cache.resolve(structuredClone(binding), build);
    expect(builds).toBe(1);
    expect(second.projectId).toBe("p");
    second.projectId = "mutated-again";
    expect(cache.resolve(binding, build).projectId).toBe("p");
  });
  it("revalidates modified content even when document identity and revision are unchanged", () => {
    const cache = new PreparedPositionCache();
    cache.resolve([{ id: "p", revision: 1, title: "original" }], frame);
    expect(() =>
      cache.resolve([{ id: "p", revision: 1, title: "corrupt" }], () => {
        throw Error("integrity");
      }),
    ).toThrow("integrity");
  });
  it("does not keep failures and rebuilds after eviction or an oversized entry", () => {
    const cache = new PreparedPositionCache(1);
    let builds = 0;
    const build = () => {
      builds++;
      return frame();
    };
    cache.resolve(["a"], build);
    cache.resolve(["b"], build);
    cache.resolve(["a"], build);
    expect(builds).toBe(3);
    const tiny = new PreparedPositionCache(2, 1);
    tiny.resolve(["a"], build);
    tiny.resolve(["a"], build);
    expect(builds).toBe(5);
    expect(() =>
      cache.resolve(["bad"], () => {
        throw Error("retry");
      }),
    ).toThrow("retry");
    expect(cache.resolve(["bad"], build)).toEqual(frame());
  });
});
