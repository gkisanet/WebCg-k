import { createHash } from "node:crypto";
import {
  buildCuesheetPlayoutSession,
  buildPlayoutOutputCandidate,
  createPlayoutLease,
  createPlayoutOutputSnapshot,
  createPlayoutSequence,
  cutPlayoutOutputSnapshot,
  htmlCuesheetUsageSchema,
  htmlPublicationSchema,
  isCuesheetHtml,
  isHtmlPlayoutInput,
  nextPlayoutOutputSnapshot,
  outPlayoutOutputSnapshot,
  type PlayoutOutputAsset,
  type PlayoutProject,
  parsePlayoutOutputPreparation,
  parsePlayoutOutputSnapshot,
  playoutExecuteSchema,
  playoutExecutionSessionSchema,
  playoutLayoutSchema,
  playoutOutputCandidateSchema,
  playoutOutputPreparationPayload,
  playoutOutputSnapshotKey,
  takePlayoutOutputSnapshot,
  updatePlayoutOutputSnapshot,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import { authoringFixture } from "./fixtures/authoring";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("HTML fixture missing");
  return value;
}
function fixture() {
  const { publication: native, usage: root } = authoringFixture();
  const publication = htmlPublicationSchema.parse({
    id: "html-pub",
    workspaceId: root.workspaceId,
    revision: 2,
    sourceVersion: 3,
    programId: null,
    title: "HTML 속보",
    createdAt: "2026-10-05T00:00:00.000Z",
    document: {
      revision: "doc-r3",
      layout: {
        sourceId: null,
        sourceTitle: "전체",
        sourceSignature: "",
        sourceDraft: false,
        grid: {
          width: 1920,
          height: 1080,
          root: {
            kind: "layout",
            cells: [
              {
                kind: "area",
                id: "all",
                name: "전체",
                x: 0,
                y: 0,
                width: 1,
                height: 1,
              },
            ],
          },
          safe: 5,
          showSafe: false,
          guide: 0,
          reference: null,
        },
        selectedIds: ["all"],
        mode: "combined",
      },
      html: '<h1 data-field="headline"></h1>',
      css: "",
      js: "",
      fields: [
        { id: "headline", key: "headline", type: "text", label: "제목" },
        { id: "count", key: "count", type: "number", label: "인원" },
      ],
      values: { headline: "기본 문구", count: 3 },
      steps: [
        { id: "intro", label: "소개" },
        { id: "detail", label: "상세" },
        { id: "end", label: "마지막" },
      ],
    },
  });
  const html = htmlCuesheetUsageSchema.parse({
    schemaVersion: 1,
    kind: "html",
    workspaceId: root.workspaceId,
    cuesheetId: root.cuesheetId,
    id: "html-item",
    revision: 1,
    title: "속보",
    parentId: root.id,
    ref: { id: publication.id, revision: publication.revision },
    htmlInputs: { headline: "고정 속보", count: 7 },
    htmlStep: "detail",
  });
  let n = 0;
  const sequence = createPlayoutSequence(
    [root, html],
    playoutLayoutSchema.parse({}),
    () => `id-${++n}`,
    (item) => (isCuesheetHtml(item) ? publication.document.steps : []),
    "프로젝트",
    1,
  );
  const project: PlayoutProject = {
    schemaVersion: 2,
    id: "project",
    workspaceId: root.workspaceId,
    programId: null,
    title: "프로젝트",
    revision: 1,
    outlet: "1TV",
    airDate: null,
    status: "preparing",
    createdAt: publication.createdAt,
    updatedAt: publication.createdAt,
    source: {
      cuesheetId: root.cuesheetId,
      title: "큐시트",
      revision: 1,
      capturedAt: publication.createdAt,
      items: [root, html],
    },
    sequences: [sequence],
  };
  const materials = {
    publications: [native],
    htmlPublications: [publication],
    dataAssets: {
      schemaVersion: 1 as const,
      workspaceId: root.workspaceId,
      assets: [],
      assetFamilies: [],
    },
  };
  const request = {
    expectedRevision: 1,
    sequenceId: sequence.id,
    blockId: required(sequence.blocks[1]).id,
    profile: "hd" as const,
  };
  const candidate = buildPlayoutOutputCandidate(project, request, materials);
  const assets: PlayoutOutputAsset[] = [];
  for (const layer of candidate.layers)
    if (!isHtmlPlayoutInput(layer.input)) {
      for (const descriptor of layer.input.document.assets)
        assets.push({
          kind: "image",
          id: descriptor.id,
          revision: descriptor.revision,
          descriptor,
          sha256:
            layer.input.document.assetFamilies
              .flatMap((f) => f.variants)
              .find(
                (v) =>
                  v.asset.id === descriptor.id &&
                  v.asset.revision === descriptor.revision,
              )?.sha256 ?? "1".repeat(64),
          byteLength: 1,
        });
      for (const descriptor of layer.input.document.fonts)
        assets.push({
          kind: "font",
          id: descriptor.id,
          revision: descriptor.revision,
          descriptor,
          sha256: "2".repeat(64),
          byteLength: 1,
        });
    }
  const preparation = parsePlayoutOutputPreparation({
    id: "prepared",
    createdAt: publication.createdAt,
    status: "candidate",
    candidate,
    assets,
    digest: createHash("sha256")
      .update(playoutOutputPreparationPayload({ candidate, assets }))
      .digest("hex"),
  });
  const blank = createPlayoutOutputSnapshot({
    workspaceId: root.workspaceId,
    projectId: project.id,
    profile: "hd",
  });
  const snapshot = takePlayoutOutputSnapshot(blank, preparation);
  return {
    project,
    publication,
    html,
    materials,
    request,
    candidate,
    preparation,
    snapshot,
    blockId: candidate.targetBlockId as string,
  };
}
it("shows the observed HTML step name even when the source and edited project have changed", () => {
  const f = fixture();
  const hash = createHash("sha256")
    .update(playoutOutputSnapshotKey(f.snapshot))
    .digest("hex");
  const session = playoutExecutionSessionSchema.parse({
    identity: {
      workspaceId: f.project.workspaceId,
      projectId: f.project.id,
      runId: "run",
      sessionId: "session",
      outputId: "output",
      profile: "hd",
      kind: "rehearsal",
      bindingRevision: 1,
    },
    revision: 1,
    sequence: 1,
    progress: 1,
    lease: createPlayoutLease(),
    armedSequence: {
      id: f.project.sequences[0]?.id,
      revision: 1,
      projectRevision: 1,
    },
    desired: { hash, snapshot: structuredClone(f.snapshot) },
    observed: {
      hash,
      snapshot: structuredClone(f.snapshot),
      sequence: 1,
      bootId: "boot",
      confirmedAtMs: 100,
    },
    renderer: {
      bootId: "boot",
      generation: 1,
      lastSeenAtMs: 100,
      restored: true,
    },
    pendingCommandId: null,
    reconciliationRequired: false,
    createdAtMs: 0,
  });
  const source = { ...f.html, revision: 2, htmlStep: "intro" };
  const project = structuredClone(f.project);
  const block = required(
    project.sequences[0]?.blocks.find((b) => b.id === f.blockId),
  );
  block.steps = block.steps.map((step) =>
    step.id === "detail"
      ? { ...step, label: "프로젝트에서 수정한 단계명" }
      : step,
  );
  const summary = buildCuesheetPlayoutSession({
    cuesheetId: f.html.cuesheetId,
    items: [source],
    project,
    session,
    serverNowMs: 100,
    rendererAuthorized: true,
    pendingCommand: null,
  });
  expect(
    summary.observed.layers.find((l) => l.blockId === f.blockId),
  ).toMatchObject({
    htmlStep: "detail",
    htmlStepLabel: "상세",
    sourceChanged: true,
  });
  expect(
    summary.observed.layers.find((l) => l.blockId !== f.blockId)?.htmlStepLabel,
  ).toBeNull();
  expect(summary.observed.hash).toBe(hash);
});

