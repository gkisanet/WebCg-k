import { createHash } from "node:crypto";
import {
  buildPlayoutOutputCandidate,
  createPlayoutOutputSnapshot,
  createPlayoutSequence,
  type GraphicUsage,
  inputKey,
  outPlayoutOutputSnapshot,
  type PlayoutOutputAsset,
  type PlayoutOutputSnapshot,
  type PlayoutProject,
  parsePlayoutOutputPreparation,
  playoutLayoutSchema,
  playoutOutputPreparationPayload,
  playoutOutputSnapshotKey,
  type RenderInput,
  takePlayoutOutputSnapshot,
} from "@webcg/contracts";
import type { AssetFetcher } from "@webcg/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionOutputBuffer } from "../../apps/renderer/src/SessionOutputBuffer";
import { StaticOutputBuffer } from "../../apps/renderer/src/StaticOutputBuffer";
import { authoringFixture } from "./fixtures/authoring";
import { nativeMotionSessionFixture } from "./fixtures/native-motion-session";
import {
  nativePlayoutInput,
  nativePlayoutUsage,
} from "./helpers/native-playout";

const control = vi.hoisted(() => ({
  inputs: [] as RenderInput[],
  reservations: [] as number[],
  gate: null as Promise<void> | null,
  overBudget: false,
  unknownUrl: false,
}));

/** These lifecycle checks simulate Canvas/Runtime. Native pixels require a browser. */
vi.mock("@webcg/scene", async (original) => {
  const scene = await original<typeof import("@webcg/scene")>();
  return {
    ...scene,
    SceneRuntime: class {
      private abort = new AbortController();
      constructor(
        private canvas: FakeCanvas,
        _callback: unknown,
        private options: { fetchAsset: AssetFetcher },
      ) {}
      async render(
        input: RenderInput,
        viewport: { width: number; height: number },
        _camera: unknown,
        options: { reservedPixels: number },
      ) {
        control.inputs.push(structuredClone(input));
        control.reservations.push(options.reservedPixels);
        if (control.gate) await control.gate;
        for (const asset of [
          ...nativePlayoutInput(input).document.fonts,
          ...nativePlayoutInput(input).document.assets,
        ])
          await this.options.fetchAsset(
            control.unknownUrl ? "/not-in-manifest" : asset.url,
            { signal: this.abort.signal },
          );
        this.canvas.content = [
          String(nativePlayoutInput(input).data.values["title-field"]),
        ];
        const pixels = viewport.width * viewport.height;
        return {
          status: "ready",
          key: inputKey(nativePlayoutInput(input)),
          revision: nativePlayoutInput(input).document.revision,
          dataRevision: nativePlayoutInput(input).data.revision,
          images: [],
          diagnostics: [],
          text: [],
          buffers: {
            plannedPeakPixels: control.overBudget
              ? scene.MAX_RENDER_PIXELS
              : pixels,
            peakPixels: pixels,
            livePixels: 0,
          },
          cache: { managedPeakPixels: options.reservedPixels + pixels },
          bitmapPixels: 0,
          width: viewport.width,
          height: viewport.height,
        };
      }
      dispose() {
        this.abort.abort();
      }
    },
  };
});

class FakeObserver {
  records: MutationRecord[] = [];
  private canvas: FakeCanvas | null = null;
  observe(canvas: FakeCanvas) {
    this.canvas = canvas;
    canvas.observers.add(this);
  }
  takeRecords() {
    const result = this.records;
    this.records = [];
    return result;
  }
  disconnect() {
    this.canvas?.observers.delete(this);
  }
}
class FakeCanvas extends EventTarget {
  observers = new Set<FakeObserver>();
  content: string[] = [];
  style = { width: "", height: "" };
  lost = false;
  private size = { width: 0, height: 0 };
  private context = {
    globalCompositeOperation: "source-over",
    isContextLost: () => this.lost,
    getContextAttributes: () => ({ alpha: true }),
    save: () => {},
    restore: () => {},
    resetTransform: () => {},
    drawImage: (source: FakeCanvas) => {
      this.content =
        this.context.globalCompositeOperation === "copy"
          ? [...source.content]
          : [...this.content, ...source.content];
    },
  };
  get width() {
    return this.size.width;
  }
  set width(value: number) {
    this.change("width", value);
  }
  get height() {
    return this.size.height;
  }
  set height(value: number) {
    this.change("height", value);
  }
  private change(key: "width" | "height", value: number) {
    this.size[key] = value;
    this.content = [];
    for (const observer of this.observers)
      observer.records.push({ type: "attributes" } as MutationRecord);
  }
  getContext() {
    return this.context;
  }
}

const bytes = new Uint8Array([1, 2, 3]);
const digest = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
const key = (snapshot: PlayoutOutputSnapshot) =>
  digest(playoutOutputSnapshotKey(snapshot));
