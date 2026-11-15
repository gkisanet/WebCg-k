import type { CuesheetItem } from "@webcg/contracts";
import {
  type GraphicPublication,
  type HtmlPublicationSummary,
  htmlPublicationSummarySchema,
  parseGraphicPublication,
} from "@webcg/contracts";
import { Eye, Layers, LoaderCircle, RefreshCw, Search } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { DetailHint, DetailTooltip } from "../../components/DetailPanel";
import { UsagePreview } from "../../components/UsagePreview";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../components/ui/tabs";
import { CueLibrarySearch } from "../../features/cuesheet/CueLibrarySearch";
import { tr, useLocale } from "../../i18n";
import {
  type CuesheetRecord,
  cuesheetMessageFor,
  type GraphicApi,
  type NewItemDesignSource,
  type PublicationSummary,
} from "../../services/api";
import { newUsage } from "../../services/usage";
import { CuesheetBundleLibrary } from "../bundles/Bundles";
import { libraryPages } from "../library/library-api";
import {
  type BundleDestination,
  canInsert,
  type GraphicInsertion,
} from "./cuesheet-library";
import "../../features/cuesheet/cue-library.css";
import { CuesheetThumbnail } from "./CuesheetThumbnail";

export function CuesheetLibrary({
  api,
  programId,
  target,
  disabled,
  choose,
  record,
  sectionId,
  insertBundle,
  bundleRecovery,
  chooseHtml,
}: {
  api: GraphicApi;
  programId: string | null;
  target: string | undefined;
  disabled: boolean;
  choose: (summary: PublicationSummary) => void;
  chooseHtml?: (summary: HtmlPublicationSummary) => void;
  record?: CuesheetRecord;
  sectionId?: string | null;
  insertBundle?: (
    base: CuesheetRecord,
    items: CuesheetItem[],
    sources: Record<string, NewItemDesignSource>,
    destination: BundleDestination,
  ) => Promise<boolean>;
  bundleRecovery?: ReactNode;
}) {
  useLocale();
  const [tab, setTab] = useState<"graphics" | "bundles">("graphics");
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(""),
    [search, setSearch] = useState(""),
    [all, setAll] = useState(!programId);
  const includeHtml = !!chooseHtml;
  type Entry =
    | { kind: "scene"; summary: PublicationSummary }
    | { kind: "html"; summary: HtmlPublicationSummary };
  const [format, setFormat] = useState<"all" | "scene" | "html">("all");
  const [index, setIndex] = useState(0),
    [attempt, retry] = useState(0);
  const [entries, setEntries] = useState<Entry[] | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setEntries(null);
    setError("");
    const params = new URLSearchParams({ q: search });
    if (!all && programId) params.set("programId", programId);
    void Promise.all([
      format === "html"
        ? Promise.resolve([])
        : libraryPages<PublicationSummary>(
            api,
            `/publications?${params}`,
            abort.signal,
          ),
      format === "scene" || !includeHtml
        ? Promise.resolve([])
        : libraryPages<HtmlPublicationSummary>(
            api,
            `/html-publications?${params}`,
            abort.signal,
          ),
    ])
      .then(([scene, html]) => {
        const actual: Entry[] = [
          ...scene.map((summary) => ({ kind: "scene" as const, summary })),
          ...html.map((value) => ({
            kind: "html" as const,
            summary: htmlPublicationSummarySchema.parse(value),
          })),
        ];
        if (
          actual.some(
            (entry) =>
              entry.kind === "html" &&
              entry.summary.workspaceId !== api.workspace,
          )
        )
          throw new Error("invalid_response");
        if (!abort.signal.aborted) {
          setEntries(actual);
          setIndex(0);
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(cuesheetMessageFor(e));
      });
    return () => abort.abort();
  }, [api, programId, all, search, format, attempt, includeHtml]);
  // Let the list use the panel's available height. Resizing must not reset
  // the operator's place in the library.
  const pageSize = 12;
  const items = entries?.slice(index * pageSize, (index + 1) * pageSize) ?? [];
  const loading = !entries && !error;
  const clearSearch = () => {
    setQuery("");
    setSearch("");
    setIndex(0);
    searchInput.current?.focus();
  };
  return (
    <Tabs
      asChild
      value={tab}
      onValueChange={(value) => {
        if (value === "bundles" || value === "graphics") setTab(value);
      }}
    >
      <section
        className="panel cue-work-library cue-catalog"
        aria-label={tr("그래픽 라이브러리")}
      >
        <header className="cue-library-heading">
          <h2>{tr("그래픽 라이브러리")}</h2>
          <div className="cue-library-heading-tools">
            <DetailHint label={tr("그래픽 라이브러리 안내")}>
              {tr(
                "게시된 그래픽 원본·HTML을 미리 확인한 뒤 선택한 섹션에 담습니다.",
              )}
            </DetailHint>
            {tab === "graphics" && (
              <DetailTooltip content={tr("게시본 새로고침")}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("게시본 새로고침")}
                  disabled={loading}
                  onClick={() => retry((n) => n + 1)}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                </Button>
              </DetailTooltip>
            )}
          </div>
        </header>
        {record && insertBundle && (
          <TabsList
            variant="line"
            aria-label={tr("라이브러리 종류")}
            className="cue-library-tabs"
          >
            {(
              [
                ["bundles", "묶음"],
                ["graphics", "단일 그래픽"],
              ] as const
            ).map(([value, label]) => (
              <TabsTrigger value={value} key={value}>
                <Layers size={14} aria-hidden="true" /> {label}
              </TabsTrigger>
            ))}
          </TabsList>
        )}
        <TabsContent value={tab} className="cue-library-content">
          {tab === "bundles" && record && insertBundle ? (
            <CuesheetBundleLibrary
              api={api}
              record={record}
              sectionId={sectionId ?? null}
              disabled={disabled}
              insert={insertBundle}
              recovery={bundleRecovery}
            />
          ) : (
            <>
              <div className="cue-library-controls">
                <CueLibrarySearch
                  label={tr("그래픽 검색")}
                  name={tr("큐시트 그래픽 검색")}
                  value={query}
                  inputRef={searchInput}
                  canClear={!!(query || search)}
                  change={setQuery}
                  clear={clearSearch}
                  submit={() => {
                    setSearch(query.trim());
                    setIndex(0);
                    retry((n) => n + 1);
                  }}
                />
                {chooseHtml && (
                  <label className="cue-library-filter">
                    <span>{tr("형식")}</span>
                    <select
                      aria-label={tr("그래픽 형식")}
                      value={format}
                      onChange={(e) => {
                        setFormat(e.target.value as typeof format);
                        setIndex(0);
                      }}
                    >
                      <option value="all">{tr("모든 형식")}</option>
                      <option value="scene">{tr("그래픽 원본")}</option>
                      <option value="html">{tr("HTML 그래픽")}</option>
                    </select>
                  </label>
                )}
                {programId && (
                  <label className="cue-library-filter">
                    <span>{tr("범위")}</span>
                    <select
                      aria-label={tr("라이브러리 검색 범위")}
                      value={all ? "all" : "program"}
                      onChange={(e) => {
                        setAll(e.target.value === "all");
                        setIndex(0);
                      }}
                    >
                      <option value="program">{tr("현재 프로그램")}</option>
                      <option value="all">{tr("모든 프로그램")}</option>
                    </select>
                  </label>
                )}
                <p
                  className="connected-cue-hint cue-library-target"
                  data-no-target={!target}
                  title={
                    target
                      ? tr("담을 섹션: {{value0}}", { value0: target })
                      : undefined
                  }
                >
                  {target
                    ? tr("담을 섹션: {{value0}}", { value0: target })
                    : tr("먼저 큐시트에서 섹션을 선택하거나 만들어 주세요.")}
                </p>
              </div>
              <div className="cue-work-library-items" aria-busy={loading}>
                {error ? (
                  <div className="cue-library-state" role="alert">
                    <p>{tr(error)}</p>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => retry((n) => n + 1)}
                    >
                      {tr("목록 다시 확인")}
                    </Button>
                  </div>
                ) : !entries ? (
                  <p className="cue-library-state" role="status">
                    <LoaderCircle size={18} aria-hidden="true" />
                    {tr("게시본을 불러오는 중…")}
                  </p>
                ) : (
                  <>
                    {!entries.length && (
                      <div className="cue-library-state" role="status">
                        <Search size={20} aria-hidden="true" />
                        <strong>
                          {search
                            ? tr("검색 결과가 없습니다.")
                            : tr("조건에 맞는 게시 그래픽이 없습니다.")}
                        </strong>
                        <p>{tr("검색어나 형식·범위를 바꿔보세요.")}</p>
                        {search && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={clearSearch}
                          >
                            {tr("검색 초기화")}
                          </Button>
                        )}
                      </div>
                    )}
                    {items.map((entry) => {
                      const p = entry.summary;
                      const title =
                        entry.kind === "scene"
                          ? entry.summary.metadata.title
                          : entry.summary.title;
                      const itemId =
                        entry.kind === "scene"
                          ? entry.summary.graphicId
                          : entry.summary.id;
                      return (
                        <article
                          className="cue-library-card"
                          key={`${entry.kind}:${itemId}@${p.revision}`}
                        >
                          <CuesheetThumbnail
                            api={api}
                            kind={entry.kind === "scene" ? "native" : "html"}
                            id={itemId}
                            revision={p.revision}
                            title={title}
                          />
                          <div className="cue-library-card-copy">
                            <strong title={title}>{title}</strong>
                            <small
                              title={tr(
                                "{{value0}} × {{value1}} · 입력 {{value2}}개{{value3}}",
                                {
                                  value0: p.width,
                                  value1: p.height,
                                  value2: p.fieldCount,
                                  value3:
                                    entry.kind === "html"
                                      ? ` · 단계 ${entry.summary.stepCount}개`
                                      : "",
                                },
                              )}
                            >
                              {tr("{{value0}} · 게시 r{{value1}}", {
                                value0:
                                  entry.kind === "html" ? "HTML" : tr("원본"),
                                value1: p.revision,
                              })}
                            </small>
                          </div>
                          <DetailTooltip content={`${title} 미리보기·담기`}>
                            <span className="cue-library-card-action">
                              <Button
                                variant="outline"
                                size="icon-sm"
                                disabled={disabled || !target}
                                onClick={() =>
                                  entry.kind === "scene"
                                    ? choose(entry.summary)
                                    : chooseHtml?.(entry.summary)
                                }
                                aria-label={tr("{{value0}} 미리보기·담기", {
                                  value0: title,
                                })}
                              >
                                <Eye size={15} aria-hidden="true" />
                                <span className="cue-library-action-label">
                                  {tr("미리보기·담기")}
                                </span>
                              </Button>
                            </span>
                          </DetailTooltip>
                        </article>
                      );
                    })}
                  </>
                )}
              </div>
              <nav
                className="connected-cue-library-pages"
                aria-label={tr("그래픽 라이브러리 페이지")}
              >
                <Button
                  variant="outline"
                  size="sm"
                  disabled={loading || !entries || index === 0}
                  onClick={() => setIndex((i) => i - 1)}
                >
                  {tr("이전")}
                </Button>
                <span aria-live="polite">
                  {entries
                    ? tr("{{value0}}/{{value1}}쪽 · {{value2}}개", {
                        value0: index + 1,
                        value1: Math.max(
                          1,
                          Math.ceil(entries.length / pageSize),
                        ),
                        value2: entries.length,
                      })
                    : error
                      ? tr("목록 확인 필요")
                      : tr("불러오는 중")}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={
                    loading ||
                    !entries ||
                    (index + 1) * pageSize >= entries.length
                  }
                  onClick={() => setIndex((i) => i + 1)}
                >
                  {tr("다음")}
                </Button>
              </nav>
            </>
          )}
        </TabsContent>
      </section>
    </Tabs>
  );
}

