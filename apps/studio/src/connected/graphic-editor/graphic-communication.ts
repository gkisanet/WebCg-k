import {
  type CommunicationContext,
  type CommunicationTarget,
  communicationTargetSchema,
  parseGraphicPublication,
  type ThreadDetail,
  type ThreadSummary,
} from "@webcg/contracts";
import type { ResourceConversationArticle } from "../../features/communication/ResourceConversationSurface";
import { formatLocale } from "../../i18n";
import {
  type DraftRecord,
  type GraphicApi,
  type Page,
  type Program,
  RequestError,
} from "../../services/api";

export function graphicCommunicationTarget(
  params: URLSearchParams,
): CommunicationTarget | null {
  if (params.get("resourcePage") !== "graphics") return null;
  const rawRevision = params.get("revision") ?? "";
  if (!/^[1-9][0-9]*$/.test(rawRevision)) return null;
  const parsed = communicationTargetSchema.safeParse({
    kind: "graphic",
    id: params.get("resource"),
    source: params.get("source"),
    revision: Number(rawRevision),
  });
  return parsed.success ? parsed.data : null;
}
const sameResource = (a: CommunicationTarget, b: CommunicationTarget) =>
  a.kind === b.kind && a.id === b.id && a.source === b.source;
const timestamp = (value: string) =>
  typeof value === "string" && Number.isFinite(Date.parse(value));
function contextFor(
  value: CommunicationContext,
  target: CommunicationTarget,
  workspace: string,
) {
  const actual = communicationTargetSchema.parse(value?.target);
  if (
    !sameResource(actual, target) ||
    (target.source === "publication" && actual.revision !== target.revision) ||
    typeof value.title !== "string" ||
    !["private", "workspace"].includes(value.scope) ||
    typeof value.canManage !== "boolean" ||
    typeof value.href !== "string" ||
    !value.href.startsWith("/") ||
    value.href.startsWith("//")
  )
    throw new Error("invalid_response");
  const href = new URL(value.href, "https://webcg.invalid");
  const detail = href.searchParams.get(
    target.source === "draft" ? "item" : "resource",
  );
  if (
    href.origin !== "https://webcg.invalid" ||
    href.hash ||
    href.searchParams.get("workspace") !== workspace ||
    href.searchParams.getAll("workspace").length !== 1 ||
    href.searchParams.getAll(target.source === "draft" ? "item" : "resource")
      .length !== 1 ||
    !detail ||
    detail.length > 160 ||
    href.pathname !== "/graphics/"
  )
    throw new Error("invalid_response");
  if (
    target.source === "publication" &&
    (detail !== target.id ||
      href.searchParams.get("revision") !== String(target.revision) ||
      href.searchParams.get("source") !== "publication" ||
      value.scope !== "workspace")
  )
    throw new Error("invalid_response");
  return {
    context: { ...value, target: actual },
    draftId: target.source === "draft" ? detail : null,
  };
}
function threadFor(value: ThreadSummary, target: CommunicationTarget) {
  const actual = communicationTargetSchema.parse(value?.target);
  if (
    actual.kind !== "graphic" ||
    actual.id !== target.id ||
    typeof value.id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value.id,
    ) ||
    typeof value.sequence !== "string" ||
    !/^[1-9][0-9]*$/.test(value.sequence) ||
    !["announcement", "question"].includes(value.kind) ||
    typeof value.title !== "string" ||
    typeof value.targetTitle !== "string" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1 ||
    !["waiting", "answered", "resolved"].includes(value.status) ||
    !(
      value.effectiveDate === null || typeof value.effectiveDate === "string"
    ) ||
    !timestamp(value.createdAt) ||
    !timestamp(value.updatedAt) ||
    typeof value.canManage !== "boolean" ||
    typeof value.isAuthor !== "boolean"
  )
    throw new Error("invalid_response");
  return { ...value, target: actual };
}
export type GraphicConversationData = {
  title: string;
  program: string;
  status: string;
  draftId: string;
  context: CommunicationContext;
  articles: ResourceConversationArticle[];
  threads: ThreadSummary[];
};

/** Read the real visible threads and their first body. This page does not mark
 * unseen replies as read merely because their initial post was displayed. */
