import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type {
  CuesheetItem,
  GraphicUsage,
} from "../../packages/contracts/src/authoring";
import { buildCuesheetPlayoutSession } from "../../packages/contracts/src/cuesheet-playout";
import {
  copyPlayoutSequence,
  createPlayoutSequence,
  type PlayoutProject,
  type PlayoutUrgentPlacement,
  playoutBlockSchema,
  playoutEditSchema,
  playoutLayoutSchema,
  playoutProjectSchema,
  playoutWaitingEntrySchema,
  validatePlayoutSequence,
} from "../../packages/contracts/src/playout";
import { createPlayoutLease } from "../../packages/contracts/src/playout-control";
import { playoutExecutionSessionSchema } from "../../packages/contracts/src/playout-execution";
import { readPlayoutSourceOrigin } from "../../packages/contracts/src/playout-origin";
import {
  buildPlayoutOutputCandidate,
  type PlayoutOutputAsset,
  parsePlayoutOutputPreparation,
  playoutOutputPreparationPayload,
} from "../../packages/contracts/src/playout-output";
import {
  createPlayoutOutputSnapshot,
  parsePlayoutOutputSnapshot,
  playoutOutputSnapshotKey,
  takePlayoutOutputSnapshot,
} from "../../packages/contracts/src/playout-session-state";
import {
  applyPlayoutProjectSourceReview,
  buildPlayoutProjectSourceReview,
  capturePlayoutProjectSourceSeed,
} from "../../packages/contracts/src/playout-source-project";
import { createPlayoutSourceCheckpoint } from "../../packages/contracts/src/playout-source-review";
import {
  insertPlayoutUrgentEntry,
  type PlayoutUrgentMaterial,
  placePlayoutWaitingEntry,
  playoutUrgentAddRequestSchema,
  proposePlayoutUrgentPlacement,
} from "../../packages/contracts/src/playout-urgent";
import { canonicalJson } from "../../packages/contracts/src/values";
import { authoringFixture } from "./fixtures/authoring";
import {
  nativePlayoutInput,
  nativePlayoutUsage,
} from "./helpers/native-playout";

