import {
  applyPlayoutProjectSourceReview,
  buildPlayoutProjectSourceReview,
  copyPlayoutSequence,
  createPlayoutSequence,
  htmlCuesheetUsageSchema,
  isCuesheetHtml,
  type PlayoutProject,
  type PlayoutStep,
  playoutLayoutSchema,
  playoutOutputBlock,
  validatePlayoutSequence,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import { authoringFixture } from "./fixtures/authoring";

const ids = (prefix = "main") => {
  let n = 0;
  return () => `${prefix}-${++n}`;
};
function fixture(count = 2) {
  const native = structuredClone(authoringFixture().usage);
  const html = htmlCuesheetUsageSchema.parse({
    schemaVersion: 1,
    kind: "html",
    workspaceId: native.workspaceId,
    cuesheetId: native.cuesheetId,
    id: "html-item",
    revision: 1,
    title: "HTML 자막",
    parentId: native.id,
    ref: { id: "html-pub", revision: 3 },
    htmlInputs: { headline: "원천 문구", count: 3, photo: "" },
    htmlStep: "step-0",
  });
  const steps: PlayoutStep[] = Array.from({ length: count }, (_, i) => ({
    id: `step-${i}`,
    label: `단계 ${i + 1}`,
  }));
  const items = [native, html];
  const sequence = createPlayoutSequence(
    items,
    playoutLayoutSchema.parse({}),
    ids(),
    (item) => (isCuesheetHtml(item) ? steps : []),
    "프로젝트 이름",
    1,
  );
  const now = "2026-10-05T00:00:00.000Z";
  const project: PlayoutProject = {
    schemaVersion: 2,
    id: "project",
    workspaceId: native.workspaceId,
    programId: null,
    title: "프로젝트 이름",
    revision: 1,
    outlet: "1TV",
    airDate: null,
    status: "preparing",
    createdAt: now,
    updatedAt: now,
    source: {
      cuesheetId: native.cuesheetId,
      title: "원천",
      revision: 1,
      capturedAt: now,
      items,
    },
    sequences: [sequence],
  };
  return { html, steps, project, sequence };
}
it.each([
  [1, 2],
  [2, 3],
  [3, 4],
  [200, 201],
])(
  "pins an actual HTML usage with %i steps into %i GU and padded native parent",
  (count, width) => {
    const f = fixture(count),
      [parent, child] = f.sequence.blocks;
    expect(child?.widthGu).toBe(width);
    expect(child?.startGu).toBe((parent?.startGu ?? 0) + 1);
    expect((parent?.widthGu ?? 0) - width).toBe(2);
    expect(child?.usage).toMatchObject({
      kind: "html",
      ref: f.html.ref,
      htmlInputs: f.html.htmlInputs,
      htmlStep: "step-0",
    });
    expect(child?.usage).not.toHaveProperty("instance");
    expect(child?.usage).not.toHaveProperty("data");
    validatePlayoutSequence(f.sequence);
  },
);
it("duplicates the actual structure with independent HTML block identities and frozen input/reference/steps", () => {
  const f = fixture(),
    copy = copyPlayoutSequence(f.sequence, "긴급 순서", ids("copy"));
  const before = f.sequence.blocks[1],
    after = copy.blocks[1];
  expect(after?.id).not.toBe(before?.id);
  expect(after?.usage).toMatchObject({
    kind: "html",
    ref: f.html.ref,
    htmlInputs: f.html.htmlInputs,
    htmlStep: f.html.htmlStep,
  });
  expect(after?.steps).toEqual(f.steps);
  expect(after?.startGu).toBe(before?.startGu);
  expect(after?.parentBlockId).toBe(copy.blocks[0]?.id);
  if (!after || !isCuesheetHtml(after.usage)) throw new Error("HTML fixture");
  after.usage.htmlInputs.headline = "긴급 문구";
  expect(before?.usage).toMatchObject({
    htmlInputs: { headline: "원천 문구" },
  });
});
it("rejects a missing start step and preserves actual HTML in the output DTO", () => {
  const f = fixture(),
    block = f.sequence.blocks[1];
  if (!block) throw new Error("fixture");
  expect(playoutOutputBlock(block)).toMatchObject({
    usage: { kind: "html", ref: f.html.ref },
  });
  expect(() =>
    createPlayoutSequence([f.html], playoutLayoutSchema.parse({}), ids()),
  ).toThrow();
});
it("compares HTML input/start-step changes and applies only explicit decisions without altering snapshot, layout or other local inputs", () => {
  const f = fixture(),
    block = f.sequence.blocks[1];
  if (!block || !isCuesheetHtml(block.usage)) throw new Error("fixture");
  block.usage.htmlInputs.count = 99;
  block.usage.htmlInputs.headline = "프로젝트 문구";
  const incoming = structuredClone(f.project.source.items);
  const html = incoming[1];
  if (!html || !isCuesheetHtml(html)) throw new Error("fixture");
  html.revision++;
  html.htmlInputs.headline = "기자 문구";
  html.htmlStep = "step-1";
  const cue = {
    workspaceId: f.project.workspaceId,
    cuesheetId: f.project.source.cuesheetId,
    revision: 2,
    items: incoming,
  };
  const review = buildPlayoutProjectSourceReview(f.project, cue, f.sequence.id);
  expect(
    review.blocks[1]?.rows.find(
      (row) => row.facet.kind === "htmlInputs" && row.facet.key === "headline",
    )?.comparison,
  ).toBe("conflict");
  expect(
    review.blocks[1]?.rows.find((row) => row.facet.kind === "htmlStep")
      ?.comparison,
  ).toBe("source-only");
  const accepted = applyPlayoutProjectSourceReview(f.project, cue, {
    sequenceId: f.sequence.id,
    blocks: [
      {
        blockId: block.id,
        decisions: [
          { facet: { kind: "htmlInputs", key: "headline" }, choice: "source" },
          { facet: { kind: "htmlStep" }, choice: "source" },
        ],
      },
    ],
  });
  expect(accepted.project.source).toEqual(f.project.source);
  expect(accepted.project.sequences[0]?.blocks[1]).toMatchObject({
    startGu: block.startGu,
    widthGu: block.widthGu,
    usage: {
      htmlInputs: { headline: "기자 문구", count: 99 },
      htmlStep: "step-1",
    },
  });
});

it("replaces a reviewed HTML publication and steps while preserving chosen project inputs, identities and source snapshot", () => {
  const f = fixture(),
    child = f.sequence.blocks[1];
  if (!child || !isCuesheetHtml(child.usage))
    throw Error("HTML fixture missing");
  const parent = f.sequence.blocks[0];
  if (!parent) throw Error("parent missing");
  parent.widthGu += 3;
  child.stepBoundariesGu = [1];
  child.usage.htmlInputs.headline = "프로젝트 긴급 문구";
  const source = structuredClone(f.html);
  source.revision++;
  source.ref.revision++;
  source.htmlInputs.headline = "큐시트 새 문구";
  source.htmlInputs.count = 8;
  const cue = {
    workspaceId: f.project.workspaceId,
    cuesheetId: f.project.source.cuesheetId,
    revision: 2,
    items: [f.project.source.items[0], source],
  };
  const review = buildPlayoutProjectSourceReview(f.project, cue, f.sequence.id);
  const rows = review.blocks.find((b) => b.blockId === child.id)?.rows ?? [];
  const decisions = rows
    .filter((r) => r.requiresDesignReplacement)
    .map((r) => ({
      facet: r.facet,
      choice:
        r.facet.kind === "htmlInputs" && r.facet.key === "headline"
          ? ("project" as const)
          : ("source" as const),
    }));
  const sameSteps = applyPlayoutProjectSourceReview(
    f.project,
    cue,
    {
      sequenceId: f.sequence.id,
      blocks: [{ blockId: child.id, replaceDesign: true, decisions }],
    },
    new Map([
      [
        child.id,
        f.steps.map((step) => ({ ...step, label: `새 ${step.label}` })),
      ],
    ]),
  );
  expect(sameSteps.project.sequences[0]?.blocks[1]?.stepBoundariesGu).toEqual([
    1,
  ]);
  const steps = [...f.steps, { id: "step-2", label: "추가 단계" }];
  const lockedProject = structuredClone(f.project);
  const lockedTrack = lockedProject.sequences[0]?.tracks.find(
    (track) => track.id === child.trackId,
  );
  if (!lockedTrack) throw Error("track fixture");
  lockedTrack.locked = true;
  expect(() =>
    applyPlayoutProjectSourceReview(
      lockedProject,
      cue,
      {
        sequenceId: f.sequence.id,
        blocks: [{ blockId: child.id, replaceDesign: true, decisions }],
      },
      new Map([[child.id, steps]]),
    ),
  ).toThrow("timeline_track_locked");
  const result = applyPlayoutProjectSourceReview(
    f.project,
    cue,
    {
      sequenceId: f.sequence.id,
      blocks: [{ blockId: child.id, replaceDesign: true, decisions }],
    },
    new Map([[child.id, steps]]),
  );
  const after = result.project.sequences[0]?.blocks[1];
  expect(after).not.toHaveProperty("stepBoundariesGu");
  expect(after).toMatchObject({
    id: child.id,
    startGu: child.startGu,
    trackId: child.trackId,
    parentBlockId: child.parentBlockId,
    widthGu: 4,
    steps,
    usage: {
      kind: "html",
      ref: source.ref,
      htmlInputs: { headline: "프로젝트 긴급 문구", count: 8, photo: "" },
      htmlStep: "step-0",
    },
  });
  expect(result.project.source).toEqual(f.project.source);
  expect(result.project.sequences[0]?.blocks[0]).toEqual(f.sequence.blocks[0]);
  const next = buildPlayoutProjectSourceReview(
    result.project,
    cue,
    f.sequence.id,
  );
  expect(next.blocks.find((b) => b.blockId === child.id)?.design).toBe(
    "same-context",
  );
  expect(next.pendingCount).toBe(0);
  expect(f.sequence.blocks[1]?.widthGu).toBe(3);
});

it("requires complete design decisions and refuses HTML growth beyond its parent without moving other blocks", () => {
  const f = fixture(),
    child = f.sequence.blocks[1];
  if (!child) throw Error("child missing");
  const source = structuredClone(f.html);
  source.revision++;
  source.ref.revision++;
  const cue = {
    workspaceId: f.project.workspaceId,
    cuesheetId: f.project.source.cuesheetId,
    revision: 2,
    items: [f.project.source.items[0], source],
  };
  const rows =
    buildPlayoutProjectSourceReview(f.project, cue, f.sequence.id).blocks.find(
      (b) => b.blockId === child.id,
    )?.rows ?? [];
  const decisions = rows
    .filter((r) => r.requiresDesignReplacement)
    .map((r) => ({ facet: r.facet, choice: "source" as const }));
  const apply = (selected: typeof decisions) =>
    applyPlayoutProjectSourceReview(
      f.project,
      cue,
      {
        sequenceId: f.sequence.id,
        blocks: [
          { blockId: child.id, replaceDesign: true, decisions: selected },
        ],
      },
      new Map([
        [
          child.id,
          [
            ...f.steps,
            { id: "step-2", label: "3" },
            { id: "step-3", label: "4" },
          ],
        ],
      ]),
    );
  const before = structuredClone(f.project);
  expect(() =>
    apply(decisions.filter((d) => d.facet.kind === "design")),
  ).toThrow("playout_source_design_decisions_required");
  expect(() => apply(decisions)).toThrow("playout_source_design_no_space");
  expect(f.project).toEqual(before);
});
