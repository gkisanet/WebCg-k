import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import {
  cuesheetRequestedSelection,
  graphicCueContext,
} from "../../apps/studio/src/connected/graphic-editor/graphic-cue-context";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { authoringFixture } from "./fixtures/authoring";

function fixture() {
  const { draft, publication, usage } = authoringFixture();
  const cue: CuesheetRecord = {
    cuesheet: {
      schemaVersion: 1,
      workspaceId: draft.workspaceId,
      id: usage.cuesheetId,
      revision: 1,
      title: "실제 큐시트",
      airDate: null,
      programId: "weekend",
    },
    items: [{ ...usage, id: "before" }, usage, { ...usage, id: "after" }],
  };
  return { draft, cue, publication, usage };
}
it("opens the exact publication and returns to the actual cue entry while keeping draft and graphic identities separate", () => {
  const f = fixture();
  const result = graphicCueContext({
    draft: f.draft,
    cueId: f.cue.cuesheet.id,
    cue: f.cue,
    revision: "r1",
    fromCueWork: f.usage.id,
    publications: [f.publication],
  });
  expect(result.initialPreview).toBe("1");
  expect(result.parents).toEqual([
    {
      label: "큐시트",
      ariaLabel: "큐시트로 돌아가기",
      to: "/cuesheets/cue-a/",
      search: { workspace: "workspace-a", selection: "item-a" },
    },
    {
      label: "그래픽 원본",
      ariaLabel: "그래픽 원본으로 돌아가기",
      to: "/graphics/",
      search: { workspace: "workspace-a", item: "draft-a" },
    },
  ]);
  expect(result.cue).toBe(f.cue);
  expect(f.draft.id).not.toBe(f.draft.graphicId);
});
it("returns through the cue list when there is no valid work entry and never focuses an unrelated entry", () => {
  const f = fixture();
  f.cue.items.push({
    ...f.usage,
    id: "different-entry",
    instance: {
      ...f.usage.instance,
      definitionRef: {
        ...f.usage.instance.definitionRef,
        id: "different-graphic",
      },
    },
  });
  const result = graphicCueContext({
    draft: f.draft,
    cueId: f.cue.cuesheet.id,
    cue: f.cue,
    fromCueWork: "different-entry",
    publications: [f.publication],
  });
  expect(result.initialPreview).toBe("draft");
  expect(result.parents[0]).toMatchObject({
    to: "/cuesheets/",
    search: { workspace: "workspace-a", item: "cue-a" },
  });
  expect(result.parents[0]?.search).not.toHaveProperty("selection");
});
it("validates a direct publication bookmark even without a cue and refuses to replace a missing publication with the editable draft", () => {
  const f = fixture();
  expect(
    graphicCueContext({
      draft: f.draft,
      revision: "r1",
      publications: [f.publication],
    }).initialPreview,
  ).toBe("1");
  for (const revision of [
    "r0",
    "r01",
    "1",
    "r1e2",
    "r9007199254740992",
    "r2",
  ]) {
    expect(() =>
      graphicCueContext({
        draft: f.draft,
        revision,
        publications: [f.publication],
      }),
    ).toThrow();
  }
  for (const publication of [
    { ...f.publication, workspaceId: "other" },
    {
      ...f.publication,
      definition: { ...f.publication.definition, id: "other-graphic" },
    },
    {
      ...f.publication,
      sourceDraft: { ...f.publication.sourceDraft, id: "other-draft" },
    },
  ])
    expect(() =>
      graphicCueContext({
        draft: f.draft,
        revision: "r1",
        publications: [publication],
      }),
    ).toThrow("invalid_publication_context");
});
it("accepts only the requested actual cue in the current workspace, and omits a cue that never references this graphic", () => {
  const f = fixture();
  for (const cue of [
    { ...f.cue, cuesheet: { ...f.cue.cuesheet, id: "other" } },
    { ...f.cue, cuesheet: { ...f.cue.cuesheet, workspaceId: "other" } },
  ])
    expect(() =>
      graphicCueContext({
        draft: f.draft,
        cueId: "cue-a",
        cue,
        publications: [],
      }),
    ).toThrow("invalid_cuesheet_context");
  const unrelated = {
    ...f.cue,
    items: [
      {
        ...f.usage,
        instance: {
          ...f.usage.instance,
          definitionRef: { id: "other", revision: 1 },
        },
      },
    ],
  };
  const result = graphicCueContext({
    draft: f.draft,
    cueId: "cue-a",
    cue: unrelated,
    publications: [],
  });
  expect(result.cue).toBeNull();
  expect(result.parents.map((parent) => parent.to)).toEqual(["/graphics/"]);
});
it("preserves a historical fixed preview and stable entry return when the cue later switches that entry to another revision", () => {
  const f = fixture();
  f.cue.items = [
    {
      ...f.usage,
      instance: {
        ...f.usage.instance,
        definitionRef: { ...f.usage.instance.definitionRef, revision: 2 },
      },
    },
  ];
  const before = structuredClone(f.cue);
  const result = graphicCueContext({
    draft: f.draft,
    cueId: "cue-a",
    cue: f.cue,
    fromCueWork: "item-a",
    revision: "r1",
    publications: [f.publication],
  });
  expect(result.initialPreview).toBe("1");
  expect(result.parents[0]?.search?.selection).toBe("item-a");
  expect(f.cue).toEqual(before);
});
it("refuses item documents belonging to another workspace or cuesheet even when the head matches", () => {
  for (const identity of [{ workspaceId: "other" }, { cuesheetId: "other" }]) {
    const f = fixture();
    f.cue.items = [{ ...f.usage, ...identity }];
    expect(() =>
      graphicCueContext({
        draft: f.draft,
        cueId: "cue-a",
        cue: f.cue,
        publications: [],
      }),
    ).toThrow("invalid_cuesheet_item_context");
  }
});
it("applies explicit URL selections while preserving the existing default and the server document", () => {
  const f = fixture();
  const before = structuredClone(f.cue);
  expect(cuesheetRequestedSelection(f.cue, "before", "after")).toBe("after");
  expect(cuesheetRequestedSelection(f.cue, "after", null)).toBe("after");
  expect(cuesheetRequestedSelection(f.cue, "after", "missing")).toBe("before");
  expect(cuesheetRequestedSelection(f.cue, "missing", null)).toBe("before");
  expect(
    cuesheetRequestedSelection({ ...f.cue, items: [] }, "missing", null),
  ).toBe("");
  expect(f.cue).toEqual(before);
});
it("uses the original source-opening link and protects in-flight input when applying selection URLs", async () => {
  const source = await readFile(
    new URL(
      "../../apps/studio/src/connected/cuesheet/CuesheetWorkspace.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  expect(source).toContain('aria-label={tr("그래픽 원본 열기")}');
  expect(source).toContain('to="/graphics/$graphicId/edit"');
  expect(source).toContain("graphicId: publication.sourceDraft.id");
  expect(source).toMatch(
    /revision: `r\$\{publication\.definition\.revision\}`/,
  );
  expect(source).toContain("fromCueWork: current?.id");
  expect(source).toContain("write.pending ||");
  expect(source).toContain("appliedSelection.current === requestedSelection");
  expect(source).toContain("ignoreBlocker: true");
  const helper = await readFile(
    new URL(
      "../../apps/studio/src/connected/graphic-editor/graphic-cue-context.ts",
      import.meta.url,
    ),
    "utf8",
  );
  expect(helper).not.toMatch(/useMock|usePrograms|program-data|archive/);
});