it("freezes a real HTML document, typed values, pin and nonfirst starting step next to a native parent", () => {
  const f = fixture(),
    layer = required(f.snapshot.layers.find((l) => l.blockId === f.blockId));
  expect(layer.input).toMatchObject({
    kind: "html",
    ref: f.html.ref,
    data: { headline: "고정 속보", count: 7 },
    step: "detail",
    output: { width: 1920, height: 1080, imageQuality: "strict" },
  });
  expect(layer.block.usage).not.toHaveProperty("instance");
  expect(layer.block.usage).not.toHaveProperty("data");
  expect(layer.input).not.toHaveProperty("timeMs");
  expect(layer.input).not.toHaveProperty("sourceCheckpoint");
  expect(f.candidate.paintOrder).toEqual(f.snapshot.paintOrder);
});
it("advances exactly one confirmed HTML step and changes execution hash without changing project start/input/source", () => {
  const f = fixture(),
    before = structuredClone(f.project);
  const next = nextPlayoutOutputSnapshot(f.snapshot, f.blockId, "detail");
  expect(
    required(next.layers.find((l) => l.blockId === f.blockId)).input,
  ).toMatchObject({
    kind: "html",
    step: "end",
    data: { headline: "고정 속보", count: 7 },
  });
  expect(playoutOutputSnapshotKey(next)).not.toBe(
    playoutOutputSnapshotKey(f.snapshot),
  );
  expect(f.project).toEqual(before);
  expect(
    required(f.snapshot.layers.find((l) => l.blockId === f.blockId)).input,
  ).toMatchObject({ step: "detail" });
  expect(next.layers.find((l) => l.blockId !== f.blockId)).toEqual(
    f.snapshot.layers.find((l) => l.blockId !== f.blockId),
  );
});
it("rejects stale step, missing/native target and duplicate advancement beyond the final step", () => {
  const f = fixture();
  expect(() =>
    nextPlayoutOutputSnapshot(f.snapshot, f.blockId, "intro"),
  ).toThrow("playout_next_step_conflict");
  expect(() =>
    nextPlayoutOutputSnapshot(f.snapshot, "missing", "intro"),
  ).toThrow();
  expect(() =>
    nextPlayoutOutputSnapshot(
      f.snapshot,
      required(f.snapshot.layers[0]).blockId,
      "intro",
    ),
  ).toThrow("playout_next_html_required");
  const end = nextPlayoutOutputSnapshot(f.snapshot, f.blockId, "detail");
  expect(() => nextPlayoutOutputSnapshot(end, f.blockId, "end")).toThrow(
    "playout_next_step_missing",
  );
  expect(() => nextPlayoutOutputSnapshot(end, f.blockId, "detail")).toThrow(
    "playout_next_step_conflict",
  );
});
it("OUT removes only HTML child, parent OUT removes the entire branch, and CUT clears every plane", () => {
  const f = fixture();
  expect(
    outPlayoutOutputSnapshot(f.snapshot, f.blockId).layers.map(
      (l) => l.blockId,
    ),
  ).toEqual([required(f.snapshot.layers[0]).blockId]);
  expect(
    outPlayoutOutputSnapshot(f.snapshot, required(f.snapshot.layers[0]).blockId)
      .layers,
  ).toEqual([]);
  expect(cutPlayoutOutputSnapshot(f.snapshot)).toMatchObject({
    layers: [],
    assets: [],
    paintOrder: [],
  });
});
it("rejects a foreign/absent pin, changed typed values, missing step and wrong initial step in a prepared candidate", () => {
  const f = fixture();
  expect(() =>
    buildPlayoutOutputCandidate(f.project, f.request, {
      ...f.materials,
      htmlPublications: [],
    }),
  ).toThrow("publication_missing");
  const wrong = structuredClone(f.publication);
  wrong.workspaceId = "foreign";
  expect(() =>
    buildPlayoutOutputCandidate(f.project, f.request, {
      ...f.materials,
      htmlPublications: [wrong],
    }),
  ).toThrow("workspace_mismatch");
  for (const patch of [
    { step: "intro" },
    { step: "missing" },
    { data: { headline: "위조", count: 7 } },
  ]) {
    const candidate = structuredClone(f.candidate),
      layer = required(candidate.layers.find((l) => l.block.id === f.blockId));
    Object.assign(layer.input, patch);
    expect(playoutOutputCandidateSchema.safeParse(candidate).success).toBe(
      false,
    );
  }
});
it("validates current execution step/input key independently from the stored starting step and ignores GU in state hash", () => {
  const f = fixture(),
    next = nextPlayoutOutputSnapshot(f.snapshot, f.blockId, "detail");
  expect(parsePlayoutOutputSnapshot(next)).toMatchObject({
    layers: expect.any(Array),
  });
  const changed = structuredClone(next);
  required(changed.layers[1]).block.startGu++;
  expect(playoutOutputSnapshotKey(changed)).toBe(
    playoutOutputSnapshotKey(next),
  );
  const layer = required(next.layers.find((l) => l.blockId === f.blockId));
  if (!isHtmlPlayoutInput(layer.input)) throw new Error("fixture");
  layer.input.step = "missing";
  expect(() => parsePlayoutOutputSnapshot(next)).toThrow();
});
it("requires an explicit expected step in the common NEXT execution API", () => {
  const request = {
    controllerId: "controller",
    epoch: 1,
    expectedProgress: 1,
    expectedObservedHash: "a".repeat(64),
    expiresAtMs: 10000,
    command: { kind: "next", blockId: "block", expectedStep: "detail" },
  };
  expect(playoutExecuteSchema.parse(request).command).toEqual(request.command);
  expect(
    playoutExecuteSchema.safeParse({
      ...request,
      command: { kind: "next", blockId: "block" },
    }).success,
  ).toBe(false);
});

