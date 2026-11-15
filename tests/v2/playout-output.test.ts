import {
  canonicalJson,
  findElement,
  type GraphicPublication,
  type GraphicUsage,
  prepareGraphicPublication,
  RUNTIME_VERSION,
  resolveSceneData,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import type { GraphicDataAssets } from "../../packages/contracts/src/authoring-render";
import {
  createPlayoutSequence,
  type PlayoutBlock,
  type PlayoutProject,
  playoutLayoutSchema,
} from "../../packages/contracts/src/playout";
import {
  buildPlayoutOutputCandidate,
  type PlayoutOutputAsset,
  type PlayoutOutputCandidate,
  type PlayoutOutputProfile,
  type PreparePlayoutOutput,
  parsePlayoutOutputCandidate,
  parsePlayoutOutputPreparation,
  playoutOutputCandidateKey,
  playoutOutputPreparationPayload,
  playoutOutputSettings,
} from "../../packages/contracts/src/playout-output";
import { createPlayoutSourceCheckpoint } from "../../packages/contracts/src/playout-source-review";
import { authoringFixture } from "./fixtures/authoring";
import { staticEditorOverrideFixture } from "./fixtures/static-editor-overrides";
import {
  nativePlayoutInput,
  nativePlayoutUsage,
} from "./helpers/native-playout";

function required<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw Error("missing fixture");
  return value;
}

/** Synthetic local publications only: no authentication, DB, server or user data. */
function fixture(publicationValue?: GraphicPublication) {
  const original = authoringFixture();
  const publication = publicationValue ?? original.publication;
  const usage: GraphicUsage = {
    ...original.usage,
    revision: 3,
    instance: {
      ...nativePlayoutUsage(original.usage).instance,
      revision: 4,
      definitionRef: {
        id: publication.definition.id,
        revision: publication.definition.revision,
      },
    },
    data: { revision: 5, values: {} },
  };
  const source = [
    { ...structuredClone(usage), id: "maintain", title: "유지 배경" },
    {
      ...structuredClone(usage),
      id: "child",
      title: "유지 자막",
      parentId: "maintain",
    },
    {
      ...structuredClone(usage),
      id: "target",
      title: "선택 그래픽",
      parentId: "child",
    },
    { ...structuredClone(usage), id: "unselected", title: "다음 그래픽" },
  ];
  let next = 0;
  const sequence = createPlayoutSequence(
    source,
    playoutLayoutSchema.parse({}),
    () => `playout-${++next}`,
    undefined,
    "저녁 뉴스",
  );
  sequence.revision = 11;
  const project: PlayoutProject = {
    schemaVersion: 2,
    id: "project-a",
    workspaceId: original.usage.workspaceId,
    programId: null,
    title: "저녁 뉴스",
    revision: 7,
    outlet: "1TV",
    airDate: "2026-10-03",
    status: "preparing",
    createdAt: "2026-10-03T00:00:00.000Z",
    updatedAt: "2026-10-03T00:00:00.000Z",
    source: {
      cuesheetId: original.usage.cuesheetId,
      title: "저녁 뉴스 큐시트",
      revision: 6,
      capturedAt: "2026-10-03T00:00:00.000Z",
      items: structuredClone(source),
    },
    sequences: [sequence],
  };
  const block = (sourceId: string): PlayoutBlock =>
    required(sequence.blocks.find((item) => item.sourceItemId === sourceId));
  const request: PreparePlayoutOutput = {
    expectedRevision: project.revision,
    sequenceId: sequence.id,
    blockId: block("target").id,
    profile: "hd",
  };
  const dataAssets: GraphicDataAssets = {
    schemaVersion: 1,
    workspaceId: project.workspaceId,
    assets: [],
    assetFamilies: [],
  };
  const materials = { publications: [publication], dataAssets };
  const build = () => buildPlayoutOutputCandidate(project, request, materials);
  return {
    source,
    publication,
    sequence,
    project,
    request,
    materials,
    block,
    build,
  };
}

function selectedLayer(candidate: PlayoutOutputCandidate) {
  return required(
    candidate.layers.find(
      (layer) => layer.block.id === candidate.targetBlockId,
    ),
  );
}

