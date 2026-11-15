import { expect, it } from "vitest";
import { htmlCueReturn } from "../../apps/studio/src/connected/library/html-cue-context";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";

const cue: CuesheetRecord = {
  cuesheet: {
    schemaVersion: 1,
    workspaceId: "workspace-a",
    id: "cue-a",
    revision: 1,
    title: "방송 회차",
    airDate: null,
    programId: null,
  },
  items: [
    {
      schemaVersion: 1,
      kind: "html",
      workspaceId: "workspace-a",
      cuesheetId: "cue-a",
      id: "html-item",
      title: "HTML",
      revision: 1,
      parentId: null,
      ref: { id: "html-a", revision: 2 },
      htmlInputs: {},
      htmlStep: "intro",
    },
  ],
};
const context = () => ({
  workspaceId: "workspace-a",
  htmlId: "html-a",
  revision: 2,
  cueId: "cue-a",
  selectedId: "html-item",
  record: structuredClone(cue),
});
it("returns to the readable cue and exact HTML publication entry in its workspace", () => {
  expect(htmlCueReturn(context())).toMatchObject({
    to: "/cuesheets/cue-a/",
    search: { workspace: "workspace-a", selection: "html-item" },
  });
});
it("does not turn unrelated or changed publication context into an editable draft link", () => {
  expect(htmlCueReturn({ ...context(), revision: 3 })).toBeUndefined();
  expect(htmlCueReturn({ ...context(), htmlId: "other-html" })).toBeUndefined();
  expect(
    htmlCueReturn({ ...context(), selectedId: "other-item" }),
  ).toMatchObject({
    to: "/cuesheets/",
    search: { workspace: "workspace-a", item: "cue-a" },
  });
});
it("rejects a receipt from another cue or workspace", () => {
  expect(() =>
    htmlCueReturn({ ...context(), workspaceId: "other-space" }),
  ).toThrow();
  expect(() => htmlCueReturn({ ...context(), cueId: "other-cue" })).toThrow();
});
