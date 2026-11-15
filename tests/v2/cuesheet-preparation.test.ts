import { cuesheetPreparationSchema } from "@webcg/contracts";
import { expect, it } from "vitest";
import { summarizePreparation } from "../../apps/studio/src/connected/cuesheet/cuesheet-preparation";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";

function source() {
  const f = authoringFixture();
  return cuesheetPreparationSchema.parse({
    workspaceId: f.draft.workspaceId,
    actorId: "editor",
    stamp: "a".repeat(64),
    canUseAssets: true,
    cue: {
      schemaVersion: 1,
      workspaceId: f.draft.workspaceId,
      id: "cue",
      revision: 1,
      title: "준비 확인",
      airDate: null,
      programId: null,
    },
    items: [
      newSection("cue", f.draft.workspaceId, "section", "기사"),
      newUsage("cue", f.draft.workspaceId, f.publication, "one", "그래픽"),
    ],
    tasks: [],
  });
}
it("does not call an empty cue or a cue with only a section ready", () => {
  const s = source();
  s.items = s.items.slice(0, 1);
  expect(summarizePreparation(s, new Map())).toMatchObject({
    total: 0,
    ready: 0,
    complete: false,
    status: "그래픽 없음",
  });
});
it("uses current asset/text failures even after task completion and never lets rechecking clear overflow", () => {
  const s = source();
  s.tasks.push({
    id: crypto.randomUUID(),
    title: "디자인",
    sectionId: "section",
    entryId: "one",
    status: "applied",
    revision: 4,
    needsReview: false,
    appliedItemIds: ["one"],
  });
  for (const reason of [
    "문구 미입력",
    "사진 미입력",
    "서체 확인 필요",
    "문구 넘침",
  ])
    expect(summarizePreparation(s, new Map([["one", reason]]))).toMatchObject({
      total: 1,
      ready: 0,
      complete: false,
      status: reason,
    });
  expect(summarizePreparation(s, new Map())).toMatchObject({
    ready: 1,
    complete: true,
    status: "준비 완료",
  });
});
it("separates unresolved section work, reviewed results, empty targets and stale applied work", () => {
  const s = source();
  const task = {
    id: crypto.randomUUID(),
    title: "의뢰",
    sectionId: "section",
    entryId: null,
    status: "requested" as const,
    revision: 1,
    needsReview: false,
    appliedItemIds: [],
  };
  s.tasks = [task];
  expect(summarizePreparation(s, new Map())).toMatchObject({
    ready: 0,
    status: "디자인 대기",
  });
  s.tasks[0] = { ...task, status: "review" };
  expect(summarizePreparation(s, new Map())).toMatchObject({
    status: "결과 확인 필요",
  });
  s.tasks[0] = { ...task, sectionId: "empty" };
  expect(summarizePreparation(s, new Map())).toMatchObject({
    ready: 1,
    complete: false,
    emptyRequests: [{ id: task.id }],
  });
  s.tasks[0] = {
    ...task,
    status: "applied",
    needsReview: true,
    appliedItemIds: ["one"],
  };
  expect(summarizePreparation(s, new Map())).toMatchObject({
    ready: 0,
    status: "재확인 필요",
  });
});
it("does not publish an unsaved draft as saved-ready or retain completion when its applied input changes", () => {
  const s = source(),
    items = structuredClone(s.items);
  const item = items[1];
  if (!item) throw Error("Missing fixture item");
  item.title = "미저장";
  expect(summarizePreparation(s, new Map(), items)).toMatchObject({
    ready: 0,
    complete: false,
    status: "미저장 입력",
  });
  s.tasks = [
    {
      id: crypto.randomUUID(),
      title: "이전 완료",
      sectionId: "section",
      entryId: "one",
      status: "applied",
      revision: 4,
      needsReview: false,
      appliedItemIds: ["one"],
    },
  ];
  expect(summarizePreparation(s, new Map(), items)).toMatchObject({
    ready: 0,
    complete: false,
    status: "재확인 필요",
  });
  expect(summarizePreparation(s, new Map(), s.items).complete).toBe(true);
});