it("pins HTML font descriptors and rejects missing, forged-hash and forged-length output/recovery manifests", () => {
  const f = fixture();
  const sha = "d".repeat(64);
  const font = {
    id: "uploaded-html-font",
    revision: 1,
    url: "/api/v2/workspaces/ws/assets/uploaded-html-font/revisions/1/content",
    weight: 600,
    style: "italic" as const,
  };
  f.publication.document.fonts = [
    {
      family: `WebCGAsset-${sha}-600-italic`,
      font,
      sha256: sha,
      byteLength: 120,
    },
  ];
  f.publication.document.defaultFont = f.publication.document.fonts[0]?.family;
  const candidate = buildPlayoutOutputCandidate(
    f.project,
    f.request,
    f.materials,
  );
  const assets = [
    ...f.preparation.assets,
    {
      kind: "font" as const,
      id: font.id,
      revision: font.revision,
      descriptor: font,
      sha256: sha,
      byteLength: 120,
    },
  ];
  const preparation = parsePlayoutOutputPreparation({
    ...f.preparation,
    candidate,
    assets,
  });
  const blank = createPlayoutOutputSnapshot({
    workspaceId: f.project.workspaceId,
    projectId: f.project.id,
    profile: "hd",
  });
  const snapshot = takePlayoutOutputSnapshot(blank, preparation);
  expect(parsePlayoutOutputSnapshot(snapshot).assets).toContainEqual(
    assets.at(-1),
  );
  const next = nextPlayoutOutputSnapshot(snapshot, f.blockId, "detail");
  expect(next.assets).toContainEqual(assets.at(-1));
  expect(
    outPlayoutOutputSnapshot(next, f.blockId).assets.some(
      (a) => a.id === font.id,
    ),
  ).toBe(false);
  expect(cutPlayoutOutputSnapshot(next).assets).toEqual([]);
  for (const broken of [
    assets.slice(0, -1),
    assets.map((a) =>
      a.id === font.id ? { ...a, sha256: "e".repeat(64) } : a,
    ),
    assets.map((a) => (a.id === font.id ? { ...a, byteLength: 121 } : a)),
  ]) {
    expect(() =>
      parsePlayoutOutputPreparation({ ...preparation, assets: broken }),
    ).toThrow();
    expect(() =>
      parsePlayoutOutputSnapshot({ ...snapshot, assets: broken }),
    ).toThrow();
  }
});