export async function loadGraphicCommunication(
  api: Pick<GraphicApi, "request" | "record" | "allowed" | "workspace">,
  rawTarget: CommunicationTarget,
  signal: AbortSignal,
): Promise<GraphicConversationData> {
  const target = communicationTargetSchema.parse(rawTarget);
  if (target.kind !== "graphic") throw new Error("invalid_target");
  const check = () => {
    signal.throwIfAborted();
    if (!api.allowed("draft.read")) throw new RequestError(403, "forbidden");
  };
  async function readBatches<T, R>(
    items: readonly T[],
    read: (item: T) => Promise<R>,
  ): Promise<R[]> {
    const results: R[] = [];
    for (let offset = 0; offset < items.length; offset += 4) {
      check();
      results.push(
        ...(await Promise.all(items.slice(offset, offset + 4).map(read))),
      );
    }
    return results;
  }
  check();
  const query = new URLSearchParams({
    kind: target.kind,
    id: target.id,
    source: target.source,
    revision: String(target.revision),
  });
  const value = await api.request<CommunicationContext>(
    `/communication/context?${query}`,
    { signal },
  );
  check();
  const { context, draftId: contextDraftId } = contextFor(
    value,
    target,
    api.workspace,
  );
  let draftId: string;
  let programIds: string[];
  let title: string;
  let status: string;
  if (target.source === "draft") {
    const record = api.record(
      await api.request<DraftRecord>(
        `/drafts/${encodeURIComponent(contextDraftId ?? "")}`,
        { signal },
      ),
    );
    check();
    if (
      record.draft.id !== contextDraftId ||
      record.draft.graphicId !== target.id ||
      record.draft.revision !== context.target.revision ||
      record.access.scope !== context.scope ||
      record.draft.metadata.title !== context.title
    )
      throw new Error("invalid_response");
    draftId = record.draft.id;
    programIds = record.draft.metadata.programIds;
    title = record.draft.metadata.title;
    status = record.archived
      ? "보관"
      : record.draft.basePublication
        ? "팀 게시"
        : "작성 중";
  } else {
    const publication = parseGraphicPublication(
      await api.request(
        `/publications/${encodeURIComponent(target.id)}/revisions/${target.revision}`,
        { signal },
      ),
    );
    check();
    if (
      publication.workspaceId !== api.workspace ||
      publication.definition.id !== target.id ||
      publication.definition.revision !== target.revision ||
      publication.metadata.title !== context.title
    )
      throw new Error("invalid_response");
    draftId = publication.sourceDraft.id;
    programIds = publication.metadata.programIds;
    title = publication.metadata.title;
    status = "팀 게시";
  }
  const programs = await readBatches(programIds, async (id) => {
    try {
      const { program } = await api.request<{ program: Program }>(
        `/programs/${encodeURIComponent(id)}`,
        { signal },
      );
      check();
      if (
        program?.id !== id ||
        program.workspaceId !== api.workspace ||
        typeof program.title !== "string"
      )
        throw new Error("invalid_response");
      return program.title;
    } catch (reason) {
      check();
      if (reason instanceof RequestError && reason.status === 404) return id;
      throw reason;
    }
  });
  const threads: ThreadSummary[] = [];
  const seen = new Set<string>();
  let before: string | null = null;
  do {
    const page: Page<ThreadSummary> = await api.request(
      `/communication/threads?targetKind=graphic&targetId=${encodeURIComponent(target.id)}${before ? `&before=${encodeURIComponent(before)}` : ""}`,
      { signal },
    );
    check();
    if (
      !Array.isArray(page.items) ||
      !(
        page.nextCursor === null ||
        (typeof page.nextCursor === "string" &&
          /^[1-9][0-9]*$/.test(page.nextCursor))
      )
    )
      throw new Error("invalid_response");
    for (const raw of page.items) {
      const thread = threadFor(raw, target);
      if (threads.some((item) => item.id === thread.id))
        throw new Error("invalid_response");
      threads.push(thread);
    }
    before = page.nextCursor;
    if (before && seen.has(before)) throw new Error("invalid_response");
    if (before) seen.add(before);
  } while (before);
  const articles = await readBatches(
    threads,
    async (summary): Promise<ResourceConversationArticle> => {
      const detail = await api.request<ThreadDetail>(
        `/communication/threads/${encodeURIComponent(summary.id)}`,
        { signal },
      );
      check();
      const thread = threadFor(detail.thread, target);
      contextFor(detail.context, thread.target, api.workspace);
      const first = detail.messages?.[0];
      if (
        thread.id !== summary.id ||
        !sameResource(thread.target, summary.target) ||
        !Array.isArray(detail.messages) ||
        !first ||
        typeof first.body !== "string" ||
        !["self", "manager", "author"].includes(first.author) ||
        !timestamp(first.createdAt) ||
        typeof first.id !== "string" ||
        !/^[1-9][0-9]*$/.test(first.id)
      )
        throw new Error("invalid_response");
      const index = threads.findIndex((item) => item.id === thread.id);
      threads[index] = thread;
      return {
        id: thread.id,
        kind: thread.kind === "announcement" ? "공지" : "문의·답변",
        title: thread.title,
        body: first.body,
        author: first.author === "self" ? "나" : "작성자",
        time: new Date(first.createdAt).toLocaleString(formatLocale()),
      };
    },
  );
  check();
  return {
    title,
    program: programs.join(" · ") || "미지정",
    status,
    draftId,
    context,
    articles,
    threads,
  };
}
