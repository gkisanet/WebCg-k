import {
  cuesheetPreparationSchema,
  prepareGraphicPublication,
} from "@webcg/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  PreparationChanged,
  prepareCuesheet,
} from "../../apps/studio/src/connected/cuesheet/prepare-cuesheet";
import type { GraphicApi } from "../../apps/studio/src/services/api";
import { newUsage } from "../../apps/studio/src/services/usage";
import { emptyAuthoringDraft } from "./fixtures/authoring";

const runtime = vi.hoisted(() => ({ render: vi.fn(), dispose: vi.fn() }));
vi.mock("@webcg/scene", () => ({
  SceneRuntime: class {
    render = runtime.render;
    dispose = runtime.dispose;
  },
}));

beforeEach(() => {
  runtime.render.mockReset().mockResolvedValue({ status: "ready", text: [] });
  runtime.dispose.mockClear();
  vi.stubGlobal("location", { origin: "http://localhost" });
  vi.stubGlobal("document", { createElement: () => ({}) });
});
afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const publication = prepareGraphicPublication(
    emptyAuthoringDraft("workspace", "반복 자막"),
    1,
    1,
  );
  const source = cuesheetPreparationSchema.parse({
    workspaceId: "workspace",
    actorId: "editor",
    stamp: "a".repeat(64),
    canUseAssets: true,
    cue: {
      schemaVersion: 1,
      workspaceId: "workspace",
      id: "cue",
      revision: 1,
      title: "같은 게시본의 서로 다른 항목",
      airDate: null,
      programId: null,
    },
    items: Array.from({ length: 3 }, (_, i) =>
      newUsage("cue", "workspace", publication, `item-${i}`, `항목 ${i}`),
    ),
    tasks: [],
  });
  const state = {};
  const request = vi.fn(async (path: string) =>
    path.endsWith("/preparation") ? source : publication,
  );
  const api = {
    workspace: "workspace",
    owner: "editor",
    allowed: () => true,
    session: { snapshot: () => state },
    request,
  } as unknown as GraphicApi;
  const reads = () =>
    request.mock.calls.filter(([path]) => path.startsWith("/publications/"));
  const inspect = () =>
    prepareCuesheet(api, source, new AbortController().signal);
  return { source, publication, request, reads, inspect };
}

it("reads a repeated revision once per inspection while preparing every item anew", async () => {
  const f = fixture();
  expect(await f.inspect()).toMatchObject({ complete: true, ready: 3 });
  expect(f.reads()).toHaveLength(1);
  expect(runtime.render).toHaveBeenCalledTimes(3);
  expect(runtime.dispose).toHaveBeenCalledTimes(3);
  expect(await f.inspect()).toMatchObject({ complete: true, ready: 3 });
  expect(f.reads()).toHaveLength(2);
  expect(runtime.render).toHaveBeenCalledTimes(6);
  expect(
    f.request.mock.calls.filter(([path]) => path.endsWith("/preparation")),
  ).toHaveLength(2);
});

it("does not share a ready result between items using the same publication", async () => {
  const f = fixture();
  runtime.render
    .mockResolvedValueOnce({ status: "ready", text: [] })
    .mockResolvedValueOnce({ status: "error", error: "text_overflow" });
  const result = await f.inspect();
  expect(result).toMatchObject({ complete: false, ready: 2, total: 3 });
  expect(result.issues.find((issue) => issue.id === "item-1")?.reason).toBe(
    "문구 넘침",
  );
  expect(f.reads()).toHaveLength(1);
  expect(runtime.render).toHaveBeenCalledTimes(3);
});

it("rechecks the source stamp before publishing shared reads as ready", async () => {
  const f = fixture();
  f.request.mockImplementation(async (path) =>
    path.endsWith("/preparation")
      ? { ...f.source, stamp: "b".repeat(64) }
      : f.publication,
  );
  await expect(f.inspect()).rejects.toBeInstanceOf(PreparationChanged);
  expect(f.reads()).toHaveLength(1);
});

it("does not retain failed publication reads across inspections", async () => {
  const f = fixture();
  let unavailable = true;
  f.request.mockImplementation(async (path) => {
    if (path.endsWith("/preparation")) return f.source;
    if (unavailable) throw Error("publication unavailable");
    return f.publication;
  });
  expect(await f.inspect()).toMatchObject({ complete: false, ready: 0 });
  expect(f.reads()).toHaveLength(1);
  unavailable = false;
  expect(await f.inspect()).toMatchObject({ complete: true, ready: 3 });
  expect(f.reads()).toHaveLength(2);
});