const engines: Array<SessionOutputBuffer | StaticOutputBuffer> = [];
function output(profile: "hd" | "uhd" = "hd") {
  const canvas = new FakeCanvas();
  const fetcher = vi.fn<AssetFetcher>(async () => new Response(bytes.slice()));
  const engine = new SessionOutputBuffer(
    canvas as unknown as HTMLCanvasElement,
    {
      profile,
      fetchAsset: fetcher,
    },
  );
  engines.push(engine);
  return { canvas, engine, fetcher };
}
function fixture(profile: "hd" | "uhd" = "hd") {
  const { publication, usage } = authoringFixture();
  for (const family of publication.definition.base.assetFamilies)
    for (const variant of family.variants) variant.sha256 = digest(bytes);
  const item = (name: string, parentId: string | null): GraphicUsage => ({
    ...structuredClone(usage),
    id: name,
    title: name,
    parentId,
    instance: { ...structuredClone(usage.instance), id: name },
    data: { revision: 1, values: { "title-field": name } },
  });
  const items = [
    item("hold", null),
    item("first", "hold"),
    item("next", "hold"),
    item("persistent", null),
  ];
  let nextId = 0;
  const sequence = createPlayoutSequence(
    items,
    playoutLayoutSchema.parse({}),
    () => `generated-${++nextId}`,
  );
  const project: PlayoutProject = {
    schemaVersion: 2,
    id: "project",
    workspaceId: usage.workspaceId,
    programId: null,
    title: "프로젝트",
    revision: 1,
    outlet: "1TV",
    airDate: null,
    status: "preparing",
    createdAt: "2026-10-03T00:00:00.000Z",
    updatedAt: "2026-10-03T00:00:00.000Z",
    source: {
      cuesheetId: usage.cuesheetId,
      title: "큐시트",
      revision: 1,
      capturedAt: "2026-10-03T00:00:00.000Z",
      items,
    },
    sequences: [sequence],
  };
  const blockId = (name: string) => {
    const block = sequence.blocks.find((b) => b.sourceItemId === name);
    if (!block) throw new Error("missing fixture block");
    return block.id;
  };
  let preparationNo = 0;
  const prepare = (name: string) => {
    const candidate = buildPlayoutOutputCandidate(
      project,
      {
        expectedRevision: project.revision,
        sequenceId: sequence.id,
        blockId: blockId(name),
        profile,
      },
      {
        publications: [publication],
        dataAssets: {
          schemaVersion: 1,
          workspaceId: project.workspaceId,
          assets: [],
          assetFamilies: [],
        },
      },
    );
    const assets: PlayoutOutputAsset[] = [];
    for (const { input } of candidate.layers)
      for (const asset of [
        ...nativePlayoutInput(input).document.assets.map((descriptor) => ({
          kind: "image" as const,
          descriptor,
        })),
        ...nativePlayoutInput(input).document.fonts.map((descriptor) => ({
          kind: "font" as const,
          descriptor,
        })),
      ])
        if (!assets.some((existing) => existing.id === asset.descriptor.id))
          assets.push({
            ...asset,
            id: asset.descriptor.id,
            revision: asset.descriptor.revision,
            sha256: digest(bytes),
            byteLength: bytes.byteLength,
          });
    return parsePlayoutOutputPreparation({
      id: `preparation-${++preparationNo}`,
      createdAt: "2026-10-03T00:00:00.000Z",
      status: "candidate",
      candidate,
      assets,
      digest: digest(playoutOutputPreparationPayload({ candidate, assets })),
    });
  };
  const blank = () =>
    createPlayoutOutputSnapshot({
      workspaceId: project.workspaceId,
      projectId: project.id,
      profile,
    });
  const active = (name = "first") =>
    takePlayoutOutputSnapshot(blank(), prepare(name));
  return { project, sequence, blockId, prepare, blank, active };
}
beforeEach(() => {
  vi.stubGlobal("MutationObserver", FakeObserver);
  vi.stubGlobal("document", { createElement: () => new FakeCanvas() });
  control.inputs = [];
  control.reservations = [];
  control.gate = null;
  control.overBudget = false;
  control.unknownUrl = false;
});
afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
  vi.unstubAllGlobals();
});

