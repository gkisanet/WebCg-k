import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type {
  CommunicationContext,
  CommunicationTarget,
  ThreadDetail,
  ThreadSummary,
} from "@webcg/contracts";
import { expect, it, vi } from "vitest";
import {
  graphicCommunicationTarget,
  loadGraphicCommunication,
} from "../../apps/studio/src/connected/graphic-editor/graphic-communication";
import { ResourceConversationSurface } from "../../apps/studio/src/features/communication/ResourceConversationSurface";
import {
  type DraftRecord,
  GraphicApi,
  RequestError,
} from "../../apps/studio/src/services/api";
import type {
  SessionState,
  StudioSession,
} from "../../apps/studio/src/services/session";
import { authoringFixture } from "./fixtures/authoring";

function fixture(source: "draft" | "publication" = "draft") {
  const { draft, publication } = authoringFixture();
  let state: SessionState = {
    phase: "ready",
    ownerId: "actor-a",
    access: {
      actorId: "actor-a",
      nextCursor: null,
      workspaces: [{ id: draft.workspaceId, capabilities: ["draft.read"] }],
    },
  };
  const listeners = new Set<() => void>();
  const session = {
    snapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    accessToken: async () => "fixture-access",
    lock: () => {},
  } as unknown as StudioSession;
  const target: CommunicationTarget = {
    kind: "graphic",
    id: draft.graphicId,
    source,
    revision: 1,
  };
  const record: DraftRecord = {
    draft,
    archived: false,
    access: { scope: "private", ownerActorId: "actor-a" },
  };
  const context: CommunicationContext = {
    target,
    title: draft.metadata.title,
    href:
      source === "draft"
        ? `/graphics/?workspace=${draft.workspaceId}&item=${draft.id}`
        : `/graphics/?workspace=${draft.workspaceId}&resource=${draft.graphicId}&source=publication&revision=1`,
    scope: source === "draft" ? "private" : "workspace",
    canManage: false,
  };
  const thread: ThreadSummary = {
    id: "c5904a26-37d4-41c3-b530-1f464623b00b",
    sequence: "2",
    kind: "question",
    title: "실제 문의",
    target,
    targetTitle: context.title,
    revision: 2,
    status: "answered",
    effectiveDate: null,
    createdAt: "2026-10-03T01:20:00.000Z",
    updatedAt: "2026-10-03T01:30:00.000Z",
    canManage: false,
    isAuthor: true,
  };
  const second: ThreadSummary = {
    ...thread,
    id: "d09b60ab-ac10-4524-9da2-cb3d2b86956b",
    sequence: "1",
    kind: "announcement",
    title: "실제 공지",
    isAuthor: false,
  };
  const detail: ThreadDetail = {
    thread,
    context,
    nextCursor: null,
    messages: [
      {
        id: "1",
        body: "실제 최초 문의 본문",
        author: "self",
        createdAt: thread.createdAt,
      },
      {
        id: "2",
        body: "화면에 아직 표시하지 않은 후속 답변",
        author: "manager",
        createdAt: thread.updatedAt,
      },
    ],
  };
  const calls: { path: string; method: string; signal?: AbortSignal | null }[] =
    [];
  let transform: (path: string, body: unknown) => unknown | Promise<unknown> = (
    _path,
    body,
  ) => body;
  const fetcher = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "https://webcg.invalid");
      const base = `/api/v2/workspaces/${draft.workspaceId}`;
      const path = url.pathname.slice(base.length);
      calls.push({
        path: path + url.search,
        method: init?.method ?? "GET",
        signal: init?.signal,
      });
      if ((init?.method ?? "GET") !== "GET")
        throw new Error("unexpected_write");
      let body: unknown;
      if (path === "/communication/context") body = context;
      else if (path === `/drafts/${draft.id}`) body = record;
      else if (path === `/publications/${draft.graphicId}/revisions/1`)
        body = publication;
      else if (path === "/programs/weekend")
        body = {
          program: {
            id: "weekend",
            workspaceId: draft.workspaceId,
            title: "주말 뉴스",
            revision: 1,
            updatedAt: thread.createdAt,
          },
        };
      else if (path === "/communication/threads")
        body = url.searchParams.has("before")
          ? { items: [second], nextCursor: null }
          : { items: [thread], nextCursor: "2" };
      else if (path === `/communication/threads/${thread.id}`) body = detail;
      else if (path === `/communication/threads/${second.id}`)
        body = {
          ...detail,
          thread: second,
          messages: [
            {
              ...detail.messages[0],
              body: "실제 공지 본문",
              author: "manager",
            },
          ],
        };
      else throw new Error("unexpected_path");
      return Response.json(await transform(path, body));
    },
  );
  const api = new GraphicApi(session, "actor-a", draft.workspaceId, fetcher);
  return {
    api,
    target,
    context,
    record,
    thread,
    second,
    detail,
    calls,
    fetcher,
    transform: (next: typeof transform) => {
      transform = next;
    },
    revoke: () => {
      state = {
        ...state,
        access: { actorId: "actor-a", nextCursor: null, workspaces: [] },
      };
      for (const listener of listeners) listener();
    },
  };
}
it("requires the explicit graphic ID, source and decimal revision without interpreting missing or invalid context as a different resource", () => {
  const params = new URLSearchParams(
    "resourcePage=graphics&resource=graphic-a&source=draft&revision=12",
  );
  expect(graphicCommunicationTarget(params)).toEqual({
    kind: "graphic",
    id: "graphic-a",
    source: "draft",
    revision: 12,
  });
  for (const revision of [
    "",
    "0",
    "-1",
    "1e2",
    "01",
    "1.0",
    "9007199254740992",
  ]) {
    params.set("revision", revision);
    expect(graphicCommunicationTarget(params)).toBeNull();
  }
  params.set("revision", "1");
  params.set("source", "catalog");
  expect(graphicCommunicationTarget(params)).toBeNull();
  params.delete("source");
  expect(graphicCommunicationTarget(params)).toBeNull();
});
it("reads all visible resource pages and their first actual body, using the correct draft ID and preserving unseen replies", async () => {
  const f = fixture();
  const value = await loadGraphicCommunication(
    f.api,
    f.target,
    new AbortController().signal,
  );
  expect(value).toMatchObject({
    title: f.context.title,
    program: "주말 뉴스",
    draftId: "draft-a",
    status: "작성 중",
  });
  expect(
    value.articles.map((article) => [
      article.kind,
      article.body,
      article.author,
    ]),
  ).toEqual([
    ["문의·답변", "실제 최초 문의 본문", "나"],
    ["공지", "실제 공지 본문", "작성자"],
  ]);
  expect(f.calls.some((call) => call.path === "/drafts/draft-a")).toBe(true);
  expect(
    f.calls
      .filter((call) => call.path.startsWith("/communication/threads?"))
      .at(-1)?.path,
  ).toContain("before=2");
  expect(f.calls.every((call) => call.method === "GET" && !!call.signal)).toBe(
    true,
  );
  expect(
    f.calls.some(
      (call) => call.path.endsWith("/read") || call.path.includes("/commands"),
    ),
  ).toBe(false);
  expect(JSON.stringify(value)).not.toContain(
    "화면에 아직 표시하지 않은 후속 답변",
  );
});
it("reads a fixed publication using its own metadata and keeps private draft data out of that path", async () => {
  const f = fixture("publication");
  const value = await loadGraphicCommunication(
    f.api,
    f.target,
    new AbortController().signal,
  );
  expect(value.status).toBe("팀 게시");
  expect(value.draftId).toBe("draft-a");
  expect(f.calls.some((call) => call.path.startsWith("/drafts/"))).toBe(false);
  expect(
    f.calls.some(
      (call) => call.path === `/publications/${f.target.id}/revisions/1`,
    ),
  ).toBe(true);
});
it("rejects foreign workspace and external resource hrefs before following them or exposing conversation content", async () => {
  for (const href of [
    "//other.invalid/private",
    "/graphics/?workspace=other&item=draft-a",
    "/graphics/?workspace=workspace-a&item=draft-a&item=other",
    "/library/?workspace=workspace-a&item=draft-a",
  ]) {
    const f = fixture();
    f.context.href = href;
    await expect(
      loadGraphicCommunication(f.api, f.target, new AbortController().signal),
    ).rejects.toThrow("invalid_response");
    expect(f.calls).toHaveLength(1);
  }
});
it("rejects wrong graphic identity, cross-resource threads and repeated pagination cursors", async () => {
  const identity = fixture();
  identity.record.draft.graphicId = "other";
  await expect(
    loadGraphicCommunication(
      identity.api,
      identity.target,
      new AbortController().signal,
    ),
  ).rejects.toThrow("invalid_response");
  const target = fixture();
  target.thread.target = { ...target.target, id: "other" };
  await expect(
    loadGraphicCommunication(
      target.api,
      target.target,
      new AbortController().signal,
    ),
  ).rejects.toThrow("invalid_response");
  const cursor = fixture();
  cursor.transform((path, body) =>
    path === "/communication/threads" ? { items: [], nextCursor: "2" } : body,
  );
  await expect(
    loadGraphicCommunication(
      cursor.api,
      cursor.target,
      new AbortController().signal,
    ),
  ).rejects.toThrow("invalid_response");
});
it("does not complete stale read data after cancellation or permission loss while a response is pending", async () => {
  for (const action of ["abort", "revoke"] as const) {
    const f = fixture();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.transform(async (path, body) => {
      if (path === "/communication/context") await gate;
      return body;
    });
    const abort = new AbortController();
    const result = loadGraphicCommunication(f.api, f.target, abort.signal);
    const rejection = expect(result).rejects.toThrow();
    await vi.waitFor(() => expect(f.calls).toHaveLength(1));
    if (action === "abort") abort.abort();
    else f.revoke();
    release();
    await rejection;
    expect(f.calls).toHaveLength(1);
  }
});
it("keeps a genuinely empty list empty and reports missing metadata tags by their saved stable ID", async () => {
  const f = fixture();
  f.transform((path, body) => {
    if (path === "/programs/weekend") throw new RequestError(404, "not_found");
    if (path === "/communication/threads")
      return { items: [], nextCursor: null };
    return body;
  });
  const value = await loadGraphicCommunication(
    f.api,
    f.target,
    new AbortController().signal,
  );
  expect(value.articles).toEqual([]);
  expect(value.program).toBe("weekend");
  expect(f.calls.some((call) => /\/threads\/[^?]+/.test(call.path))).toBe(
    false,
  );
});
const studioRequire = createRequire(
  new URL("../../apps/studio/package.json", import.meta.url),
);
const { createElement } = studioRequire("react") as typeof import("react");
const { renderToStaticMarkup } = studioRequire(
  "react-dom/server",
) as typeof import("react-dom/server");
it("preserves the read-only resource conversation layout, safe text body, return link, empty and failure states", () => {
  const context = {
    icon: createElement("span", null, "자료"),
    pageTitle: "그래픽 원본",
    program: "주말 뉴스",
    title: "출연자 소개",
    status: createElement("span", null, "원본 r1"),
  };
  const backLink = createElement(
    "a",
    { href: "/graphics/?workspace=workspace-a&item=draft-a" },
    "자료로 돌아가기",
  );
  const articles = [
    {
      id: "thread",
      kind: "공지",
      author: "작성자",
      time: "2026. 10. 3.",
      title: "실제 안내",
      body: "<script>사용자 문구</script>",
    },
  ];
  const html = renderToStaticMarkup(
    createElement(ResourceConversationSurface, {
      context,
      threads: articles,
      backLink,
    }),
  );
  for (const className of [
    "page resource-conversation-page",
    "page-heading",
    "eyebrow",
    "panel resource-conversation-context",
    "resource-threads",
    "panel resource-thread",
  ])
    expect(html).toContain(`class="${className}"`);
  expect(html).toContain("선택한 자료에 연결된 공지와 문의를 확인합니다.");
  expect(html).toContain("&lt;script&gt;사용자 문구&lt;/script&gt;");
  expect(html).not.toContain("<script>");
  expect(html).not.toMatch(/<input|<textarea|<nav|<button/);
  const empty = renderToStaticMarkup(
    createElement(ResourceConversationSurface, {
      context,
      threads: [],
      backLink,
    }),
  );
  expect(empty).toContain("아직 연결된 대화가 없습니다");
  const failed = renderToStaticMarkup(
    createElement(ResourceConversationSurface, {
      threads: [],
      backLink,
      error: "권한을 확인할 수 없습니다.",
    }),
  );
  expect(failed).toContain('role="alert"');
  expect(failed).not.toContain("아직 연결된 대화가 없습니다");
});
it("keeps product resource conversation imports free of example providers and leaves the original tasks/news branch intact", async () => {
  for (const path of [
    "features/communication/ResourceConversationSurface.tsx",
    "connected/graphic-editor/GraphicCommunication.tsx",
    "connected/graphic-editor/graphic-communication.ts",
  ]) {
    const source = await readFile(
      new URL(`../../apps/studio/src/${path}`, import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(
      /from ["'][^"']*(?:program-data|\/model|\/state|\/resources|archive|\/ui)["']/,
    );
    expect(source).not.toMatch(
      /useMock|resourceThreads|communication\/commands|\/read["'`]/,
    );
  }
  const branch = await readFile(
    new URL(
      "../../apps/studio/src/connected/communication/HandoffInbox.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  expect(branch).toContain("resourceCommunicationTarget(params)");
  expect(branch).toContain('["tasks", "내 할 일"]');
  expect(branch).toContain('["news", "소식"]');
  expect(branch).toMatch(/<HandoffInbox\s+key=/);
});