function ids(prefix: string) {
  let n = 0;
  return () => `${prefix}-${++n}`;
}
const position: PlayoutUrgentPlacement = {
  afterBlockId: null,
  parentBlockId: null,
  trackId: null,
};
function fixture() {
  const authored = authoringFixture();
  const item = (id: string, parentId: string | null = null): GraphicUsage => ({
    ...structuredClone(authored.usage),
    id,
    parentId,
    title: id,
    revision: 3,
    data: { revision: 5, values: { "title-field": id } },
  });
  const section: CuesheetItem = {
    schemaVersion: 1,
    kind: "section",
    id: "section",
    workspaceId: authored.usage.workspaceId,
    cuesheetId: authored.usage.cuesheetId,
    title: "꼭지",
    revision: 1,
    parentId: null,
  };
  const items = [
    section,
    item("hold"),
    item("first", "hold"),
    item("second", "hold"),
    item("last"),
  ];
  const sequence = createPlayoutSequence(
    items,
    playoutLayoutSchema.parse({}),
    ids("initial"),
    undefined,
    "방송",
    10,
  );
  const project: PlayoutProject = {
    schemaVersion: 2,
    id: "project",
    workspaceId: authored.usage.workspaceId,
    programId: null,
    title: "방송",
    revision: 1,
    outlet: "1TV",
    airDate: null,
    status: "preparing",
    createdAt: "2026-10-04T00:00:00Z",
    updatedAt: "2026-10-04T00:00:00Z",
    source: {
      cuesheetId: authored.usage.cuesheetId,
      title: "큐시트",
      revision: 10,
      capturedAt: "2026-10-04T00:00:00Z",
      items,
    },
    sequences: [sequence],
  };
  const cue = {
    workspaceId: project.workspaceId,
    cuesheetId: project.source.cuesheetId,
    revision: 11,
    items: structuredClone(items),
  };
  const block = (id: string) => {
    const found = sequence.blocks.find((entry) => entry.sourceItemId === id);
    if (!found) throw Error("missing fixture block");
    return found;
  };
  const publication: PlayoutUrgentMaterial = {
    usage: structuredClone(authored.usage),
    sourceOrigin: {
      kind: "publication",
      workspaceId: project.workspaceId,
      definitionRef: nativePlayoutUsage(authored.usage).instance.definitionRef,
    },
    sourceItemId: null,
    sourceItemRevision: null,
    sourceSectionId: null,
    steps: [],
  };
  const sourceMaterial = (id: string, parentId: string | null = null) => {
    const source = item(id, parentId);
    cue.items.push(source);
    const seed = capturePlayoutProjectSourceSeed(cue, id);
    const section = seed.facets.find(
      (entry) => entry.facet.kind === "section",
    )?.cell;
    const material: PlayoutUrgentMaterial = {
      usage: source,
      sourceOrigin: {
        kind: "cue",
        workspaceId: project.workspaceId,
        cuesheetId: cue.cuesheetId,
        sourceItemId: id,
      },
      sourceItemId: id,
      sourceItemRevision: source.revision,
      sourceSectionId:
        section?.state === "value" ? (section.value as string | null) : null,
      sourceSeed: seed,
      sourceCheckpoint: createPlayoutSourceCheckpoint(
        seed.origin,
        seed.version,
      ),
      steps: [],
    };
    return material;
  };
  const add = (material = publication, placement = position) =>
    insertPlayoutUrgentEntry(
      project,
      {
        expectedRevision: project.revision,
        sequenceId: sequence.id,
        material,
        placement,
      },
      ids("urgent"),
    );
  const roomy = () => {
    block("hold").widthGu = 13;
    block("second").startGu = 10;
    block("last").startGu = 14;
    validatePlayoutSequence(sequence);
  };
  return {
    authored,
    project,
    sequence,
    cue,
    item,
    block,
    publication,
    sourceMaterial,
    add,
    roomy,
  };
}
function prepare(
  project: PlayoutProject,
  blockId: string,
  publication: ReturnType<typeof authoringFixture>["publication"],
) {
  const candidate = buildPlayoutOutputCandidate(
    project,
    {
      expectedRevision: project.revision,
      sequenceId: project.sequences[0]?.id,
      blockId,
      profile: "hd",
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
  const assets = new Map<string, PlayoutOutputAsset>();
  for (const { input } of candidate.layers) {
    for (const descriptor of nativePlayoutInput(input).document.fonts)
      assets.set(canonicalJson([descriptor.id, descriptor.revision]), {
        kind: "font",
        id: descriptor.id,
        revision: descriptor.revision,
        descriptor,
        sha256: "1".repeat(64),
        byteLength: 100,
      });
    for (const descriptor of nativePlayoutInput(input).document.assets)
      assets.set(canonicalJson([descriptor.id, descriptor.revision]), {
        kind: "image",
        id: descriptor.id,
        revision: descriptor.revision,
        descriptor,
        sha256:
          nativePlayoutInput(input)
            .document.assetFamilies.flatMap((family) => family.variants)
            .find(
              (variant) =>
                canonicalJson(variant.asset) ===
                canonicalJson({
                  id: descriptor.id,
                  revision: descriptor.revision,
                }),
            )?.sha256 ?? "2".repeat(64),
        byteLength: 100,
      });
  }
  const media = [...assets.values()];
  return parsePlayoutOutputPreparation({
    id: "prepared",
    createdAt: "2026-10-04T00:00:00.000Z",
    status: "candidate",
    candidate,
    assets: media,
    digest: createHash("sha256")
      .update(playoutOutputPreparationPayload({ candidate, assets: media }))
      .digest("hex"),
  });
}

describe("urgent graphic origin and integer-GU waiting placement", () => {
  it("reviews waiting parent/section/order as an explicit plan and carries it into later placement without replacing its seed", () => {
    const f = fixture();
    const material = f.sourceMaterial("urgent", "hold");
    const added = f.add(material, {
      ...position,
      parentBlockId: f.block("hold").id,
      trackId: f.block("first").trackId,
      startGu: f.block("first").startGu,
    });
    const waiting = added.project.sequences[0]?.waiting?.[0];
    if (!waiting) throw Error("waiting fixture missing");
    const source = f.cue.items.find((i) => i.id === "urgent");
    if (!source || "kind" in source) throw Error("source missing");
    source.parentId = null;
    source.revision++;
    f.cue.revision++;
    const section = f.cue.items[0];
    if (!section || !("kind" in section)) throw Error("section missing");
    f.cue.items = f.cue.items.filter((i) => i.id !== "urgent");
    f.cue.items.push(
      { ...section, id: "new-section", title: "새 꼭지" },
      source,
    );
    const changed = applyPlayoutProjectSourceReview(added.project, f.cue, {
      sequenceId: f.sequence.id,
      blocks: [
        {
          blockId: waiting.id,
          replaceStructure: true,
          decisions: [
            { facet: { kind: "parent" }, choice: "source" },
            { facet: { kind: "section" }, choice: "source" },
            { facet: { kind: "order" }, choice: "source" },
          ],
          placement: { startGu: 100, trackId: f.block("first").trackId },
        },
      ],
    });
    const planned = changed.project.sequences[0]?.waiting?.[0];
    expect(planned?.sourceSeed).toEqual(waiting.sourceSeed);
    expect(planned?.sourceStructure).toEqual({
      parentSourceItemId: null,
      sourceSectionId: "new-section",
      order: { previousSourceItemId: null, nextSourceItemId: null },
    });
    expect(planned?.requested).toMatchObject({
      parentBlockId: null,
      afterBlockId: null,
      startGu: 100,
      trackId: f.block("first").trackId,
    });
    const reviewed = buildPlayoutProjectSourceReview(
      changed.project,
      f.cue,
      f.sequence.id,
    ).blocks.find((b) => b.blockId === waiting.id);
    expect(
      reviewed?.rows
        .filter((r) => ["parent", "section", "order"].includes(r.facet.kind))
        .every((r) => r.comparison === "unchanged"),
    ).toBe(true);
    const placed = placePlayoutWaitingEntry(changed.project, {
      expectedRevision: changed.project.revision,
      sequenceId: f.sequence.id,
      waitingId: waiting.id,
      placement: {
        ...position,
        startGu: 100,
        trackId: f.block("first").trackId,
      },
    });
    const block = placed.project.sequences[0]?.blocks.find(
      (b) => b.id === waiting.id,
    );
    expect(block?.sourceSeed).toEqual(waiting.sourceSeed);
    expect(block?.sourceSectionId).toBe("section");
    expect(block?.layoutSectionId).toBe("new-section");
    expect(block?.parentBlockId).toBeNull();
    expect(block?.startGu).toBe(100);
    expect(placed.project.sequences[0]?.waiting).toHaveLength(0);
  });

  it("keeps legacy parses and execution hashes unchanged without adding origin defaults", () => {
    const f = fixture();
    for (const entry of f.sequence.blocks) {
      delete entry.sourceOrigin;
      delete entry.sourceCheckpoint;
    }
    const parsed = playoutProjectSchema.parse(f.project);
    expect(parsed).toEqual(f.project);
    expect(
      Object.hasOwn(parsed.sequences[0]?.blocks[0] ?? {}, "sourceOrigin"),
    ).toBe(false);
    expect(readPlayoutSourceOrigin(f.block("first"))).toEqual({
      kind: "cue",
      workspaceId: f.project.workspaceId,
      cuesheetId: f.cue.cuesheetId,
      sourceItemId: "first",
    });
    const blank = createPlayoutOutputSnapshot({
      workspaceId: f.project.workspaceId,
      projectId: f.project.id,
      profile: "hd",
    });
    const snapshot = takePlayoutOutputSnapshot(
      blank,
      prepare(f.project, f.block("first").id, f.authored.publication),
    );
    expect(parsePlayoutOutputSnapshot(snapshot)).toEqual(snapshot);
    expect(playoutOutputSnapshotKey(parsePlayoutOutputSnapshot(snapshot))).toBe(
      playoutOutputSnapshotKey(snapshot),
    );
    expect(
      snapshot.layers.every(
        (layer) => !Object.hasOwn(layer.block, "sourceOrigin"),
      ),
    ).toBe(true);
  });
  it("requires explicit publication null tuples and pinned reference, never inferring publication from a missing cue ID", () => {
    const f = fixture();
    const cue = f.block("first");
    expect(
      playoutBlockSchema.safeParse({
        ...cue,
        sourceItemId: null,
        sourceItemRevision: null,
      }).success,
    ).toBe(false);
    const added = f.add();
    const publication = added.project.sequences[0]?.blocks.find(
      (entry) => entry.id === added.entryId,
    );
    if (!publication) throw Error("missing publication fixture");
    for (const changed of [
      { sourceItemId: "fake" },
      { sourceItemRevision: 1 },
      { sourceSectionId: "section" },
      { sourceCheckpoint: cue.sourceCheckpoint },
      {
        sourceOrigin: {
          ...f.publication.sourceOrigin,
          definitionRef: { id: "other", revision: 1 },
        },
      },
    ])
      expect(
        playoutBlockSchema.safeParse({ ...publication, ...changed }).success,
      ).toBe(false);
  });
  it("rejects a parent from another cue scope before placing into a project-bound sequence", () => {
    const f = fixture();
    const parent = f.block("hold");
    parent.usage.cuesheetId = "another-cue";
    if (parent.sourceOrigin?.kind !== "cue" || !parent.sourceCheckpoint)
      throw Error("fixture origin missing");
    parent.sourceOrigin.cuesheetId = "another-cue";
    parent.sourceCheckpoint.origin.cuesheetId = "another-cue";
    const before = structuredClone(f.project);
    expect(() => f.add()).toThrow("workspace_mismatch");
    expect(f.project).toEqual(before);
  });
  it("appends a static publication at integer GU without changing existing geometry or immutable source", () => {
    const f = fixture();
    const before = structuredClone(f.project);
    const added = f.add();
    expect(added.proposal).toMatchObject({
      kind: "placed",
      startGu: 12,
      widthGu: 2,
    });
    expect(added.project.sequences[0]?.blocks.slice(0, -1)).toEqual(
      f.sequence.blocks,
    );
    expect(added.project.source).toEqual(before.source);
    expect(f.project).toEqual(before);
    const entry = added.project.sequences[0]?.blocks.at(-1);
    expect(entry?.usage.revision).toBe(1);
    expect(nativePlayoutUsage(entry?.usage).data.revision).toBe(1);
    expect(nativePlayoutUsage(entry?.usage).instance.revision).toBe(1);
    expect(added.project.revision).toBe(2);
    expect(added.project.sequences[0]?.revision).toBe(2);
  });
  it("adds one GU per additional step and rejects fractional layouts or duplicate steps", () => {
    const f = fixture();
    for (const [length, width] of [
      [0, 2],
      [1, 2],
      [2, 3],
      [3, 4],
    ] as const)
      expect(
        proposePlayoutUrgentPlacement(f.sequence, {
          placement: position,
          steps: Array.from({ length }, (_, index) => ({
            id: `step-${index}`,
            label: `${index}`,
          })),
        }),
      ).toMatchObject({ kind: "placed", widthGu: width });
    expect(() =>
      proposePlayoutUrgentPlacement(f.sequence, {
        placement: { ...position, startGu: 0.5 },
        steps: [],
      }),
    ).toThrow();
    expect(() =>
      proposePlayoutUrgentPlacement(f.sequence, {
        placement: position,
        steps: [
          { id: "same", label: "1" },
          { id: "same", label: "2" },
        ],
      }),
    ).toThrow("timeline_invalid");
  });
  it("stores no-space entries without GU and prevents waiting items from becoming output candidates", () => {
    const f = fixture();
    const first = f.block("first");
    const before = structuredClone(f.project);
    const added = f.add(f.publication, {
      afterBlockId: first.id,
      parentBlockId: first.parentBlockId,
      trackId: first.trackId,
    });
    expect(added.proposal).toMatchObject({
      kind: "waiting",
      reason: "no-space",
    });
    expect(added.project.sequences[0]?.blocks).toEqual(
      before.sequences[0]?.blocks,
    );
    const waiting = added.project.sequences[0]?.waiting?.[0];
    expect(waiting?.id).toBe(added.entryId);
    expect(waiting && Object.hasOwn(waiting, "startGu")).toBe(false);
    expect(
      playoutWaitingEntrySchema.safeParse({ ...waiting, startGu: 4 }).success,
    ).toBe(false);
    expect(() =>
      prepare(added.project, added.entryId, f.authored.publication),
    ).toThrow("timeline_invalid");
    expect(() =>
      placePlayoutWaitingEntry(added.project, {
        expectedRevision: added.project.revision,
        sequenceId: f.sequence.id,
        waitingId: added.entryId,
        placement: waiting?.requested ?? position,
      }),
    ).toThrow("playout_urgent_no_space");
    expect(f.project).toEqual(before);
  });
  it("fits a publication under a cue parent using a local group while preserving absent cue attribution", () => {
    const f = fixture();
    f.roomy();
    const first = f.block("first");
    const added = f.add(f.publication, {
      afterBlockId: first.id,
      parentBlockId: first.parentBlockId,
      trackId: first.trackId,
    });
    expect(added.proposal).toMatchObject({
      kind: "placed",
      layoutSectionId: "section",
      startGu: first.startGu + first.widthGu + f.sequence.layout.gapGu,
    });
    const publication = added.project.sequences[0]?.blocks.at(-1);
    expect(publication?.sourceSectionId).toBeNull();
    const prepared = prepare(
      added.project,
      added.entryId,
      f.authored.publication,
    );
    const snapshot = takePlayoutOutputSnapshot(
      createPlayoutOutputSnapshot({
        workspaceId: f.project.workspaceId,
        projectId: f.project.id,
        profile: "hd",
      }),
      prepared,
    );
    expect(snapshot.layers).toHaveLength(2);
    const hash = createHash("sha256")
      .update(playoutOutputSnapshotKey(snapshot))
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
      armedSequence: { id: f.sequence.id, revision: 2, projectRevision: 2 },
      desired: { hash, snapshot },
      observed: {
        hash,
        snapshot,
        sequence: 1,
        bootId: "boot",
        confirmedAtMs: 1000,
      },
      renderer: {
        bootId: "boot",
        generation: 1,
        lastSeenAtMs: 1000,
        restored: true,
      },
      pendingCommandId: null,
      reconciliationRequired: false,
      createdAtMs: 0,
    });
    const projection = buildCuesheetPlayoutSession({
      cuesheetId: f.cue.cuesheetId,
      items: f.cue.items,
      project: added.project,
      session,
      serverNowMs: 1000,
      rendererAuthorized: true,
      pendingCommand: null,
    });
    expect(
      projection.observed.layers.map((layer) => layer.sourceItemId),
    ).toEqual(["hold"]);
  });
  it("waits for exact missing or ambiguous cue parents instead of detaching a child", () => {
    const f = fixture();
    expect(
      proposePlayoutUrgentPlacement(f.sequence, {
        placement: position,
        steps: [],
        sourceParentItemId: "missing",
        sourceSectionId: "section",
      }),
    ).toMatchObject({ kind: "waiting", reason: "parent-missing" });
    const duplicate = structuredClone(f.block("hold"));
    duplicate.id = "duplicate-hold";
    duplicate.usage.id = duplicate.id;
    nativePlayoutUsage(duplicate.usage).instance.id = "duplicate-instance";
    duplicate.startGu = 20;
    f.sequence.blocks.push(duplicate);
    expect(
      proposePlayoutUrgentPlacement(f.sequence, {
        placement: position,
        steps: [],
        sourceParentItemId: "hold",
        sourceSectionId: "section",
      }),
    ).toMatchObject({ kind: "waiting", reason: "parent-ambiguous" });
    expect(f.sequence.tracks).toHaveLength(2);
  });
  it("places frozen waiting material after a deliberate layout edit without replacing its identity or input", () => {
    const f = fixture();
    const first = f.block("first");
    const requested = {
      afterBlockId: first.id,
      parentBlockId: first.parentBlockId,
      trackId: first.trackId,
    };
    const added = f.add(f.publication, requested);
    const originalWaiting = structuredClone(
      added.project.sequences[0]?.waiting?.[0],
    );
    const sequence = added.project.sequences[0];
    if (!sequence) throw Error("sequence missing");
    for (const entry of sequence.blocks) {
      if (entry.sourceItemId === "hold") entry.widthGu = 13;
      if (entry.sourceItemId === "second") entry.startGu = 10;
      if (entry.sourceItemId === "last") entry.startGu = 14;
    }
    const before = structuredClone(added.project);
    const placed = placePlayoutWaitingEntry(added.project, {
      expectedRevision: added.project.revision,
      sequenceId: sequence.id,
      waitingId: added.entryId,
      placement: requested,
    });
    const entry = placed.project.sequences[0]?.blocks.at(-1);
    expect(entry?.id).toBe(originalWaiting?.id);
    expect(nativePlayoutUsage(entry?.usage).instance).toEqual(
      nativePlayoutUsage(originalWaiting?.usage).instance,
    );
    expect(nativePlayoutUsage(entry?.usage).data).toEqual(
      nativePlayoutUsage(originalWaiting?.usage).data,
    );
    expect(placed.project.sequences[0]?.waiting).toEqual([]);
    expect(placed.project.sequences[0]?.blocks.slice(0, -1)).toEqual(
      before.sequences[0]?.blocks,
    );
    expect(added.project).toEqual(before);
  });
  it("uses an additional immutable seed for new cue items and selectively advances only that block", () => {
    const f = fixture();
    const material = f.sourceMaterial("new");
    const added = f.add(material);
    expect(added.project.source.items.some((item) => item.id === "new")).toBe(
      false,
    );
    const imported = added.project.sequences[0]?.blocks.at(-1);
    expect(imported?.sourceSeed).toEqual(material.sourceSeed);
    let reviewed = buildPlayoutProjectSourceReview(
      added.project,
      f.cue,
      f.sequence.id,
    );
    expect(reviewed.additions).toEqual([]);
    expect(
      reviewed.blocks
        .find((block) => block.blockId === added.entryId)
        ?.rows.every((row) => row.comparison === "unchanged"),
    ).toBe(true);
    f.cue.revision++;
    const source = f.cue.items.find((item) => item.id === "new");
    if (!source || "kind" in source) throw Error("source missing");
    source.revision++;
    source.title = "changed title";
    source.data.values["title-field"] = "changed data";
    const applied = applyPlayoutProjectSourceReview(added.project, f.cue, {
      sequenceId: f.sequence.id,
      blocks: [
        {
          blockId: added.entryId,
          decisions: [
            { facet: { kind: "data", key: "title-field" }, choice: "source" },
          ],
        },
      ],
    });
    const next = applied.project.sequences[0]?.blocks.at(-1);
    expect(nativePlayoutUsage(next?.usage).data.values["title-field"]).toBe(
      "changed data",
    );
    expect(next?.usage.title).toBe("new");
    expect(next?.sourceSeed).toEqual(material.sourceSeed);
    expect(next?.sourceItemRevision).toBe(material.sourceItemRevision);
    expect(applied.project.source).toEqual(f.project.source);
    reviewed = buildPlayoutProjectSourceReview(
      applied.project,
      f.cue,
      f.sequence.id,
    );
    expect(
      reviewed.blocks
        .find((block) => block.blockId === added.entryId)
        ?.rows.find((row) => row.facet.kind === "title")?.comparison,
    ).toBe("source-only");
    const prepared = prepare(
      applied.project,
      added.entryId,
      f.authored.publication,
    );
    expect(
      prepared.candidate.layers.every(
        (layer) =>
          !Object.hasOwn(layer.block, "sourceSeed") &&
          !Object.hasOwn(layer.block, "sourceCheckpoint"),
      ),
    ).toBe(true);
    expect(prepared.candidate.layers.at(-1)?.block.sourceOrigin).toEqual(
      material.sourceOrigin,
    );
  });
  it("counts waiting cue imports as present and excludes direct publications from cue comparisons", () => {
    const f = fixture();
    const first = f.block("first");
    const material = f.sourceMaterial("urgent-child", "hold");
    const added = f.add(material, {
      afterBlockId: first.id,
      parentBlockId: first.parentBlockId,
      trackId: first.trackId,
    });
    expect(added.proposal.kind).toBe("waiting");
    expect(
      buildPlayoutProjectSourceReview(added.project, f.cue, f.sequence.id)
        .additions,
    ).toEqual([]);
    expect(() =>
      insertPlayoutUrgentEntry(
        added.project,
        {
          expectedRevision: added.project.revision,
          sequenceId: f.sequence.id,
          material,
          placement: position,
        },
        ids("duplicate"),
      ),
    ).toThrow("playout_urgent_source_duplicate");
    const published = insertPlayoutUrgentEntry(
      added.project,
      {
        expectedRevision: added.project.revision,
        sequenceId: f.sequence.id,
        material: f.publication,
        placement: position,
      },
      ids("pub"),
    );
    expect(
      buildPlayoutProjectSourceReview(published.project, f.cue, f.sequence.id)
        .blocks,
    ).toHaveLength(f.sequence.blocks.length + 1);
    expect(
      buildPlayoutProjectSourceReview(
        published.project,
        f.cue,
        f.sequence.id,
      ).blocks.find((entry) => entry.blockId === added.entryId)?.waiting,
    ).toBe(true);
  });
  it("reviews waiting cue changes and conflicts, applying selected values without GU or seed/layout/output changes", () => {
    const f = fixture();
    const first = f.block("first");
    const material = f.sourceMaterial("waiting-child", "hold");
    const added = f.add(material, {
      afterBlockId: first.id,
      parentBlockId: first.parentBlockId,
      trackId: first.trackId,
    });
    const entry = added.project.sequences[0]?.waiting?.[0];
    if (!entry) throw Error("fixture waiting missing");
    nativePlayoutUsage(entry.usage).data.values["title-field"] = "local value";
    nativePlayoutUsage(entry.usage).instance.overrides["title-color"] =
      "#333333";
    const originalSequence = added.project.sequences[0];
    if (!originalSequence) throw Error("fixture sequence missing");
    added.project.sequences.push(
      copyPlayoutSequence(
        originalSequence,
        "independent waiting copy",
        ids("waiting-copy"),
      ),
    );
    const initial = buildPlayoutProjectSourceReview(
      added.project,
      f.cue,
      f.sequence.id,
    );
    const initialWaiting = initial.blocks.find(
      (row) => row.blockId === entry.id,
    );
    expect(initialWaiting?.waiting).toBe(true);
    expect(
      initialWaiting?.rows.find((row) => row.facet.kind === "parent")
        ?.comparison,
    ).toBe("unchanged");
    expect(
      initialWaiting?.rows.find((row) => row.facet.kind === "order")
        ?.comparison,
    ).toBe("unchanged");
    expect(
      initialWaiting?.rows.find(
        (row) => row.facet.kind === "data" && row.facet.key === "title-field",
      )?.comparison,
    ).toBe("project-only");
    const source = f.cue.items.find((item) => item.id === "waiting-child");
    if (!source || "kind" in source) throw Error("fixture source missing");
    f.cue.revision++;
    source.revision++;
    source.title = "source title";
    source.data.values["title-field"] = "source data";
    source.instance.overrides["title-color"] = "#222222";
    const reviewed = buildPlayoutProjectSourceReview(
      added.project,
      f.cue,
      f.sequence.id,
    );
    const waiting = reviewed.blocks.find((row) => row.blockId === entry.id);
    expect(
      waiting?.rows.find(
        (row) => row.facet.kind === "data" && row.facet.key === "title-field",
      )?.comparison,
    ).toBe("conflict");
    expect(reviewed.pendingCount).toBeGreaterThanOrEqual(3);
    const before = structuredClone(added.project);
    const outputBefore = prepare(
      added.project,
      first.id,
      f.authored.publication,
    );
    const applied = applyPlayoutProjectSourceReview(added.project, f.cue, {
      sequenceId: f.sequence.id,
      blocks: [
        {
          blockId: entry.id,
          decisions: [
            { facet: { kind: "data", key: "title-field" }, choice: "source" },
            {
              facet: { kind: "overrides", key: "title-color" },
              choice: "project",
            },
            { facet: { kind: "title" }, choice: "skip" },
          ],
        },
      ],
    });
    const next = applied.project.sequences[0]?.waiting?.[0];
    if (!next) throw Error("waiting lost after apply");
    expect(nativePlayoutUsage(next.usage).data.values["title-field"]).toBe(
      "source data",
    );
    expect(
      nativePlayoutUsage(next.usage).instance.overrides["title-color"],
    ).toBe("#333333");
    expect(next.usage.title).toBe(entry.usage.title);
    expect(next.sourceSeed).toEqual(entry.sourceSeed);
    expect(next.sourceItemRevision).toBe(entry.sourceItemRevision);
    expect(next.requested).toEqual(entry.requested);
    expect(next.reason).toBe(entry.reason);
    expect(Object.hasOwn(next, "startGu")).toBe(false);
    expect(next.sourceCheckpoint?.acknowledgements).toHaveLength(2);
    expect(next.revision).toBe(entry.revision + 1);
    expect(applied.project.source).toEqual(before.source);
    expect(applied.project.sequences[0]?.blocks).toEqual(
      before.sequences[0]?.blocks,
    );
    expect(applied.project.sequences[1]).toEqual(before.sequences[1]);
    expect(added.project).toEqual(before);
    expect(
      prepare(applied.project, first.id, f.authored.publication).candidate
        .layers,
    ).toEqual(outputBefore.candidate.layers);
    const remaining = buildPlayoutProjectSourceReview(
      applied.project,
      f.cue,
      f.sequence.id,
    ).blocks.find((row) => row.blockId === entry.id);
    expect(
      remaining?.rows.find((row) => row.facet.kind === "title")?.comparison,
    ).toBe("source-only");
    expect(
      remaining?.rows.find(
        (row) => row.facet.kind === "data" && row.facet.key === "title-field",
      )?.comparison,
    ).toBe("unchanged");
  });
  it("surfaces waiting cue deletion, kind and design changes while preserving structural fences", () => {
    for (const kind of ["deleted", "section", "design"] as const) {
      const f = fixture();
      const material = f.sourceMaterial("waiting-child", "hold");
      const first = f.block("first");
      const added = f.add(material, {
        afterBlockId: first.id,
        parentBlockId: first.parentBlockId,
        trackId: first.trackId,
      });
      const entry = added.project.sequences[0]?.waiting?.[0];
      if (!entry) throw Error("waiting fixture missing");
      f.cue.revision++;
      if (kind === "deleted")
        f.cue.items = f.cue.items.filter((item) => item.id !== "waiting-child");
      else {
        const index = f.cue.items.findIndex(
          (item) => item.id === "waiting-child",
        );
        const source = f.cue.items[index];
        if (!source || "kind" in source) throw Error("source missing");
        if (kind === "section")
          f.cue.items[index] = {
            schemaVersion: 1,
            kind: "section",
            id: source.id,
            title: source.title,
            revision: source.revision + 1,
            workspaceId: source.workspaceId,
            cuesheetId: source.cuesheetId,
            parentId: null,
          };
        else {
          source.revision++;
          source.instance.definitionRef.revision++;
        }
      }
      const before = structuredClone(added.project);
      const review = buildPlayoutProjectSourceReview(
        added.project,
        f.cue,
        f.sequence.id,
      );
      const waiting = review.blocks.find((row) => row.blockId === entry.id);
      expect(waiting?.waiting).toBe(true);
      expect(waiting?.state).toBe(
        kind === "deleted"
          ? "source-deleted"
          : kind === "section"
            ? "source-kind-changed"
            : "ready",
      );
      if (kind === "design")
        expect(waiting?.design).toBe("replacement-required");
      const request = {
        sequenceId: f.sequence.id,
        blocks: [
          {
            blockId: entry.id,
            decisions: [
              {
                facet: { kind: "data" as const, key: "title-field" },
                choice: "source" as const,
              },
            ],
          },
        ],
      };
      expect(() =>
        applyPlayoutProjectSourceReview(added.project, f.cue, request),
      ).toThrow(
        kind === "design"
          ? "playout_source_design_replacement_required"
          : "playout_source_structural_decision_required",
      );
      expect(added.project).toEqual(before);
    }
  });
  it("keeps waiting structural baselines fixed and requires explicit decisions for source parent/order changes", () => {
    const f = fixture();
    const material = f.sourceMaterial("waiting-child", "hold");
    const first = f.block("first");
    const added = f.add(material, {
      afterBlockId: first.id,
      parentBlockId: first.parentBlockId,
      trackId: first.trackId,
    });
    const entry = added.project.sequences[0]?.waiting?.[0];
    if (!entry) throw Error("waiting missing");
    const source = f.cue.items.find((item) => item.id === "waiting-child");
    if (!source || "kind" in source) throw Error("source missing");
    f.cue.revision++;
    source.revision++;
    source.parentId = null;
    const review = buildPlayoutProjectSourceReview(
      added.project,
      f.cue,
      f.sequence.id,
    );
    const row = review.blocks
      .find((row) => row.blockId === entry.id)
      ?.rows.find((row) => row.facet.kind === "parent");
    expect(row?.comparison).toBe("source-only");
    expect(row?.project).toEqual({ state: "value", value: "hold" });
    expect(() =>
      applyPlayoutProjectSourceReview(added.project, f.cue, {
        sequenceId: f.sequence.id,
        blocks: [
          {
            blockId: entry.id,
            decisions: [{ facet: { kind: "parent" }, choice: "source" }],
          },
        ],
      }),
    ).toThrow("playout_source_structural_decision_required");
    const applied = applyPlayoutProjectSourceReview(added.project, f.cue, {
      sequenceId: f.sequence.id,
      blocks: [
        {
          blockId: entry.id,
          decisions: [{ facet: { kind: "parent" }, choice: "project" }],
        },
      ],
    });
    expect(applied.project.sequences[0]?.waiting?.[0]?.sourceSeed).toEqual(
      entry.sourceSeed,
    );
    expect(applied.project.sequences[0]?.waiting?.[0]?.requested).toEqual(
      entry.requested,
    );
  });
  it("rejects duplicate waiting origins, missing capture and regressed source heads without seeding legacy entries", () => {
    const f = fixture();
    const material = f.sourceMaterial("waiting-child", "hold");
    const first = f.block("first");
    const added = f.add(material, {
      afterBlockId: first.id,
      parentBlockId: first.parentBlockId,
      trackId: first.trackId,
    });
    const entry = added.project.sequences[0]?.waiting?.[0];
    const sequence = added.project.sequences[0];
    if (!entry || !sequence) throw Error("waiting missing");
    const missing = structuredClone(added.project);
    const missingEntry = missing.sequences[0]?.waiting?.[0];
    if (!missingEntry) throw Error("waiting missing");
    delete missingEntry.sourceSeed;
    expect(() =>
      buildPlayoutProjectSourceReview(missing, f.cue, f.sequence.id),
    ).toThrow("playout_source_initial_graphic_missing");
    const duplicate = structuredClone(entry);
    duplicate.id = "duplicate-entry";
    duplicate.usage.id = duplicate.id;
    nativePlayoutUsage(duplicate.usage).instance.id = "duplicate-instance";
    sequence.waiting?.push(duplicate);
    expect(() =>
      buildPlayoutProjectSourceReview(added.project, f.cue, f.sequence.id),
    ).toThrow("playout_source_sequence_origin_ambiguous");
    sequence.waiting?.pop();
    const head = { ...f.cue, revision: 10, items: f.project.source.items };
    expect(() =>
      buildPlayoutProjectSourceReview(added.project, head, f.sequence.id),
    ).toThrow("playout_source_checkpoint_identity_mismatch");
    expect(entry.sourceSeed).toEqual(material.sourceSeed);
  });
  it("reimports an initial item at its explicitly chosen latest baseline instead of altering the global snapshot", () => {
    const f = fixture();
    f.sequence.blocks = f.sequence.blocks.filter(
      (block) => block.sourceItemId !== "last",
    );
    const source = f.cue.items.find((item) => item.id === "last");
    if (!source || "kind" in source) throw Error("fixture source missing");
    source.revision++;
    source.data.values["title-field"] = "latest explicitly imported";
    const seed = capturePlayoutProjectSourceSeed(f.cue, source.id);
    const material: PlayoutUrgentMaterial = {
      usage: source,
      sourceOrigin: {
        kind: "cue",
        workspaceId: f.project.workspaceId,
        cuesheetId: f.cue.cuesheetId,
        sourceItemId: source.id,
      },
      sourceItemId: source.id,
      sourceItemRevision: source.revision,
      sourceSectionId: "section",
      sourceSeed: seed,
      sourceCheckpoint: createPlayoutSourceCheckpoint(
        seed.origin,
        seed.version,
      ),
      steps: [],
    };
    const added = f.add(material);
    const review = buildPlayoutProjectSourceReview(
      added.project,
      f.cue,
      f.sequence.id,
    );
    expect(
      review.blocks
        .find((block) => block.blockId === added.entryId)
        ?.rows.every((row) => row.comparison === "unchanged"),
    ).toBe(true);
    expect(added.project.source).toEqual(f.project.source);
    const future = structuredClone(added.project);
    const entry = future.sequences[0]?.blocks.find(
      (block) => block.id === added.entryId,
    );
    if (!entry?.sourceSeed || !entry.sourceCheckpoint)
      throw Error("fixture seed missing");
    entry.sourceSeed.version.cuesheetRevision = 12;
    entry.sourceCheckpoint.seed.cuesheetRevision = 12;
    expect(() =>
      buildPlayoutProjectSourceReview(future, f.cue, f.sequence.id),
    ).toThrow("playout_source_checkpoint_identity_mismatch");
  });
  it("preserves missing copy anchors as missing rather than silently converting them to append", () => {
    const f = fixture();
    const added = f.add(f.publication, {
      afterBlockId: "missing-block",
      parentBlockId: null,
      trackId: "missing-track",
    });
    const sequence = added.project.sequences[0];
    if (!sequence) throw Error("fixture sequence missing");
    const copy = copyPlayoutSequence(sequence, "copy", ids("copy"));
    expect(copy.waiting?.[0]?.requested).toEqual({
      afterBlockId: "missing-block",
      parentBlockId: null,
      trackId: "missing-track",
    });
    expect(
      proposePlayoutUrgentPlacement(copy, {
        placement: copy.waiting?.[0]?.requested ?? position,
        steps: [],
      }),
    ).toMatchObject({ kind: "waiting", reason: "anchor-missing" });
  });
  it("keeps parent padding and the global GU boundary without resizing any existing interval", () => {
    const f = fixture();
    const before = structuredClone(f.sequence);
    const parent = f.block("hold");
    expect(
      proposePlayoutUrgentPlacement(f.sequence, {
        placement: {
          afterBlockId: null,
          parentBlockId: parent.id,
          trackId: f.block("first").trackId,
          startGu: parent.startGu,
        },
        steps: [],
      }),
    ).toMatchObject({ kind: "waiting", reason: "parent-range" });
    expect(
      proposePlayoutUrgentPlacement(f.sequence, {
        placement: { ...position, startGu: 99_999 },
        steps: [],
      }),
    ).toMatchObject({ kind: "waiting", reason: "no-space" });
    expect(f.sequence).toEqual(before);
  });
  it("copies waiting and added cue baselines independently while remapping generated anchors", () => {
    const f = fixture();
    const first = f.block("first");
    const material = f.sourceMaterial("urgent-child", "hold");
    const added = f.add(material, {
      afterBlockId: first.id,
      parentBlockId: first.parentBlockId,
      trackId: first.trackId,
    });
    const sequence = added.project.sequences[0];
    if (!sequence) throw Error("sequence missing");
    const copy = copyPlayoutSequence(sequence, "긴급 순서", ids("copy"));
    const original = sequence.waiting?.[0];
    const waiting = copy.waiting?.[0];
    expect(waiting?.id).not.toBe(original?.id);
    expect(nativePlayoutUsage(waiting?.usage).instance.id).not.toBe(
      nativePlayoutUsage(original?.usage).instance.id,
    );
    expect(waiting?.sourceSeed).toEqual(original?.sourceSeed);
    expect(waiting?.sourceCheckpoint).toEqual(original?.sourceCheckpoint);
    expect(waiting?.requested.afterBlockId).toBe(
      copy.blocks.find((block) => block.sourceItemId === "first")?.id,
    );
    expect(waiting?.requested.parentBlockId).toBe(
      copy.blocks.find((block) => block.sourceItemId === "hold")?.id,
    );
    expect(waiting?.requested.trackId).toBe(
      copy.blocks.find((block) => block.sourceItemId === "first")?.trackId,
    );
    if (!waiting?.sourceSeed || !original?.sourceSeed)
      throw Error("seed missing");
    waiting.sourceSeed.facets[0] = {
      facet: { kind: "title" },
      cell: { state: "value", value: "only-copy" },
    };
    expect(original.sourceSeed).toEqual(material.sourceSeed);
  });
  it("rejects stale project, counter exhaustion, source seed drift and combined entry overflow without input mutation", () => {
    const f = fixture();
    const before = structuredClone(f.project);
    expect(() =>
      insertPlayoutUrgentEntry(
        f.project,
        {
          expectedRevision: 9,
          sequenceId: f.sequence.id,
          material: f.publication,
          placement: position,
        },
        ids("new"),
      ),
    ).toThrow("revision_conflict");
    f.project.revision = Number.MAX_SAFE_INTEGER;
    expect(() => f.add()).toThrow("revision_exhausted");
    f.project.revision = 1;
    const material = f.sourceMaterial("new");
    if (!material.sourceSeed) throw Error("seed missing");
    material.sourceSeed.origin.sourceItemId = "other";
    expect(() => f.add(material)).toThrow();
    const queued = f.add(f.publication, { ...position, startGu: 0 });
    const sequence = queued.project.sequences[0];
    const original = sequence?.waiting?.[0];
    if (!sequence || !original) throw Error("waiting missing");
    sequence.waiting = Array.from({ length: 497 }, (_, index) => ({
      ...structuredClone(original),
      id: `waiting-${index}`,
      usage: { ...structuredClone(original.usage), id: `waiting-${index}` },
    }));
    expect(playoutProjectSchema.safeParse(queued.project).success).toBe(false);
    expect(f.project).toEqual(before);
  });
  it("validates input removal and image references without accepting arbitrary values or client-built materials", () => {
    for (const kind of ["block.input", "waiting.input"] as const) {
      const target =
        kind === "block.input"
          ? { blockId: "block" }
          : { waitingId: "waiting" };
      expect(
        playoutEditSchema.safeParse({
          expectedRevision: 1,
          edit: { kind, sequenceId: "sequence", ...target, fieldId: "photo" },
        }).success,
      ).toBe(true);
      expect(
        playoutEditSchema.safeParse({
          expectedRevision: 1,
          edit: {
            kind,
            sequenceId: "sequence",
            ...target,
            fieldId: "photo",
            value: { type: "asset", asset: { id: "photo", revision: 1 } },
          },
        }).success,
      ).toBe(true);
      expect(
        playoutEditSchema.safeParse({
          expectedRevision: 1,
          edit: {
            kind,
            sequenceId: "sequence",
            ...target,
            fieldId: "photo",
            value: { type: "url", url: "https://invalid" },
          },
        }).success,
      ).toBe(false);
    }
    expect(
      playoutUrgentAddRequestSchema.safeParse({
        expectedRevision: 1,
        sequenceId: "sequence",
        source: {
          kind: "publication",
          definitionRef: { id: "pub", revision: 1 },
        },
        placement: position,
        reviewToken: "a".repeat(64),
        sourceSeed: {},
      }).success,
    ).toBe(false);
  });
});

it("rejects urgent placement on a locked track without changing the project", () => {
  const f = fixture();
  const track = f.sequence.tracks[0];
  if (!track) throw Error("track fixture");
  track.locked = true;
  const before = structuredClone(f.project);
  expect(() =>
    f.add(f.publication, { ...position, trackId: track.id }),
  ).toThrow("timeline_track_locked");
  expect(f.project).toEqual(before);
});