describe("session frozen output buffer", () => {
  it("rejects motion before static preparation, preserving the already committed forest", async () => {
    const f = fixture(),
      o = output();
    const active = f.active();
    await o.engine.prepare(active, key(active));
    o.engine.commit(key(active));
    control.inputs = [];
    o.fetcher.mockClear();
    const motion = nativeMotionSessionFixture();
    const snapshot = takePlayoutOutputSnapshot(
      createPlayoutOutputSnapshot({
        workspaceId: motion.project.workspaceId,
        projectId: motion.project.id,
        profile: "hd",
      }),
      motion.prepare(),
    );
    expect(await o.engine.prepare(snapshot, key(snapshot))).toMatchObject({
      status: "failed",
      reason: "native_output_buffer_required",
    });
    expect(control.inputs).toEqual([]);
    expect(o.fetcher).not.toHaveBeenCalled();
    expect(o.canvas.content).toEqual(["hold", "first"]);
    expect(o.engine.commit(key(snapshot)).status).toBe("blocked");
  });
  it("rejects a motion candidate in the static candidate buffer before rendering or transport", async () => {
    const canvas = new FakeCanvas();
    const fetcher = vi.fn<AssetFetcher>(
      async () => new Response(bytes.slice()),
    );
    const engine = new StaticOutputBuffer(
      canvas as unknown as HTMLCanvasElement,
      { profile: "hd", fetchAsset: fetcher },
    );
    engines.push(engine);
    expect(
      await engine.prepare(nativeMotionSessionFixture().prepare()),
    ).toMatchObject({
      status: "failed",
      reason: "native_output_buffer_required",
    });
    expect(control.inputs).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
    expect(canvas.content).toEqual([]);
  });
  it("prepares and commits mixed provenance, retained parent and multiple roots in explicit order", async () => {
    const f = fixture(),
      o = output();
    let active = f.active();
    const parent = f.sequence.blocks.find((b) => b.id === f.blockId("hold"));
    if (!parent) throw new Error("missing hold");
    nativePlayoutUsage(parent.usage).data.values["title-field"] = "edited hold";
    nativePlayoutUsage(parent.usage).data.revision++;
    f.project.revision++;
    f.sequence.revision++;
    active = takePlayoutOutputSnapshot(active, f.prepare("next"));
    active = takePlayoutOutputSnapshot(active, f.prepare("persistent"));
    active.paintOrder.reverse();
    const result = await o.engine.prepare(active, key(active));
    expect(result.status).toBe("ready");
    expect(o.canvas.content).toEqual([]);
    expect(
      control.inputs.map(
        (input) => nativePlayoutInput(input).data.values["title-field"],
      ),
    ).toEqual(["persistent", "next", "hold"]);
    expect(o.engine.commit(key(active)).status).toBe("committed");
    expect(o.canvas.content).toEqual(["persistent", "next", "hold"]);
    expect(o.engine.getState().output.receipt).toMatchObject({
      forestKey: key(active),
      workspaceId: active.workspaceId,
      projectId: active.projectId,
      width: 1920,
      height: 1080,
      paintOrder: active.paintOrder,
    });
    expect(o.engine.commit(key(active)).status).toBe("alreadyCommitted");
  });
  it("OUT child restores the frozen parent and explicit blank requires prepare/commit", async () => {
    const f = fixture(),
      o = output(),
      active = f.active();
    await o.engine.prepare(active, key(active));
    o.engine.commit(key(active));
    const parentOnly = outPlayoutOutputSnapshot(active, f.blockId("first"));
    expect((await o.engine.prepare(parentOnly, key(parentOnly))).status).toBe(
      "ready",
    );
    expect(o.canvas.content).toEqual(["hold", "first"]);
    o.engine.commit(key(parentOnly));
    expect(o.canvas.content).toEqual(["hold"]);
    const blank = f.blank();
    expect((await o.engine.prepare(blank, key(blank))).status).toBe("ready");
    expect(o.canvas.content).toEqual(["hold"]);
    o.engine.commit(key(blank));
    expect(o.canvas.content).toEqual([]);
    expect(o.engine.getState().output.receipt?.layers).toEqual([]);
    expect(o.engine.getState().output.receipt?.assets).toEqual([]);
  });
  it("different forest hash rejects before fetch and leaves the committed forest unchanged", async () => {
    const f = fixture(),
      o = output(),
      active = f.active();
    await o.engine.prepare(active, key(active));
    o.engine.commit(key(active));
    o.fetcher.mockClear();
    expect(await o.engine.prepare(f.blank(), key(active))).toMatchObject({
      status: "failed",
      reason: "output_snapshot_digest_mismatch",
    });
    expect(o.fetcher).not.toHaveBeenCalled();
    expect(o.canvas.content).toEqual(["hold", "first"]);
  });
  it("invalid topology, profile and malformed expected hashes reject without rendering", async () => {
    const f = fixture(),
      o = output(),
      active = f.active();
    active.layers.shift();
    active.paintOrder.shift();
    expect((await o.engine.prepare(active, "1".repeat(64))).status).toBe(
      "failed",
    );
    const uhd = fixture("uhd").blank();
    expect(await o.engine.prepare(uhd, key(uhd))).toMatchObject({
      status: "failed",
      reason: "output_profile_mismatch",
    });
    for (const invalid of ["", "not-sha", "A".repeat(64)])
      expect(await o.engine.prepare(f.blank(), invalid)).toMatchObject({
        status: "failed",
        reason: "output_digest_invalid",
      });
    expect(control.inputs).toEqual([]);
  });
  it.each(["hash", "bytes", "http", "manifest"] as const)(
    "asset %s failure leaves PGM unchanged",
    async (kind) => {
      const f = fixture(),
        o = output(),
        active = f.active();
      await o.engine.prepare(active, key(active));
      o.engine.commit(key(active));
      if (kind === "hash")
        o.fetcher.mockImplementation(
          async () => new Response(new Uint8Array([4, 5, 6])),
        );
      if (kind === "bytes")
        o.fetcher.mockImplementation(
          async () => new Response(new Uint8Array([1, 2, 3, 4])),
        );
      if (kind === "http")
        o.fetcher.mockImplementation(
          async () => new Response(null, { status: 401 }),
        );
      if (kind === "manifest") control.unknownUrl = true;
      const next = f.active("next");
      expect((await o.engine.prepare(next, key(next))).status).toBe("failed");
      expect(o.canvas.content).toEqual(["hold", "first"]);
      expect(o.engine.commit(key(next)).status).toBe("blocked");
    },
  );
  it("reserves retained PGM and rejects an excessive layer receipt", async () => {
    const f = fixture(),
      o = output(),
      active = f.active();
    await o.engine.prepare(active, key(active));
    expect(control.reservations[0]).toBe(1920 * 1080 * 3);
    o.engine.commit(key(active));
    control.overBudget = true;
    expect((await o.engine.prepare(active, key(active))).status).toBe("failed");
    expect(control.reservations.at(-1)).toBe(1920 * 1080 * 4);
    expect(o.canvas.content).toEqual(["hold", "first"]);
  });
  it("CUT and disposal fence a late layer completion", async () => {
    const f = fixture(),
      o = output(),
      active = f.active();
    let resume!: () => void;
    control.gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const pending = o.engine.prepare(active, key(active));
    await vi.waitFor(() => expect(control.inputs).toHaveLength(1));
    o.engine.cut();
    resume();
    expect((await pending).status).toBe("superseded");
    expect(o.engine.commit(key(active)).status).toBe("blocked");
    expect(o.canvas.content).toEqual([]);
    o.engine.dispose();
    expect((await o.engine.prepare(active, key(active))).status).toBe(
      "disposed",
    );
  });
  it("external unchanged canvas reset and context loss invalidate the forest", async () => {
    const f = fixture(),
      o = output(),
      active = f.active();
    await o.engine.prepare(active, key(active));
    o.engine.commit(key(active));
    const unchangedWidth = o.canvas.width;
    o.canvas.width = unchangedWidth;
    expect(o.engine.getState().output.status).toBe("invalid");
    expect(o.engine.commit(key(active)).status).toBe("blocked");
    o.engine.cut();
    await o.engine.prepare(active, key(active));
    o.engine.commit(key(active));
    expect(o.canvas.content).toEqual(["hold", "first"]);
    o.canvas.lost = true;
    o.canvas.dispatchEvent(new Event("contextlost"));
    expect(o.engine.getState().output.status).toBe("invalid");
    expect(o.engine.commit(key(active)).status).toBe("blocked");
  });
  it("native UHD output is independent of controller size", async () => {
    const f = fixture("uhd"),
      o = output("uhd"),
      active = f.active();
    expect((await o.engine.prepare(active, key(active))).status).toBe("ready");
    expect(o.canvas.width).toBe(3840);
    expect(o.canvas.height).toBe(2160);
    expect(o.engine.commit(key(active)).status).toBe("committed");
  });
  it("retains the existing candidate prepare/commit receipt interface", async () => {
    const f = fixture(),
      canvas = new FakeCanvas();
    const engine = new StaticOutputBuffer(
      canvas as unknown as HTMLCanvasElement,
      {
        profile: "hd",
        fetchAsset: async () => new Response(bytes.slice()),
      },
    );
    engines.push(engine);
    const candidate = f.prepare("first");
    const result = await engine.prepare(candidate);
    expect(result.status).toBe("ready");
    if (result.status !== "ready") throw new Error("expected candidate");
    expect(result.receipt).toMatchObject({
      preparationId: candidate.id,
      project: candidate.candidate.project,
      sequence: candidate.candidate.sequence,
      targetBlockId: candidate.candidate.targetBlockId,
    });
    expect(engine.commit(candidate.digest).status).toBe("committed");
    expect(canvas.content).toEqual(["hold", "first"]);
  });
});
