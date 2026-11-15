import {
  Link,
  useBlocker,
  useLocation,
  useNavigate,
} from "@tanstack/react-router";
import {
  bundleInsertionSources,
  type CuesheetItem,
  type GraphicBundle,
  type GraphicBundleDraft,
  type GraphicPublication,
  graphicBundleItemsSchema,
  type HtmlGraphicPublication,
  type HtmlPublicationSummary,
  htmlPublicationSchema,
  htmlPublicationSummarySchema,
  isCuesheetGraphic,
  isCuesheetHtml,
  isCuesheetSection,
  type ProgramDesignRelease,
  parseGraphicBundle,
  parseGraphicBundleDraft,
  parseGraphicPublication,
  prepareGraphicBundleInsertion,
  resolveHtmlCuesheetUsage,
} from "@webcg/contracts";
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Copy,
  CornerDownRight,
  CornerUpLeft,
  Layers,
  LayoutGrid,
  List,
  LoaderCircle,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { DetailHint } from "../../components/DetailPanel";
import { UsagePreview } from "../../components/UsagePreview";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { CueLibrarySearch } from "../../features/cuesheet/CueLibrarySearch";
import { HtmlGraphicPreview } from "../../features/html-editor/HtmlGraphicPreview";
import { tr, useLocale } from "../../i18n";
import {
  type CuesheetRecord,
  type GraphicApi,
  messageFor,
  type NewItemDesignSource,
  type Program,
  type PublicationSummary,
  RequestError,
} from "../../services/api";
import { newUsage } from "../../services/usage";
import { workspaceAssetFetcher } from "../../services/workspace-assets";
import { useWorkspaceApi } from "../context";
import type { BundleDestination } from "../cuesheet/cuesheet-library";
import {
  type MoveCommand,
  structureRows,
} from "../cuesheet/cuesheet-structure";
import { prepareCuesheetItem } from "../cuesheet/prepare-cuesheet";
import { LibraryDetail } from "../library/LibrarySurface";
import { libraryPages } from "../library/library-api";
import {
  ArchiveNavigation,
  ResourceArchiveAction,
} from "../library/ResourceArchiveAction";
import { ResourceProvenance } from "../library/ResourceProvenance";
import { ResourceTable } from "../library/ResourceTable";
import { useProgramRead } from "../program/program-api";
import { connectedSearchParams } from "../shell/route-search";
import { BundleItemFields } from "./BundleItemFields";
import { BundleReviewPanel } from "./BundleReviewPanel";
import {
  bundleReleasePages,
  readBundleDesign,
  sectionBundleRoles,
} from "./bundle-design";
import {
  bundleBranch,
  duplicateBundleBranch,
  moveBundleBranch,
} from "./bundle-edit";
import {
  type BundleReview,
  makeBundleReview,
  readBundleReviewHead,
} from "./bundle-review";
import { bundleEditorBufferFor, bundleWriteFor } from "./bundle-write";
import "../../features/cuesheet/cue-library.css";
export function Bundles() {
  useLocale();
  const api = useWorkspaceApi();
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const navigate = useNavigate();
  const params = connectedSearchParams(
    useLocation({ select: (l) => l.searchStr }),
  );
  const [items, setItems] = useState<GraphicBundle[]>([]),
    [programs, setPrograms] = useState<Program[]>([]),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState(""),
    [program, setProgram] = useState("all"),
    [view, setView] = useState<"grid" | "list">("grid");
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void Promise.all([
      libraryPages<GraphicBundle>(api, "/bundles", abort.signal, 100),
      libraryPages<Program>(api, "/programs", abort.signal, 100),
    ])
      .then(([bundles, p]) => {
        const checked = bundles.map((b) => {
          const parsed = parseGraphicBundle(b);
          if (parsed.workspaceId !== api.workspace)
            throw new Error("invalid_response");
          return parsed;
        });
        if (!abort.signal.aborted) {
          setItems(checked);
          setPrograms(p);
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(messageFor(e));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, attempt]);
  const select = (id?: string) => {
    const search = Object.fromEntries(params);
    if (id) search.item = id;
    else delete search.item;
    void navigate({
      to: "/bundles",
      search: { ...search, workspace: api.workspace },
      resetScroll: false,
    });
  };
  const selected = items.find((b) => b.id === params.get("item"));
  const rows = items.filter(
    (b) =>
      b.title.toLowerCase().includes(query.trim().toLowerCase()) &&
      (program === "all" || b.programId === program),
  );
  const saved = (b: GraphicBundle) => {
    setItems((old) => [b, ...old.filter((o) => o.id !== b.id)]);
    select(b.id);
  };
  return (
    <section className="page collection-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("라이브러리")}</div>
          <h1>
            {tr("그래픽 묶음 ")}
            <span className="title-count">{items.length}</span>
          </h1>
        </div>
        {api.allowed("graphic.publish") && (
          <BundleEditor api={api} label={tr("새 묶음")} saved={saved} />
        )}
      </div>
      <ArchiveNavigation kind="bundle" />
      <div className="collection-toolbar">
        <Input
          aria-label={tr("묶음 검색")}
          placeholder={tr("묶음 검색")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label={tr("프로그램 필터")}
          value={program}
          onChange={(e) => setProgram(e.target.value)}
        >
          <option value="all">{tr("모든 프로그램")}</option>
          {programs.map((p) => (
            <option value={p.id} key={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        <div className="view-toggle">
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("카드 보기")}
            aria-pressed={view === "grid"}
            onClick={() => setView("grid")}
          >
            <LayoutGrid size={17} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("목록 보기")}
            aria-pressed={view === "list"}
            onClick={() => setView("list")}
          >
            <List size={17} />
          </Button>
        </div>
      </div>
      {loading ? (
        <p role="status">{tr("묶음을 불러오는 중…")}</p>
      ) : error ? (
        <p role="alert">
          {tr(error)}
          <Button onClick={() => setAttempt((a) => a + 1)}>
            {tr("다시 불러오기")}
          </Button>
        </p>
      ) : (
        <div className="collection-content with-resource-detail">
          <div>
            {view === "grid" ? (
              <div className="resource-grid visual-grid">
                {rows.map((b) => (
                  <div className="resource-card-wrapper" key={b.id}>
                    <button
                      type="button"
                      className="resource-card"
                      aria-pressed={b.id === selected?.id}
                      onClick={() => select(b.id)}
                    >
                      <BundlePreview api={api} bundle={b} />
                      <div className="resource-card-body">
                        <div className="resource-card-heading">
                          <h3>{b.title}</h3>
                          <ChevronRight size={16} />
                        </div>
                        <p>
                          {programs.find((p) => p.id === b.programId)?.title ??
                            tr("공용")}{" "}
                          · r{b.revision}
                        </p>
                      </div>
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <ResourceTable
                rows={rows}
                label={tr("그래픽 묶음")}
                rowId={(b) => b.id}
                selectedId={selected?.id}
                resetKey={`${query}:${program}`}
                columns={[
                  {
                    id: "archive",
                    title: "보관",
                    sortable: false,
                    value: () => "",
                    render: (b) => (
                      <ResourceArchiveAction
                        kind="bundle"
                        id={b.id}
                        title={b.title}
                        changed={() => {
                          select();
                          setAttempt((a) => a + 1);
                        }}
                      />
                    ),
                  },
                  {
                    id: "title",
                    title: "이름",
                    value: (b) => b.title,
                    render: (b) => (
                      <Button variant="ghost" onClick={() => select(b.id)}>
                        {b.title}
                      </Button>
                    ),
                  },
                  {
                    id: "count",
                    title: "그래픽 수",
                    value: (b) =>
                      b.items.filter((i) => !isCuesheetSection(i)).length,
                  },
                  { id: "revision", title: "버전", value: (b) => b.revision },
                ]}
              />
            )}{" "}
            {!rows.length && (
              <div className="panel empty-state">
                <h2>{tr("저장된 묶음이 없습니다")}</h2>
                <p>
                  {tr("큐시트 섹션을 묶음으로 저장하거나 새 묶음을 만드세요.")}
                </p>
              </div>
            )}
          </div>
          <LibraryDetail
            title={tr("그래픽 묶음")}
            selected={selected?.title}
            actions={
              selected && (
                <ResourceArchiveAction
                  menu
                  kind="bundle"
                  id={selected.id}
                  title={selected.title}
                  changed={() => {
                    select();
                    setAttempt((a) => a + 1);
                  }}
                />
              )
            }
            close={() => select()}
          >
            {selected && (
              <>
                <ResourceProvenance kind="bundle" id={selected.id} />
                <section className="resource-detail-section">
                  <h3>
                    {tr("r{{value0}} · 그래픽{{value1}}{{value2}}개", {
                      value0: selected.revision,
                      value1: " ",
                      value2: selected.items.filter(
                        (i) => !isCuesheetSection(i),
                      ).length,
                    })}
                  </h3>
                  <ol>
                    {selected.items.map((i) => (
                      <li key={i.id}>{i.title}</li>
                    ))}
                  </ol>
                  {api.allowed("draft.edit") &&
                    api.allowed("graphic.publish") && (
                      <BundleEditor
                        key={`${selected.id}:${selected.revision}`}
                        api={api}
                        bundle={selected}
                        label={tr("묶음 편집")}
                        compact
                        saved={saved}
                      />
                    )}
                </section>
                <section className="resource-detail-section">
                  <div className="detail-row">
                    <span className="detail-label">
                      {tr("공유")}{" "}
                      <DetailHint label={tr("공유 범위 안내")}>
                        {tr("워크스페이스에서 사용하는 고정 게시본입니다.")}
                      </DetailHint>
                    </span>
                    <span>{tr("워크스페이스")}</span>
                  </div>
                  <Button asChild variant="ghost" size="sm">
                    <Link
                      to="/communication"
                      search={{
                        workspace: api.workspace,
                        resourcePage: "bundles",
                        resource: selected.id,
                      }}
                    >
                      {tr("관련 소통 보기")}
                    </Link>
                  </Button>
                </section>
              </>
            )}
          </LibraryDetail>
        </div>
      )}
    </section>
  );
}
/** Original bundle-edit dialog: title, sequence, arrows, removal, publication picker. */
type BundleEditorProps = {
  api: GraphicApi;
  bundle?: GraphicBundle;
  recipe?: GraphicBundle;
  label: string;
  compact?: boolean;
  saved: (bundle: GraphicBundle) => void;
};
export function BundleEditor(props: BundleEditorProps) {
  useLocale();
  return (
    <BundleEditorSession
      key={JSON.stringify([
        props.api.owner,
        props.api.workspace,
        props.bundle?.id ?? "new",
        props.recipe?.revision ?? null,
      ])}
      {...props}
    />
  );
}
function BundleEditorSession({
  api,
  bundle,
  recipe,
  label,
  compact = false,
  saved,
}: BundleEditorProps) {
  useLocale();
  const writer = useMemo(
    () => bundleWriteFor(api, bundle?.id ?? "new"),
    [api, bundle?.id],
  );
  const write = useSyncExternalStore(writer.subscribe, writer.snapshot);
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const frozen = write.plan;
  const olderRecipe =
    recipe && recipe.revision !== bundle?.revision ? recipe : null;
  const surface = recipe
    ? `${bundle?.id}:recipe:${recipe.revision}`
    : (bundle?.id ?? "new");
  const buffer = useMemo(
    () => bundleEditorBufferFor(api, surface),
    [api, surface],
  );
  const [open, setOpen] = useState(!!frozen || !!buffer.current?.open),
    [title, setTitle] = useState(
      frozen?.title ?? buffer.current?.title ?? bundle?.title ?? "",
    ),
    [entries, setEntries] = useState<CuesheetItem[]>(
      structuredClone(
        frozen?.items ??
          buffer.current?.items ??
          recipe?.items ??
          bundle?.items ??
          [],
      ),
    ),
    [source, setSource] = useState(buffer.current?.source ?? ""),
    [library, setLibrary] = useState<PublicationSummary[]>([]),
    [htmlLibrary, setHtmlLibrary] = useState<HtmlPublicationSummary[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [baselineDraft, setBaselineDraft] = useState<GraphicBundleDraft | null>(
    write.draft ?? buffer.current?.draft ?? null,
  );
  const [draftReady, setDraftReady] = useState(
    !!frozen || (buffer.current?.ready ?? !bundle),
  );
  const [baselineBundle, setBaselineBundle] = useState<GraphicBundle | null>(
    buffer.current?.baselineBundle ?? bundle ?? null,
  );
  const [slotKeys, setSlotKeys] = useState<
    GraphicBundle["slotKeys"] | undefined
  >(buffer.current?.slotKeys ?? olderRecipe?.slotKeys);
  const [review, setReview] = useState<BundleReview | null>(
    buffer.current?.review ?? null,
  );
  const [initialConflict, setInitialConflict] = useState(
    buffer.current?.conflicted ?? false,
  );
  const [selectedItem, setSelectedItem] = useState<string | null>(
    buffer.current?.selectedItem ?? null,
  );
  const [itemBusy, setItemBusy] = useState(false);
  const [invalidItems, setInvalidItems] = useState<Record<string, boolean>>({});
  const [adjustments, setAdjustments] = useState<
    Record<string, { nodeId: string; open: boolean }>
  >(buffer.current?.adjustments ?? {});
  const adjustmentViewChange = useCallback(
    (id: string, patch: { nodeId?: string; open?: boolean }) => {
      setAdjustments((old) => ({
        ...old,
        [id]: { nodeId: "", open: false, ...old[id], ...patch },
      }));
    },
    [],
  );
  const invalidChange = useCallback((id: string, invalid: boolean) => {
    setInvalidItems((old) => {
      if (!!old[id] === invalid) return old;
      const next = { ...old };
      if (invalid) next[id] = true;
      else delete next[id];
      return next;
    });
  }, []);
  const invalidInput = Object.keys(invalidItems).length > 0;
  const [deleteItem, setDeleteItem] = useState<string | null>(null);
  const compareRequest = useRef<AbortController | null>(null);
  const initialRead = useRef<AbortController | null>(null);
  const id = useRef(frozen?.id ?? buffer.current?.id ?? crypto.randomUUID());
  const lifetime = useRef(true);
  useEffect(() => {
    lifetime.current = true;
    return () => {
      lifetime.current = false;
      compareRequest.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (write.draft) setBaselineDraft(write.draft);
  }, [write.draft]);
  useEffect(() => {
    buffer.current = structuredClone({
      open,
      title,
      items: entries,
      source,
      draft: baselineDraft,
      ready: draftReady,
      id: id.current,
      baselineBundle,
      slotKeys,
      review,
      conflicted: initialConflict,
      selectedItem,
      adjustments,
    });
  }, [
    buffer,
    open,
    title,
    entries,
    source,
    baselineDraft,
    draftReady,
    baselineBundle,
    slotKeys,
    review,
    initialConflict,
    selectedItem,
    adjustments,
  ]);
  useEffect(() => {
    const result = write.completed;
    if (!result || !api.allowed() || writer.snapshot().completed !== result)
      return;
    // Publishing changes the detail's revision key and may remount this editor.
    // Close its retained buffer before handing the new revision to the parent.
    buffer.current = {
      open: false,
      title: bundle ? result.title : "",
      items: bundle ? structuredClone(result.items) : [],
      source: "",
      draft: bundle ? write.draft : null,
      ready: true,
      id: bundle ? result.id : crypto.randomUUID(),
      baselineBundle: bundle ? result : null,
      slotKeys: bundle ? result.slotKeys : undefined,
    };
    setOpen(false);
    if (!bundle) {
      setEntries([]);
      setTitle("");
      id.current = buffer.current.id;
    }
    writer.acknowledge();
    saved(result);
  }, [write.completed, write.draft, api, saved, writer, bundle, buffer]);
  const canEdit = api.allowed("draft.edit") && api.allowed("graphic.publish");
  const closingBlocked =
    busy || itemBusy || write.running || !!write.plan || !!write.pending;
  const needsReview = !!write.conflictPlan || initialConflict;
  const inputLocked =
    busy ||
    write.running ||
    !!write.plan ||
    !!write.pending ||
    !canEdit ||
    !draftReady ||
    needsReview ||
    !!review;
  const locked = inputLocked || itemBusy;
  const inputLock = useRef(inputLocked);
  inputLock.current = inputLocked;
  const itemValidation = graphicBundleItemsSchema.safeParse(entries);
  const content = {
    items: entries,
    slotKeys:
      slotKeys ?? baselineDraft?.slotKeys ?? baselineBundle?.slotKeys ?? {},
  };
  const activeItem = entries.find((item) => item.id === selectedItem);
  const commitContent = (next: typeof content | null) => {
    if (!next || locked) return;
    setEntries(next.items);
    setSlotKeys(next.slotKeys);
    setError("");
  };
  const removeCommand = (entry: CuesheetItem): MoveCommand => ({
    type: isCuesheetSection(entry) ? "remove-section" : "remove-entry",
    id: entry.id,
  });
  const deletion = deleteItem
    ? entries.find((item) => item.id === deleteItem)
    : null;
  const deletePlan = deletion
    ? moveBundleBranch(content, removeCommand(deletion))
    : null;
  const canRecover = write.pending
    ? api.allowed("draft.read") &&
      api.allowed(
        write.pending.action === "bundle.publish" ||
          write.pending.action === "bundle.release.publish"
          ? "graphic.publish"
          : "draft.edit",
      )
    : canEdit;
  useBlocker({
    shouldBlockFn: () => !!writer.snapshot().plan,
    enableBeforeUnload: !!write.plan,
  });
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    void Promise.all([
      libraryPages<PublicationSummary>(api, "/publications", abort.signal),
      libraryPages<HtmlPublicationSummary>(
        api,
        "/html-publications",
        abort.signal,
      ),
    ])
      .then(([p, html]) => {
        const checked = html.map((p) => htmlPublicationSummarySchema.parse(p));
        if (checked.some((p) => p.workspaceId !== api.workspace))
          throw new Error("invalid_response");
        if (!abort.signal.aborted) {
          setLibrary(p);
          setHtmlLibrary(checked);
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(messageFor(e));
      });
    return () => abort.abort();
  }, [api, open]);
  useEffect(() => {
    if (!open || !bundle || draftReady) return;
    const abort = new AbortController();
    initialRead.current = abort;
    void api
      .request<{ draft: GraphicBundleDraft }>(
        `/bundles/${encodeURIComponent(bundle.id)}/draft`,
        { signal: abort.signal },
      )
      .then((r) => {
        const draft = parseGraphicBundleDraft(r.draft);
        if (
          draft.workspaceId !== api.workspace ||
          draft.id !== bundle.id ||
          draft.programId !== bundle.programId ||
          JSON.stringify(draft.designRef) !== JSON.stringify(bundle.designRef)
        )
          throw new Error("묶음 초안의 출처를 확인하세요.");
        if (draft.sourceRevision !== bundle.revision) {
          if (!abort.signal.aborted) {
            setInitialConflict(true);
            setDraftReady(true);
          }
          throw new Error(
            "다른 게시본의 작업 초안입니다. 내 입력을 보관했습니다. 최신본을 비교하세요.",
          );
        }
        if (!abort.signal.aborted) {
          setBaselineDraft(draft);
          if (!olderRecipe) {
            setEntries(draft.items);
            setTitle(draft.title);
          }
          setDraftReady(true);
        }
      })
      .catch((e) => {
        if (abort.signal.aborted) return;
        if (e instanceof RequestError && e.status === 404) setDraftReady(true);
        else setError(e instanceof Error ? e.message : messageFor(e));
      });
    return () => abort.abort();
  }, [api, open, bundle, draftReady, olderRecipe]);
  const add = async () => {
    if (locked || !source || entries.length >= 100) return;
    const p = library.find((p) => `${p.graphicId}:${p.revision}` === source);
    const html = htmlLibrary.find(
      (p) => `html:${p.id}:${p.revision}` === source,
    );
    if (!p && !html) return;
    setBusy(true);
    setError("");
    try {
      if (html) {
        const publication = htmlPublicationSchema.parse(
          await api.request(
            `/html-publications/${encodeURIComponent(html.id)}/revisions/${html.revision}`,
          ),
        );
        const item = {
          schemaVersion: 1 as const,
          kind: "html" as const,
          workspaceId: api.workspace,
          cuesheetId: bundle?.items[0]?.cuesheetId ?? `bundle-${id.current}`,
          id: crypto.randomUUID(),
          revision: 1,
          title: html.title,
          parentId: null,
          ref: { id: html.id, revision: html.revision },
          htmlInputs: {},
          htmlStep: publication.document.steps[0]?.id ?? "",
        };
        resolveHtmlCuesheetUsage(publication, item);
        setEntries((old) => [...old, item]);
        setSource("");
        return;
      }
      if (!p) return;
      const publication = parseGraphicPublication(
        await api.request<GraphicPublication>(
          `/publications/${encodeURIComponent(p.graphicId)}/revisions/${p.revision}`,
        ),
      );
      setEntries((old) => [
        ...old,
        newUsage(
          bundle?.items[0]?.cuesheetId ?? `bundle-${id.current}`,
          api.workspace,
          publication,
          crypto.randomUUID(),
          p.metadata.title,
        ),
      ]);
      setSource("");
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setBusy(false);
    }
  };
  const save = async (recovery?: "recover" | "retry") => {
    if (
      busy ||
      write.running ||
      !(recovery ? canRecover : canEdit) ||
      (!recovery &&
        (locked ||
          !draftReady ||
          !itemValidation.success ||
          invalidInput ||
          !title.trim() ||
          !entries.some((i) => !isCuesheetSection(i))))
    )
      return;
    setError("");
    try {
      const result = recovery
        ? await writer[recovery]()
        : await writer.submit({
            source: baselineBundle,
            id: bundle?.id ?? id.current,
            title: title.trim(),
            items: entries,
            draft: baselineDraft,
            ...(slotKeys ? { slotKeys } : {}),
          });
      if (!lifetime.current || !api.allowed()) return;
      if (!result) return;
    } catch (cause) {
      if (lifetime.current) setError(messageFor(cause));
    }
  };
  const compare = async () => {
    if (busy || write.running || write.pending || !canEdit || !baselineBundle)
      return;
    initialRead.current?.abort();
    compareRequest.current?.abort();
    const controller = new AbortController();
    compareRequest.current = controller;
    setBusy(true);
    setError("");
    const conflict = write.conflictPlan;
    const base = conflict?.draft ?? baselineDraft ?? baselineBundle;
    const mine = {
      title: conflict?.title ?? title.trim(),
      items: structuredClone(conflict?.items ?? entries),
      slotKeys: Object.fromEntries(
        Object.entries(
          conflict?.slotKeys ??
            conflict?.draft?.slotKeys ??
            slotKeys ??
            baselineDraft?.slotKeys ??
            baselineBundle.slotKeys,
        ).filter(([id]) =>
          (conflict?.items ?? entries).some(
            (i) => i.id === id && !isCuesheetSection(i),
          ),
        ),
      ),
    };
    try {
      const latest = await readBundleReviewHead(
        api,
        conflict?.source ?? baselineBundle,
        controller.signal,
      );
      if (!api.allowed("draft.edit") || !api.allowed("graphic.publish"))
        throw Error("편집 권한이 바뀌었습니다. 입력을 보관했습니다.");
      if (!controller.signal.aborted && lifetime.current) {
        setReview(makeBundleReview(base, mine, latest.source, latest.draft));
        writer.clearError();
      }
    } catch (cause) {
      if (!controller.signal.aborted && lifetime.current)
        setError(
          cause instanceof Error && !(cause instanceof RequestError)
            ? cause.message
            : messageFor(cause),
        );
    } finally {
      if (compareRequest.current === controller) compareRequest.current = null;
      if (!controller.signal.aborted && lifetime.current) setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!closingBlocked) setOpen(o);
      }}
    >
      <DialogTrigger asChild>
        <Button
          disabled={!canEdit}
          variant={bundle ? "ghost" : "default"}
          size={compact ? "icon-sm" : "default"}
          aria-label={label}
          title={compact ? label : undefined}
        >
          {compact ? (
            <Pencil size={15} />
          ) : (
            <>
              {!bundle && <Plus size={16} />} {label}
            </>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent className="cue-work-dialog cue-bundle-editor">
        <DialogHeader>
          <DialogTitle>{tr("그래픽 묶음 편집")}</DialogTitle>
          <DialogDescription>
            {tr("새 버전으로 저장합니다. 큐시트에 담긴 항목은 유지됩니다.")}
          </DialogDescription>
        </DialogHeader>
        <label htmlFor={`bundle-title-${id.current}`}>
          {tr("묶음 이름")}
          <Input
            id={`bundle-title-${id.current}`}
            value={title}
            maxLength={160}
            disabled={locked}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <ol>
          {structureRows(entries).map(({ item: entry, depth }, index) => {
            const movement = (offset: -1 | 1) =>
              moveBundleBranch(content, {
                type: isCuesheetSection(entry) ? "move-section" : "move-entry",
                id: entry.id,
                offset,
              });
            const nesting = (out: boolean) =>
              moveBundleBranch(content, {
                type: out ? "outdent-entry" : "indent-entry",
                id: entry.id,
              });
            const branch = bundleBranch(entries, entry.id);
            return (
              <li key={entry.id}>
                <span style={{ paddingInlineStart: `${depth * 12}px` }}>
                  {entry.title}
                </span>
                <div className="bundle-item-actions">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tr("{{value0}}번 내용 편집", {
                      value0: index + 1,
                    })}
                    aria-pressed={selectedItem === entry.id}
                    disabled={locked}
                    onClick={() =>
                      setSelectedItem(
                        selectedItem === entry.id ? null : entry.id,
                      )
                    }
                  >
                    <Pencil size={14} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tr("{{value0}}번 위로", { value0: index + 1 })}
                    disabled={locked || !movement(-1)}
                    onClick={() => commitContent(movement(-1))}
                  >
                    <ArrowUp size={14} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tr("{{value0}}번 아래로", {
                      value0: index + 1,
                    })}
                    disabled={locked || !movement(1)}
                    onClick={() => commitContent(movement(1))}
                  >
                    <ArrowDown size={14} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tr("{{value0}}번 들여쓰기", {
                      value0: index + 1,
                    })}
                    disabled={locked || !nesting(false)}
                    onClick={() => commitContent(nesting(false))}
                  >
                    <CornerDownRight size={14} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tr("{{value0}}번 내어쓰기", {
                      value0: index + 1,
                    })}
                    disabled={locked || !nesting(true)}
                    onClick={() => commitContent(nesting(true))}
                  >
                    <CornerUpLeft size={14} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tr("{{value0}}번 가지 복사", {
                      value0: index + 1,
                    })}
                    disabled={
                      locked ||
                      !branch ||
                      entries.length + branch.ids.size > 100
                    }
                    onClick={() => {
                      if (locked) return;
                      try {
                        commitContent(
                          duplicateBundleBranch(content, entry.id, () =>
                            crypto.randomUUID(),
                          ),
                        );
                      } catch (cause) {
                        setError(
                          cause instanceof Error
                            ? cause.message
                            : "복사하지 못했습니다.",
                        );
                      }
                    }}
                  >
                    <Copy size={14} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tr("{{value0}}번 삭제", { value0: index + 1 })}
                    disabled={
                      locked || !moveBundleBranch(content, removeCommand(entry))
                    }
                    onClick={() => setDeleteItem(entry.id)}
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
              </li>
            );
          })}
        </ol>
        {activeItem && (
          <BundleItemFields
            key={activeItem.id}
            api={api}
            item={activeItem}
            disabled={inputLocked}
            onBusyChange={setItemBusy}
            invalidChange={invalidChange}
            adjustmentView={adjustments[activeItem.id]}
            adjustmentViewChange={adjustmentViewChange}
            change={(update) => {
              if (
                inputLock.current ||
                !lifetime.current ||
                !api.allowed("draft.edit") ||
                !api.allowed("graphic.publish")
              )
                return;
              setEntries((old) =>
                old.map((item) =>
                  item.id === activeItem.id ? update(item) : item,
                ),
              );
            }}
          />
        )}
        <Dialog
          open={!!deletion}
          onOpenChange={(next) => {
            if (!locked && !next) setDeleteItem(null);
          }}
        >
          <DialogContent className="cue-work-dialog">
            <DialogHeader>
              <DialogTitle>{tr("묶음 그래픽 삭제 확인")}</DialogTitle>
              <DialogDescription>
                {tr(
                  "{{value0}}과 아래 자식 그래픽을 묶음에서 제거합니다. 기존 게시본과 큐시트는 유지됩니다.",
                  { value0: deletion?.title },
                )}
              </DialogDescription>
            </DialogHeader>
            <ul>
              {entries
                .filter(
                  (item) =>
                    deletePlan &&
                    !deletePlan.items.some((next) => next.id === item.id),
                )
                .map((item) => (
                  <li key={item.id}>{item.title}</li>
                ))}
            </ul>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDeleteItem(null)}>
                {tr("취소")}
              </Button>
              <Button
                disabled={locked || !deletePlan}
                onClick={() => {
                  if (locked || !deletePlan) return;
                  commitContent(deletePlan);
                  if (
                    !deletePlan.items.some((item) => item.id === selectedItem)
                  )
                    setSelectedItem(null);
                  setDeleteItem(null);
                }}
              >
                {tr("가지 삭제")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        {!itemValidation.success && (
          <p role="alert">{tr("항목 이름과 부모·순서를 확인하세요.")}</p>
        )}
        <label>
          {tr("추가할 그래픽")}
          <select
            aria-label={tr("추가할 그래픽")}
            value={source}
            disabled={locked}
            onChange={(e) => setSource(e.target.value)}
          >
            <option value="">{tr("그래픽 선택")}</option>
            {library.map((p) => (
              <option
                key={`${p.graphicId}:${p.revision}`}
                value={`${p.graphicId}:${p.revision}`}
              >
                {tr("{{value0}} · 정적 · r{{value1}}", {
                  value0: p.metadata.title,
                  value1: p.revision,
                })}
              </option>
            ))}
            {htmlLibrary.map((p) => (
              <option
                key={`html:${p.id}:${p.revision}`}
                value={`html:${p.id}:${p.revision}`}
              >
                {p.title} · HTML · r{p.revision}
              </option>
            ))}
          </select>
        </label>
        <Button
          variant="outline"
          disabled={locked || !source || entries.length >= 100}
          onClick={() => void add()}
        >
          {tr("그래픽 추가")}
        </Button>
        {error && <p role="alert">{tr(error)}</p>}
        {write.error && <p role="alert">{write.error}</p>}
        {(needsReview || review || (!draftReady && !!error)) && (
          <Button
            variant="outline"
            disabled={busy || write.running || !!write.pending || !canEdit}
            onClick={() => void compare()}
          >
            {tr("최신본 비교")}
          </Button>
        )}
        {review && (
          <BundleReviewPanel
            review={review}
            disabled={busy || !canEdit}
            change={setReview}
            preview={(item) => (
              <BundlePreview
                api={api}
                bundle={{ ...review.source, items: [item] }}
              />
            )}
            apply={(content) => {
              if (busy || !canEdit) return;
              setTitle(content.title);
              setEntries(content.items);
              setSlotKeys(content.slotKeys);
              setBaselineBundle(review.source);
              setBaselineDraft(review.draft);
              setDraftReady(true);
              setInitialConflict(false);
              setReview(null);
              setError("");
              writer.acceptReview();
            }}
          />
        )}
        {(busy || write.running) && (
          <p role="status">{tr("서버에 반영하는 중…")}</p>
        )}
        {!draftReady && <p role="status">{tr("작업 초안을 확인하는 중…")}</p>}
        <DialogFooter>
          <Button
            variant="ghost"
            disabled={locked}
            onClick={() => {
              setEntries(structuredClone(recipe?.items ?? bundle?.items ?? []));
              setSlotKeys(
                structuredClone(recipe?.slotKeys ?? bundle?.slotKeys ?? {}),
              );
              setTitle(bundle?.title ?? "");
              setError("");
            }}
          >
            {tr("입력 초기화")}
          </Button>
          <Button
            variant="outline"
            disabled={closingBlocked}
            onClick={() => setOpen(false)}
          >
            {tr("취소")}
          </Button>
          <Button
            disabled={
              busy ||
              itemBusy ||
              write.running ||
              !canRecover ||
              (!write.pending &&
                (needsReview ||
                  !!review ||
                  !draftReady ||
                  !itemValidation.success ||
                  invalidInput ||
                  !title.trim() ||
                  !entries.some((i) => !isCuesheetSection(i))))
            }
            onClick={() =>
              void save(
                write.pending
                  ? write.recovery === "retry"
                    ? "retry"
                    : "recover"
                  : undefined,
              )
            }
          >
            {write.pending
              ? write.recovery === "retry"
                ? tr("같은 요청 재시도")
                : tr("결과 확인")
              : tr("새 버전 저장")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
export function CreateSectionBundle({
  api,
  record,
  sectionId,
  disabled,
}: {
  api: GraphicApi;
  record: CuesheetRecord;
  sectionId: string;
  disabled: boolean;
}) {
  useLocale();
  return (
    <SectionBundleSession
      key={JSON.stringify([
        api.owner,
        api.workspace,
        record.cuesheet.id,
        sectionId,
      ])}
      api={api}
      record={record}
      sectionId={sectionId}
      disabled={disabled}
    />
  );
}
function SectionBundleSession({
  api,
  record,
  sectionId,
  disabled,
}: {
  api: GraphicApi;
  record: CuesheetRecord;
  sectionId: string;
  disabled: boolean;
}) {
  useLocale();
  const surface = `section:${record.cuesheet.id}:${sectionId}`;
  const writer = useMemo(() => bundleWriteFor(api, surface), [api, surface]);
  const buffer = useMemo(
    () => bundleEditorBufferFor(api, surface),
    [api, surface],
  );
  const write = useSyncExternalStore(writer.subscribe, writer.snapshot);
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const section = record.items.find(
    (i) => i.id === sectionId && isCuesheetSection(i),
  );
  const start = record.items.findIndex((i) => i.id === sectionId);
  const end = record.items.findIndex(
    (i, n) => n > start && isCuesheetSection(i),
  );
  const items = record.items.slice(start, end < 0 ? undefined : end);
  const [open, setOpen] = useState(!!write.plan || !!buffer.current?.open),
    [title, setTitle] = useState(
      write.plan?.title ?? buffer.current?.title ?? section?.title ?? "",
    ),
    [include, setInclude] = useState(buffer.current?.include ?? false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const nameId = useRef(crypto.randomUUID());
  const id = useRef(
    write.plan?.id ?? buffer.current?.id ?? crypto.randomUUID(),
  );
  const preparing = useRef<AbortController | null>(null);
  useEffect(() => {
    buffer.current = {
      id: id.current,
      open,
      title,
      include,
      items: [],
      source: "",
      draft: null,
      ready: true,
    };
  }, [buffer, open, title, include]);
  useEffect(() => {
    const result = write.completed;
    if (!result || !api.allowed() || writer.snapshot().completed !== result)
      return;
    id.current = crypto.randomUUID();
    buffer.current = {
      id: id.current,
      open: false,
      title,
      include,
      items: [],
      source: "",
      draft: null,
      ready: true,
    };
    setOpen(false);
    writer.acknowledge();
  }, [write.completed, api, writer, buffer, title, include]);
  useEffect(() => {
    const auth = api.session.snapshot();
    const unsubscribe = api.session.subscribe(() => {
      if (api.session.snapshot() !== auth) preparing.current?.abort();
    });
    return () => {
      unsubscribe();
      preparing.current?.abort();
    };
  }, [api]);
  const pending = !!write.plan || !!write.pending;
  const locked = busy || write.running || pending;
  const canPublish =
    api.allowed("draft.read") && api.allowed("graphic.publish");
  useBlocker({
    shouldBlockFn: () => !!preparing.current || !!writer.snapshot().plan,
    enableBeforeUnload: busy || pending,
  });
  const save = async () => {
    if (busy || write.running || !canPublish) return;
    setError("");
    if (write.pending) {
      try {
        await (write.recovery === "retry" ? writer.retry() : writer.recover());
      } catch (cause) {
        setError(messageFor(cause));
      }
      return;
    }
    if (locked || disabled || !section || !title.trim() || items.length < 2)
      return;
    setBusy(true);
    const controller = new AbortController();
    preparing.current = controller;
    const base = structuredClone(record),
      contents = structuredClone(items).map((i) =>
        isCuesheetSection(i) || include
          ? i
          : isCuesheetHtml(i)
            ? { ...i, htmlInputs: {} }
            : { ...i, data: { ...i.data, values: {} } },
      );
    const reviewedTitle = title.trim();
    try {
      const design =
        base.cuesheet.programId && base.cuesheet.designRef
          ? await readBundleDesign(
              api,
              base.cuesheet.programId,
              base.cuesheet.designRef,
              controller.signal,
            )
          : null;
      controller.signal.throwIfAborted();
      await writer.submit({
        source: null,
        id: id.current,
        title: reviewedTitle,
        items: contents,
        draft: null,
        creation: {
          programId: base.cuesheet.programId,
          designRef: design
            ? { id: design.id, revision: design.revision }
            : null,
          slotKeys: sectionBundleRoles(base, contents, design),
        },
      });
    } catch (cause) {
      if (!controller.signal.aborted) setError(messageFor(cause));
    } finally {
      if (preparing.current === controller) preparing.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  if ((!section || !canPublish) && !pending) return null;
  const reviewed = write.plan?.items ?? items;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!locked) setOpen(o);
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || !canPublish || items.length < 2}
        >
          <Layers size={15} />
          {tr("묶음으로 저장")}
        </Button>
      </DialogTrigger>
      <DialogContent className="cue-work-dialog">
        <DialogHeader>
          <DialogTitle>{tr("섹션을 그래픽 묶음으로 저장")}</DialogTitle>
          <DialogDescription>
            {tr("{{value0}} · 그래픽{{value1}}{{value2}}개", {
              value0: reviewed.find(isCuesheetSection)?.title ?? section?.title,
              value1: " ",
              value2: reviewed.filter((i) => !isCuesheetSection(i)).length,
            })}
          </DialogDescription>
        </DialogHeader>
        <label htmlFor={`section-bundle-title-${nameId.current}`}>
          {tr("묶음 이름")}
          <Input
            id={`section-bundle-title-${nameId.current}`}
            value={title}
            disabled={locked || !canPublish}
            maxLength={160}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="cue-library-check">
          <input
            type="checkbox"
            checked={include}
            disabled={locked || !canPublish}
            onChange={(e) => setInclude(e.target.checked)}
          />
          {tr("현재 문구·이미지도 포함")}
        </label>
        <p className="muted">
          {tr(
            "순서와 디자인 보정을 보관합니다. 작업 요청·전달사항은 포함하지 않습니다.",
          )}
        </p>
        {error && <p role="alert">{tr(error)}</p>}
        {write.error && <p role="alert">{write.error}</p>}
        {(busy || write.running) && (
          <p role="status">{tr("서버에 반영하는 중…")}</p>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={locked}
            onClick={() => setOpen(false)}
          >
            {tr("취소")}
          </Button>
          <Button
            disabled={
              busy ||
              write.running ||
              !canPublish ||
              (!write.pending &&
                (disabled || !title.trim() || items.length < 2))
            }
            onClick={() => void save()}
          >
            {write.pending
              ? write.recovery === "retry"
                ? tr("같은 요청 재시도")
                : tr("결과 확인")
              : tr("묶음 저장")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CuesheetBundleLibrary({
  api,
  record,
  sectionId,
  disabled,
  insert,
  recovery,
}: {
  api: GraphicApi;
  record: CuesheetRecord;
  sectionId: string | null;
  disabled: boolean;
  recovery?: ReactNode;
  insert: (
    base: CuesheetRecord,
    items: CuesheetItem[],
    sources: Record<string, NewItemDesignSource>,
    destination: BundleDestination,
  ) => Promise<boolean>;
}) {
  useLocale();
  const preparing = useRef<AbortController | null>(null);
  const submittedIds = useRef<string[]>([]);
  useEffect(() => {
    if (
      submittedIds.current.length &&
      submittedIds.current.every((id) => record.items.some((i) => i.id === id))
    ) {
      submittedIds.current = [];
      setSelected(null);
      setError("");
    }
  }, [record]);
  useEffect(() => {
    const auth = api.session.snapshot();
    const unsubscribe = api.session.subscribe(() => {
      if (api.session.snapshot() !== auth) preparing.current?.abort();
    });
    return () => {
      unsubscribe();
      preparing.current?.abort();
    };
  }, [api]);
  const [items, setItems] = useState<GraphicBundle[]>([]),
    [query, setQuery] = useState(""),
    [libraryError, setLibraryError] = useState(""),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [selected, setSelected] = useState<GraphicBundle | null>(null),
    [destination, setDestination] = useState(sectionId ?? "new"),
    [attempt, setAttempt] = useState(0);
  const searchInput = useRef<HTMLInputElement>(null);
  const clearSearch = () => {
    setQuery("");
    searchInput.current?.focus();
  };
  const matches = items.filter((b) =>
    b.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  useEffect(() => {
    void attempt;
    const abort = new AbortController();
    setLoading(true);
    setLibraryError("");
    void libraryPages<GraphicBundle>(api, "/bundles", abort.signal, 100)
      .then((b) => {
        const actual = b.map(parseGraphicBundle);
        if (!abort.signal.aborted) setItems(actual);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setLibraryError(messageFor(e));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, attempt]);
  const target = record.items.find(
    (i) => i.id === sectionId && isCuesheetSection(i),
  );
  const validDestination =
    destination === "new" ||
    record.items.some((i) => i.id === destination && isCuesheetSection(i));
  return (
    <>
      <div className="cue-library-controls">
        <div className="cue-library-search-tools">
          <CueLibrarySearch
            label={tr("묶음 검색")}
            name={tr("묶음 검색")}
            value={query}
            inputRef={searchInput}
            change={setQuery}
            clear={clearSearch}
          />
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={tr("게시본 새로고침")}
            title={tr("게시본 새로고침")}
            disabled={loading}
            onClick={() => setAttempt((a) => a + 1)}
          >
            <RefreshCw size={14} aria-hidden="true" />
          </Button>
        </div>
        <p className="cue-library-target">
          {target
            ? tr("담을 섹션: {{value0}}", { value0: target.title })
            : tr("새 섹션으로 담을 수 있습니다.")}
        </p>
      </div>
      <div className="cue-work-library-items" aria-busy={loading}>
        {libraryError ? (
          <div className="cue-library-state" role="alert">
            <p>{libraryError}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setAttempt((a) => a + 1)}
            >
              {tr("다시 시도")}
            </Button>
          </div>
        ) : loading ? (
          <div className="cue-library-state" role="status">
            <LoaderCircle size={20} aria-hidden="true" />
            <p>{tr("묶음을 불러오는 중입니다.")}</p>
          </div>
        ) : !matches.length ? (
          <div className="cue-library-state" role="status">
            <p>
              {query.trim()
                ? tr("검색 결과가 없습니다. 다른 이름으로 검색해 보세요.")
                : tr("저장한 묶음이 없습니다. 섹션에서 묶음을 만들어 주세요.")}
            </p>
            {query.trim() && (
              <Button variant="outline" size="sm" onClick={clearSearch}>
                {tr("검색 초기화")}
              </Button>
            )}
          </div>
        ) : (
          matches.map((b) => (
            <CuesheetBundleCard
              key={`${b.id}:${b.revision}`}
              api={api}
              bundle={b}
              disabled={disabled}
              saved={(latest) =>
                setItems((old) =>
                  old.map((item) => (item.id === latest.id ? latest : item)),
                )
              }
              choose={(release) => {
                setError("");
                submittedIds.current = [];
                setDestination(target?.id ?? "new");
                setSelected(release);
              }}
            />
          ))
        )}
      </div>
      {selected && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy && !disabled) setSelected(null);
          }}
        >
          <DialogContent className="cue-work-dialog">
            <DialogHeader>
              <DialogTitle>{tr("큐시트에 묶음 담기")}</DialogTitle>
              <DialogDescription>
                {tr(
                  "{{value0}} · 고정 게시본 r{{value1}}. 기존 항목과 미저장 입력을 유지하고 기존 또는 새 섹션에 한 번에 담습니다. 같은 프로그램의 용도는 이 회차의 고정 테마에 연결하고 직접 추가한 그래픽은 기존 게시본을 유지합니다. 빈 입력은 담은 뒤 채우고 출력 준비를 확인하세요.",
                  { value0: selected.title, value1: selected.revision },
                )}
              </DialogDescription>
            </DialogHeader>
            <ol>
              {selected.items
                .filter((i) => !isCuesheetSection(i))
                .map((i) => (
                  <li key={i.id}>{i.title}</li>
                ))}
            </ol>
            <label>
              {tr("담을 섹션")}
              <select
                aria-label={tr("담을 섹션")}
                value={destination}
                disabled={busy || disabled}
                onChange={(e) => setDestination(e.target.value)}
              >
                {record.items.filter(isCuesheetSection).map((section) => (
                  <option key={section.id} value={section.id}>
                    {section.title}
                  </option>
                ))}
                <option value="new">{tr("새 섹션으로 담기")}</option>
              </select>
            </label>
            {!validDestination && (
              <p role="alert">
                {tr("선택한 섹션이 없어졌습니다. 담을 섹션을 다시 선택하세요.")}
              </p>
            )}
            {error && <p role="alert">{tr(error)}</p>}
            {recovery}
            <DialogFooter>
              <Button
                variant="outline"
                disabled={busy || disabled}
                onClick={() => setSelected(null)}
              >
                {tr("취소")}
              </Button>
              <Button
                disabled={busy || disabled || !validDestination}
                onClick={async () => {
                  setBusy(true);
                  setError("");
                  const controller = new AbortController();
                  preparing.current = controller;
                  const auth = api.session.snapshot();
                  const signal = controller.signal;
                  try {
                    const design: ProgramDesignRelease | null =
                      selected.programId === record.cuesheet.programId &&
                      record.cuesheet.programId &&
                      record.cuesheet.designRef
                        ? await readBundleDesign(
                            api,
                            record.cuesheet.programId,
                            record.cuesheet.designRef,
                            signal,
                          )
                        : null;
                    const actual = await prepareGraphicBundleInsertion(
                      selected,
                      api.workspace,
                      record.cuesheet.id,
                      () => crypto.randomUUID(),
                      {
                        design,
                        readDesign: (programId, ref) =>
                          readBundleDesign(api, programId, ref, signal),
                        readPublication: async (ref) =>
                          parseGraphicPublication(
                            await api.request(
                              `/publications/${encodeURIComponent(ref.id)}/revisions/${ref.revision}`,
                              { signal },
                            ),
                          ),
                        readHtmlPublication: async (ref) =>
                          api.request(
                            `/html-publications/${encodeURIComponent(ref.id)}/revisions/${ref.revision}`,
                            { signal },
                          ),
                      },
                    );
                    const graphics = actual.filter(
                      (i) => !isCuesheetSection(i),
                    );
                    const fetchAsset = workspaceAssetFetcher({
                      apiOrigin: location.origin,
                      workspaceId: api.workspace,
                      accessToken: () =>
                        api.allowed("asset.use") &&
                        api.session.snapshot() === auth
                          ? api.session.accessToken()
                          : Promise.resolve(null),
                    });
                    for (const item of graphics) {
                      const issue = await prepareCuesheetItem(
                        api,
                        item,
                        signal,
                        fetchAsset,
                      );
                      if (
                        issue &&
                        !["문구 미입력", "사진 미입력"].includes(issue)
                      )
                        throw Error(`${item.title}: ${issue}`);
                    }
                    signal.throwIfAborted();
                    if (api.session.snapshot() !== auth)
                      throw Error(
                        "로그인 상태가 바뀌었습니다. 다시 확인하세요.",
                      );
                    const originalSection = actual.find(isCuesheetSection);
                    const target: BundleDestination =
                      destination === "new"
                        ? {
                            kind: "new",
                            id: originalSection?.id ?? crypto.randomUUID(),
                            title: originalSection?.title ?? selected.title,
                          }
                        : { kind: "existing", id: destination };
                    submittedIds.current = [
                      ...graphics.map((i) => i.id),
                      ...(target.kind === "new" ? [target.id] : []),
                    ];
                    const saved = await insert(
                      record,
                      graphics,
                      bundleInsertionSources(selected, actual, design),
                      target,
                    );
                    if (saved) setSelected(null);
                    else if (!signal.aborted)
                      setError(
                        "묶음을 담지 못했습니다. 저장 결과와 최신 섹션을 확인하세요.",
                      );
                  } catch (e) {
                    if (!controller.signal.aborted)
                      setError(
                        e instanceof Error && !(e instanceof RequestError)
                          ? e.message
                          : messageFor(e),
                      );
                  } finally {
                    if (preparing.current === controller)
                      preparing.current = null;
                    setBusy(false);
                  }
                }}
              >
                {tr("한 번에 담기")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function CuesheetBundleCard({
  api,
  bundle,
  disabled,
  choose,
  saved,
}: {
  api: GraphicApi;
  bundle: GraphicBundle;
  disabled: boolean;
  choose: (release: GraphicBundle) => void;
  saved: (bundle: GraphicBundle) => void;
}) {
  useLocale();
  const [history, setHistory] = useState(false);
  const [revision, setRevision] = useState(bundle.revision);
  const read = useCallback(
    async (signal: AbortSignal) =>
      history ? bundleReleasePages(api, bundle.id, signal) : [],
    [api, bundle.id, history],
  );
  const releases = useProgramRead(
    api,
    `bundle-history:${bundle.id}:${bundle.revision}:${history}`,
    read,
  );
  const release =
    releases.value?.find((r) => r.revision === revision) ??
    (revision === bundle.revision ? bundle : null);
  return (
    <article>
      {release && <BundlePreview api={api} bundle={release} />}
      <strong>{bundle.title}</strong>
      <small>
        {tr("r{{value0}} · 그래픽{{value1}}{{value2}}개", {
          value0: revision,
          value1: " ",
          value2:
            release?.items.filter((i) => !isCuesheetSection(i)).length ?? "—",
        })}
      </small>
      <select
        aria-label={tr("{{value0}} 게시 버전", { value0: bundle.title })}
        value={revision}
        disabled={disabled}
        onFocus={() => setHistory(true)}
        onChange={(e) => setRevision(Number(e.target.value))}
      >
        {(!releases.value?.length ? [bundle] : releases.value).map((r) => (
          <option key={r.revision} value={r.revision}>
            r{r.revision}
          </option>
        ))}
      </select>
      {releases.loading && history && (
        <p role="status">{tr("게시 이력 확인 중…")}</p>
      )}
      {releases.error && <p role="alert">{releases.error}</p>}
      <details>
        <summary>{tr("포함 그래픽")}</summary>
        <ol>
          {release?.items
            .filter((i) => !isCuesheetSection(i))
            .map((i) => (
              <li key={i.id}>
                {i.title}
                {isCuesheetHtml(i)
                  ? tr(" · HTML · 단계 {{value0}}", { value0: i.htmlStep })
                  : tr(" · 정적")}
              </li>
            ))}
        </ol>
      </details>
      <Button
        variant="outline"
        size="sm"
        disabled={disabled || !release}
        onClick={() => release && choose(release)}
      >
        {tr("묶음 담기")}
        <Plus size={14} />
      </Button>
      {api.allowed("draft.edit") && api.allowed("graphic.publish") && (
        <BundleEditor
          api={api}
          bundle={bundle}
          recipe={release ?? undefined}
          label={tr("묶음 편집")}
          saved={saved}
        />
      )}
    </article>
  );
}

function BundlePreview({
  api,
  bundle,
}: {
  api: GraphicApi;
  bundle: GraphicBundle;
}) {
  useLocale();
  const first = bundle.items.find((i) => !isCuesheetSection(i));
  const [publication, setPublication] = useState<GraphicPublication | null>(
      null,
    ),
    [error, setError] = useState("");
  const [html, setHtml] = useState<HtmlGraphicPublication | null>(null);
  useEffect(() => {
    if (!first || isCuesheetSection(first)) return;
    const abort = new AbortController();
    setPublication(null);
    setHtml(null);
    setError("");
    if (isCuesheetHtml(first)) {
      void api
        .request(
          `/html-publications/${encodeURIComponent(first.ref.id)}/revisions/${first.ref.revision}`,
          { signal: abort.signal },
        )
        .then(htmlPublicationSchema.parse)
        .then((p) => {
          resolveHtmlCuesheetUsage(p, first);
          if (!abort.signal.aborted) setHtml(p);
        })
        .catch((e) => {
          if (!abort.signal.aborted) setError(messageFor(e));
        });
      return () => abort.abort();
    }
    const ref = first.instance.definitionRef;
    void api
      .request<GraphicPublication>(
        `/publications/${encodeURIComponent(ref.id)}/revisions/${ref.revision}`,
        { signal: abort.signal },
      )
      .then((p) => {
        if (!abort.signal.aborted) setPublication(parseGraphicPublication(p));
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(messageFor(e));
      });
    return () => abort.abort();
  }, [api, first]);
  if (!first || isCuesheetSection(first)) return null;
  return (
    <div className="graphic-preview bundle-preview">
      {html && isCuesheetHtml(first) ? (
        <HtmlGraphicPreview
          compact
          guides={false}
          doc={{
            ...html.document,
            values: resolveHtmlCuesheetUsage(html, first).values,
          }}
          step={first.htmlStep}
        />
      ) : publication && isCuesheetGraphic(first) ? (
        <UsagePreview
          api={api}
          blocks={[{ id: first.id, usage: first }]}
          publications={
            new Map([
              [
                `${first.instance.definitionRef.id}@${first.instance.definitionRef.revision}`,
                publication,
              ],
            ])
          }
          label={tr("{{value0}} 미리보기", { value0: bundle.title })}
          allowRetry={false}
        />
      ) : (
        <span role="status">{error || tr("미리보기 준비 중…")}</span>
      )}
    </div>
  );
}
