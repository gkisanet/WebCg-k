import { createHash } from "node:crypto";
import {
  buildPlayoutOutputCandidate,
  createPlayoutSequence,
  createPlayoutSourceCheckpoint,
  type GraphicUsage,
  inputKey,
  type PlayoutOutputAsset,
  type PlayoutOutputPreparation,
  type PlayoutProject,
  parsePlayoutOutputPreparation,
  playoutLayoutSchema,
  playoutOutputPreparationPayload,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  createPlayoutOutputSnapshot,
  cutPlayoutOutputSnapshot,
  outPlayoutOutputSnapshot,
  parsePlayoutOutputSnapshot,
  playoutOutputSnapshotKey,
  takePlayoutOutputSnapshot,
  updatePlayoutOutputSnapshot,
} from "../../packages/contracts/src/playout-session-state";
import { authoringFixture } from "./fixtures/authoring";
import {
  nativePlayoutInput,
  nativePlayoutUsage,
} from "./helpers/native-playout";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("UPDATE fixture missing");
  return value;
}
/** Frozen local synthetic media only; authorization/hash transport is outside these reducers. */
function fixture() {
  const { publication, usage } = authoringFixture();
  const item = (id: string, parentId: string | null): GraphicUsage => ({
    ...structuredClone(usage),
    id,
    parentId,
    title: id,
    instance: { ...structuredClone(usage.instance), id },
    data: { revision: 1, values: { "title-field": id } },
  });
  const items = [
    item("hold", null),
    item("first", "hold"),
    item("detail", "first"),
    item("next", "hold"),
    item("persistent", null),
  ];
  let id = 0;
  const sequence = createPlayoutSequence(
    items,
    playoutLayoutSchema.parse({}),
    () => `generated-${++id}`,
    undefined,
    "프로젝트",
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
  const blockId = (sourceId: string) => {
    const block = project.sequences[0]?.blocks.find(
      (block) => block.sourceItemId === sourceId,
    );
    if (!block) throw Error("fixture block missing");
    return block.id;
  };
  let preparationNo = 0;
  const prepare = (sourceId: string, profile: "hd" | "uhd" = "hd") => {
    const candidate = buildPlayoutOutputCandidate(
      project,
      {
        expectedRevision: project.revision,
        sequenceId: sequence.id,
        blockId: blockId(sourceId),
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
    for (const { input } of candidate.layers) {
      for (const descriptor of nativePlayoutInput(input).document.fonts)
        if (!assets.some((asset) => asset.id === descriptor.id))
          assets.push({
            kind: "font",
            id: descriptor.id,
            revision: descriptor.revision,
            descriptor,
            sha256: "1".repeat(64),
            byteLength: 100,
          });
      for (const descriptor of nativePlayoutInput(input).document.assets)
        if (!assets.some((asset) => asset.id === descriptor.id))
          assets.push({
            kind: "image",
            id: descriptor.id,
            revision: descriptor.revision,
            descriptor,
            sha256:
              nativePlayoutInput(input)
                .document.assetFamilies.flatMap((family) => family.variants)
                .find(
                  (variant) =>
                    variant.asset.id === descriptor.id &&
                    variant.asset.revision === descriptor.revision,
                )?.sha256 ?? "2".repeat(64),
            byteLength: 100,
          });
    }
    return parsePlayoutOutputPreparation({
      id: `preparation-${++preparationNo}`,
      createdAt: "2026-10-03T00:00:00.000Z",
      status: "candidate",
      candidate,
      assets,
      digest: createHash("sha256")
        .update(playoutOutputPreparationPayload({ candidate, assets }))
        .digest("hex"),
    });
  };
  const blank = () =>
    createPlayoutOutputSnapshot({
      workspaceId: project.workspaceId,
      projectId: project.id,
      profile: "hd",
    });
  return { project, blockId, prepare, blank };
}

describe("frozen active output forest", () => {
  it("UPDATE retains active descendants/ancestors/unrelated layers and rejects design/instance/structure changes", () => {
    const f = fixture();
    const active = takePlayoutOutputSnapshot(
      takePlayoutOutputSnapshot(f.blank(), f.prepare("detail")),
      f.prepare("persistent"),
    );
    const target = required(
      required(f.project.sequences[0]).blocks.find(
        (b) => b.id === f.blockId("first"),
      ),
    );
    target.usage = nativePlayoutUsage(target.usage);
    target.usage.data.values["title-field"] = "긴급 문구";
    target.usage.data.revision++;
    target.transitions = {
      in: { kind: "fade", durationMs: 500 },
      out: { kind: "cut" },
    };
    f.project.revision++;
    const prepared = f.prepare("first");
    const updated = updatePlayoutOutputSnapshot(active, prepared);
    expect(updated.paintOrder).toEqual(active.paintOrder);
    expect(updated.layers).toHaveLength(active.layers.length);
    for (const layer of active.layers) {
      const next = required(
        updated.layers.find((l) => l.blockId === layer.blockId),
      );
      if (layer.blockId === target.id) {
        expect(nativePlayoutInput(next.input).data.values["title-field"]).toBe(
          "긴급 문구",
        );
        expect(next.block.transitions).toEqual(layer.block.transitions);
        expect(next.block.startGu).toBe(layer.block.startGu);
      } else expect(next).toEqual(layer);
    }
    expect(
      active.layers.find((l) => l.blockId === target.id)?.input,
    ).not.toEqual(updated.layers.find((l) => l.blockId === target.id)?.input);
    expect(() => updatePlayoutOutputSnapshot(f.blank(), prepared)).toThrow(
      "active_required",
    );
    for (const change of [
      (p: typeof prepared) => {
        const l = required(
          p.candidate.layers.find((l) => l.block.id === target.id),
        );
        nativePlayoutUsage(l.block.usage).instance.definitionRef.revision++;
      },
      (p: typeof prepared) => {
        required(
          p.candidate.layers.find((l) => l.block.id === target.id),
        ).block.trackId = "other-track";
      },
      (p: typeof prepared) => {
        const l = required(
          p.candidate.layers.find((l) => l.block.id === target.id),
        );
        nativePlayoutUsage(l.block.usage).instance.id = "other-instance";
      },
    ]) {
      const invalid = structuredClone(prepared);
      change(invalid);
      expect(() => updatePlayoutOutputSnapshot(active, invalid)).toThrow();
    }
  });

  it("empty output is explicit, scoped and detached from project preparation", () => {
    const f = fixture();
    expect(f.blank()).toEqual({
      workspaceId: f.project.workspaceId,
      projectId: "project",
      profile: "hd",
      paintOrder: [],
      layers: [],
      assets: [],
    });
    expect(f.project.status).toBe("preparing");
  });
  it("TAKE includes only target/ancestors and preserves exact materialization and explicit order", () => {
    const f = fixture();
    const preparation = f.prepare("detail");
    const active = takePlayoutOutputSnapshot(f.blank(), preparation);
    expect(active.paintOrder).toEqual(preparation.candidate.paintOrder);
    expect(active.layers.map((layer) => layer.blockId)).toEqual(
      preparation.candidate.paintOrder,
    );
    expect(nativePlayoutInput(active.layers.at(-1)?.input)).toEqual(
      nativePlayoutInput(preparation.candidate.layers.at(-1)?.input),
    );
    expect(active.assets).toEqual(preparation.assets);
    expect(
      active.layers.every(
        (layer) =>
          layer.preparationId === preparation.id &&
          layer.preparationDigest === preparation.digest,
      ),
    ).toBe(true);
  });
  it("a changed parent in the project does not change currently displayed parent when taking the next child", () => {
    const f = fixture();
    const before = takePlayoutOutputSnapshot(f.blank(), f.prepare("first"));
    const hold = before.layers.find(
      (layer) => layer.blockId === f.blockId("hold"),
    );
    const saved = structuredClone(before);
    const parent = f.project.sequences[0]?.blocks.find(
      (block) => block.sourceItemId === "hold",
    );
    expect(parent).toBeDefined();
    if (!parent) throw Error("fixture parent");
    nativePlayoutUsage(parent.usage).data.values["title-field"] =
      "미반영 부모 수정";
    nativePlayoutUsage(parent.usage).data.revision++;
    parent.usage.revision++;
    parent.revision++;
    f.project.revision++;
    if (f.project.sequences[0]) f.project.sequences[0].revision++;
    const candidate = f.prepare("next");
    expect(
      nativePlayoutInput(
        candidate.candidate.layers.find((layer) => layer.block.id === parent.id)
          ?.input,
      ).data.values["title-field"],
    ).toBe("미반영 부모 수정");
    const after = takePlayoutOutputSnapshot(before, candidate);
    expect(after.layers.find((layer) => layer.blockId === parent.id)).toEqual(
      hold,
    );
    expect(
      nativePlayoutInput(
        after.layers.find((layer) => layer.blockId === parent.id)?.input,
      ).data.values["title-field"],
    ).toBe("hold");
    expect(
      after.layers.some((layer) => layer.blockId === f.blockId("first")),
    ).toBe(false);
    expect(
      after.layers.some((layer) => layer.blockId === f.blockId("next")),
    ).toBe(true);
    expect(before).toEqual(saved);
  });
  it("next sibling replaces previous same-track branch and all its descendants, while preserving hold", () => {
    const f = fixture();
    const before = takePlayoutOutputSnapshot(f.blank(), f.prepare("detail"));
    const next = takePlayoutOutputSnapshot(before, f.prepare("next"));
    expect(new Set(next.paintOrder)).toEqual(
      new Set([f.blockId("hold"), f.blockId("next")]),
    );
  });
  it("re-TAKE explicitly updates selected block and drops its old descendants without updating parent", () => {
    const f = fixture();
    const before = takePlayoutOutputSnapshot(f.blank(), f.prepare("detail"));
    const selected = f.project.sequences[0]?.blocks.find(
      (block) => block.sourceItemId === "first",
    );
    if (!selected) throw Error("fixture selected");
    nativePlayoutUsage(selected.usage).data.values["title-field"] =
      "명시적 재송출";
    nativePlayoutUsage(selected.usage).data.revision++;
    const next = takePlayoutOutputSnapshot(before, f.prepare("first"));
    expect(
      nativePlayoutInput(
        next.layers.find((layer) => layer.blockId === selected.id)?.input,
      ).data.values["title-field"],
    ).toBe("명시적 재송출");
    expect(
      next.layers.some((layer) => layer.blockId === f.blockId("detail")),
    ).toBe(false);
    expect(
      next.layers.find((layer) => layer.blockId === f.blockId("hold")),
    ).toEqual(
      before.layers.find((layer) => layer.blockId === f.blockId("hold")),
    );
  });
  it("an unrelated persistent root survives sibling TAKE and OUT until explicitly retired", () => {
    const f = fixture();
    let active = takePlayoutOutputSnapshot(f.blank(), f.prepare("first"));
    active = takePlayoutOutputSnapshot(active, f.prepare("persistent"));
    const persistent = active.layers.find(
      (layer) => layer.blockId === f.blockId("persistent"),
    );
    active = takePlayoutOutputSnapshot(active, f.prepare("next"));
    expect(
      active.layers.find((layer) => layer.blockId === f.blockId("persistent")),
    ).toEqual(persistent);
    active = outPlayoutOutputSnapshot(active, f.blockId("next"));
    expect(new Set(active.paintOrder)).toEqual(
      new Set([f.blockId("hold"), f.blockId("persistent")]),
    );
    active = takePlayoutOutputSnapshot(active, f.prepare("first"), {
      retireBlockIds: [f.blockId("persistent")],
    });
    expect(
      active.layers.some((layer) => layer.blockId === f.blockId("persistent")),
    ).toBe(false);
  });
  it("different-track sibling remains active instead of being silently removed by a child TAKE", () => {
    const f = fixture();
    const extra = f.project.sequences[0]?.blocks.find(
      (block) => block.sourceItemId === "next",
    );
    const detail = f.project.sequences[0]?.blocks.find(
      (block) => block.sourceItemId === "detail",
    );
    if (!extra || !detail) throw Error("fixture track");
    extra.trackId = detail.trackId;
    const before = takePlayoutOutputSnapshot(f.blank(), f.prepare("first"));
    const active = takePlayoutOutputSnapshot(before, f.prepare("next"));
    expect(new Set(active.paintOrder)).toEqual(
      new Set([f.blockId("hold"), f.blockId("first"), f.blockId("next")]),
    );
  });
  it("OUT of child keeps hold, OUT of parent removes its complete active subtree, and CUT clears the whole project", () => {
    const f = fixture();
    const active = takePlayoutOutputSnapshot(f.blank(), f.prepare("detail"));
    const detailOut = outPlayoutOutputSnapshot(active, f.blockId("detail"));
    expect(new Set(detailOut.paintOrder)).toEqual(
      new Set([f.blockId("hold"), f.blockId("first")]),
    );
    expect(outPlayoutOutputSnapshot(active, f.blockId("hold"))).toEqual(
      f.blank(),
    );
    expect(cutPlayoutOutputSnapshot(active)).toEqual(f.blank());
    expect(active.layers).toHaveLength(3);
  });
  it("explicit final paintOrder controls composition independently of ancestry", () => {
    const f = fixture();
    const preparation = f.prepare("first");
    const order = [...preparation.candidate.paintOrder].reverse();
    const active = takePlayoutOutputSnapshot(f.blank(), preparation, {
      paintOrder: order,
    });
    expect(active.paintOrder).toEqual(order);
    expect(playoutOutputSnapshotKey(active)).not.toBe(
      playoutOutputSnapshotKey(
        takePlayoutOutputSnapshot(f.blank(), preparation),
      ),
    );
  });
  it("snapshot output key ignores GU/source audit revisions but detects values, alpha, identity and manifest hashes", () => {
    const f = fixture();
    const active = takePlayoutOutputSnapshot(f.blank(), f.prepare("first"));
    const copy = structuredClone(active);
    for (const layer of copy.layers) {
      layer.block.startGu += 100;
      layer.block.widthGu += 100;
      layer.projectRevision++;
      layer.sequenceRef.revision++;
      layer.preparationId = "another-preparation";
      layer.preparationDigest = "f".repeat(64);
    }
    expect(playoutOutputSnapshotKey(copy)).toBe(
      playoutOutputSnapshotKey(active),
    );
    const timing = structuredClone(active);
    const timingLayer = timing.layers[0];
    if (!timingLayer) throw Error("layer missing");
    timingLayer.block.transitions = {
      in: { kind: "fade", durationMs: 300 },
      out: { kind: "cut" },
    };
    expect(playoutOutputSnapshotKey(timing)).not.toBe(
      playoutOutputSnapshotKey(active),
    );
    timingLayer.block.transitions.in = { kind: "fade", durationMs: 500 };
    const otherTiming = playoutOutputSnapshotKey(timing);
    timingLayer.block.transitions.in = { kind: "fade", durationMs: 300 };
    expect(playoutOutputSnapshotKey(timing)).not.toBe(otherTiming);
    const alpha = structuredClone(active);
    const alphaLayer = alpha.layers[0];
    if (!alphaLayer) throw Error("fixture ink");
    const alphaElement = nativePlayoutInput(alphaLayer.input).document
      .elements[0];
    if (!alphaElement) throw Error("fixture ink");
    alphaElement.opacity = 0.5;
    alphaLayer.inputKey = inputKey(nativePlayoutInput(alphaLayer.input));
    expect(playoutOutputSnapshotKey(alpha)).not.toBe(
      playoutOutputSnapshotKey(active),
    );
    const values = structuredClone(active);
    const changed = values.layers[0];
    if (!changed) throw Error("fixture values");
    nativePlayoutInput(changed.input).data.values["title-field"] =
      "실제 출력 문구 변경";
    nativePlayoutUsage(changed.block.usage).data.values["title-field"] =
      "실제 출력 문구 변경";
    changed.inputKey = inputKey(nativePlayoutInput(changed.input));
    expect(playoutOutputSnapshotKey(values)).not.toBe(
      playoutOutputSnapshotKey(active),
    );
    const hash = structuredClone(active);
    if (hash.assets[0]) hash.assets[0].sha256 = "f".repeat(64);
    expect(playoutOutputSnapshotKey(hash)).not.toBe(
      playoutOutputSnapshotKey(active),
    );
    expect(
      playoutOutputSnapshotKey({ ...active, projectId: "other-project" }),
    ).not.toBe(playoutOutputSnapshotKey(active));
  });
  it("TAKE and parsed output do not share mutable render inputs, order or assets with their inputs", () => {
    const f = fixture();
    const preparation = f.prepare("first");
    const active = takePlayoutOutputSnapshot(f.blank(), preparation);
    const parsed = parsePlayoutOutputSnapshot(active);
    const key = playoutOutputSnapshotKey(active);
    nativePlayoutInput(
      preparation.candidate.layers[0]?.input,
    ).document.elements.pop();
    preparation.assets.pop();
    nativePlayoutInput(parsed.layers[0]?.input).document.elements.pop();
    parsed.assets.pop();
    parsed.paintOrder.reverse();
    expect(playoutOutputSnapshotKey(active)).toBe(key);
  });
  it("rejects controller-only source acknowledgements in an active output snapshot", () => {
    const f = fixture();
    const active = takePlayoutOutputSnapshot(f.blank(), f.prepare("first"));
    const layers = active.layers.map((layer) => {
      if (
        layer.block.sourceItemId === null ||
        layer.block.sourceItemRevision === null
      )
        throw Error("fixture cue source missing");
      return {
        ...layer,
        block: {
          ...layer.block,
          sourceCheckpoint: createPlayoutSourceCheckpoint(
            {
              workspaceId: active.workspaceId,
              cuesheetId: layer.block.usage.cuesheetId,
              sourceItemId: layer.block.sourceItemId,
            },
            {
              cuesheetRevision: 1,
              itemRevision: layer.block.sourceItemRevision,
            },
          ),
        },
      };
    });
    expect(() => parsePlayoutOutputSnapshot({ ...active, layers })).toThrow();
  });
  it.each([
    "instance",
    "publication-id",
    "publication-revision",
    "sequence",
  ] as const)(
    "identical pixels with a different %s still identify a different execution",
    (identity) => {
      const f = fixture();
      const active = takePlayoutOutputSnapshot(f.blank(), f.prepare("hold"));
      const copy = structuredClone(active);
      const layer = copy.layers[0];
      if (!layer) throw Error("fixture hold");
      if (identity === "instance")
        nativePlayoutUsage(layer.block.usage).instance.id = "new-instance";
      if (identity === "publication-id")
        nativePlayoutUsage(layer.block.usage).instance.definitionRef.id =
          "new-publication";
      if (identity === "publication-revision")
        nativePlayoutUsage(layer.block.usage).instance.definitionRef.revision++;
      if (identity === "sequence") layer.sequenceRef.id = "copied-sequence";
      expect(layer.inputKey).toBe(active.layers[0]?.inputKey);
      expect(playoutOutputSnapshotKey(copy)).not.toBe(
        playoutOutputSnapshotKey(active),
      );
    },
  );
  it("separate active blocks cannot reuse one execution instance ID", () => {
    const f = fixture();
    const active = takePlayoutOutputSnapshot(f.blank(), f.prepare("first"));
    const parent = active.layers[0],
      child = active.layers[1];
    if (!parent || !child) throw Error("fixture hierarchy");
    nativePlayoutUsage(child.block.usage).instance.id = nativePlayoutUsage(
      parent.block.usage,
    ).instance.id;
    expect(() => parsePlayoutOutputSnapshot(active)).toThrow(
      "활성 출력 인스턴스 ID가 중복됩니다.",
    );
  });
  it("a family photo must match the frozen image bytes even when its input key is internally consistent", () => {
    const f = fixture();
    const active = takePlayoutOutputSnapshot(f.blank(), f.prepare("hold"));
    const layer = active.layers[0];
    const variant = nativePlayoutInput(layer?.input).document.assetFamilies[0]
      ?.variants[0];
    if (!layer || !variant) throw Error("fixture family variant");
    expect(parsePlayoutOutputSnapshot(active).assets).toEqual(active.assets);
    variant.sha256 = "3".repeat(64);
    layer.inputKey = inputKey(nativePlayoutInput(layer.input));
    expect(() => parsePlayoutOutputSnapshot(active)).toThrow(
      "사진 변형본의 고정 자산 hash가 manifest와 다릅니다.",
    );
  });
  it("OUT prunes child-only media while retaining shared material for the hold layer", () => {
    const f = fixture();
    const preparation = f.prepare("first");
    const child = preparation.candidate.layers.at(-1);
    const font = preparation.assets.find((asset) => asset.kind === "font");
    if (!child || !font || font.kind !== "font") throw Error("fixture font");
    const extra = {
      ...structuredClone(font),
      id: "child-only-font",
      descriptor: {
        ...font.descriptor,
        id: "child-only-font",
        url: "/child-only.woff2",
      },
      sha256: "3".repeat(64),
    };
    nativePlayoutInput(child.input).document.fonts.push(extra.descriptor);
    preparation.assets.push(extra);
    preparation.digest = createHash("sha256")
      .update(playoutOutputPreparationPayload(preparation))
      .digest("hex");
    const active = takePlayoutOutputSnapshot(f.blank(), preparation);
    expect(active.assets).toContainEqual(extra);
    const parentOnly = outPlayoutOutputSnapshot(active, f.blockId("first"));
    expect(parentOnly.assets).toEqual(f.prepare("hold").assets);
    expect(active.assets).toContainEqual(extra);
  });
  it.each(["workspace", "project", "profile"])(
    "rejects a preparation from a different %s",
    (kind) => {
      const f = fixture();
      const preparation = f.prepare("first", kind === "profile" ? "uhd" : "hd");
      const snapshot = f.blank();
      if (kind === "workspace") snapshot.workspaceId = "another-workspace";
      if (kind === "project") snapshot.projectId = "another-project";
      expect(() => takePlayoutOutputSnapshot(snapshot, preparation)).toThrow();
    },
  );
  it("rejects unknown OUT/retirement targets and duplicate or candidate-conflicting retirements", () => {
    const f = fixture();
    const active = takePlayoutOutputSnapshot(f.blank(), f.prepare("first"));
    expect(() => outPlayoutOutputSnapshot(active, "unknown")).toThrow();
    for (const retireBlockIds of [
      ["unknown"],
      [f.blockId("first"), f.blockId("first")],
      [f.blockId("hold")],
    ])
      expect(() =>
        takePlayoutOutputSnapshot(active, f.prepare("next"), {
          retireBlockIds,
        }),
      ).toThrow();
  });
  it.each([
    { paintOrder: [] },
    { paintOrder: ["unknown"] },
    { paintOrder: ["repeat", "repeat"] },
  ])(
    "rejects incomplete, extra or duplicate paintOrder %j",
    ({ paintOrder }) => {
      const f = fixture();
      expect(() =>
        takePlayoutOutputSnapshot(f.blank(), f.prepare("first"), {
          paintOrder,
        }),
      ).toThrow();
    },
  );
  it("rejects missing parent, duplicate active blocks, stale input keys and incomplete manifests", () => {
    const f = fixture();
    const active = takePlayoutOutputSnapshot(f.blank(), f.prepare("first"));
    const bad: unknown[] = [
      {
        ...active,
        layers: active.layers.slice(1),
        paintOrder: active.paintOrder.slice(1),
      },
      { ...active, layers: [...active.layers, active.layers[0]] },
      { ...active, assets: [] },
      { ...active, approved: true },
    ];
    const key = structuredClone(active);
    if (key.layers[0]) key.layers[0].inputKey = "stale";
    bad.push(key);
    for (const snapshot of bad)
      expect(() => parsePlayoutOutputSnapshot(snapshot)).toThrow();
  });
  it("retaining an existing asset identity with contradictory bytes fails instead of overwriting its manifest", () => {
    const f = fixture();
    const active = takePlayoutOutputSnapshot(f.blank(), f.prepare("first"));
    const next: PlayoutOutputPreparation = f.prepare("next");
    if (next.assets[0]) next.assets[0].sha256 = "e".repeat(64);
    expect(() => takePlayoutOutputSnapshot(active, next)).toThrow();
  });
});
