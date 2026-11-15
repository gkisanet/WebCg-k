import { expect, it, vi } from "vitest";
import {
  htmlPublicationPages,
  programReleasePages,
  programResult,
  readDesignCatalog,
} from "../../apps/studio/src/connected/program/program-api";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";
import type { GraphicApi } from "../../apps/studio/src/services/api";
import type { GraphicWriteCommand } from "../../apps/studio/src/services/graphic-write";

const api = { workspace: "team" } as GraphicApi;
const program = {
  id: "program",
  workspaceId: "team",
  title: "뉴스",
  revision: 2,
  updatedAt: "2026-10-06T00:00:00.000Z",
  slots: [{ id: "title", name: "제목" }],
  assigneeActorId: "editor",
};
const command: GraphicWriteCommand = {
  action: "program.save",
  path: "/programs/program",
  method: "PUT",
  key: "key",
  uncertain: true,
  body: {
    expectedRevision: 1,
    title: program.title,
    slots: program.slots,
    assigneeActorId: "editor",
  },
};
it("rejects unrelated or incomplete program-save receipts without accepting an edited command", () => {
  expect(programResult(api, { program }, command)).toEqual({ program });
  for (const patch of [
    { workspaceId: "another" },
    { id: "other" },
    { revision: 3 },
    { slots: [] },
    { assigneeActorId: null },
    { title: "다른 프로그램" },
  ])
    expect(() =>
      programResult(api, { program: { ...program, ...patch } }, command),
    ).toThrow();
});
it("rejects catalog references belonging to a different program or an unpublished default", () => {
  const version = {
    id: "theme",
    programId: "program",
    title: "저녁",
    revision: 1,
    mappings: [],
    publishedRevision: null,
  };
  expect(
    readDesignCatalog(
      { versions: [version], defaultDesign: null, programRevision: 1 },
      "program",
    ).versions,
  ).toHaveLength(1);
  expect(() =>
    readDesignCatalog(
      {
        versions: [{ ...version, programId: "elsewhere" }],
        defaultDesign: null,
        programRevision: 1,
      },
      "program",
    ),
  ).toThrow();
  expect(() =>
    readDesignCatalog(
      {
        versions: [version],
        defaultDesign: { id: "theme", revision: 1 },
        programRevision: 1,
      },
      "program",
    ),
  ).toThrow();
});
const release = (revision: number) => ({
  id: "theme",
  programId: "program",
  title: "저녁",
  revision,
  mappings: [],
});
it("loads exact immutable releases once in descending pages and rejects repeated or foreign identities", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({ items: [release(3), release(2)], nextCursor: 2 })
    .mockResolvedValueOnce({ items: [release(1)], nextCursor: null });
  expect(
    (
      await programReleasePages(
        { ...api, request } as unknown as GraphicApi,
        "program",
        "theme",
      )
    ).map((v) => v.revision),
  ).toEqual([3, 2, 1]);
  expect(request.mock.calls[1]?.[0]).toContain("before=2");
  for (const page of [
    { items: [release(2), release(2)], nextCursor: null },
    { items: [{ ...release(1), programId: "other" }], nextCursor: null },
    { items: [release(1)], nextCursor: 2 },
    { items: [], nextCursor: 1 },
  ]) {
    const bad = vi.fn().mockResolvedValue(page);
    await expect(
      programReleasePages(
        { ...api, request: bad } as unknown as GraphicApi,
        "program",
        "theme",
      ),
    ).rejects.toThrow();
    expect(bad).toHaveBeenCalledTimes(1);
  }
});

it("keeps HTML publication identity and cursor boundaries across history pages", async () => {
  const publication = (revision: number) => ({
    id: "html",
    workspaceId: "team",
    revision,
    sourceVersion: revision,
    programId: null,
    title: "HTML",
    document: createHtmlDocument(),
    createdAt: "2026-10-06T00:00:00.000Z",
  });
  const request = vi
    .fn()
    .mockResolvedValueOnce({ items: [publication(3)], nextCursor: 3 })
    .mockResolvedValueOnce({ items: [publication(1)], nextCursor: null });
  expect(
    (
      await htmlPublicationPages(
        { ...api, request } as unknown as GraphicApi,
        "html",
      )
    ).map((p) => p.revision),
  ).toEqual([3, 1]);
  expect(request.mock.calls[1]?.[0]).toContain("before=3");
  for (const page of [
    { items: [publication(1), publication(1)], nextCursor: null },
    {
      items: [{ ...publication(1), workspaceId: "elsewhere" }],
      nextCursor: null,
    },
    { items: [{ ...publication(1), id: "scene" }], nextCursor: null },
    { items: [publication(1)], nextCursor: 2 },
    { items: [], nextCursor: 1 },
  ]) {
    const request = vi.fn().mockResolvedValue(page);
    await expect(
      htmlPublicationPages(
        { ...api, request } as unknown as GraphicApi,
        "html",
      ),
    ).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  }
});
