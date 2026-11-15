import type { ThreadDetail } from "@webcg/contracts";
import { expect, it } from "vitest";
import { communicationTargetLink } from "../../apps/studio/src/connected/communication/ThreadNewsDetail";

const detail = (): ThreadDetail => ({
  thread: {
    id: "c5904a26-37d4-41c3-b530-1f464623b00b",
    sequence: "1",
    kind: "question",
    title: "게시본 문의",
    target: {
      kind: "graphic",
      id: "graphic-a",
      source: "publication",
      revision: 2,
    },
    targetTitle: "방송 그래픽",
    revision: 3,
    status: "answered",
    effectiveDate: null,
    createdAt: "2026-10-05T00:00:00.000Z",
    updatedAt: "2026-10-05T00:00:00.000Z",
    canManage: false,
    isAuthor: true,
  },
  context: {
    target: {
      kind: "graphic",
      id: "graphic-a",
      source: "publication",
      revision: 2,
    },
    title: "방송 그래픽",
    href: "/graphics/?workspace=workspace-a&source=publication&resource=graphic-a&revision=2",
    scope: "workspace",
    canManage: false,
  },
  messages: [],
  nextCursor: null,
});
it("opens the captured publication version independently from a private source", () => {
  expect(communicationTargetLink(detail(), "workspace-a")).toEqual({
    to: "/graphics/",
    search: {
      workspace: "workspace-a",
      source: "publication",
      resource: "graphic-a",
      revision: "2",
    },
  });
});
it("rejects a foreign workspace, external origin, duplicate target and changed publication version", () => {
  for (const href of [
    "//evil.invalid/graphics/?workspace=workspace-a&resource=graphic-a&revision=2&source=publication",
    "/graphics/?workspace=other&resource=graphic-a&revision=2&source=publication",
    "/graphics/?workspace=workspace-a&resource=graphic-a&resource=other&revision=2&source=publication",
    "/graphics/?workspace=workspace-a&resource=graphic-a&revision=3&source=publication",
  ]) {
    const value = detail();
    value.context.href = href;
    expect(() => communicationTargetLink(value, "workspace-a")).toThrow();
  }
  const value = detail();
  value.context.target.revision = 3;
  expect(() => communicationTargetLink(value, "workspace-a")).toThrow();
});
it("opens current grid/HTML catalog details while preserving the original thread revision", () => {
  for (const kind of ["grid", "html"] as const) {
    const value = detail(),
      path = kind === "grid" ? "/grids/" : "/html-graphics/";
    value.thread.target = {
      kind,
      id: "catalog-a",
      source: "catalog",
      revision: 1,
    };
    value.context.target = { ...value.thread.target, revision: 3 };
    value.context.href = `${path}?workspace=workspace-a&item=catalog-a`;
    expect(communicationTargetLink(value, "workspace-a")).toEqual({
      to: path,
      search: { workspace: "workspace-a", item: "catalog-a" },
    });
    value.context.href = `${path}?workspace=workspace-a&item=other`;
    expect(() => communicationTargetLink(value, "workspace-a")).toThrow();
  }
});
