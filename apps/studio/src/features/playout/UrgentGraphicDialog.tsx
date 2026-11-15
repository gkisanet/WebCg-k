import {
  canonicalJson,
  type GraphicPublication,
  type HtmlGraphicPublication,
  type HtmlPublicationSummary,
  htmlPublicationSchema,
  htmlPublicationSummarySchema,
  isCuesheetHtml,
  type PlayoutProject,
  type PlayoutUrgentAddRequest,
  type PlayoutUrgentPreviewRequest,
  type PlayoutUrgentPreviewResponse,
  parseGraphicPublication,
  playoutUrgentPreviewResponseSchema,
  playoutUsageReference,
} from "@webcg/contracts";
import { Check, LoaderCircle, Plus, RefreshCw, Search, X } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { UsagePreview } from "../../components/UsagePreview";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { CuesheetThumbnail } from "../../connected/cuesheet/CuesheetThumbnail";
import { tr, useLocale } from "../../i18n";
import {
  type GraphicApi,
  messageFor,
  type Page,
  type PublicationSummary,
  RequestError,
} from "../../services/api";
import type { SessionState } from "../../services/session";
import { HtmlPreviewLayer } from "./HtmlPreviewLayer";
import "./urgent-graphic.css";

type UrgentSummary = {
  kind: "scene" | "html";
  graphicId: string;
  revision: number;
  metadata: { title: string };
  programId?: string | null;
  width: number;
  height: number;
  fieldCount: number;
  stepCount?: number;
};
type LibraryProps = {
  api: GraphicApi;
  programId: string | null;
  disabled: boolean;
  selectedRef?: { id: string; revision: number; kind: "scene" | "html" } | null;
  choose: (value: UrgentSummary) => void;
  searchDraft?: PublishedStaticLibrarySearch;
  onSearchDraftChange?: (value: PublishedStaticLibrarySearch) => void;
  cardMode?: boolean;
  loadedRefs?: readonly { id: string; revision: number }[];
  loadingRef?: { id: string; revision: number } | null;
  disabledReason?: string;
};
export type PublishedStaticLibrarySearch = {
  query: string;
  search: string;
  all: boolean;
  cursors: string[];
  format?: "scene" | "html";
  programScope?: "program" | "common" | "all";
};
const validId = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 160 &&
  !value.includes("\0");
const positiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
function checkLibraryPage(
  page: Page<UrgentSummary>,
  cursor: string | undefined,
  previousCursors: readonly string[],
) {
  if (
    !page ||
    !Array.isArray(page.items) ||
    page.items.length > 12 ||
    (page.nextCursor !== null && !validId(page.nextCursor)) ||
    (page.nextCursor !== null &&
      (page.nextCursor === cursor || previousCursors.includes(page.nextCursor)))
  )
    throw new Error("invalid_publication_page");
  const seen = new Set<string>();
  for (const value of page.items) {
    if (
      !value ||
      !["scene", "html"].includes(value.kind) ||
      !validId(value.graphicId) ||
      !positiveInteger(value.revision) ||
      !value.metadata ||
      typeof value.metadata.title !== "string" ||
      !value.metadata.title.trim() ||
      value.metadata.title.length > 160 ||
      !positiveInteger(value.width) ||
      !positiveInteger(value.height) ||
      !Number.isSafeInteger(value.fieldCount) ||
      value.fieldCount < 0
    )
      throw new Error("invalid_publication_summary");
    const key = canonicalJson([value.kind, value.graphicId, value.revision]);
    if (seen.has(key)) throw new Error("duplicate_publication_summary");
    seen.add(key);
  }
  return page;
}

/** The same publication catalog serves preview selection and manual card loading.
 * The caller owns the selected action; browsing never sends output commands. */