export function CuesheetInsertDialog({
  api,
  edit,
  remote,
  disabled,
  pending,
  change,
  save,
  close,
  recovery,
}: {
  api: GraphicApi;
  edit: GraphicInsertion;
  remote: CuesheetRecord | null;
  disabled: boolean;
  pending: boolean;
  change: (title: string) => void;
  save: (edit: GraphicInsertion, publication: GraphicPublication) => void;
  close: () => void;
  recovery: ReactNode;
}) {
  useLocale();
  const [publication, setPublication] = useState<GraphicPublication | null>(
      null,
    ),
    [error, setError] = useState(""),
    [attempt, retry] = useState(0);
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setPublication(null);
    setError("");
    void api
      .request(
        `/publications/${encodeURIComponent(edit.ref.id)}/revisions/${edit.ref.revision}`,
        { signal: abort.signal },
      )
      .then(parseGraphicPublication)
      .then((p) => {
        if (!abort.signal.aborted) setPublication(p);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(cuesheetMessageFor(e));
      });
    return () => abort.abort();
  }, [api, edit.ref.id, edit.ref.revision, attempt]);
  const pubs = useMemo(
    () =>
      new Map(
        publication
          ? [[`${edit.ref.id}@${edit.ref.revision}`, publication]]
          : [],
      ),
    [publication, edit.ref.id, edit.ref.revision],
  );
  const blocks = useMemo(
    () =>
      publication
        ? [
            {
              id: edit.id,
              usage: newUsage(
                edit.base.cuesheet.id,
                edit.base.cuesheet.workspaceId,
                publication,
                edit.id,
                edit.title,
              ),
            },
          ]
        : [],
    [
      publication,
      edit.id,
      edit.title,
      edit.base.cuesheet.id,
      edit.base.cuesheet.workspaceId,
    ],
  );
  const target = edit.base.items.find((i) => i.id === edit.sectionId);
  return (
    <Dialog
      open={api.allowed()}
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent className="cue-work-dialog connected-cue-insert-dialog">
        <DialogHeader>
          <DialogTitle>{tr("그래픽 담기")}</DialogTitle>
          <DialogDescription>
            {tr(
              "선택한 섹션 끝에 독립된 그래픽으로 추가합니다. 문구와 사진은 담은 뒤 입력하세요.",
            )}
          </DialogDescription>
        </DialogHeader>
        <p>
          {tr("담을 섹션: ")}
          <strong>{target?.title}</strong>
          {tr(" · 게시 r")}
          {edit.ref.revision}
        </p>
        <label htmlFor="insert-graphic-title">{tr("큐시트 항목 이름")}</label>
        <Input
          id="insert-graphic-title"
          value={edit.title}
          maxLength={160}
          disabled={disabled}
          onChange={(e) => change(e.target.value)}
        />
        {error ? (
          <div role="alert">
            <p>{tr(error)}</p>
            <Button onClick={() => retry((n) => n + 1)}>
              {tr("게시본 다시 확인")}
            </Button>
          </div>
        ) : (
          <div className="connected-cue-preview">
            <UsagePreview
              api={api}
              blocks={blocks}
              publications={pubs}
              label={tr("담을 그래픽 미리보기")}
            />
          </div>
        )}
        {recovery}
        {remote && (
          <section
            className="connected-cue-conflict"
            aria-label={tr("그래픽 담기 비교")}
          >
            <h3>{tr("최신 큐시트와 비교")}</h3>
            <p>
              {tr(
                "확인한 최신본 r{{value0}}의 기존 그래픽·입력을 유지하고 새 그래픽만 추가합니다.",
                { value0: remote.cuesheet.revision },
              )}
            </p>
            <p>
              {tr("최신 섹션:{{value0}}{{value1}}", {
                value0: " ",
                value1:
                  remote.items.find((i) => i.id === edit.sectionId)?.title ??
                  tr("삭제됨"),
              })}
            </p>
            {!canInsert(edit, remote) && (
              <p role="alert">
                {tr(
                  "대상 섹션이 삭제되었거나 같은 항목이 이미 있습니다. 취소한 뒤 큐시트를 다시 확인하세요.",
                )}
              </p>
            )}
            <Button
              disabled={
                disabled ||
                !publication ||
                !edit.title.trim() ||
                !canInsert(edit, remote)
              }
              onClick={() => {
                if (publication) save({ ...edit, base: remote }, publication);
              }}
            >
              {tr("최신본에 새 그래픽만 담기")}
            </Button>
          </section>
        )}
        <div className="cue-work-form-actions">
          <Button variant="outline" disabled={pending} onClick={close}>
            {tr("취소")}
          </Button>
          <Button
            disabled={
              disabled || !!remote || !publication || !edit.title.trim()
            }
            onClick={() => {
              if (publication) save(edit, publication);
            }}
          >
            {tr("섹션에 담기")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