describe("source review metadata stays outside output materials", () => {
  it("keeps private accepted source values out of the renderer candidate and its digest", () => {
    const f = fixture();
    const before = f.build();
    const target = f.block("target");
    if (target.sourceItemId === null || target.sourceItemRevision === null)
      throw Error("fixture cue source missing");
    const checkpoint = createPlayoutSourceCheckpoint(
      {
        workspaceId: f.project.workspaceId,
        cuesheetId: f.project.source.cuesheetId,
        sourceItemId: target.sourceItemId,
      },
      {
        cuesheetRevision: f.project.source.revision,
        itemRevision: target.sourceItemRevision,
      },
    );
    checkpoint.acknowledgements.push({
      facet: { kind: "data", key: "title-field" },
      cell: { state: "value", value: "이전에 검토한 기자 문구" },
      sourceVersion: { cuesheetRevision: 7, itemRevision: 4 },
    });
    target.sourceCheckpoint = checkpoint;
    const after = f.build();
    expect(playoutOutputCandidateKey(after)).toBe(
      playoutOutputCandidateKey(before),
    );
    for (const layer of after.layers)
      expect(Object.hasOwn(layer.block, "sourceCheckpoint")).toBe(false);
    expect(target.sourceCheckpoint).toEqual(checkpoint);
    expect(f.project.source.items).toEqual(f.source);
    expect(() =>
      parsePlayoutOutputCandidate({
        ...after,
        layers: after.layers.map((layer) => ({
          ...layer,
          block: { ...layer.block, sourceCheckpoint: checkpoint },
        })),
      }),
    ).toThrow();
  });
});

function preparation(candidate: PlayoutOutputCandidate) {
  const assets = new Map<string, PlayoutOutputAsset>();
  for (const { input } of candidate.layers) {
    for (const descriptor of nativePlayoutInput(input).document.assets)
      assets.set(canonicalJson([descriptor.id, descriptor.revision]), {
        kind: "image",
        id: descriptor.id,
        revision: descriptor.revision,
        sha256: "1".repeat(64),
        byteLength: 256,
        descriptor: structuredClone(descriptor),
      });
    for (const descriptor of nativePlayoutInput(input).document.fonts)
      assets.set(canonicalJson([descriptor.id, descriptor.revision]), {
        kind: "font",
        id: descriptor.id,
        revision: descriptor.revision,
        sha256: "2".repeat(64),
        byteLength: 512,
        descriptor: structuredClone(descriptor),
      });
  }
  return {
    id: "preparation-a",
    createdAt: "2026-10-03T00:01:00.000Z",
    status: "candidate" as const,
    digest: "3".repeat(64),
    candidate,
    assets: [...assets.values()],
  };
}