it("retains HTML default and override photos through TAKE/NEXT/recovery and drops them on OUT/CUT", () => {
  const f = fixture();
  const defaultPhoto = {
    kind: "image-asset" as const,
    asset: {
      id: "html-default-photo",
      revision: 1,
      url: "/api/v2/workspaces/ws/assets/html-default-photo/revisions/1/content",
    },
    sha256: "a".repeat(64),
    byteLength: 80,
    width: 2,
    height: 3,
  };
  const override = {
    ...defaultPhoto,
    asset: {
      ...defaultPhoto.asset,
      id: "html-input-photo",
      url: "/api/v2/workspaces/ws/assets/html-input-photo/revisions/1/content",
    },
    sha256: "b".repeat(64),
  };
  f.publication.document.fields.push({
    id: "photo",
    key: "photo",
    type: "image",
    label: "사진",
  });
  f.publication.document.values.photo = defaultPhoto;
  const block = f.project.sequences[0]?.blocks.find((b) => b.id === f.blockId);
  if (!block || !isCuesheetHtml(block.usage)) throw new Error("HTML missing");
  block.usage.htmlInputs.photo = override;
  const candidate = buildPlayoutOutputCandidate(
    f.project,
    f.request,
    f.materials,
  );
  const images = [defaultPhoto, override].map((i) => ({
    kind: "image" as const,
    id: i.asset.id,
    revision: i.asset.revision,
    descriptor: i.asset,
    sha256: i.sha256,
    byteLength: i.byteLength,
  }));
  const assets = [...f.preparation.assets, ...images];
  const preparation = parsePlayoutOutputPreparation({
    ...f.preparation,
    candidate,
    assets,
  });
  const blank = createPlayoutOutputSnapshot({
    workspaceId: f.project.workspaceId,
    projectId: f.project.id,
    profile: "hd",
  });
  const snapshot = takePlayoutOutputSnapshot(blank, preparation);
  expect(parsePlayoutOutputSnapshot(snapshot).assets).toEqual(assets);
  expect(
    nextPlayoutOutputSnapshot(snapshot, f.blockId, "detail").assets,
  ).toEqual(assets);
  expect(
    outPlayoutOutputSnapshot(snapshot, f.blockId).assets.some((a) =>
      a.id.startsWith("html-"),
    ),
  ).toBe(false);
  expect(cutPlayoutOutputSnapshot(snapshot).assets).toEqual([]);
  for (const broken of [
    assets.slice(0, -1),
    assets.map((a) =>
      a.id === override.asset.id ? { ...a, sha256: "c".repeat(64) } : a,
    ),
    assets.map((a) =>
      a.id === override.asset.id ? { ...a, byteLength: 81 } : a,
    ),
  ]) {
    expect(() =>
      parsePlayoutOutputPreparation({ ...preparation, assets: broken }),
    ).toThrow();
    expect(() =>
      parsePlayoutOutputSnapshot({ ...snapshot, assets: broken }),
    ).toThrow();
  }
});

