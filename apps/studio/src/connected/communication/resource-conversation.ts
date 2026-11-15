import {
  type CatalogRecord,
  type CommunicationTarget,
  catalogResourceSchema,
  communicationContextSchema,
  communicationTargetSchema,
  communicationThreadDetailSchema,
  communicationThreadSchema,
  playoutNotificationIdSchema,
  type ThreadSummary,
} from "@webcg/contracts";
import type { ResourceConversationArticle } from "../../features/communication/ResourceConversationSurface";
import { formatLocale } from "../../i18n";
import { type GraphicApi, RequestError } from "../../services/api";
import { communicationTargetLink } from "./ThreadNewsDetail";

export function resourceCommunicationTarget(
  params: URLSearchParams,
): CommunicationTarget | null {
  const page = params.get("resourcePage"),
    kind =
      page === "graphics"
        ? "graphic"
        : page === "grids"
          ? "grid"
          : ["html", "html-graphics"].includes(page ?? "")
            ? "html"
            : null;
  const revision = params.get("revision") ?? "";
  if (!kind || !/^[1-9]\d*$/.test(revision)) return null;
  const parsed = communicationTargetSchema.safeParse({
    kind,
    id: params.get("resource"),
    source: params.get("source"),
    revision: Number(revision),
  });
  return parsed.success ? parsed.data : null;
}
export async function loadCommunicationThreads(
  api: Pick<GraphicApi, "request" | "allowed" | "workspace">,
  target: CommunicationTarget,
  signal: AbortSignal,
) {
  const check = () => {
    signal.throwIfAborted();
    if (!api.allowed("draft.read")) throw new RequestError(403, "forbidden");
  };
  const summaries: ThreadSummary[] = [],
    seen = new Set<string>();
  let before: string | null = null;
  do {
    check();
    const page: { items: unknown[]; nextCursor: string | null } =
      await api.request<{
        items: unknown[];
        nextCursor: string | null;
      }>(
        `/communication/threads?targetKind=${target.kind}&targetId=${encodeURIComponent(target.id)}${before ? `&before=${encodeURIComponent(before)}` : ""}`,
        { signal },
      );
    check();
    if (
      !Array.isArray(page.items) ||
      page.items.length > 30 ||
      (page.nextCursor !== null &&
        !playoutNotificationIdSchema.safeParse(page.nextCursor).success)
    )
      throw Error("invalid_response");
    for (const raw of page.items) {
      const thread = communicationThreadSchema.parse(raw);
      if (
        thread.target.kind !== target.kind ||
        thread.target.id !== target.id ||
        summaries.some((t) => t.id === thread.id)
      )
        throw Error("invalid_response");
      summaries.push(thread);
    }
    if (
      page.nextCursor &&
      (seen.has(page.nextCursor) ||
        (before && BigInt(page.nextCursor) >= BigInt(before)))
    )
      throw Error("invalid_response");
    before = page.nextCursor;
    if (before) seen.add(before);
  } while (before);
  const threads: ThreadSummary[] = [],
    articles: ResourceConversationArticle[] = [];
  for (let offset = 0; offset < summaries.length; offset += 4) {
    check();
    const batch = await Promise.all(
      summaries.slice(offset, offset + 4).map(async (summary) => {
        const detail = communicationThreadDetailSchema.parse(
          await api.request(`/communication/threads/${summary.id}`, { signal }),
        );
        check();
        if (
          detail.thread.id !== summary.id ||
          detail.thread.target.kind !== target.kind ||
          detail.thread.target.id !== target.id ||
          detail.thread.target.source !== summary.target.source ||
          detail.thread.target.revision !== summary.target.revision ||
          detail.thread.revision < summary.revision ||
          !detail.messages[0]
        )
          throw Error("invalid_response");
        communicationTargetLink(detail, api.workspace);
        const first = detail.messages[0];
        return {
          thread: detail.thread,
          article: {
            id: detail.thread.id,
            kind: detail.thread.kind === "announcement" ? "공지" : "문의·답변",
            title: detail.thread.title,
            body: first.body,
            author: first.author === "self" ? "나" : "작성자",
            time: new Date(first.createdAt).toLocaleString(formatLocale()),
          },
        };
      }),
    );
    for (const value of batch) {
      threads.push(value.thread);
      articles.push(value.article);
    }
  }
  check();
  return { threads, articles };
}
export async function loadCatalogCommunication(
  api: Pick<
    GraphicApi,
    "request" | "allowed" | "workspace" | "validAccess" | "owner"
  >,
  target: CommunicationTarget,
  signal: AbortSignal,
) {
  if (target.source !== "catalog") throw Error("invalid_target");
  const check = () => {
    signal.throwIfAborted();
    if (!api.allowed("draft.read")) throw new RequestError(403, "forbidden");
  };
  check();
  const query = new URLSearchParams({
    kind: target.kind,
    id: target.id,
    source: target.source,
    revision: String(target.revision),
  });
  const context = communicationContextSchema.parse(
    await api.request(`/communication/context?${query}`, { signal }),
  );
  check();
  communicationTargetLink({ thread: { target }, context }, api.workspace);
  const raw = await api.request<CatalogRecord>(
    `/catalog/${target.kind}/${encodeURIComponent(target.id)}`,
    { signal },
  );
  check();
  const value = catalogResourceSchema.parse(raw.value);
  if (
    raw.workspaceId !== api.workspace ||
    raw.id !== target.id ||
    !Number.isSafeInteger(raw.revision) ||
    raw.revision !== context.target.revision ||
    value.kind !== target.kind ||
    value.title !== context.title ||
    !api.validAccess(raw.access) ||
    (raw.access.scope === "private" && raw.access.ownerActorId !== api.owner) ||
    raw.access.scope !== context.scope
  )
    throw Error("invalid_response");
  let program = "미지정";
  if (value.programId) {
    try {
      const response = await api.request<{
        program: { id: string; workspaceId: string; title: string };
      }>(`/programs/${encodeURIComponent(value.programId)}`, { signal });
      check();
      if (
        response.program.id !== value.programId ||
        response.program.workspaceId !== api.workspace ||
        typeof response.program.title !== "string"
      )
        throw Error("invalid_response");
      program = response.program.title;
    } catch (error) {
      check();
      if (error instanceof RequestError && error.status === 404)
        program = value.programId;
      else throw error;
    }
  }
  const conversations = await loadCommunicationThreads(api, target, signal);
  check();
  return {
    title: context.title,
    program,
    status: context.scope === "workspace" ? "워크스페이스 공유" : "개인 원본",
    draftId: raw.id,
    context,
    ...conversations,
  };
}
