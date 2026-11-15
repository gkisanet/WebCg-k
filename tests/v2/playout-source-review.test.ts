import {
  type CuesheetItem,
  canonicalJson,
  MAX_SCENE_FIELDS,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import {
  applyPlayoutSourceReview,
  buildPlayoutSourceReview,
  capturePlayoutSourceItem,
  createPlayoutSourceCheckpoint,
  deletedPlayoutSourceItem,
  extractPlayoutSourceFacets,
  type PlayoutSourceDecision,
  type PlayoutSourceFacet,
  type PlayoutSourceGraphicState,
  type PlayoutSourceItemState,
  type PlayoutSourceReview,
  playoutSourceCheckpointSchema,
  playoutSourceFacetKey,
  playoutSourceFacetsSchema,
  playoutSourceItemStateSchema,
  validatePlayoutSourceCheckpoint,
} from "../../packages/contracts/src/playout-source-review";
import { authoringFixture } from "./fixtures/authoring";

const structure = {
  parentSourceItemId: null,
  sourceSectionId: "section-a",
  order: { previousSourceItemId: null, nextSourceItemId: "item-next" },
};
const data = (key: string): PlayoutSourceFacet => ({ kind: "data", key });
const fixed = (
  kind: "title" | "design" | "parent" | "section" | "order",
): PlayoutSourceFacet => ({ kind });
function graphic(
  item: CuesheetItem,
  cueRevision: number,
): PlayoutSourceGraphicState {
  const captured = capturePlayoutSourceItem(item, cueRevision, structure);
  if (captured.kind !== "graphic") throw new Error("fixture graphic missing");
  return captured;
}
function fixture() {
  const item = authoringFixture().usage;
  item.revision = 3;
  item.data.values = Object.fromEntries([
    ["title-field", "기준 문구"],
    ["caption", "기준 설명"],
    ["empty", ""],
  ]);
  const initial = graphic(item, 10);
  const checkpoint = createPlayoutSourceCheckpoint(
    initial.origin,
    initial.version,
  );
  const source = structuredClone(item);
  source.revision = 4;
  const local = structuredClone(item);
  local.id = "generated-block";
  local.instance.id = "generated-instance";
  local.revision = 70;
  local.instance.revision = 71;
  local.data.revision = 72;
  const build = (
    current: PlayoutSourceItemState = graphic(source, 11),
    projectFacets = extractPlayoutSourceFacets(local, structure),
    state = checkpoint,
  ) =>
    buildPlayoutSourceReview({
      checkpoint: state,
      initialSource: initial,
      currentSource: current,
      projectFacets,
      projectRevision: 8,
      expectedSourceVersion: current.version,
    });
  return { item, initial, checkpoint, source, local, build };
}
function row(review: PlayoutSourceReview, facet: PlayoutSourceFacet) {
  const found = review.rows.find(
    (entry) =>
      playoutSourceFacetKey(entry.facet) === playoutSourceFacetKey(facet),
  );
  if (!found) throw new Error("fixture facet missing");
  return found;
}
function apply(
  review: PlayoutSourceReview,
  decisions: PlayoutSourceDecision[],
) {
  return applyPlayoutSourceReview(review, {
    currentSourceVersion: review.currentSource.version,
    currentProjectRevision: review.projectRevision,
    decisions,
  });
}

describe("sparse source checkpoint and canonical facets", () => {
  it("keeps an immutable source pointer rather than copying text or generated target identities", () => {
    const f = fixture();
    expect(f.checkpoint).toEqual({
      schemaVersion: 1,
      origin: f.initial.origin,
      seed: { cuesheetRevision: 10, itemRevision: 3 },
      acknowledgements: [],
    });
    const serialized = canonicalJson(f.checkpoint);
    for (const value of [
      "기준 문구",
      "generated-block",
      "generated-instance",
      "parentBlockId",
      "startGu",
      "widthGu",
    ])
      expect(serialized).not.toContain(value);
    expect(extractPlayoutSourceFacets(f.local, structure)).toEqual(
      f.initial.facets,
    );
  });
  it("checks origin and seed against the exact immutable initial item", () => {
    const f = fixture();
    expect(
      validatePlayoutSourceCheckpoint(f.checkpoint, {
        origin: f.initial.origin,
        seed: f.initial.version,
      }),
    ).toEqual(f.checkpoint);
    expect(() =>
      validatePlayoutSourceCheckpoint(f.checkpoint, {
        origin: { ...f.initial.origin, cuesheetId: "another-cue" },
        seed: f.initial.version,
      }),
    ).toThrow("playout_source_checkpoint_identity_mismatch");
    expect(() =>
      validatePlayoutSourceCheckpoint(f.checkpoint, {
        origin: f.initial.origin,
        seed: { cuesheetRevision: 10, itemRevision: 2 },
      }),
    ).toThrow("playout_source_checkpoint_identity_mismatch");
  });
  it("binds source parent context and rejects self references without comparing generated local parent IDs", () => {
    const f = fixture();
    expect(() =>
      capturePlayoutSourceItem(f.item, 10, {
        ...structure,
        parentSourceItemId: "unrelated-source-parent",
      }),
    ).toThrow("playout_source_parent_context_mismatch");
    const child = { ...f.item, parentId: "source-parent" };
    const childStructure = {
      ...structure,
      parentSourceItemId: "source-parent",
    };
    const source = capturePlayoutSourceItem(child, 10, childStructure);
    if (source.kind !== "graphic") throw new Error("fixture graphic missing");
    expect(
      extractPlayoutSourceFacets(
        { ...f.local, parentId: "generated-parent-block" },
        childStructure,
      ),
    ).toEqual(source.facets);
    for (const kind of ["parent", "section", "order"] as const) {
      const invalid = structuredClone(f.initial);
      const entry = invalid.facets.find((facet) => facet.facet.kind === kind);
      if (!entry) throw new Error("fixture structural facet missing");
      entry.cell = {
        state: "value",
        value:
          kind === "order"
            ? { previousSourceItemId: f.item.id, nextSourceItemId: null }
            : f.item.id,
      };
      expect(playoutSourceItemStateSchema.safeParse(invalid).success).toBe(
        false,
      );
      expect(
        playoutSourceCheckpointSchema.safeParse({
          ...f.checkpoint,
          acknowledgements: [{ ...entry, sourceVersion: f.initial.version }],
        }).success,
      ).toBe(false);
    }
  });
  it("preserves own special IDs, separate namespaces, explicit null and empty strings", () => {
    const f = fixture();
    f.source.data.values = Object.fromEntries([
      ["__proto__", ""],
      ["constructor", "constructor text"],
      ["a/~b", { type: "family", family: { id: "photo-family", revision: 7 } }],
    ]);
    f.source.instance.overrides = Object.fromEntries([
      ["__proto__", "#000000"],
    ]);
    f.source.instance.editorOverrides = Object.fromEntries([
      ["__proto__", null],
    ]);
    const captured = graphic(f.source, 11);
    const review = f.build(captured);
    expect(row(review, data("__proto__")).baseline).toEqual({
      state: "absent",
    });
    expect(row(review, data("__proto__")).source).toEqual({
      state: "value",
      value: "",
    });
    expect(row(review, { kind: "overrides", key: "__proto__" }).source).toEqual(
      { state: "value", value: "#000000" },
    );
    expect(
      row(review, { kind: "editorOverrides", key: "__proto__" }).source,
    ).toEqual({ state: "value", value: null });
    expect(row(review, data("a/~b")).source).toEqual({
      state: "value",
      value: { type: "family", family: { id: "photo-family", revision: 7 } },
    });
    const result = apply(review, [
      { facet: data("__proto__"), choice: "source" },
      {
        facet: { kind: "editorOverrides", key: "__proto__" },
        choice: "source",
      },
    ]);
    expect(result.checkpoint.acknowledgements).toHaveLength(2);
    expect(
      row(
        f.build(captured, result.projectFacets, result.checkpoint),
        data("__proto__"),
      ).comparison,
    ).toBe("unchanged");
    expect(Object.prototype).not.toHaveProperty("photo-family");
  });
  it("rejects malformed values, missing fixed facets, duplicate paths and unbounded collections", () => {
    const f = fixture();
    const duplicate = [...f.initial.facets, f.initial.facets[0]];
    expect(playoutSourceFacetsSchema.safeParse(duplicate).success).toBe(false);
    expect(
      playoutSourceFacetsSchema.safeParse(
        f.initial.facets.filter((entry) => entry.facet.kind !== "design"),
      ).success,
    ).toBe(false);
    const invalid = structuredClone(f.initial.facets);
    const title = invalid.find((entry) => entry.facet.kind === "title");
    if (!title) throw new Error("fixture missing title");
    title.cell = { state: "value", value: "" };
    expect(playoutSourceFacetsSchema.safeParse(invalid).success).toBe(false);
    expect(
      playoutSourceFacetsSchema.safeParse([
        ...f.initial.facets,
        { facet: data("undefined"), cell: { state: "value" } },
      ]).success,
    ).toBe(false);
    expect(
      playoutSourceFacetsSchema.safeParse([
        ...f.initial.facets,
        { facet: data("invalid-data"), cell: { state: "value", value: null } },
      ]).success,
    ).toBe(false);
    expect(
      playoutSourceFacetsSchema.safeParse([
        ...f.initial.facets,
        {
          facet: { kind: "overrides", key: "large" },
          cell: { state: "value", value: Infinity },
        },
      ]).success,
    ).toBe(false);
    expect(
      playoutSourceFacetsSchema.safeParse([
        ...f.initial.facets,
        ...Array.from({ length: MAX_SCENE_FIELDS + 1 }, (_, index) => ({
          facet: data(`field-${index}`),
          cell: { state: "value", value: "x" },
        })),
      ]).success,
    ).toBe(false);
    expect(
      playoutSourceCheckpointSchema.safeParse({
        ...f.checkpoint,
        unexpected: true,
      }).success,
    ).toBe(false);
  });
  it("rejects contradictory source history while allowing copied cues whose item token exceeds the cue token", () => {
    const f = fixture();
    const capture = (cue: number, item: number, key: string) => ({
      facet: data(key),
      cell: { state: "value", value: "captured" },
      sourceVersion: { cuesheetRevision: cue, itemRevision: item },
    });
    expect(
      playoutSourceCheckpointSchema.safeParse({
        ...f.checkpoint,
        acknowledgements: [capture(12, 5, "a"), capture(12, 6, "b")],
      }).success,
    ).toBe(false);
    expect(
      playoutSourceCheckpointSchema.safeParse({
        ...f.checkpoint,
        acknowledgements: [capture(12, 6, "a"), capture(13, 5, "b")],
      }).success,
    ).toBe(false);
    expect(
      playoutSourceCheckpointSchema.safeParse({
        ...f.checkpoint,
        acknowledgements: [capture(10, 4, "a")],
      }).success,
    ).toBe(false);
    const copied = createPlayoutSourceCheckpoint(f.initial.origin, {
      cuesheetRevision: 1,
      itemRevision: 70,
    });
    expect(
      playoutSourceCheckpointSchema.safeParse({
        ...copied,
        acknowledgements: [capture(2, 71, "a"), capture(3, 71, "b")],
      }).success,
    ).toBe(true);
  });
});

describe("field-level three-way review and explicit decisions", () => {
  it("distinguishes unchanged, source-only, project-only, converged and conflicting changes", () => {
    const f = fixture();
    f.source.data.values["title-field"] = "양쪽 같은 값";
    f.local.data.values["title-field"] = "양쪽 같은 값";
    f.source.data.values.caption = "원천 새 설명";
    f.local.data.values.caption = "프로젝트 새 설명";
    f.source.title = "새 원천 제목";
    f.local.data.values.empty = "독자 입력";
    const review = f.build();
    expect(row(review, data("title-field")).comparison).toBe("converged");
    expect(row(review, data("caption")).comparison).toBe("conflict");
    expect(row(review, fixed("title")).comparison).toBe("source-only");
    expect(row(review, data("empty")).comparison).toBe("project-only");
    expect(row(review, fixed("design")).comparison).toBe("unchanged");
  });
  it("advances only selected source baselines and preserves an unrelated independent project correction", () => {
    const f = fixture();
    f.source.data.values["title-field"] = "원천 새 문구";
    f.source.data.values.caption = "원천 새 설명";
    f.local.data.values.empty = "프로젝트 독자 입력";
    const review = f.build();
    const before = canonicalJson({
      review,
      item: f.item,
      checkpoint: f.checkpoint,
      source: f.source,
      local: f.local,
    });
    const result = apply(review, [
      { facet: data("title-field"), choice: "source" },
    ]);
    expect(result.checkpoint.acknowledgements).toHaveLength(1);
    expect(result.acceptedFacets).toEqual([data("title-field")]);
    expect(result.changedFacets).toEqual([data("title-field")]);
    const next = f.build(
      graphic(f.source, 11),
      result.projectFacets,
      result.checkpoint,
    );
    expect(row(next, data("title-field"))).toMatchObject({
      comparison: "unchanged",
      baselineVersion: { cuesheetRevision: 11, itemRevision: 4 },
    });
    expect(row(next, data("caption"))).toMatchObject({
      comparison: "source-only",
      baselineVersion: { cuesheetRevision: 10, itemRevision: 3 },
    });
    expect(row(next, data("empty"))).toMatchObject({
      comparison: "project-only",
      project: { state: "value", value: "프로젝트 독자 입력" },
    });
    expect(result.checkpoint.seed).toEqual(f.checkpoint.seed);
    expect(
      canonicalJson({
        review,
        item: f.item,
        checkpoint: f.checkpoint,
        source: f.source,
        local: f.local,
      }),
    ).toBe(before);
  });
  it("acknowledges keeping the project but leaves skip pending for the next review", () => {
    const f = fixture();
    f.source.data.values["title-field"] = "원천 문구";
    f.local.data.values["title-field"] = "프로젝트 문구";
    f.source.data.values.caption = "원천 설명";
    const result = apply(f.build(), [
      { facet: data("title-field"), choice: "project" },
      { facet: data("caption"), choice: "skip" },
    ]);
    expect(result.changedFacets).toEqual([]);
    const next = f.build(
      graphic(f.source, 11),
      result.projectFacets,
      result.checkpoint,
    );
    expect(row(next, data("title-field"))).toMatchObject({
      comparison: "project-only",
      baseline: { state: "value", value: "원천 문구" },
      project: { state: "value", value: "프로젝트 문구" },
    });
    expect(row(next, data("caption")).comparison).toBe("source-only");
    f.source.revision = 5;
    f.source.data.values["title-field"] = "추가 원천 수정";
    expect(
      row(
        f.build(graphic(f.source, 12), result.projectFacets, result.checkpoint),
        data("title-field"),
      ).comparison,
    ).toBe("conflict");
  });
  it("records explicit convergence without changing project values", () => {
    const f = fixture();
    f.source.data.values["title-field"] = "같은 수정";
    f.local.data.values["title-field"] = "같은 수정";
    const result = apply(f.build(), [
      { facet: data("title-field"), choice: "source" },
    ]);
    expect(result.acceptedFacets).toEqual([data("title-field")]);
    expect(result.changedFacets).toEqual([]);
    expect(result.checkpoint.acknowledgements[0]?.sourceVersion).toEqual({
      cuesheetRevision: 11,
      itemRevision: 4,
    });
  });
  it("handles optional value removal and empty-value addition without merging them", () => {
    const f = fixture();
    delete f.source.data.values.caption;
    f.source.data.values.optional = "";
    const review = f.build();
    expect(row(review, data("caption")).source).toEqual({ state: "absent" });
    expect(row(review, data("optional")).baseline).toEqual({ state: "absent" });
    const result = apply(review, [
      { facet: data("caption"), choice: "source" },
      { facet: data("optional"), choice: "source" },
    ]);
    expect(
      result.projectFacets.some(
        (entry) =>
          playoutSourceFacetKey(entry.facet) ===
          playoutSourceFacetKey(data("caption")),
      ),
    ).toBe(false);
    expect(
      result.checkpoint.acknowledgements.find(
        (entry) =>
          playoutSourceFacetKey(entry.facet) ===
          playoutSourceFacetKey(data("caption")),
      )?.cell,
    ).toEqual({ state: "absent" });
    expect(
      row(
        f.build(graphic(f.source, 11), result.projectFacets, result.checkpoint),
        data("optional"),
      ).baseline,
    ).toEqual({ state: "value", value: "" });
  });
  it("keeps copied targets independent while their source baseline has no generated identities", () => {
    const f = fixture();
    f.source.data.values["title-field"] = "새 원천";
    const copiedCheckpoint = structuredClone(f.checkpoint);
    const copiedLocal = structuredClone(f.local);
    copiedLocal.id = "copied-block";
    copiedLocal.instance.id = "copied-instance";
    const first = apply(f.build(), [
      { facet: data("title-field"), choice: "source" },
    ]);
    const copiedReview = f.build(
      graphic(f.source, 11),
      extractPlayoutSourceFacets(copiedLocal, structure),
      copiedCheckpoint,
    );
    expect(row(copiedReview, data("title-field")).comparison).toBe(
      "source-only",
    );
    expect(copiedCheckpoint.acknowledgements).toHaveLength(0);
    expect(first.checkpoint.acknowledgements).toHaveLength(1);
    const firstCapture = first.checkpoint.acknowledgements[0];
    if (!firstCapture) throw new Error("fixture capture missing");
    firstCapture.sourceVersion.itemRevision = 99;
    expect(copiedCheckpoint.seed.itemRevision).toBe(3);
    expect(f.checkpoint.acknowledgements).toHaveLength(0);
  });
  it("recomputes executable rows instead of trusting modified UI comparison labels or values", () => {
    const f = fixture();
    f.source.data.values["title-field"] = "실제 원천 값";
    const review = f.build();
    row(review, data("title-field")).source = {
      state: "value",
      value: "클라이언트 변조",
    };
    const result = apply(review, [
      { facet: data("title-field"), choice: "source" },
    ]);
    expect(
      row(
        f.build(graphic(f.source, 11), result.projectFacets, result.checkpoint),
        data("title-field"),
      ).project,
    ).toEqual({ state: "value", value: "실제 원천 값" });
  });
  it("rejects unknown or duplicate selected facets instead of applying a partial result", () => {
    const f = fixture();
    f.source.data.values["title-field"] = "새 문구";
    const review = f.build();
    expect(() =>
      apply(review, [
        { facet: data("title-field"), choice: "source" },
        { facet: data("unknown"), choice: "skip" },
      ]),
    ).toThrow("playout_source_decision_invalid");
    expect(() =>
      apply(review, [
        { facet: data("title-field"), choice: "source" },
        { facet: data("title-field"), choice: "project" },
      ]),
    ).toThrow("playout_source_decision_invalid");
    expect(f.checkpoint.acknowledgements).toEqual([]);
    expect(f.local.data.values["title-field"]).toBe("기준 문구");
  });
});

describe("revision and replacement safety", () => {
  it("fences newer source and project revisions even after source content returns to an older value", () => {
    const f = fixture();
    f.source.data.values["title-field"] = "일시 수정";
    const review = f.build();
    expect(() =>
      applyPlayoutSourceReview(review, {
        currentSourceVersion: { cuesheetRevision: 12, itemRevision: 5 },
        currentProjectRevision: 8,
        decisions: [{ facet: data("title-field"), choice: "source" }],
      }),
    ).toThrow("playout_source_review_stale");
    expect(() =>
      applyPlayoutSourceReview(review, {
        currentSourceVersion: review.currentSource.version,
        currentProjectRevision: 9,
        decisions: [],
      }),
    ).toThrow("playout_source_review_stale");
    f.source.revision = 5;
    f.source.data.values["title-field"] = f.item.data.values[
      "title-field"
    ] as string;
    expect(() =>
      buildPlayoutSourceReview({
        ...review,
        currentSource: graphic(f.source, 12),
        expectedSourceVersion: review.currentSource.version,
      }),
    ).toThrow("playout_source_review_stale");
  });
  it("rejects source origin drift, regressed item tokens and mutation within the same item revision", () => {
    const f = fixture();
    const foreign = graphic(f.source, 11);
    foreign.origin.sourceItemId = "another-item";
    expect(() => f.build(foreign)).toThrow("playout_source_origin_mismatch");
    f.source.revision = 2;
    expect(() => f.build(graphic(f.source, 11))).toThrow(
      "playout_source_item_revision_regressed",
    );
    f.source.revision = 3;
    f.source.data.values["title-field"] = "토큰 재사용 변조";
    expect(() => f.build(graphic(f.source, 11))).toThrow(
      "playout_source_item_content_token_mismatch",
    );
  });
  it("permits positional source changes with a new cue token but fences same-cue section/order mutation", () => {
    const f = fixture();
    const current = graphic(f.item, 11);
    const section = current.facets.find(
      (entry) => entry.facet.kind === "section",
    );
    if (!section) throw new Error("fixture section missing");
    section.cell = { state: "value", value: "section-new" };
    const review = f.build(current);
    expect(row(review, fixed("section")).comparison).toBe("source-only");
    expect(() =>
      apply(review, [{ facet: fixed("section"), choice: "source" }]),
    ).toThrow("playout_source_structural_decision_required");
    expect(
      apply(review, [{ facet: fixed("section"), choice: "project" }]).checkpoint
        .acknowledgements,
    ).toHaveLength(1);
    current.version.cuesheetRevision = 10;
    expect(() => f.build(current)).toThrow(
      "playout_source_cuesheet_content_token_mismatch",
    );
  });
  it("does not execute source parent/order replacement as a field patch", () => {
    const f = fixture();
    const current = graphic(f.source, 11);
    for (const kind of ["parent", "order"] as const) {
      const changed = structuredClone(current);
      const entry = changed.facets.find((value) => value.facet.kind === kind);
      if (!entry) throw new Error("fixture structure missing");
      entry.cell = {
        state: "value",
        value:
          kind === "parent"
            ? "new-source-parent"
            : { previousSourceItemId: "new-previous", nextSourceItemId: null },
      };
      const review = f.build(changed);
      expect(() =>
        apply(review, [{ facet: fixed(kind), choice: "source" }]),
      ).toThrow("playout_source_structural_decision_required");
      expect(
        apply(review, [{ facet: fixed(kind), choice: "project" }])
          .changedFacets,
      ).toEqual([]);
    }
  });
  it("returns deletion and section-kind replacement as structural states without fabricating data deletions", () => {
    const f = fixture();
    const removed = f.build(deletedPlayoutSourceItem(f.initial.origin, 11));
    expect(removed).toMatchObject({ state: "source-deleted", rows: [] });
    expect(() => apply(removed, [])).toThrow(
      "playout_source_structural_decision_required",
    );
    const section: CuesheetItem = {
      schemaVersion: 1,
      kind: "section",
      workspaceId: f.item.workspaceId,
      cuesheetId: f.item.cuesheetId,
      id: f.item.id,
      revision: 4,
      title: "바뀐 섹션",
      parentId: null,
    };
    const replaced = f.build(capturePlayoutSourceItem(section, 11, structure));
    expect(replaced).toMatchObject({ state: "source-kind-changed", rows: [] });
    expect(() => apply(replaced, [])).toThrow(
      "playout_source_structural_decision_required",
    );
    expect(() =>
      buildPlayoutSourceReview({
        checkpoint: f.checkpoint,
        initialSource: deletedPlayoutSourceItem(f.initial.origin, 10),
        currentSource: graphic(f.source, 11),
        projectFacets: f.initial.facets,
        projectRevision: 8,
        expectedSourceVersion: { cuesheetRevision: 11, itemRevision: 4 },
      }),
    ).toThrow("playout_source_initial_graphic_required");
  });
  it("requires a newer cue and permanent item token for structural replacement after accepted source history", () => {
    const f = fixture();
    f.source.data.values["title-field"] = "수용한 원천";
    const accepted = apply(f.build(), [
      { facet: data("title-field"), choice: "source" },
    ]);
    expect(() =>
      f.build(
        deletedPlayoutSourceItem(f.initial.origin, 11),
        accepted.projectFacets,
        accepted.checkpoint,
      ),
    ).toThrow("playout_source_review_stale");
    expect(
      f.build(
        deletedPlayoutSourceItem(f.initial.origin, 12),
        accepted.projectFacets,
        accepted.checkpoint,
      ).state,
    ).toBe("source-deleted");
    const section: CuesheetItem = {
      schemaVersion: 1,
      kind: "section",
      workspaceId: f.item.workspaceId,
      cuesheetId: f.item.cuesheetId,
      id: f.item.id,
      revision: 4,
      title: "섹션",
      parentId: null,
    };
    expect(() =>
      f.build(
        capturePlayoutSourceItem(section, 12, structure),
        accepted.projectFacets,
        accepted.checkpoint,
      ),
    ).toThrow("playout_source_review_stale");
    section.revision = 5;
    expect(
      f.build(
        capturePlayoutSourceItem(section, 12, structure),
        accepted.projectFacets,
        accepted.checkpoint,
      ).state,
    ).toBe("source-kind-changed");
  });
  it("blocks independent data/property acceptance whenever source, baseline or project design context differs", () => {
    const f = fixture();
    f.source.instance.definitionRef.revision++;
    f.source.data.values["title-field"] = "새 디자인 문구";
    f.source.instance.overrides = { "title-color": "#ffffff" };
    f.source.instance.editorOverrides = {
      "photo-adjust": null,
    };
    const review = f.build();
    expect(review.design).toBe("replacement-required");
    for (const facet of [
      fixed("design"),
      data("title-field"),
      { kind: "overrides", key: "title-color" } as const,
      { kind: "editorOverrides", key: "photo-adjust" } as const,
    ])
      for (const choice of ["source", "project"] as const)
        expect(() => apply(review, [{ facet, choice }])).toThrow(
          "playout_source_design_replacement_required",
        );
    expect(
      apply(review, [
        { facet: fixed("title"), choice: "source" },
        { facet: data("title-field"), choice: "skip" },
      ]).acceptedFacets,
    ).toEqual([fixed("title")]);
    const g = fixture();
    g.local.instance.variantId = "project-variant";
    g.source.data.values["title-field"] = "원천 문구";
    expect(g.build().design).toBe("replacement-required");
    expect(() =>
      apply(g.build(), [{ facet: data("title-field"), choice: "project" }]),
    ).toThrow("playout_source_design_replacement_required");
  });
  it("does not equate a same-publication-ID newer revision or image family revision with the previous value", () => {
    const f = fixture();
    f.item.data.values.photo = {
      type: "family",
      family: { id: "photo-family", revision: 2 },
    };
    const initial = graphic(f.item, 10);
    f.source.data.values.photo = {
      type: "family",
      family: { id: "photo-family", revision: 3 },
    };
    const review = buildPlayoutSourceReview({
      checkpoint: createPlayoutSourceCheckpoint(
        initial.origin,
        initial.version,
      ),
      initialSource: initial,
      currentSource: graphic(f.source, 11),
      projectFacets: initial.facets,
      projectRevision: 8,
      expectedSourceVersion: { cuesheetRevision: 11, itemRevision: 4 },
    });
    expect(row(review, data("photo")).comparison).toBe("source-only");
    expect(row(review, data("photo")).source).toEqual({
      state: "value",
      value: { type: "family", family: { id: "photo-family", revision: 3 } },
    });
    expect(
      apply(review, [{ facet: data("photo"), choice: "source" }])
        .acceptedFacets,
    ).toEqual([data("photo")]);
  });
});