describe("fixed static playout output candidate", () => {
  it("captures the project and selected sequence revisions, includes only the selected block and its explicit parents", () => {
    const f = fixture();
    nativePlayoutUsage(f.block("target").usage).data = {
      revision: 9,
      values: { "title-field": "방송용으로 고정한 문구" },
    };
    required(f.project.source.items[2]).title = "큐시트 이후 수정";
    const before = canonicalJson(f.project);
    const candidate = f.build();
    expect(candidate.project).toEqual({ id: f.project.id, revision: 7 });
    expect(candidate.sequence).toEqual({ id: f.sequence.id, revision: 11 });
    expect(candidate.layers.map((layer) => layer.block.sourceItemId)).toEqual([
      "maintain",
      "child",
      "target",
    ]);
    expect(candidate.paintOrder).toEqual(
      ["maintain", "child", "target"].map((id) => f.block(id).id),
    );
    expect(nativePlayoutInput(selectedLayer(candidate).input).data).toEqual({
      revision: 9,
      values: { "title-field": "방송용으로 고정한 문구" },
    });
    expect(selectedLayer(candidate).block.usage.title).toBe("선택 그래픽");
    expect(canonicalJson(f.project)).toBe(before);
    expect(candidate).not.toHaveProperty("applied");
    expect(candidate).not.toHaveProperty("onAir");
    expect(candidate).not.toHaveProperty("rendererReady");
  });

  it("uses the explicit track stacking order rather than block-array order or ancestor order", () => {
    const f = fixture();
    f.sequence.blocks.reverse();
    f.sequence.tracks.reverse();
    const candidate = f.build();
    expect(candidate.paintOrder).toEqual(
      ["target", "child", "maintain"].map((id) => f.block(id).id),
    );
    expect(candidate.layers.map((layer) => layer.block.id)).toEqual(
      candidate.paintOrder,
    );
  });

  it("retains 2 GU placement independently of output resolution and never infers elapsed milliseconds", () => {
    const f = fixture();
    for (const block of f.sequence.blocks) block.startGu += 120;
    const hd = f.build();
    f.request.profile = "uhd";
    const uhd = f.build();
    expect(selectedLayer(hd).block.widthGu).toBe(2);
    expect(selectedLayer(hd).block.startGu).toBeGreaterThanOrEqual(120);
    expect(uhd.layers.map((layer) => layer.block)).toEqual(
      hd.layers.map((layer) => layer.block),
    );
    expect(
      hd.layers.every((layer) => nativePlayoutInput(layer.input).timeMs === 0),
    ).toBe(true);
    expect(
      uhd.layers.every((layer) => nativePlayoutInput(layer.input).timeMs === 0),
    ).toBe(true);
    expect(hd.output).toEqual({
      width: 1920,
      height: 1080,
      imageQuality: "strict",
    });
    expect(uhd.output).toEqual({
      width: 3840,
      height: 2160,
      imageQuality: "strict",
    });
    expect(playoutOutputCandidateKey(hd)).not.toBe(
      playoutOutputCandidateKey(uhd),
    );
  });

  it("materializes field text, fixed photos and public native overrides without rewriting the publication", () => {
    const f = fixture();
    const target = f.block("target");
    nativePlayoutUsage(target.usage).data = {
      revision: 10,
      values: {
        "title-field": "긴급 현장 소식",
        "photo-field": {
          type: "asset",
          asset: { id: "field-photo", revision: 3 },
        },
      },
    };
    nativePlayoutUsage(target.usage).instance.overrides = {
      "title-color": "#ff3300",
      "title-size": 56,
    };
    f.materials.dataAssets.assets = [
      { id: "field-photo", revision: 3, url: "/synthetic-field-photo.png" },
      { id: "unrelated-photo", revision: 1, url: "/unused.png" },
    ];
    const fixedPublication = canonicalJson(f.publication);
    const layer = selectedLayer(f.build());
    const scene = resolveSceneData(nativePlayoutInput(layer.input));
    expect(scene.text.get("title")).toBe("긴급 현장 소식");
    expect(
      findElement(nativePlayoutInput(layer.input).document.elements, "title"),
    ).toMatchObject({
      color: "#ff3300",
      fontSize: 56,
    });
    expect(scene.images.get("photo")).toEqual({
      type: "asset",
      asset: { id: "field-photo", revision: 3 },
    });
    expect(nativePlayoutInput(layer.input).document.assets).toContainEqual({
      id: "field-photo",
      revision: 3,
      url: "/synthetic-field-photo.png",
    });
    expect(
      nativePlayoutInput(layer.input).document.assets.some(
        (asset) => asset.id === "unrelated-photo",
      ),
    ).toBe(false);
    expect(canonicalJson(f.publication)).toBe(fixedPublication);
  });

  it("uses static-editor item corrections and the actual native font descriptors in the output input", () => {
    const { draft, source } = staticEditorOverrideFixture();
    const publication = prepareGraphicPublication(draft, 1, 1);
    const f = fixture(publication);
    nativePlayoutUsage(f.block("target").usage).instance.editorOverrides = {
      "name.fontFamily": "gowun",
      "name.fontWeight": 400,
      "name.letterSpacing": 18,
      "name.align": "right",
      "photo.imageAdjust": { brightness: -5, contrast: 15, saturation: -25 },
    };
    nativePlayoutUsage(f.block("target").usage).data = {
      revision: 8,
      values: { headline: "현장 기자" },
    };
    const fixed = canonicalJson({ publication, source });
    const input = nativePlayoutInput(selectedLayer(f.build()).input);
    expect(
      findElement(nativePlayoutInput(input).document.elements, "name"),
    ).toMatchObject({
      font: { id: "gowun-400", revision: 1 },
      align: "right",
      appearance: { text: { trackingPercent: 18 } },
    });
    expect(resolveSceneData(input).text.get("name")).toBe("현장 기자");
    expect(nativePlayoutInput(input).document.fonts).toContainEqual(
      required(
        publication.definition.base.fonts.find(
          (font) => font.id === "gowun-400",
        ),
      ),
    );
    expect(
      findElement(nativePlayoutInput(input).document.elements, "photo"),
    ).toMatchObject({
      appearance: {
        imageAdjust: { brightness: -5, contrast: 15, saturation: -25 },
      },
    });
    expect(canonicalJson({ publication, source })).toBe(fixed);
  });

  it("detaches candidate blocks, data, scene, assets and font descriptors from all source objects", () => {
    const f = fixture();
    const candidate = f.build();
    const captured = playoutOutputCandidateKey(candidate);
    f.source[2] = { ...required(f.source[2]), title: "기자가 나중에 고침" };
    f.project.source.revision++;
    f.project.revision++;
    f.sequence.revision++;
    nativePlayoutUsage(f.block("target").usage).data.values["title-field"] =
      "프로젝트가 나중에 고침";
    f.block("target").startGu++;
    required(f.publication.definition.base.assets[0]).url = "/changed.png";
    required(f.publication.definition.base.fonts[0]).url = "/changed.woff2";
    expect(playoutOutputCandidateKey(candidate)).toBe(captured);
    const sourceAfter = canonicalJson({
      project: f.project,
      publication: f.publication,
    });
    const layer = selectedLayer(candidate);
    nativePlayoutUsage(layer.block.usage).data.values["title-field"] =
      "후보 자체 편집";
    nativePlayoutInput(layer.input).data.values["title-field"] =
      "후보 입력 자체 편집";
    required(nativePlayoutInput(layer.input).document.assets[0]).url =
      "/candidate.png";
    required(nativePlayoutInput(layer.input).document.fonts[0]).url =
      "/candidate.woff2";
    expect(
      canonicalJson({ project: f.project, publication: f.publication }),
    ).toBe(sourceAfter);
  });

  it.each([
    [
      "stale project",
      (f: ReturnType<typeof fixture>) => {
        f.request.expectedRevision--;
      },
      "revision_conflict",
    ],
    [
      "unknown sequence",
      (f: ReturnType<typeof fixture>) => {
        f.request.sequenceId = "missing";
      },
      "timeline_invalid",
    ],
    [
      "unknown block",
      (f: ReturnType<typeof fixture>) => {
        f.request.blockId = "missing";
      },
      "timeline_invalid",
    ],
    [
      "other-workspace manifest",
      (f: ReturnType<typeof fixture>) => {
        f.materials.dataAssets.workspaceId = "other";
      },
      "workspace_mismatch",
    ],
    [
      "other-workspace publication",
      (f: ReturnType<typeof fixture>) => {
        f.publication.workspaceId = "other";
      },
      "workspace_mismatch",
    ],
    [
      "other-workspace block",
      (f: ReturnType<typeof fixture>) => {
        f.block("target").usage.workspaceId = "other";
        const origin = f.block("target").sourceOrigin;
        if (origin) origin.workspaceId = "other";
      },
      "workspace_mismatch",
    ],
    [
      "other-cuesheet block",
      (f: ReturnType<typeof fixture>) => {
        f.block("target").usage.cuesheetId = "other";
        const origin = f.block("target").sourceOrigin;
        if (origin?.kind === "cue") origin.cuesheetId = "other";
      },
      "workspace_mismatch",
    ],
    [
      "missing fixed publication",
      (f: ReturnType<typeof fixture>) => {
        f.materials.publications = [];
      },
      "publication_missing",
    ],
    [
      "later publication revision",
      (f: ReturnType<typeof fixture>) => {
        f.publication.definition.revision++;
      },
      "publication_missing",
    ],
    [
      "ambiguous publication",
      (f: ReturnType<typeof fixture>) => {
        f.materials.publications.push(structuredClone(f.publication));
      },
      "publication_ambiguous",
    ],
    [
      "missing parent",
      (f: ReturnType<typeof fixture>) => {
        f.block("target").parentBlockId = "missing";
        f.block("target").usage.parentId = "missing";
      },
      "timeline_parent",
    ],
    [
      "uncontained child",
      (f: ReturnType<typeof fixture>) => {
        f.block("target").startGu = 100;
      },
      "timeline_parent_range",
    ],
    [
      "step graphic",
      (f: ReturnType<typeof fixture>) => {
        f.block("target").steps = [{ id: "show", label: "표시" }];
      },
      "playout_output_static_only",
    ],
  ])(
    "blocks %s without altering the supplied project",
    (_label, mutate, error) => {
      const f = fixture();
      mutate(f);
      const before = canonicalJson(f.project);
      expect(f.build).toThrow(error);
      expect(canonicalJson(f.project)).toBe(before);
    },
  );

  it.each([undefined, "", "　 \n"])(
    "blocks an absent or blank required text value %j without inventing a default",
    (value) => {
      const { draft } = authoringFixture();
      const field = required(
        draft.scene.fields.find((field) => field.id === "title-field"),
      );
      field.required = true;
      delete field.default;
      const f = fixture(prepareGraphicPublication(draft, 1, 1));
      for (const block of f.sequence.blocks) {
        nativePlayoutUsage(block.usage).data.values["title-field"] =
          "준비한 유지 문구";
      }
      if (value !== undefined)
        nativePlayoutUsage(f.block("target").usage).data.values["title-field"] =
          value;
      else
        delete nativePlayoutUsage(f.block("target").usage).data.values[
          "title-field"
        ];
      expect(f.build).toThrow(/field_required: title-field/);
    },
  );

  it("blocks unavailable field photos instead of omitting them or inventing a source", () => {
    const f = fixture();
    nativePlayoutUsage(f.block("target").usage).data.values["photo-field"] = {
      type: "asset",
      asset: { id: "unavailable-photo", revision: 7 },
    };
    expect(f.build).toThrow(/data_asset_missing_or_conflicting_revision/);
    f.materials.dataAssets.assets.push({
      id: "unavailable-photo",
      revision: 6,
      url: "/older.png",
    });
    expect(f.build).toThrow(/data_asset_missing_or_conflicting_revision/);
    f.materials.dataAssets.assets[0] = {
      id: "unavailable-photo",
      revision: 7,
      url: "/fixed.png",
    };
    expect(() => f.build()).not.toThrow();
  });

  it.each(["hd", "uhd"] as const)(
    "returns detached strict %s settings and rejects browser-sized or unknown profiles",
    (profile) => {
      const first = playoutOutputSettings(profile);
      first.width = 640;
      expect(playoutOutputSettings(profile)).toEqual(
        profile === "hd"
          ? { width: 1920, height: 1080, imageQuality: "strict" }
          : { width: 3840, height: 2160, imageQuality: "strict" },
      );
      expect(() =>
        playoutOutputSettings("auto" as PlayoutOutputProfile),
      ).toThrow();
      const f = fixture();
      expect(() =>
        buildPlayoutOutputCandidate(
          f.project,
          { ...f.request, width: 640 },
          f.materials,
        ),
      ).toThrow();
    },
  );

  it.each([
    [
      "extra unrelated layer",
      (candidate: PlayoutOutputCandidate) => {
        const extra = structuredClone(required(candidate.layers[0]));
        extra.block.id = "extra";
        extra.block.usage.id = "extra";
        candidate.layers.push(extra);
        candidate.paintOrder.push("extra");
      },
    ],
    [
      "duplicate layer",
      (candidate: PlayoutOutputCandidate) => {
        candidate.layers.push(structuredClone(required(candidate.layers[0])));
        candidate.paintOrder.push(required(candidate.layers[0]).block.id);
      },
    ],
    [
      "duplicate paint id",
      (candidate: PlayoutOutputCandidate) => {
        candidate.paintOrder[1] = required(candidate.paintOrder[0]);
      },
    ],
    [
      "missing paint id",
      (candidate: PlayoutOutputCandidate) => {
        candidate.paintOrder.pop();
      },
    ],
    [
      "unknown paint id",
      (candidate: PlayoutOutputCandidate) => {
        candidate.paintOrder[0] = "missing";
      },
    ],
    [
      "missing selected block",
      (candidate: PlayoutOutputCandidate) => {
        candidate.targetBlockId = "missing";
      },
    ],
    [
      "missing selected parent",
      (candidate: PlayoutOutputCandidate) => {
        selectedLayer(candidate).block.parentBlockId = "missing";
        selectedLayer(candidate).block.usage.parentId = "missing";
      },
    ],
    [
      "cyclic parents",
      (candidate: PlayoutOutputCandidate) => {
        const root = required(candidate.layers[0]);
        root.block.parentBlockId = candidate.targetBlockId;
        root.block.usage.parentId = candidate.targetBlockId;
      },
    ],
    [
      "changed block identity",
      (candidate: PlayoutOutputCandidate) => {
        selectedLayer(candidate).block.usage.id = "other";
      },
    ],
    [
      "other workspace",
      (candidate: PlayoutOutputCandidate) => {
        selectedLayer(candidate).block.usage.workspaceId = "other";
      },
    ],
    [
      "mismatched field data",
      (candidate: PlayoutOutputCandidate) => {
        nativePlayoutInput(selectedLayer(candidate).input).data.values[
          "title-field"
        ] = "후보 밖 수정";
      },
    ],
    [
      "mismatched runtime",
      (candidate: PlayoutOutputCandidate) => {
        Object.assign(nativePlayoutInput(selectedLayer(candidate).input), {
          runtimeVersion: `${RUNTIME_VERSION}-other`,
        });
      },
    ],
    [
      "nonzero elapsed time",
      (candidate: PlayoutOutputCandidate) => {
        Object.assign(nativePlayoutInput(selectedLayer(candidate).input), {
          timeMs: 1000,
        });
      },
    ],
    [
      "changed parent section",
      (candidate: PlayoutOutputCandidate) => {
        selectedLayer(candidate).block.sourceSectionId = "other-section";
      },
    ],
    [
      "uncontained child",
      (candidate: PlayoutOutputCandidate) => {
        selectedLayer(candidate).block.startGu = 100;
      },
    ],
    [
      "step layer",
      (candidate: PlayoutOutputCandidate) => {
        selectedLayer(candidate).block.steps = [{ id: "show", label: "표시" }];
      },
    ],
    [
      "other layer profile",
      (candidate: PlayoutOutputCandidate) => {
        nativePlayoutInput(selectedLayer(candidate).input).output =
          playoutOutputSettings("uhd");
      },
    ],
    [
      "non-strict output",
      (candidate: PlayoutOutputCandidate) => {
        candidate.output.imageQuality = "allow-upscale";
        for (const layer of candidate.layers)
          nativePlayoutInput(layer.input).output.imageQuality = "allow-upscale";
      },
    ],
    [
      "monitor-sized output",
      (candidate: PlayoutOutputCandidate) => {
        candidate.output.width = 640;
        for (const layer of candidate.layers)
          nativePlayoutInput(layer.input).output.width = 640;
      },
    ],
    [
      "mislabeled output profile",
      (candidate: PlayoutOutputCandidate) => {
        candidate.profile = "uhd";
      },
    ],
  ])("rejects a transported candidate with %s", (_label, mutate) => {
    const candidate = fixture().build();
    mutate(candidate);
    expect(() => parsePlayoutOutputCandidate(candidate)).toThrow();
  });

  it("has a stable content key across JSON property order but changes for fixed text, stacking order and profile", () => {
    const candidate = fixture().build();
    const reordered = Object.fromEntries(Object.entries(candidate).reverse());
    const key = playoutOutputCandidateKey(candidate);
    expect(playoutOutputCandidateKey(reordered)).toBe(key);
    const stack = structuredClone(candidate);
    stack.paintOrder.reverse();
    expect(playoutOutputCandidateKey(stack)).not.toBe(key);
    const text = structuredClone(candidate);
    nativePlayoutUsage(selectedLayer(text).block.usage).data.values[
      "title-field"
    ] = "다음 송출 문구";
    nativePlayoutInput(selectedLayer(text).input).data.values["title-field"] =
      "다음 송출 문구";
    expect(playoutOutputCandidateKey(text)).not.toBe(key);
  });
});

