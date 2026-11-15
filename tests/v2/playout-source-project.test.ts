import { describe, expect, it } from "vitest";
import {
  type CuesheetItem,
  type GraphicUsage,
  validateGraphicUsage,
} from "../../packages/contracts/src/authoring";
import {
  copyPlayoutSequence,
  createPlayoutSequence,
  type PlayoutBlock,
  type PlayoutProject,
  playoutLayoutSchema,
  swapPlayoutBlocks,
} from "../../packages/contracts/src/playout";
import {
  applyPlayoutProjectSourceReview,
  buildPlayoutProjectSourceReview,
  type PlayoutProjectSourceCue,
  type PlayoutProjectSourceReview,
  playoutProjectSourceApplySchema,
  playoutProjectSourceReviewSchema,
} from "../../packages/contracts/src/playout-source-project";
import {
  type PlayoutSourceDecision,
  type PlayoutSourceFacet,
  playoutSourceFacetKey,
} from "../../packages/contracts/src/playout-source-review";
import { canonicalJson } from "../../packages/contracts/src/values";
import { authoringFixture } from "./fixtures/authoring";
import { nativePlayoutUsage } from "./helpers/native-playout";

const data = (key: string): PlayoutSourceFacet => ({ kind: "data", key });
function ids(prefix: string) {
  let count = 0;
  return () => `${prefix}-${++count}`;
}
function fixture(legacy = false) {
  const authored = authoringFixture();
  const graphic = (
    id: string,
    parentId: string | null = null,
  ): GraphicUsage => ({
    ...structuredClone(authored.usage),
    id,
    parentId,
    title: `${id} 제목`,
    revision: 3,
    data: { revision: 7, values: { "title-field": `${id} 기준 문구` } },
  });
  const section = (id: string): CuesheetItem => ({
    schemaVersion: 1,
    kind: "section",
    id,
    title: id,
    workspaceId: authored.usage.workspaceId,
    cuesheetId: authored.usage.cuesheetId,
    revision: 3,
    parentId: null,
  });
  const items: CuesheetItem[] = [
    section("section-a"),
    graphic("parent"),
    graphic("child-a", "parent"),
    graphic("child-b", "parent"),
    graphic("sibling"),
    section("section-b"),
    graphic("last"),
  ];
  const sequence = createPlayoutSequence(
    items,
    playoutLayoutSchema.parse({}),
    ids("main"),
    undefined,
    "프로젝트",
    legacy ? undefined : 10,
  );
  const project: PlayoutProject = {
    schemaVersion: 2,
    id: "project",
    workspaceId: authored.usage.workspaceId,
    programId: null,
    title: "프로젝트",
    revision: 8,
    outlet: "1TV",
    airDate: "2026-10-04",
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
  const current: PlayoutProjectSourceCue = {
    workspaceId: project.workspaceId,
    cuesheetId: project.source.cuesheetId,
    revision: 11,
    items: structuredClone(items),
  };
  const source = (id: string) => {
    const item = current.items.find((entry) => entry.id === id);
    if (!item || "kind" in item) throw new Error("fixture graphic missing");
    return item;
  };
  const build = () =>
    buildPlayoutProjectSourceReview(project, current, sequence.id);
  const apply = (sourceId: string, decisions: PlayoutSourceDecision[]) =>
    applyPlayoutProjectSourceReview(project, current, {
      sequenceId: sequence.id,
      blocks: [{ blockId: block(project, sourceId).id, decisions }],
    });
  return {
    project,
    current,
    sequence,
    source,
    graphic,
    section,
    build,
    apply,
    authored,
  };
}
function block(project: PlayoutProject, sourceId: string, sequenceIndex = 0) {
  const target = project.sequences[sequenceIndex]?.blocks.find(
    (entry) => entry.sourceItemId === sourceId,
  );
  if (!target) throw new Error("fixture block missing");
  return target;
}
function reviewRow(
  review: PlayoutProjectSourceReview,
  sourceId: string,
  facet: PlayoutSourceFacet,
) {
  const result = review.blocks
    .find((entry) => entry.sourceItemId === sourceId)
    ?.rows.find(
      (entry) =>
        playoutSourceFacetKey(entry.facet) === playoutSourceFacetKey(facet),
    );
  if (!result) throw new Error("fixture review row missing");
  return result;
}
const layoutOf = (target: PlayoutBlock) => ({
  id: target.id,
  trackId: target.trackId,
  startGu: target.startGu,
  widthGu: target.widthGu,
  parentBlockId: target.parentBlockId,
  sourceSectionId: target.sourceSectionId,
  sourceItemRevision: target.sourceItemRevision,
  steps: target.steps,
  usageId: target.usage.id,
  parentId: target.usage.parentId,
  instanceId: nativePlayoutUsage(target.usage).instance.id,
});

describe("project source review bridge", () => {
  it("explicitly keeps a deleted source without repeated alarms, then removes only its selected sequence block without closing gaps", () => {
    const f = fixture();
    f.project.sequences.push(
      copyPlayoutSequence(f.sequence, "긴급", ids("copy")),
    );
    f.current.items = f.current.items.filter((i) => i.id !== "last");
    const initial = structuredClone(f.project);
    const id = block(f.project, "last").id;
    const kept = applyPlayoutProjectSourceReview(f.project, f.current, {
      sequenceId: f.sequence.id,
      blocks: [{ blockId: id, decisions: [], deletion: "keep" }],
    });
    expect(kept.project.source).toEqual(initial.source);
    expect(kept.project.sequences[1]).toEqual(initial.sequences[1]);
    expect(layoutOf(block(kept.project, "last"))).toEqual(
      layoutOf(block(initial, "last")),
    );
    expect(block(kept.project, "last").sourceDeletedRevision).toBe(
      f.current.revision,
    );
    expect(
      buildPlayoutProjectSourceReview(kept.project, f.current, f.sequence.id)
        .pendingCount,
    ).toBe(0);
    expect(
      buildPlayoutProjectSourceReview(
        kept.project,
        f.current,
        initial.sequences[1]?.id ?? "",
      ).pendingCount,
    ).toBe(1);
    const repeated = applyPlayoutProjectSourceReview(kept.project, f.current, {
      sequenceId: f.sequence.id,
      blocks: [{ blockId: id, decisions: [], deletion: "keep" }],
    });
    expect(repeated.changed).toBe(false);
    f.current.revision++;
    f.source("parent").revision++;
    f.source("parent").title = "다음 기자 수정";
    expect(
      buildPlayoutProjectSourceReview(kept.project, f.current, f.sequence.id)
        .pendingCount,
    ).toBe(1);
    const removed = applyPlayoutProjectSourceReview(kept.project, f.current, {
      sequenceId: f.sequence.id,
      blocks: [{ blockId: id, decisions: [], deletion: "remove" }],
    });
    expect(removed.project.sequences[0]?.blocks).toEqual(
      kept.project.sequences[0]?.blocks.filter((b) => b.id !== id),
    );
    expect(removed.accepted[0]?.deletion).toBe("remove");
    expect(f.project).toEqual(initial);
  });
  it("rejects implicit descendant deletion and removes an explicitly reviewed deleted subtree atomically", () => {
    const f = fixture();
    const ids = ["parent", "child-a", "child-b"];
    f.current.items = f.current.items.filter((i) => !ids.includes(i.id));
    const decisions = ids.map((id) => ({
      blockId: block(f.project, id).id,
      decisions: [],
      deletion: "remove" as const,
    }));
    const before = structuredClone(f.project);
    expect(() =>
      applyPlayoutProjectSourceReview(f.project, f.current, {
        sequenceId: f.sequence.id,
        blocks: decisions.slice(0, 1),
      }),
    ).toThrow("playout_source_structure_children_required");
    const after = applyPlayoutProjectSourceReview(f.project, f.current, {
      sequenceId: f.sequence.id,
      blocks: decisions,
    });
    expect(after.project.sequences[0]?.blocks).toEqual(
      before.sequences[0]?.blocks.filter(
        (b) => !ids.includes(b.sourceItemId ?? ""),
      ),
    );
    expect(f.project).toEqual(before);
    expect(() =>
      applyPlayoutProjectSourceReview(f.project, f.current, {
        sequenceId: f.sequence.id,
        blocks: [
          {
            blockId: block(f.project, "last").id,
            decisions: [],
            deletion: "remove",
          },
        ],
      }),
    ).toThrow("playout_source_block_decision_invalid");
  });
  it("applies an explicit source parent change without moving blocks or refreshing their inputs", () => {
    const f = fixture();
    const child = block(f.project, "child-a");
    f.source("child-a").parentId = null;
    f.source("child-a").revision++;
    const before = structuredClone(f.project);
    const result = applyPlayoutProjectSourceReview(f.project, f.current, {
      sequenceId: f.sequence.id,
      blocks: [
        {
          blockId: child.id,
          replaceStructure: true,
          decisions: [{ facet: { kind: "parent" }, choice: "source" }],
          placement: { startGu: child.startGu, trackId: child.trackId },
        },
      ],
    });
    const next = block(result.project, "child-a");
    expect(next.parentBlockId).toBeNull();
    expect(next.usage.parentId).toBeNull();
    expect(next.startGu).toBe(child.startGu);
    expect(next.widthGu).toBe(child.widthGu);
    expect(next.trackId).toBe(child.trackId);
    expect(nativePlayoutUsage(next.usage).data).toEqual(
      nativePlayoutUsage(child.usage).data,
    );
    expect(
      result.project.sequences[0]?.blocks.filter((b) => b.id !== child.id),
    ).toEqual(before.sequences[0]?.blocks.filter((b) => b.id !== child.id));
    expect(
      reviewRow(
        buildPlayoutProjectSourceReview(
          result.project,
          f.current,
          f.sequence.id,
        ),
        "child-a",
        { kind: "parent" },
      ).comparison,
    ).toBe("unchanged");
  });
  it("applies a source section to layout identity while retaining captured source/seed and geometry", () => {
    const f = fixture();
    const target = block(f.project, "last");
    const last = f.source("last");
    f.current.items = f.current.items.filter((i) => i.id !== "last");
    f.current.items.splice(
      f.current.items.findIndex((i) => i.id === "section-b"),
      0,
      last,
    );
    const result = applyPlayoutProjectSourceReview(f.project, f.current, {
      sequenceId: f.sequence.id,
      blocks: [
        {
          blockId: target.id,
          replaceStructure: true,
          decisions: [{ facet: { kind: "section" }, choice: "source" }],
          placement: { startGu: target.startGu, trackId: target.trackId },
        },
      ],
    });
    const next = block(result.project, "last");
    expect(next.layoutSectionId).toBe("section-a");
    expect(next.sourceSectionId).toBe("section-b");
    expect(next.sourceSeed).toEqual(target.sourceSeed);
    expect(layoutOf(next)).toEqual(layoutOf(target));
    expect(
      reviewRow(
        buildPlayoutProjectSourceReview(
          result.project,
          f.current,
          f.sequence.id,
        ),
        "last",
        { kind: "section" },
      ).comparison,
    ).toBe("unchanged");
  });
  it("requires explicit nonoverlapping positions to adopt cue order; preserves all unselected blocks", () => {
    const f = fixture();
    const a = block(f.project, "child-a"),
      b = block(f.project, "child-b");
    const ai = f.current.items.findIndex((i) => i.id === "child-a"),
      bi = f.current.items.findIndex((i) => i.id === "child-b");
    [f.current.items[ai], f.current.items[bi]] = [
      f.current.items[bi] as CuesheetItem,
      f.current.items[ai] as CuesheetItem,
    ];
    const targets = [
      {
        blockId: a.id,
        replaceStructure: true,
        decisions: [
          { facet: { kind: "order" } as const, choice: "source" as const },
        ],
        placement: { startGu: b.startGu, trackId: a.trackId },
      },
      {
        blockId: b.id,
        replaceStructure: true,
        decisions: [
          { facet: { kind: "order" } as const, choice: "source" as const },
        ],
        placement: { startGu: a.startGu, trackId: b.trackId },
      },
    ];
    const before = structuredClone(f.project);
    const firstTarget = targets[0];
    if (!firstTarget) throw new Error("order fixture missing");
    expect(() =>
      applyPlayoutProjectSourceReview(f.project, f.current, {
        sequenceId: f.sequence.id,
        blocks: targets.slice(0, 1),
      }),
    ).toThrow("playout_source_structure_no_space");
    expect(() =>
      applyPlayoutProjectSourceReview(f.project, f.current, {
        sequenceId: f.sequence.id,
        blocks: [
          {
            ...firstTarget,
            placement: { startGu: a.startGu, trackId: a.trackId },
          },
        ],
      }),
    ).toThrow("playout_source_structure_order_mismatch");
    const result = applyPlayoutProjectSourceReview(f.project, f.current, {
      sequenceId: f.sequence.id,
      blocks: targets,
    });
    expect(block(result.project, "child-a").startGu).toBe(b.startGu);
    expect(block(result.project, "child-b").startGu).toBe(a.startGu);
    expect(
      result.project.sequences[0]?.blocks.filter(
        (v) => ![a.id, b.id].includes(v.id),
      ),
    ).toEqual(
      before.sequences[0]?.blocks.filter((v) => ![a.id, b.id].includes(v.id)),
    );
    expect(
      buildPlayoutProjectSourceReview(result.project, f.current, f.sequence.id)
        .pendingCount,
    ).toBe(0);
    expect(f.project).toEqual(before);
  });

  it("reads legacy baselines from the immutable snapshot without seeding or mutating the project", () => {
    const f = fixture(true);
    const original = structuredClone(f.project);
    const review = f.build();
    expect(review.pendingCount).toBe(0);
    expect(review.blocks.every((entry) => entry.state === "ready")).toBe(true);
    expect(Object.hasOwn(review, "rows")).toBe(false);
    expect(f.project).toEqual(original);
    expect(Object.hasOwn(block(f.project, "child-a"), "sourceCheckpoint")).toBe(
      false,
    );
    expect(playoutProjectSourceReviewSchema.parse(review)).toEqual(review);
  });
  it("uses original parent/section IDs and same-parent siblings instead of generated blocks or flattened cue positions", () => {
    const f = fixture();
    const review = f.build();
    expect(reviewRow(review, "child-a", { kind: "parent" }).source).toEqual({
      state: "value",
      value: "parent",
    });
    expect(reviewRow(review, "child-a", { kind: "parent" }).project).toEqual(
      reviewRow(review, "child-a", { kind: "parent" }).source,
    );
    expect(reviewRow(review, "child-a", { kind: "order" }).baseline).toEqual({
      state: "value",
      value: { previousSourceItemId: null, nextSourceItemId: "child-b" },
    });
    expect(reviewRow(review, "parent", { kind: "order" }).source).toEqual({
      state: "value",
      value: { previousSourceItemId: null, nextSourceItemId: "sibling" },
    });
    expect(reviewRow(review, "last", { kind: "section" }).source).toEqual({
      state: "value",
      value: "section-b",
    });
  });
  it("compares GU placement as local order without resetting the timeline", () => {
    const f = fixture();
    f.project.sequences[0] = swapPlayoutBlocks(
      f.sequence,
      block(f.project, "child-a").id,
      block(f.project, "child-b").id,
    );
    const original = structuredClone(f.project);
    const review = f.build();
    expect(reviewRow(review, "child-a", { kind: "order" }).comparison).toBe(
      "project-only",
    );
    expect(review.pendingCount).toBe(0);
    expect(f.project).toEqual(original);
  });
  it("keeps same-GU track order stable when a sequence is copied with reversed generated IDs", () => {
    const f = fixture();
    f.sequence.tracks.push({ id: "aa-extra-track", title: "추가 트랙" });
    const first = block(f.project, "child-a");
    const second = block(f.project, "child-b");
    second.trackId = "aa-extra-track";
    second.startGu = first.startGu;
    let count = 100;
    const copied = copyPlayoutSequence(
      f.sequence,
      "복사",
      () => `copy-${--count}`,
    );
    f.project.sequences.push(copied);
    const before = f.build();
    const after = buildPlayoutProjectSourceReview(
      f.project,
      f.current,
      copied.id,
    );
    for (const sourceId of ["child-a", "child-b"])
      expect(reviewRow(after, sourceId, { kind: "order" }).project).toEqual(
        reviewRow(before, sourceId, { kind: "order" }).project,
      );
  });
  it("applies only selected fields while preserving local values, layout, global source, steps and the other sequence", () => {
    const f = fixture();
    const before = block(f.project, "child-a");
    nativePlayoutUsage(before.usage).instance.overrides = {
      "title-color": "#111111",
    };
    before.steps = [{ id: "step", label: "첫 단계" }];
    f.project.sequences.push(
      copyPlayoutSequence(f.sequence, "긴급", ids("copy")),
    );
    f.source("child-a").revision++;
    f.source("child-a").title = "기자 수정 제목";
    f.source("child-a").data.values["title-field"] = "기자 수정 문구";
    f.source("child-a").instance.overrides = { "title-color": "#222222" };
    const original = structuredClone(f.project);
    const result = f.apply("child-a", [
      { facet: data("title-field"), choice: "source" },
    ]);
    const next = block(result.project, "child-a");
    expect(result.changed).toBe(true);
    expect(nativePlayoutUsage(next.usage).data.values["title-field"]).toBe(
      "기자 수정 문구",
    );
    expect(next.usage.title).toBe(before.usage.title);
    expect(nativePlayoutUsage(next.usage).instance).toEqual(
      nativePlayoutUsage(before.usage).instance,
    );
    expect(layoutOf(next)).toEqual(layoutOf(before));
    expect(next.usage.revision).toBe(before.usage.revision + 1);
    expect(nativePlayoutUsage(next.usage).data.revision).toBe(
      nativePlayoutUsage(before.usage).data.revision + 1,
    );
    expect(next.revision).toBe(before.revision + 1);
    expect(result.project.revision).toBe(f.project.revision + 1);
    expect(result.project.sequences[0]?.revision).toBe(f.sequence.revision + 1);
    expect(result.project.source).toEqual(original.source);
    expect(result.project.sequences[1]).toEqual(original.sequences[1]);
    expect(f.project).toEqual(original);
    const review = buildPlayoutProjectSourceReview(
      result.project,
      f.current,
      f.sequence.id,
    );
    expect(reviewRow(review, "child-a", data("title-field")).comparison).toBe(
      "unchanged",
    );
    expect(reviewRow(review, "child-a", { kind: "title" }).comparison).toBe(
      "source-only",
    );
    expect(
      reviewRow(review, "child-a", { kind: "overrides", key: "title-color" })
        .comparison,
    ).toBe("conflict");
  });
  it("advances a keep-project baseline without incrementing value revisions or accepting skipped fields", () => {
    const f = fixture(true);
    const before = block(f.project, "child-a");
    nativePlayoutUsage(before.usage).data.values["title-field"] = "운영자 문구";
    f.source("child-a").revision++;
    f.source("child-a").data.values["title-field"] = "기자 문구";
    f.source("child-a").title = "기자 제목";
    const result = f.apply("child-a", [
      { facet: data("title-field"), choice: "project" },
      { facet: { kind: "title" }, choice: "skip" },
    ]);
    const next = block(result.project, "child-a");
    expect(next.usage).toEqual(before.usage);
    expect(next.revision).toBe(before.revision + 1);
    expect(result.accepted[0]?.changedFacets).toEqual([]);
    expect(next.sourceCheckpoint?.acknowledgements).toHaveLength(1);
    const review = buildPlayoutProjectSourceReview(
      result.project,
      f.current,
      f.sequence.id,
    );
    expect(reviewRow(review, "child-a", data("title-field")).comparison).toBe(
      "project-only",
    );
    expect(reviewRow(review, "child-a", { kind: "title" }).comparison).toBe(
      "source-only",
    );
    f.current.revision++;
    f.source("child-a").revision++;
    f.source("child-a").data.values["title-field"] = "기자 후속 수정";
    expect(
      reviewRow(
        buildPlayoutProjectSourceReview(
          result.project,
          f.current,
          f.sequence.id,
        ),
        "child-a",
        data("title-field"),
      ).comparison,
    ).toBe("conflict");
  });
  it("treats empty, skip-only and repeated acknowledgements as explicit no-ops", () => {
    const f = fixture(true);
    f.source("child-a").revision++;
    f.source("child-a").data.values["title-field"] = "기자 수정";
    for (const decisions of [
      [],
      [{ facet: data("title-field"), choice: "skip" as const }],
    ]) {
      const result = f.apply("child-a", decisions);
      expect(result.changed).toBe(false);
      expect(result.accepted).toEqual([]);
      expect(result.project).toEqual(f.project);
      expect(
        Object.hasOwn(block(result.project, "child-a"), "sourceCheckpoint"),
      ).toBe(false);
    }
    const first = f.apply("child-a", [
      { facet: data("title-field"), choice: "source" },
    ]);
    const second = applyPlayoutProjectSourceReview(first.project, f.current, {
      sequenceId: f.sequence.id,
      blocks: [
        {
          blockId: block(first.project, "child-a").id,
          decisions: [{ facet: data("title-field"), choice: "source" }],
        },
      ],
    });
    expect(second.changed).toBe(false);
    expect(second.project).toEqual(first.project);
  });
  it("preserves copied sequence provenance independently while applying only the explicitly targeted block", () => {
    const f = fixture();
    const copied = copyPlayoutSequence(f.sequence, "다른 순서", ids("copy"));
    f.project.sequences.push(copied);
    const before = structuredClone(f.project);
    f.source("child-a").revision++;
    f.source("child-a").title = "복사본에만 적용할 제목";
    const result = applyPlayoutProjectSourceReview(f.project, f.current, {
      sequenceId: copied.id,
      blocks: [
        {
          blockId: block(f.project, "child-a", 1).id,
          decisions: [{ facet: { kind: "title" }, choice: "source" }],
        },
      ],
    });
    expect(result.project.sequences[0]).toEqual(before.sequences[0]);
    expect(block(result.project, "child-a", 1).usage.title).toBe(
      "복사본에만 적용할 제목",
    );
    expect(
      block(result.project, "child-a", 1).sourceCheckpoint?.origin,
    ).toEqual(block(before, "child-a").sourceCheckpoint?.origin);
    expect(result.project.source).toEqual(before.source);
    expect(f.project).toEqual(before);
  });
  it("preserves own special map keys, explicit null/empty values and deliberate absence across namespaces", () => {
    const f = fixture();
    const source = f.source("child-a");
    const before = block(f.project, "child-a");
    source.revision++;
    source.data.values = Object.fromEntries([
      ["__proto__", ""],
      ["constructor", "own data"],
    ]);
    source.instance.overrides = Object.fromEntries([["__proto__", "#222222"]]);
    source.instance.editorOverrides = Object.fromEntries([["__proto__", null]]);
    const result = f.apply("child-a", [
      { facet: data("title-field"), choice: "source" },
      { facet: data("__proto__"), choice: "source" },
      { facet: data("constructor"), choice: "source" },
      { facet: { kind: "overrides", key: "__proto__" }, choice: "source" },
      {
        facet: { kind: "editorOverrides", key: "__proto__" },
        choice: "source",
      },
    ]);
    const next = block(result.project, "child-a");
    expect(
      Object.hasOwn(nativePlayoutUsage(next.usage).data.values, "title-field"),
    ).toBe(false);
    expect(
      Object.hasOwn(nativePlayoutUsage(next.usage).data.values, "__proto__"),
    ).toBe(true);
    expect(
      Object.getOwnPropertyDescriptor(
        nativePlayoutUsage(next.usage).data.values,
        "__proto__",
      )?.value,
    ).toBe("");
    expect(nativePlayoutUsage(next.usage).data.values.constructor).toBe(
      "own data",
    );
    expect(
      Object.getOwnPropertyDescriptor(
        nativePlayoutUsage(next.usage).instance.overrides,
        "__proto__",
      )?.value,
    ).toBe("#222222");
    expect(
      Object.getOwnPropertyDescriptor(
        nativePlayoutUsage(next.usage).instance.editorOverrides ?? {},
        "__proto__",
      )?.value,
    ).toBe(null);
    expect(nativePlayoutUsage(next.usage).instance.revision).toBe(
      nativePlayoutUsage(before.usage).instance.revision + 1,
    );
    expect(nativePlayoutUsage(next.usage).data.revision).toBe(
      nativePlayoutUsage(before.usage).data.revision + 1,
    );
    expect(next.usage.revision).toBe(before.usage.revision + 1);
    expect(result.project.revision).toBe(f.project.revision + 1);
    expect(
      Object.getPrototypeOf(nativePlayoutUsage(next.usage).data.values),
    ).toBe(Object.prototype);
  });
  it("returns deletion, kind-change and design-replacement states without pretending to execute them", () => {
    for (const state of ["delete", "kind", "design"] as const) {
      const f = fixture();
      if (state === "delete")
        f.current.items = f.current.items.filter((item) => item.id !== "last");
      if (state === "kind")
        f.current.items[
          f.current.items.findIndex((item) => item.id === "last")
        ] = { ...f.section("last"), revision: 4 };
      if (state === "design") {
        f.source("last").revision++;
        f.source("last").instance.definitionRef.revision++;
      }
      const review = f.build();
      const target = review.blocks.find((item) => item.sourceItemId === "last");
      expect(target?.state).toBe(
        state === "delete"
          ? "source-deleted"
          : state === "kind"
            ? "source-kind-changed"
            : "ready",
      );
      if (state === "design")
        expect(target?.design).toBe("replacement-required");
      else expect(target?.rows).toEqual([]);
      expect(() =>
        f.apply("last", [
          {
            facet: state === "design" ? { kind: "design" } : { kind: "title" },
            choice: "source",
          },
        ]),
      ).toThrow(
        state === "design"
          ? "playout_source_design_replacement_required"
          : "playout_source_structural_decision_required",
      );
    }
  });
  it("lists new graphics and initial graphics missing from this sequence as explicit additions", () => {
    const f = fixture();
    f.sequence.blocks = f.sequence.blocks.filter(
      (item) => item.sourceItemId !== "last",
    );
    f.current.items.push(f.graphic("urgent"));
    const review = f.build();
    expect(
      review.additions.map((item) => [
        item.sourceItemId,
        item.state,
        item.sourceNew,
      ]),
    ).toEqual([
      ["last", "not-in-sequence", false],
      ["urgent", "new-source", true],
    ]);
    expect(review.additions[1]?.sourceSectionId).toBe("section-b");
    expect(
      f.sequence.blocks.some((item) => item.sourceItemId === "urgent"),
    ).toBe(false);
    expect(review.pendingCount).toBeGreaterThanOrEqual(2);
  });
  it("rejects origin/seed drift, invalid cue structure and stale item incarnations", () => {
    const cases: Array<(f: ReturnType<typeof fixture>) => void> = [
      (f) => {
        f.current.workspaceId = "other-workspace";
      },
      (f) => {
        f.current.items.push(
          structuredClone(f.current.items[0] as CuesheetItem),
        );
      },
      (f) => {
        f.source("child-a").parentId = "missing-parent";
      },
      (f) => {
        f.source("child-a").parentId = "last";
      },
      (f) => {
        f.source("child-a").revision = 2;
      },
      (f) => {
        const seed = block(f.project, "child-a").sourceCheckpoint?.seed;
        if (seed) seed.cuesheetRevision = 9;
      },
      (f) => {
        f.project.source.items = f.project.source.items.filter(
          (item) => item.id !== "last",
        );
      },
    ];
    for (const alter of cases) {
      const f = fixture();
      alter(f);
      expect(() => f.build()).toThrow();
    }
  });
  it("guards the whole cue token and missing-sequence item incarnations instead of checking only visible blocks", () => {
    const f = fixture();
    f.sequence.blocks = [];
    f.current.revision = f.project.source.revision;
    f.current.items.push(f.graphic("new-at-same-cue-revision"));
    expect(() => f.build()).toThrow(
      "playout_source_cuesheet_content_token_mismatch",
    );
    f.current.revision++;
    f.current.items.pop();
    f.source("last").title = "same item token changed title";
    expect(() => f.build()).toThrow(
      "playout_source_item_content_token_mismatch",
    );
    f.source("last").title = "last 제목";
    f.source("last").revision--;
    expect(() => f.build()).toThrow("playout_source_item_revision_regressed");
  });
  it("rejects duplicate or unknown decisions atomically, including skip-only requests", () => {
    const f = fixture(true);
    const before = structuredClone(f.project);
    const target = block(f.project, "child-a").id;
    const first = {
      blockId: target,
      decisions: [{ facet: data("title-field"), choice: "source" as const }],
    };
    expect(() =>
      applyPlayoutProjectSourceReview(f.project, f.current, {
        sequenceId: f.sequence.id,
        blocks: [first, first],
      }),
    ).toThrow("playout_source_block_decision_invalid");
    expect(() =>
      f.apply("child-a", [{ facet: data("unknown-key"), choice: "skip" }]),
    ).toThrow("playout_source_decision_invalid");
    expect(() =>
      f.apply("child-a", [
        { facet: data("title-field"), choice: "skip" },
        { facet: data("title-field"), choice: "skip" },
      ]),
    ).toThrow("playout_source_decision_invalid");
    expect(f.project).toEqual(before);
  });
  it("validates strict DTO facet values, structural versions, counts and unknown properties", () => {
    const f = fixture();
    const review = f.build();
    const incorrect = structuredClone(review);
    const entry = incorrect.blocks[0]?.rows.find(
      (item) => item.facet.kind === "title",
    );
    if (!entry) throw new Error("fixture title row missing");
    entry.source = { state: "value", value: 123 };
    expect(playoutProjectSourceReviewSchema.safeParse(incorrect).success).toBe(
      false,
    );
    expect(
      playoutProjectSourceReviewSchema.safeParse({
        ...review,
        pendingCount: 99,
      }).success,
    ).toBe(false);
    const deletion = structuredClone(review);
    const first = deletion.blocks[0];
    if (!first) throw new Error("fixture block missing");
    first.state = "source-deleted";
    first.rows = [];
    deletion.pendingCount = 1;
    expect(playoutProjectSourceReviewSchema.safeParse(deletion).success).toBe(
      false,
    );
    expect(
      playoutProjectSourceReviewSchema.safeParse({
        ...review,
        rendererConfirmed: true,
      }).success,
    ).toBe(false);
    expect(
      playoutProjectSourceApplySchema.safeParse({
        sequenceId: f.sequence.id,
        blocks: [],
        data: { untrusted: "input" },
      }).success,
    ).toBe(false);
  });
  it("rejects revision exhaustion without mutating inputs and keeps no-ops possible", () => {
    for (const target of [
      "project",
      "sequence",
      "block",
      "data",
      "instance",
    ] as const) {
      const f = fixture();
      const currentBlock = block(f.project, "child-a");
      if (target === "project") f.project.revision = Number.MAX_SAFE_INTEGER;
      if (target === "sequence") f.sequence.revision = Number.MAX_SAFE_INTEGER;
      if (target === "block") currentBlock.revision = Number.MAX_SAFE_INTEGER;
      if (target === "data")
        nativePlayoutUsage(currentBlock.usage).data.revision =
          Number.MAX_SAFE_INTEGER;
      if (target === "instance")
        nativePlayoutUsage(currentBlock.usage).instance.revision =
          Number.MAX_SAFE_INTEGER;
      const source = f.source("child-a");
      source.revision++;
      source.data.values["title-field"] = "새 문구";
      source.instance.overrides = { "title-color": "#222222" };
      const before = structuredClone(f.project);
      const facet: PlayoutSourceFacet =
        target === "instance"
          ? { kind: "overrides", key: "title-color" }
          : data("title-field");
      expect(() => f.apply("child-a", [{ facet, choice: "source" }])).toThrow(
        "revision_exhausted",
      );
      expect(f.project).toEqual(before);
      expect(f.apply("child-a", [{ facet, choice: "skip" }]).changed).toBe(
        false,
      );
    }
  });
  it("leaves publication and asset authorization to the final API validator instead of calling a source cell output-ready", () => {
    const f = fixture();
    f.source("child-a").revision++;
    f.source("child-a").data.values["not-published"] = "새 원천 필드";
    const result = f.apply("child-a", [
      { facet: data("not-published"), choice: "source" },
    ]);
    expect(
      nativePlayoutUsage(block(result.project, "child-a").usage).data.values[
        "not-published"
      ],
    ).toBe("새 원천 필드");
    expect(() =>
      validateGraphicUsage(
        f.authored.publication,
        block(result.project, "child-a").usage,
      ),
    ).toThrow("field_unknown");
    expect(canonicalJson(result)).not.toContain("rendererConfirmed");
  });
});

it("reviews native start step independently and keeps project pins until explicit acceptance", () => {
  const f = fixture();
  const facet: PlayoutSourceFacet = { kind: "motionStep" };
  f.source("child-a").motionStep = "hold";
  f.source("child-a").revision++;
  expect(reviewRow(f.build(), "child-a", facet).comparison).toBe("source-only");
  expect(
    nativePlayoutUsage(block(f.project, "child-a").usage).motionStep,
  ).toBeUndefined();
  const accepted = f.apply("child-a", [{ facet, choice: "source" }]);
  const usage = nativePlayoutUsage(block(accepted.project, "child-a").usage);
  expect(usage.motionStep).toBe("hold");
  expect(usage.data).toEqual(
    nativePlayoutUsage(block(f.project, "child-a").usage).data,
  );
  expect(usage.instance).toEqual(
    nativePlayoutUsage(block(f.project, "child-a").usage).instance,
  );
  const resetCue = structuredClone(f.current);
  const source = resetCue.items.find(
    (item) => item.id === "child-a",
  ) as GraphicUsage;
  delete source.motionStep;
  source.revision++;
  resetCue.revision++;
  const reset = applyPlayoutProjectSourceReview(accepted.project, resetCue, {
    sequenceId: f.sequence.id,
    blocks: [
      {
        blockId: block(f.project, "child-a").id,
        decisions: [{ facet, choice: "source" }],
      },
    ],
  });
  expect(
    Object.hasOwn(block(reset.project, "child-a").usage, "motionStep"),
  ).toBe(false);
  expect(
    nativePlayoutUsage(block(accepted.project, "child-a").usage).motionStep,
  ).toBe("hold");
});

it("retains a locally pinned native start when reviewing an unrelated title change", () => {
  const f = fixture();
  nativePlayoutUsage(block(f.project, "child-a").usage).motionStep = "hold";
  f.source("child-a").title = "수정 제목";
  f.source("child-a").revision++;
  const accepted = f.apply("child-a", [
    { facet: { kind: "title" }, choice: "source" },
  ]);
  expect(block(accepted.project, "child-a").usage).toMatchObject({
    title: "수정 제목",
    motionStep: "hold",
  });
});