export function PublishedStaticLibrary({
  api,
  programId,
  disabled,
  selectedRef,
  choose,
  searchDraft,
  onSearchDraftChange,
  cardMode = false,
  loadedRefs,
  loadingRef,
  disabledReason,
}: LibraryProps) {
  useLocale();
  const searchId = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const [localSearch, setLocalSearch] = useState<PublishedStaticLibrarySearch>(
    () => ({ query: "", search: "", all: !programId, cursors: [] }),
  );
  const state = searchDraft ?? localSearch;
  const { query, search, all, cursors } = state;
  const format = cardMode ? "html" : (state.format ?? "scene");
  const programScope = state.programScope ?? (programId ? "program" : "common");
  const changeSearch = (patch: Partial<PublishedStaticLibrarySearch>) => {
    const next = { ...state, ...patch };
    if (onSearchDraftChange) onSearchDraftChange(next);
    else setLocalSearch(next);
  };
  const [attempt, retry] = useState(0);
  const [load, setLoad] = useState<{
    key: string;
    auth: SessionState;
    page: Page<UrgentSummary> | null;
    error: string;
  } | null>(null);
  const cursor = cursors.at(-1);
  const key = canonicalJson([
    api.owner,
    api.workspace,
    programId,
    all,
    search,
    cursor ?? null,
    format,
    programScope,
  ]);
  const allowed = api.allowed();
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setLoad(null);
    if (!allowed) return () => abort.abort();
    const params = new URLSearchParams({ limit: "12", q: search });
    if (cursor) params.set("after", cursor);
    if (format === "html") {
      params.set("programScope", programScope);
      if (programScope === "program" && programId)
        params.set("programId", programId);
    } else if (!all && programId) params.set("programId", programId);
    const active = () =>
      !abort.signal.aborted && api.session.snapshot() === auth && api.allowed();
    void api
      .request<Page<PublicationSummary | HtmlPublicationSummary>>(
        `/${format === "html" ? "html-publications" : "publications"}?${params}`,
        {
          signal: abort.signal,
        },
      )
      .then((page) => {
        if (!page || !Array.isArray(page.items))
          throw new Error("invalid_publication_page");
        const items = page.items.map((value): UrgentSummary => {
          if (format === "html") {
            const p = htmlPublicationSummarySchema.parse(value);
            if (p.workspaceId !== api.workspace)
              throw new Error("invalid_response");
            return {
              kind: "html",
              programId: p.programId,
              graphicId: p.id,
              revision: p.revision,
              metadata: { title: p.title },
              width: p.width,
              height: p.height,
              fieldCount: p.fieldCount,
              stepCount: p.stepCount,
            };
          }
          return { ...(value as PublicationSummary), kind: "scene" };
        });
        return checkLibraryPage({ ...page, items }, cursor, cursors);
      })
      .then((page) => {
        if (active()) setLoad({ key, auth, page, error: "" });
      })
      .catch((reason) => {
        if (!active()) return;
        setLoad({ key, auth, page: null, error: messageFor(reason) });
        if (reason instanceof RequestError && reason.status === 403)
          void api.session.refreshAccess().catch(() => {});
      });
    return () => abort.abort();
  }, [
    api,
    auth,
    allowed,
    key,
    search,
    all,
    programId,
    cursor,
    cursors,
    attempt,
    format,
    programScope,
  ]);
  const current =
    allowed && load?.key === key && load.auth === auth ? load : null;
  const page = current?.page;
  const loading = allowed && !current;
  const loadedKeys = new Set(
    loadedRefs?.map((ref) => canonicalJson([ref.id, ref.revision])),
  );
  const scopeLabel =
    format === "html"
      ? programScope === "all"
        ? "모든 프로그램"
        : programScope === "common"
          ? "공용 HTML"
          : "현재 프로그램 + 공용"
      : all || !programId
        ? "모든 프로그램"
        : "현재 프로그램";
  const clearSearch = () => {
    changeSearch({ query: "", search: "", cursors: [] });
    searchInput.current?.focus();
  };
  return (
    <section
      className="urgent-library"
      data-card-mode={cardMode}
      aria-label={tr("그래픽 라이브러리")}
    >
      <header className="urgent-library-header">
        <div>
          <h3>{tr("그래픽 라이브러리")}</h3>
          <p>{tr("{{value0}} · 게시본", { value0: scopeLabel })}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={tr("게시본 새로고침")}
          title={tr("게시본 새로고침")}
          disabled={!allowed || loading}
          onClick={() => retry((value) => value + 1)}
        >
          <RefreshCw size={15} aria-hidden="true" />
        </Button>
      </header>
      <div className="urgent-library-controls">
        {!cardMode && (
          <label className="urgent-library-field">
            <span>{tr("그래픽 형식")}</span>
            <select
              aria-label={tr("그래픽 형식")}
              value={format}
              disabled={!allowed}
              onChange={(event) =>
                changeSearch({
                  format: event.target.value === "html" ? "html" : "scene",
                  cursors: [],
                })
              }
            >
              <option value="scene">{tr("정적 그래픽")}</option>
              <option value="html">{tr("HTML 그래픽")}</option>
            </select>
          </label>
        )}
        <form
          className="urgent-library-search"
          onSubmit={(event) => {
            event.preventDefault();
            changeSearch({ search: query.trim(), cursors: [] });
            retry((value) => value + 1);
          }}
        >
          <label htmlFor={searchId}>{tr("그래픽 검색")}</label>
          <div className="urgent-library-search-row">
            <div className="search-field">
              <Search size={15} aria-hidden="true" />
              <Input
                id={searchId}
                ref={searchInput}
                aria-label={
                  cardMode
                    ? tr("HTML 그래픽 검색")
                    : tr("긴급 추가 그래픽 검색")
                }
                value={query}
                maxLength={160}
                disabled={!allowed}
                onChange={(event) =>
                  changeSearch({ query: event.target.value })
                }
                placeholder={tr("그래픽 이름 검색")}
              />
              {(query || search) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("검색어 지우기")}
                  title={tr("검색어 지우기")}
                  onClick={clearSearch}
                >
                  <X size={14} aria-hidden="true" />
                </Button>
              )}
            </div>
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={!allowed}
            >
              {tr("검색")}
            </Button>
          </div>
        </form>
        {format === "html" ? (
          <label className="urgent-library-field">
            <span>{tr("불러오기 범위")}</span>
            <select
              aria-label={tr("HTML 프로그램 범위")}
              value={programScope}
              onChange={(e) =>
                changeSearch({
                  programScope: e.target.value as "program" | "common" | "all",
                  cursors: [],
                })
              }
              disabled={!allowed}
            >
              {programId && (
                <option value="program">{tr("현재 프로그램 + 공용")}</option>
              )}
              <option value="common">{tr("공용 HTML")}</option>
              <option value="all">{tr("모든 프로그램")}</option>
            </select>
          </label>
        ) : (
          programId && (
            <label className="urgent-library-scope">
              <input
                type="checkbox"
                checked={all}
                disabled={!allowed}
                onChange={(event) => {
                  changeSearch({ all: event.target.checked, cursors: [] });
                }}
              />
              {tr("모든 프로그램 보기")}
            </label>
          )
        )}
      </div>
      {disabledReason && (
        <p className="urgent-library-hint">{disabledReason}</p>
      )}
      <div className="urgent-library-results" aria-busy={loading}>
        {!allowed ? (
          <p className="urgent-library-state" role="alert">
            {tr("그래픽 목록을 확인할 권한이 없습니다.")}
          </p>
        ) : current?.error ? (
          <div className="urgent-library-state" role="alert">
            <p>{current.error}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => retry((value) => value + 1)}
            >
              {tr("목록 다시 확인")}
            </Button>
          </div>
        ) : !page ? (
          <p className="urgent-library-state" role="status">
            <LoaderCircle size={18} aria-hidden="true" />
            {tr("게시본을 불러오는 중…")}
          </p>
        ) : (
          <>
            {!page.items.length && (
              <div className="urgent-library-state" role="status">
                <Search size={20} aria-hidden="true" />
                <strong>
                  {search
                    ? tr("검색 결과가 없습니다.")
                    : tr("이 범위에 게시된 그래픽이 없습니다.")}
                </strong>
                <p>
                  {search
                    ? tr("‘{{value0}}’의 검색어나 범위를 바꿔보세요.", {
                        value0: search,
                      })
                    : tr("불러오기 범위를 확인하세요.")}
                </p>
                {search && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={clearSearch}
                  >
                    {tr("검색 초기화")}
                  </Button>
                )}
                {format === "html" && (
                  <p>
                    {tr(
                      "저장한 HTML 초안은 편집기에서 ‘라이브러리에 게시’를 완료해야 표시됩니다. 불러오기 범위도 확인하세요.",
                    )}{" "}
                    <a
                      href={`/html-graphics/?workspace=${encodeURIComponent(api.workspace)}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {tr("HTML 그래픽 목록 열기")}
                    </a>
                  </p>
                )}
              </div>
            )}
            {!!page.items.length && (
              <p className="urgent-library-count" role="status">
                {tr("{{value0}}현재 페이지 {{value1}}개", {
                  value0: search ? `‘${search}’ · ` : "",
                  value1: page.items.length,
                })}
              </p>
            )}
            <div className="urgent-library-items">
              {page.items.map((value) => {
                const selected =
                  selectedRef?.kind === value.kind &&
                  selectedRef.id === value.graphicId &&
                  selectedRef.revision === value.revision;
                const loaded =
                  cardMode &&
                  loadedKeys.has(
                    canonicalJson([value.graphicId, value.revision]),
                  );
                const adding =
                  loadingRef?.id === value.graphicId &&
                  loadingRef.revision === value.revision;
                const action = adding
                  ? "불러오는 중…"
                  : loaded
                    ? "카드로 이동"
                    : cardMode
                      ? "불러오기"
                      : "미리보기·담기";
                return (
                  <article
                    data-loaded={loaded}
                    data-selected={selected}
                    key={canonicalJson([
                      value.kind,
                      value.graphicId,
                      value.revision,
                    ])}
                  >
                    {cardMode && (
                      <CuesheetThumbnail
                        api={api}
                        kind="html"
                        id={value.graphicId}
                        revision={value.revision}
                        title={value.metadata.title}
                      />
                    )}
                    <div className="urgent-library-item-info">
                      <strong title={value.metadata.title}>
                        {value.metadata.title}
                      </strong>
                      <div className="urgent-library-item-tags">
                        {value.kind === "html" && (
                          <span>
                            {value.programId === null
                              ? tr("공용")
                              : value.programId === programId
                                ? tr("현재 프로그램")
                                : tr("다른 프로그램")}
                          </span>
                        )}
                        {loaded && (
                          <span className="urgent-library-loaded">
                            <Check size={12} aria-hidden="true" />
                            {tr("불러옴")}
                          </span>
                        )}
                      </div>
                      <small>
                        {tr("게시 r{{value0}} · {{value1}} × {{value2}}", {
                          value0: value.revision,
                          value1: value.width,
                          value2: value.height,
                        })}
                      </small>
                      <small>
                        {tr("입력 {{value0}}개{{value1}}", {
                          value0: value.fieldCount,
                          value1:
                            value.kind === "html"
                              ? ` · ${value.stepCount}단계`
                              : "",
                        })}
                      </small>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant={selected || loaded ? "secondary" : "outline"}
                      disabled={adding || (disabled && !loaded)}
                      aria-pressed={cardMode ? undefined : selected}
                      aria-label={`${value.metadata.title} ${cardMode ? action : "긴급 추가 미리보기"}`}
                      onClick={() => {
                        if (
                          (!disabled || loaded) &&
                          api.session.snapshot() === auth &&
                          api.allowed()
                        )
                          choose(value);
                      }}
                    >
                      {adding ? (
                        <LoaderCircle size={14} aria-hidden="true" />
                      ) : loaded ? (
                        <Check size={14} aria-hidden="true" />
                      ) : cardMode ? (
                        <Plus size={14} aria-hidden="true" />
                      ) : null}
                      {action}
                    </Button>
                  </article>
                );
              })}
            </div>
          </>
        )}
      </div>
      <nav
        className="urgent-library-pages"
        aria-label={tr("그래픽 라이브러리 페이지")}
      >
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!allowed || loading || !cursors.length}
          onClick={() => changeSearch({ cursors: cursors.slice(0, -1) })}
        >
          {tr("이전")}
        </Button>
        <span>{tr("{{value0}}쪽", { value0: cursors.length + 1 })}</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!page?.nextCursor || loading}
          onClick={() => {
            if (page?.nextCursor)
              changeSearch({ cursors: [...cursors, page.nextCursor] });
          }}
        >
          {tr("다음")}
        </Button>
      </nav>
    </section>
  );
}

type Props = {
  api: GraphicApi;
  project: PlayoutProject;
  sequenceId: string;
  selectedBlockId: string | null;
  blocked: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPreviewRequest: (
    request: PlayoutUrgentPreviewRequest,
    signal: AbortSignal,
  ) => Promise<PlayoutUrgentPreviewResponse>;
  onAdd: (request: PlayoutUrgentAddRequest) => void;
  commandFeedback?: ReactNode;
  refreshKey?: string | number;
  initialFormat?: "scene" | "html";
};
type Candidate = {
  scope: string;
  auth: SessionState;
  summary: UrgentSummary;
};
type Prepared = {
  key: string;
  auth: SessionState;
  publication: GraphicPublication | HtmlGraphicPublication;
  response: PlayoutUrgentPreviewResponse;
};
const waitingReasons: Record<string, string> = {
  "no-space": "선택 위치에 빈 공간이 부족합니다.",
  "parent-missing": "유지 그래픽을 확인하지 못했습니다.",
  "parent-ambiguous": "연결할 유지 그래픽을 명시해야 합니다.",
  "track-missing": "배치할 트랙을 확인하지 못했습니다.",
  "anchor-missing": "선택한 기준 블록을 확인하지 못했습니다.",
  "parent-range": "유지 그래픽 안에 들어갈 공간이 부족합니다.",
};

/** The approved urgent-add dialog stops at project storage. Values are entered
 * in the existing inspector; preparation and TAKE remain explicit operations. */
export function UrgentGraphicDialog({
  api,
  project,
  sequenceId,
  selectedBlockId,
  blocked,
  open,
  onOpenChange,
  onPreviewRequest,
  onAdd,
  commandFeedback,
  refreshKey = 0,
  initialFormat = "scene",
}: Props) {
  useLocale();
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const scope = canonicalJson([
    api.owner,
    api.workspace,
    project.id,
    sequenceId,
    initialFormat,
    project.programId,
  ]);
  const allowed = project.workspaceId === api.workspace && api.allowed();
  const canPreview = allowed && api.allowed("asset.use");
  const canAdd = allowed && api.allowed("playout.edit");
  // A revoked editing grant must not trap a reader in an inactive dialog.
  // The parent still retains any uncertain write for its shared recovery UI.
  const closeBlocked = blocked && canAdd;
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [librarySearch, setLibrarySearch] = useState<{
    scope: string;
    auth: SessionState;
    value: PublishedStaticLibrarySearch;
  } | null>(null);
  const initialSearch = useMemo<PublishedStaticLibrarySearch>(
    () => ({
      query: "",
      search: "",
      all: !project.programId,
      cursors: [],
      format: initialFormat,
    }),
    [project.programId, initialFormat],
  );
  const searchDraft =
    allowed && librarySearch?.scope === scope && librarySearch.auth === auth
      ? librarySearch.value
      : initialSearch;
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const generation = useRef(0);
  const previewCallback = useRef(onPreviewRequest);
  previewCallback.current = onPreviewRequest;
  const selected =
    allowed && candidate?.scope === scope && candidate.auth === auth
      ? candidate.summary
      : null;
  const sequence = project.sequences.find((value) => value.id === sequenceId);
  const anchor = sequence?.blocks.find((value) => value.id === selectedBlockId);
  const request = useMemo<PlayoutUrgentPreviewRequest | null>(
    () =>
      selected
        ? {
            expectedRevision: project.revision,
            sequenceId,
            source: {
              kind:
                selected.kind === "html" ? "html-publication" : "publication",
              definitionRef: {
                id: selected.graphicId,
                revision: selected.revision,
              },
            },
            placement: {
              afterBlockId: selectedBlockId,
              parentBlockId: anchor?.parentBlockId ?? null,
              trackId: anchor?.trackId ?? null,
            },
          }
        : null,
    [selected, project.revision, sequenceId, selectedBlockId, anchor],
  );
  const key = request ? canonicalJson([project.id, request, refreshKey]) : "";

  useEffect(() => {
    if (
      candidate &&
      (!allowed || candidate.scope !== scope || candidate.auth !== auth)
    )
      setCandidate(null);
  }, [candidate, allowed, scope, auth]);
  useEffect(() => {
    if (
      librarySearch &&
      (!allowed || librarySearch.scope !== scope || librarySearch.auth !== auth)
    )
      setLibrarySearch(null);
  }, [librarySearch, allowed, scope, auth]);
  useEffect(() => {
    void attempt;
    void refreshKey;
    const ticket = ++generation.current;
    const abort = new AbortController();
    setPrepared(null);
    setBusy(false);
    setError("");
    if (
      !open ||
      !canPreview ||
      !request ||
      (request.source.kind !== "publication" &&
        request.source.kind !== "html-publication") ||
      blocked ||
      document.visibilityState === "hidden"
    )
      return () => abort.abort();
    const active = () =>
      !abort.signal.aborted &&
      generation.current === ticket &&
      api.session.snapshot() === auth &&
      document.visibilityState !== "hidden" &&
      api.allowed("asset.use");
    setBusy(true);
    const ref = request.source.definitionRef;
    void Promise.all([
      api
        .request(
          `/${request.source.kind === "html-publication" ? "html-publications" : "publications"}/${encodeURIComponent(ref.id)}/revisions/${ref.revision}`,
          { signal: abort.signal },
        )
        .then((value) =>
          request.source.kind === "html-publication"
            ? htmlPublicationSchema.parse(value)
            : parseGraphicPublication(value),
        ),
      previewCallback.current(request, abort.signal),
    ])
      .then(([publication, value]) => {
        if (!active()) return;
        const response = playoutUrgentPreviewResponseSchema.parse(value);
        if (
          publication.workspaceId !== api.workspace ||
          ("document" in publication
            ? publication.id !== ref.id || publication.revision !== ref.revision
            : publication.definition.id !== ref.id ||
              publication.definition.revision !== ref.revision) ||
          isCuesheetHtml(response.usage) !==
            (request.source.kind === "html-publication") ||
          response.expectedRevision !== request.expectedRevision ||
          response.sequenceId !== request.sequenceId ||
          response.usage.workspaceId !== api.workspace ||
          response.usage.cuesheetId !== project.source.cuesheetId ||
          playoutUsageReference(response.usage).id !== ref.id ||
          playoutUsageReference(response.usage).revision !== ref.revision ||
          response.sourceOrigin.kind !== "publication" ||
          response.sourceOrigin.workspaceId !== api.workspace ||
          response.sourceOrigin.definitionRef.id !== ref.id ||
          response.sourceOrigin.definitionRef.revision !== ref.revision
        )
          throw new Error("invalid_urgent_preview_scope");
        setPrepared({ key, auth, publication, response });
      })
      .catch((reason) => {
        if (!active()) return;
        setError(messageFor(reason));
        if (reason instanceof RequestError && reason.status === 403)
          void api.session.refreshAccess().catch(() => {});
      })
      .finally(() => {
        if (active()) setBusy(false);
      });
    return () => {
      generation.current++;
      abort.abort();
    };
  }, [
    api,
    auth,
    open,
    canPreview,
    request,
    key,
    attempt,
    blocked,
    project.source.cuesheetId,
    refreshKey,
  ]);
  useEffect(() => {
    if (!open) return;
    const invalidate = () => {
      generation.current++;
      setPrepared(null);
      retry((value) => value + 1);
    };
    window.addEventListener("focus", invalidate);
    window.addEventListener("pageshow", invalidate);
    document.addEventListener("visibilitychange", invalidate);
    return () => {
      window.removeEventListener("focus", invalidate);
      window.removeEventListener("pageshow", invalidate);
      document.removeEventListener("visibilitychange", invalidate);
    };
  }, [open]);
  const current =
    open && canPreview && prepared?.key === key && prepared.auth === auth
      ? prepared
      : null;
  const previewBlocks = useMemo(() => {
    if (
      !current ||
      "document" in current.publication ||
      isCuesheetHtml(current.response.usage)
    )
      return [];
    // Declared publication defaults are example values only. Missing required
    // defaults still block preview, and this clone never enters an add request.
    const defaults = Object.fromEntries(
      current.publication.definition.base.fields.flatMap((field) =>
        field.default === undefined ? [] : [[field.id, field.default] as const],
      ),
    );
    const usage = current.response.usage;
    return [
      {
        id: usage.id,
        usage: {
          ...usage,
          data: {
            ...usage.data,
            values: { ...defaults, ...usage.data.values },
          },
        },
      },
    ];
  }, [current]);
  const publications = useMemo(
    () =>
      new Map(
        current && !("document" in current.publication)
          ? [
              [
                `${current.publication.definition.id}@${current.publication.definition.revision}`,
                current.publication,
              ],
            ]
          : [],
      ),
    [current],
  );
  const proposal = current?.response.proposal;
  const confirm = () => {
    if (
      (request?.source.kind !== "publication" &&
        request?.source.kind !== "html-publication") ||
      !current ||
      blocked ||
      busy ||
      !canAdd ||
      api.session.snapshot() !== auth ||
      !api.allowed("playout.edit")
    )
      return;
    onAdd({
      ...structuredClone(request),
      source: structuredClone(request.source),
      reviewToken: current.response.reviewToken,
    });
  };
  return (
    <Dialog
      open={open && allowed}
      onOpenChange={(value) => {
        if (!closeBlocked || value) onOpenChange(value);
      }}
    >
      <DialogContent
        className="cue-work-dialog urgent-graphic-dialog"
        showCloseButton={false}
        onEscapeKeyDown={(event) => {
          if (closeBlocked) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (closeBlocked) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {initialFormat === "html"
              ? tr("HTML 그래픽 불러오기")
              : tr("긴급 그래픽 추가")}
          </DialogTitle>
          <DialogDescription>
            {tr(
              "게시된 그래픽을 이 프로젝트에 추가합니다. 문구와 사진은 추가한 뒤 오른쪽 선택 그래픽에서 입력하세요.",
            )}
          </DialogDescription>
        </DialogHeader>
        <p className="urgent-graphic-target">
          {sequence?.title ?? tr("선택 시퀀스")} ·{" "}
          {anchor
            ? tr("{{value0}} 뒤", { value0: anchor.usage.title })
            : tr("배치 위치 확인")}
        </p>
        <div className="urgent-graphic-layout">
          <PublishedStaticLibrary
            api={api}
            programId={project.programId}
            disabled={blocked || !canPreview}
            selectedRef={
              selected
                ? {
                    id: selected.graphicId,
                    revision: selected.revision,
                    kind: selected.kind,
                  }
                : null
            }
            choose={(summary) => setCandidate({ scope, auth, summary })}
            searchDraft={searchDraft}
            onSearchDraftChange={(value) =>
              setLibrarySearch({ scope, auth, value })
            }
          />
          <section
            className="urgent-graphic-detail"
            aria-label={tr("긴급 추가 미리보기와 배치")}
          >
            {selected ? (
              <>
                <h3>{selected.metadata.title}</h3>
                <p>
                  {tr("게시 r{{value0}} · {{value1}} ×{{value2}}{{value3}}", {
                    value0: selected.revision,
                    value1: selected.width,
                    value2: " ",
                    value3: selected.height,
                  })}
                </p>
                {error && <p role="alert">{tr(error)}</p>}
                {busy && (
                  <p role="status">{tr("게시본과 배치 제안을 확인하는 중…")}</p>
                )}
                {current && (
                  <div className="urgent-graphic-preview">
                    {"document" in current.publication &&
                    isCuesheetHtml(current.response.usage) ? (
                      <UrgentHtmlPreview
                        publication={current.publication}
                        item={current.response.usage}
                      />
                    ) : (
                      <UsagePreview
                        api={api}
                        blocks={previewBlocks}
                        publications={publications}
                        label={tr("긴급 추가 그래픽 미리보기")}
                      />
                    )}
                  </div>
                )}
                {current && (
                  <p className="urgent-graphic-hint">
                    {tr("게시본 예시 · 실제 입력 전")}
                  </p>
                )}
                {proposal?.kind === "placed" && (
                  <p className="urgent-graphic-proposal" role="status">
                    {tr(
                      "{{value0}}{{value1}}· {{value2}} · 폭 {{value3}}에 추가합니다.",
                      {
                        value0:
                          sequence?.tracks.find(
                            (track) => track.id === proposal.trackId,
                          )?.title ?? tr("선택 트랙"),
                        value1: " ",
                        value2: proposal.startGu,
                        value3: proposal.widthGu,
                      },
                    )}
                  </p>
                )}
                {proposal?.kind === "waiting" && (
                  <p className="urgent-graphic-proposal" role="status">
                    {tr(
                      "{{value0}}{{value1}}방송 순서 패널의 대기 목록에 추가합니다.",
                      {
                        value0:
                          waitingReasons[proposal.reason] ??
                          tr("지금 배치할 위치를 확인하지 못했습니다."),
                        value1: " ",
                      },
                    )}
                  </p>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy || blocked}
                  onClick={() => retry((value) => value + 1)}
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  {tr(" 배치 다시 확인")}
                </Button>
              </>
            ) : (
              <p>{tr("라이브러리에서 추가할 게시 그래픽을 고르세요.")}</p>
            )}
            {!canPreview && (
              <p role="alert">
                {tr("미리보기를 만들려면 자료 열람 권한이 필요합니다.")}
              </p>
            )}
            <p className="urgent-graphic-hint">
              {tr(
                "다른 블록은 이동하지 않으며 현재 PGM은 바뀌지 않습니다. 필수 입력과 폰트·사진을 확인한 뒤 PVW에서 준비하고 TAKE하세요.",
              )}
            </p>
          </section>
        </div>
        {commandFeedback}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={closeBlocked}
            onClick={() => onOpenChange(false)}
          >
            {tr("취소")}
          </Button>
          <Button
            type="button"
            disabled={blocked || busy || !current || !canAdd}
            onClick={confirm}
          >
            <Plus size={14} aria-hidden="true" />{" "}
            {proposal?.kind === "waiting"
              ? tr("대기 목록에 추가")
              : tr("프로젝트에 추가")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function UrgentHtmlPreview({
  publication,
  item,
}: {
  publication: HtmlGraphicPublication;
  item: import("@webcg/contracts").HtmlCuesheetUsage;
}) {
  useLocale();
  const [status, setStatus] = useState({ ready: false, error: "" });
  const ready = useCallback(
    (value: boolean, error?: string) =>
      setStatus({ ready: value, error: error ?? "" }),
    [],
  );
  return (
    <>
      <div className="urgent-html-preview">
        <HtmlPreviewLayer
          publication={publication}
          item={item}
          onReady={ready}
        />
      </div>
      {!status.ready && (
        <p role={status.error ? "alert" : "status"}>
          {status.error || tr("폰트·사진·HTML 미리보기를 준비하고 있습니다.")}
        </p>
      )}
    </>
  );
}