describe("stored output preparation asset manifest", () => {
  it("deduplicates shared fixed descriptors while preserving a candidate-only receipt and content payload", () => {
    const receipt = preparation(fixture().build());
    const parsed = parsePlayoutOutputPreparation(receipt);
    expect(parsed.status).toBe("candidate");
    expect(parsed.assets.length).toBeGreaterThan(0);
    expect(parsed.assets.length).toBeLessThan(
      parsed.candidate.layers.reduce(
        (sum, layer) =>
          sum +
          nativePlayoutInput(layer.input).document.assets.length +
          nativePlayoutInput(layer.input).document.fonts.length,
        0,
      ),
    );
    const payload = playoutOutputPreparationPayload(parsed);
    expect(JSON.parse(payload)).toEqual({
      candidate: parsed.candidate,
      assets: parsed.assets,
    });
    expect(payload).not.toContain('"createdAt"');
    expect(payload).not.toContain('"digest"');
    required(parsed.assets[0]).descriptor.url = "/parsed-copy.png";
    expect(required(receipt.assets[0]).descriptor.url).not.toBe(
      "/parsed-copy.png",
    );
  });

  it.each([
    [
      "missing required font",
      (receipt: ReturnType<typeof preparation>) => {
        receipt.assets = receipt.assets.filter(
          (asset) => asset.kind !== "font",
        );
      },
    ],
    [
      "duplicate descriptor",
      (receipt: ReturnType<typeof preparation>) => {
        receipt.assets.push(structuredClone(required(receipt.assets[0])));
      },
    ],
    [
      "unrelated descriptor",
      (receipt: ReturnType<typeof preparation>) => {
        const asset = structuredClone(required(receipt.assets[0]));
        asset.id = "unrelated";
        asset.descriptor.id = "unrelated";
        receipt.assets.push(asset);
      },
    ],
    [
      "changed descriptor URL",
      (receipt: ReturnType<typeof preparation>) => {
        required(receipt.assets[0]).descriptor.url = "/changed.png";
      },
    ],
    [
      "wrong revision",
      (receipt: ReturnType<typeof preparation>) => {
        required(receipt.assets[0]).revision++;
      },
    ],
    [
      "invalid hash",
      (receipt: ReturnType<typeof preparation>) => {
        required(receipt.assets[0]).sha256 = "invalid";
      },
    ],
    [
      "zero bytes",
      (receipt: ReturnType<typeof preparation>) => {
        required(receipt.assets[0]).byteLength = 0;
      },
    ],
    [
      "claimed applied state",
      (receipt: ReturnType<typeof preparation>) => {
        Object.assign(receipt, { status: "applied" });
      },
    ],
  ])("rejects %s", (_label, mutate) => {
    const receipt = preparation(fixture().build());
    mutate(receipt);
    expect(() => parsePlayoutOutputPreparation(receipt)).toThrow();
  });

  it("rejects conflicting fixed asset descriptors across otherwise valid layers", () => {
    const receipt = preparation(fixture().build());
    required(
      nativePlayoutInput(required(receipt.candidate.layers[1]).input).document
        .fonts[0],
    ).url = "/conflicting-font.woff2";
    expect(() => parsePlayoutOutputCandidate(receipt.candidate)).not.toThrow();
    expect(() => parsePlayoutOutputPreparation(receipt)).toThrow(/descriptor/);
  });
});