it("UPDATE keeps actual advanced HTML step and exact native ancestor while replacing only typed data", () => {
  const f = fixture();
  const active = nextPlayoutOutputSnapshot(f.snapshot, f.blockId, "detail");
  const block = required(
    f.project.sequences[0]?.blocks.find((b) => b.id === f.blockId),
  );
  if (!isCuesheetHtml(block.usage)) throw Error("fixture HTML required");
  block.usage.htmlInputs.headline = "긴급 수정";
  block.usage.htmlStep = "intro";
  f.project.revision++;
  const candidate = buildPlayoutOutputCandidate(
    f.project,
    { ...f.request, expectedRevision: f.project.revision },
    f.materials,
  );
  const preparation = { ...f.preparation, id: "updated", candidate };
  const updated = updatePlayoutOutputSnapshot(active, preparation);
  const input = required(
    updated.layers.find((l) => l.blockId === f.blockId),
  ).input;
  expect(isHtmlPlayoutInput(input) && input.step).toBe("end");
  expect(isHtmlPlayoutInput(input) && input.data.headline).toBe("긴급 수정");
  expect(updated.layers[0]).toEqual(active.layers[0]);
  expect(updated.paintOrder).toEqual(active.paintOrder);
  expect(
    isHtmlPlayoutInput(
      required(active.layers.find((l) => l.blockId === f.blockId)).input,
    ),
  ).toBe(true);
  required(candidate.layers.find((l) => l.block.id === f.blockId)).block.usage =
    {
      ...block.usage,
      ref: { id: "other-pub", revision: 1 },
    };
  const layer = required(
    candidate.layers.find((l) => l.block.id === f.blockId),
  );
  if (isHtmlPlayoutInput(layer.input))
    layer.input.ref = { id: "other-pub", revision: 1 };
  expect(() => updatePlayoutOutputSnapshot(active, preparation)).toThrow(
    "design_changed",
  );
});
