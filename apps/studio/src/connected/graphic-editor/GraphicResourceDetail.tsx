import { Link } from "@tanstack/react-router";
import {
  buildPromotedAssetId,
  isShowPackageAssetId,
  type NotificationItem,
  parseGraphicDraft,
  type ThreadSummary,
} from "@webcg/contracts";
import {
  ArrowUpRight,
  BookmarkPlus,
  MessageSquare,
  PanelRight,
  Users,
  X,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { DetailDescription, DetailHint } from "../../components/DetailPanel";
import { Button } from "../../components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../../components/ui/sheet";
import { GraphicArtwork } from "../../features/graphic-editor/GraphicArtwork";
import type { GraphicDocument } from "../../features/graphic-editor/graphic-document";
import { tr, useLocale } from "../../i18n";
import {
  type DraftRecord,
  type DraftSummary,
  type GraphicApi,
  messageFor,
  type Page,
  type PublicationSummary,
  RequestError,
} from "../../services/api";
import { GlobalShareControl } from "../library/GlobalSharing";
import { ResourceArchiveAction } from "../library/ResourceArchiveAction";
import { ResourceProvenance } from "../library/ResourceProvenance";
import { GraphicThemePreview } from "./GraphicThemePreview";
import { graphicResourceInfoAutosave } from "./graphic-resource-info";
import type { GraphicThemeCatalog } from "./graphic-theme-catalog";
import {
  staticEditorDocumentForDraft,
  staticEditorSourceForDraft,
} from "./static-editor-document";
import type { StaticEditorResources } from "./static-editor-save";

type Props = {
  themeCatalogs: readonly GraphicThemeCatalog[];
  api: GraphicApi;
  summary?: DraftSummary;
  publication?: PublicationSummary;
  resources: StaticEditorResources;
  onClose: () => void;
  onRestoreFocus: () => void;
  onChanged: () => void;
};
type Loaded = {
  api: GraphicApi;
  record: DraftRecord;
  document: GraphicDocument;
};
type Conversations = {
  api: GraphicApi;
  graphicId: string;
  threads: ThreadSummary[];
  unread: boolean;
};
/** The reviewed detail panel, with authenticated data replacing its examples. */
export function GraphicResourceDetail(props: Props) {
  useLocale();
  const [wide, setWide] = useState(
    () => matchMedia("(min-width: 1200px)").matches,
  );
  useEffect(() => {
    const media = matchMedia("(min-width: 1200px)");
    const change = () => setWide(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  if (!props.summary)
    return (
      <aside
        className="panel resource-detail-placeholder"
        aria-label={tr("상세 패널")}
      >
        <PanelRight size={28} strokeWidth={1.3} />
        <h2>{tr("상세 정보")}</h2>
        <p>
          {tr("항목을 선택하면 미리보기와 공유 범위,")}
          <br />
          {tr("설명과 관련 소통을 확인할 수 있습니다.")}
        </p>
      </aside>
    );
  return (
    <SelectedGraphicResourceDetail
      key={`${props.api.owner}:${props.api.workspace}:${props.summary.id}`}
      {...props}
      summary={props.summary}
      wide={wide}
    />
  );
}
function SelectedGraphicResourceDetail({
  api,
  summary,
  publication,
  resources,
  themeCatalogs,
  onClose,
  onRestoreFocus,
  onChanged,
  wide,
}: Props & { summary: DraftSummary; wide: boolean }) {
  useLocale();
  useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
    api.session.snapshot,
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState("");
  const [conversations, setConversations] = useState<Conversations | null>(
    null,
  );
  const [conversationError, setConversationError] = useState("");
  const buffer = useMemo(
    () => graphicResourceInfoAutosave(api, summary.id),
    [api, summary.id],
  );
  const description = useSyncExternalStore(
    buffer.subscribe,
    buffer.snapshot,
    buffer.snapshot,
  );
  const readable = api.allowed("draft.read");
  const current =
    readable && loaded?.api === api && loaded.record.draft.id === summary.id
      ? loaded
      : null;
  const canManage =
    readable &&
    api.allowed("draft.edit") &&
    !!current &&
    !current.record.archived;
  const dirtyDescription =
    !!description.info &&
    description.description !== description.info.description;
  const descriptionRevision = useRef<number | null>(null);
  useEffect(() => {
    if (!description.info) return;
    const previous = descriptionRevision.current;
    descriptionRevision.current = description.info.revision;
    if (previous !== null && previous !== description.info.revision)
      changed.current();
  }, [description.info]);
  useEffect(() => {
    if (wide) heading.current?.focus({ preventScroll: true });
  }, [wide]);
  useEffect(() => {
    if (!readable) return;
    void buffer.load();
    const focus = () => {
      if (api.allowed("draft.edit")) void buffer.flush();
    };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [api, buffer, readable]);
  useEffect(() => {
    if (!dirtyDescription && !description.pending) return;
    const beforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirtyDescription, description.pending]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A collection head change refreshes this source after a confirmed save.
  useEffect(() => {
    if (!readable) return;
    const abort = new AbortController();
    setLoadError("");
    void (async () => {
      try {
        const record = api.record(
          await api.request<DraftRecord>(
            `/drafts/${encodeURIComponent(summary.id)}`,
            { signal: abort.signal },
          ),
        );
        if (
          record.draft.id !== summary.id ||
          record.draft.graphicId !== summary.graphicId ||
          record.archived
        )
          throw new RequestError(404, "not_found");
        const fonts = record.draft.editorSource
          ? []
          : await resources.trustedFonts(record.draft.scene);
        const source = staticEditorSourceForDraft(record.draft, { fonts });
        const document = staticEditorDocumentForDraft(
          record.draft,
          source,
        ) as GraphicDocument;
        if (!abort.signal.aborted && api.allowed("draft.read"))
          setLoaded({ api, record, document });
      } catch (reason) {
        if (!abort.signal.aborted) {
          setLoaded(null);
          setLoadError(messageFor(reason));
        }
      }
    })();
    return () => abort.abort();
  }, [
    api,
    summary.id,
    summary.graphicId,
    summary.revision,
    readable,
    resources,
  ]);
  useEffect(() => {
    if (!readable) return;
    const abort = new AbortController();
    setConversationError("");
    void (async () => {
      try {
        const target = `targetKind=graphic&targetId=${encodeURIComponent(summary.graphicId)}`;
        const readThreads = async () => {
          const threads: ThreadSummary[] = [];
          let before: string | null = null;
          const cursors = new Set<string>();
          do {
            const page: Page<ThreadSummary> = await api.request(
              `/communication/threads?${target}${before ? `&before=${encodeURIComponent(before)}` : ""}`,
              { signal: abort.signal },
            );
            if (
              !Array.isArray(page.items) ||
              !(page.nextCursor === null || typeof page.nextCursor === "string")
            )
              throw new Error("invalid_response");
            for (const thread of page.items) {
              if (
                typeof thread.id !== "string" ||
                typeof thread.title !== "string" ||
                thread.target?.kind !== "graphic" ||
                thread.target.id !== summary.graphicId ||
                threads.some((t) => t.id === thread.id)
              )
                throw new Error("invalid_response");
              threads.push(thread);
            }
            before = page.nextCursor;
            if (before && cursors.has(before))
              throw new Error("invalid_response");
            if (before) cursors.add(before);
          } while (before);
          return threads;
        };
        const [threads, notifications] = await Promise.all([
          readThreads(),
          api.request<Page<NotificationItem>>(
            `/communication/notifications?${target}&unread=true`,
            { signal: abort.signal },
          ),
        ]);
        if (
          !Array.isArray(notifications.items) ||
          notifications.items.some(
            (item) =>
              typeof item.read !== "boolean" ||
              item.thread?.target.kind !== "graphic" ||
              item.thread.target.id !== summary.graphicId,
          )
        )
          throw new Error("invalid_response");
        if (!abort.signal.aborted && api.allowed("draft.read"))
          setConversations({
            api,
            graphicId: summary.graphicId,
            threads,
            unread: notifications.items.some((item) => !item.read),
          });
      } catch (reason) {
        if (!abort.signal.aborted) {
          setConversations(null);
          setConversationError(messageFor(reason));
        }
      }
    })();
    return () => abort.abort();
  }, [api, summary.graphicId, readable]);

  const [promoting, setPromoting] = useState(false);
  const [promoteFeedback, setPromoteFeedback] = useState<{
    id?: string;
    message: string;
    isError?: boolean;
  } | null>(null);
  const title = current?.record.draft.metadata.title ?? summary.metadata.title;
  const isShowPackage = isShowPackageAssetId(summary.id);
  const promoteToLibrary = async () => {
    if (!current || promoting || !api.allowed("draft.edit")) return;
    setPromoting(true);
    setPromoteFeedback(null);
    try {
      const promotedId = buildPromotedAssetId(
        summary.id,
        crypto.randomUUID().slice(0, 6),
      );
      const nextGraphicId = crypto.randomUUID();
      const cleanedTitle = title.replace(/^\[[^\]]+\]\s*/, "").trim() || title;
      const promotedDraft = parseGraphicDraft({
        ...structuredClone(current.record.draft),
        id: promotedId,
        graphicId: nextGraphicId,
        revision: 1,
        basePublication: null,
        metadata: {
          ...current.record.draft.metadata,
          title: cleanedTitle,
        },
        scene: {
          ...structuredClone(current.record.draft.scene),
          id: nextGraphicId,
          revision: 1,
        },
      });
      await api.json<DraftRecord>(
        "/drafts",
        "POST",
        {
          draft: promotedDraft,
          access: { scope: "workspace" },
        },
        crypto.randomUUID(),
      );
      setPromoteFeedback({
        id: promotedId,
        message: tr("공용 그래픽 라이브러리로 승격했습니다."),
      });
      onChanged();
    } catch (reason) {
      setPromoteFeedback({
        message: messageFor(reason),
        isError: true,
      });
    } finally {
      setPromoting(false);
    }
  };
  const text = readable ? description.description : "";
  const threads =
    readable &&
    conversations?.api === api &&
    conversations.graphicId === summary.graphicId
      ? conversations
      : null;
  const status =
    description.error ||
    (description.loading
      ? "설명을 불러오고 있습니다."
      : description.busy || description.pending
        ? "설명을 저장하고 있습니다."
        : dirtyDescription
          ? "입력을 보존하고 있습니다."
          : canManage
            ? "서버에 자동 저장"
            : "설명과 공유 범위 열람");
  const preview = (
    <div className="graphic-document-preview">
      {current ? (
        <GraphicArtwork document={current.document} title={title} />
      ) : (
        <p role={loadError ? "alert" : "status"}>
          {loadError || tr("원본 미리보기를 준비하고 있습니다.")}
        </p>
      )}
    </div>
  );
  const body = (
    <>
      <div className="resource-detail-heading">
        <div>
          <span>{tr("그래픽 원본")}</span>
          <h2 ref={heading} tabIndex={-1}>
            {title}
          </h2>
        </div>
        <div className="detail-heading-actions">
          <ResourceArchiveAction
            menu
            kind="graphic"
            id={summary.id}
            title={title}
            changed={() => {
              onClose();
              onChanged();
            }}
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={tr("상세 패널 닫기")}
            onClick={() => {
              void buffer.flush();
              onClose();
              if (wide) onRestoreFocus();
            }}
          >
            <X size={16} />
          </Button>
        </div>
      </div>
      <div className="resource-detail-body">
        {current ? (
          <GraphicThemePreview
            catalogs={themeCatalogs}
            api={api}
            record={current.record}
            original={preview}
          />
        ) : (
          <section
            className="resource-preview-section"
            aria-label={tr("미리보기")}
          >
            {preview}
          </section>
        )}
        {isShowPackage && current && api.allowed("draft.edit") && (
          <section className="resource-detail-section show-pkg-promote-card">
            <strong>{tr("쇼 빌더 패키지 자산 (격리 보관 중)")}</strong>
            <p>
              {tr(
                "이 그래픽은 쇼 빌더에서 자동 생성되어 직접 만든 그래픽 목록과 분리되어 있습니다. 다른 방송에서도 계속 재사용하려면 공용 라이브러리로 승격하세요.",
              )}
            </p>
            <div className="show-pkg-promote-actions">
              <Button
                type="button"
                size="sm"
                disabled={promoting}
                onClick={() => void promoteToLibrary()}
              >
                <BookmarkPlus size={15} />
                {promoting ? tr("승격하는 중…") : tr("공용 라이브러리로 승격")}
              </Button>
              {promoteFeedback?.id && (
                <Link
                  to="/graphics/$graphicId/edit"
                  params={{ graphicId: promoteFeedback.id }}
                  search={{ workspace: api.workspace }}
                  className="ui-link-inline"
                >
                  {tr("승격본 열기")}
                  <ArrowUpRight size={14} />
                </Link>
              )}
            </div>
            {promoteFeedback && (
              <p
                role={promoteFeedback.isError ? "alert" : "status"}
                className="show-pkg-promote-status"
              >
                {promoteFeedback.message}
              </p>
            )}
          </section>
        )}
        {publication ? (
          <GlobalShareControl
            kind="graphic"
            id={publication.graphicId}
            revision={publication.revision}
            title={title}
            hint={tr(
              "그래픽 게시 r{{value0}}의 사용 범위입니다. 수정 중인 원본은 포함하지 않습니다.",
              { value0: publication.revision },
            )}
          />
        ) : (
          <section className="resource-detail-section detail-setting-row">
            <label htmlFor="resource-share-scope">
              <Users size={15} />
              {tr("공유 범위")}
              <DetailHint label={tr("공유 범위 안내")}>
                {tr("게시본을 만든 뒤 공유 범위를 지정할 수 있습니다.")}
              </DetailHint>
            </label>
            <select
              id="resource-share-scope"
              aria-label={tr("공유 범위")}
              value="none"
              disabled
            >
              <option value="none" disabled>
                {tr("게시 전")}
              </option>
              <option value="all">{tr("전체 공유")}</option>
            </select>
          </section>
        )}
        <DetailDescription
          value={text}
          editable={canManage}
          error={description.error}
        >
          <textarea
            id="resource-description"
            aria-label={tr("설명")}
            value={text}
            readOnly={
              !canManage ||
              !description.info ||
              description.loading ||
              description.stopped
            }
            maxLength={1200}
            rows={4}
            placeholder={tr("사용 목적이나 작업 시 참고할 내용을 적어 주세요.")}
            onChange={(event) => buffer.change(event.target.value)}
            onBlur={() => void buffer.flush()}
          />
          <div className="resource-field-footer">
            <span role={description.error ? "alert" : "status"}>{status}</span>
            <span>{text.length} / 1,200</span>
          </div>
        </DetailDescription>
        <ResourceProvenance kind="graphic" id={summary.id} />
        <section className="resource-detail-section detail-conversation">
          <h3>
            <MessageSquare size={15} />
            {tr(" 소통")}
            <DetailHint label={tr("관련 소통 안내")}>
              {threads?.threads[0]?.title || tr("연결된 대화가 없습니다.")}
            </DetailHint>
          </h3>
          {conversationError && <p role="alert">{conversationError}</p>}
          <Button
            asChild
            variant="ghost"
            className="resource-conversation-link"
            aria-label={tr("관련 소통 보기")}
            size="sm"
          >
            <Link
              to="/communication/"
              search={{
                workspace: api.workspace,
                resourcePage: "graphics",
                resource: summary.graphicId,
                source: "draft",
                revision: String(
                  current?.record.draft.revision ?? summary.revision,
                ),
              }}
            >
              {threads
                ? tr("{{value0}}{{value1}}건", {
                    value0: threads.unread ? tr("새 알림 · ") : "",
                    value1: threads.threads.length,
                  })
                : tr("소통 보기")}
              <ArrowUpRight size={14} />
            </Link>
          </Button>
        </section>
      </div>
    </>
  );
  return wide ? (
    <aside
      id="resource-detail"
      className="panel resource-detail-panel"
      aria-label={tr("상세 패널")}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          event.currentTarget.contains(event.target as Node)
        ) {
          event.stopPropagation();
          void buffer.flush();
          onClose();
          onRestoreFocus();
        }
      }}
    >
      {body}
    </aside>
  ) : (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) {
          void buffer.flush();
          onClose();
        }
      }}
    >
      <SheetContent
        showCloseButton={false}
        id="resource-detail"
        side="right"
        className="resource-detail-sheet"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (!matchMedia("(min-width: 1200px)").matches) onRestoreFocus();
        }}
      >
        <SheetHeader className="sr-only">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>
            {tr("미리보기, 공유 범위, 설명과 관련 소통")}
          </SheetDescription>
        </SheetHeader>
        {body}
      </SheetContent>
    </Sheet>
  );
}
