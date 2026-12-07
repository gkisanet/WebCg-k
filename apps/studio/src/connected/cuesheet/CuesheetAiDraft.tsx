import { Link } from "@tanstack/react-router";
import {
  aiCostLabel,
  type CuesheetItem,
  type HtmlPublicationSummary,
  htmlPublicationSchema,
  isCuesheetGraphic,
  isCuesheetHtml,
  isCuesheetSection,
  parseGraphicPublication,
  resolveHtmlCuesheetUsage,
  validateCueDraftRequest,
  validateCueDraftResult,
  validateGraphicUsage,
} from "@webcg/contracts";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  ListChecks,
  Plus,
  Redo2,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
import { CueOutline } from "../../features/cuesheet/CueOutline";
import { useHtmlAssets } from "../../features/html-editor/HtmlAssetSource";
import { validateHtmlAiPreview } from "../../features/html-editor/html-ai-client";
import { tr, useLocale } from "../../i18n";
import {
  type CuesheetRecord,
  cuesheetMessageFor,
  type Program,
  type PublicationSummary,
} from "../../services/api";
import {
  type CuesheetCommand,
  CuesheetWrite,
} from "../../services/cuesheet-write";
import { newSection } from "../../services/usage";
import { WorkHeader } from "../../shell/WorkHeader";
import { WorkSettingsContent } from "../../shell/work-context";
import { useWorkspaceApi } from "../context";
import { libraryPages } from "../library/library-api";
import { useWorkPreference } from "../shell/use-work-preference";
import { preferredAiModel } from "../shell/work-preferences";
import { CuesheetAiFields } from "./CuesheetAiFields";
import {
  type CueAiConfig,
  cueAiPost,
  validateCueAiBase,
} from "./cuesheet-ai-client";
import {
  type CueAiDraftResponse,
  type CueAiPublications,
  type CueAiTemplateRef,
  materializeAiCue,
} from "./cuesheet-ai-draft";
import {
  clearCueDraft,
  readCueDraft,
  writeCueDraft,
} from "./cuesheet-draft-store";
import { cuesheetOutline } from "./cuesheet-outline";
import { isMoveCommand, movedItems } from "./cuesheet-structure";
import "../../features/ai/ai-cue-draft.css";
import "./cuesheet-ai.css";

type Draft = ReturnType<typeof materializeAiCue> & {
  response: CueAiDraftResponse;
};
type Pending = {
  requestId: string;
  modelId: string;
  source: string;
  brief: string;
  templates: CueAiTemplateRef[];
  programId: string | null;
  airDate: string | null;
};
type Session = {
  programId: string;
  airDate: string;
  source: string;
  brief: string;
  modelId: string;
  templates: string[];
  draft: Draft | null;
  selected: string;
  pending: Pending | null;
  createdId: string;
  command: CuesheetCommand | null;
};
type Template = CueAiTemplateRef & { title: string };
const templateKey = (template: CueAiTemplateRef) =>
  JSON.stringify([template.kind, template.id, template.revision]);
const fresh = (): Session => ({
  programId: "",
  airDate: "",
  source: "",
  brief: "",
  modelId: "",
  templates: [],
  draft: null,
  selected: "",
  pending: null,
  createdId: "",
  command: null,
});
const emptyPublications = (): CueAiPublications => ({
  native: new Map(),
  html: new Map(),
});
export function CuesheetAiDraft() {
  useLocale();
  const api = useWorkspaceApi(),
    key = JSON.stringify([api.owner, api.workspace, "ai-cuesheet"]),
    fetchAsset = useHtmlAssets();
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const aiPreferences = useWorkPreference("ai");
  const preferredModel = useRef(aiPreferences.value.cueModel);
  preferredModel.current = aiPreferences.value.cueModel;
  const [session, setSession] = useState(fresh),
    [storedSession, setStoredSession] = useState<Session | null>(null),
    [storedCommand, setStoredCommand] = useState<CuesheetCommand | null>(null),
    [loaded, setLoaded] = useState(false),
    [config, setConfig] = useState<CueAiConfig | null>(null),
    [programs, setPrograms] = useState<Program[]>([]),
    [catalog, setCatalog] = useState<Template[]>([]),
    [publications, setPublications] =
      useState<CueAiPublications>(emptyPublications),
    [busy, setBusy] = useState<"" | "generate" | "check" | "create">(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [closed, setClosed] = useState<string[]>([]),
    [catalogPage, setCatalogPage] = useState(0),
    [query, setQuery] = useState(""),
    [catalogOpen, setCatalogOpen] = useState(false),
    [quoteOpen, setQuoteOpen] = useState(false),
    [resetOpen, setResetOpen] = useState(false),
    [history, setHistory] = useState<{
      past: CuesheetRecord[];
      future: CuesheetRecord[];
    }>({ past: [], future: [] });
  const live = useRef(true),
    abort = useRef<AbortController | null>(null),
    submittedId = useRef(""),
    group = useRef(""),
    latest = useRef(session);
  latest.current = session;
  const writer = useMemo(
    () =>
      new CuesheetWrite<CuesheetRecord>(
        api,
        cuesheetMessageFor,
        (result) => {
          validateCueAiBase(result, api, submittedId.current);
          if (!result.items.length)
            throw Error("생성한 큐시트 항목을 확인하세요.");
          return result;
        },
        (command) => writeCueDraft(key, { ...latest.current, command }),
      ),
    [api, key],
  );
  const write = useSyncExternalStore(writer.subscribe, writer.snapshot),
    canEdit = api.allowed("cuesheet.edit"),
    locked =
      !canEdit || !loaded || !!busy || !!write.pending || !!session.createdId;
  const update = (change: Partial<Session>) =>
    setSession((s) => ({ ...s, ...change }));
  useEffect(() => {
    live.current = true;
    let active = true;
    void readCueDraft<Session>(key)
      .then((saved) => {
        if (!active || !saved) return;
        if (
          ![
            "programId",
            "airDate",
            "source",
            "brief",
            "modelId",
            "selected",
            "createdId",
          ].every(
            (field) => typeof saved[field as keyof Session] === "string",
          ) ||
          saved.source.length > 30000 ||
          saved.brief.length > 2000 ||
          !Array.isArray(saved.templates)
        )
          throw Error("보관한 AI 원고를 확인할 수 없습니다.");
        if (saved.draft) {
          validateCueAiBase(
            saved.draft.record,
            api,
            saved.draft.record.cuesheet.id,
          );
          validateCueDraftRequest(saved.draft.response.input);
          validateCueDraftResult(
            saved.draft.response.input,
            saved.draft.response.result,
          );
          if (!saved.draft.quotes || !saved.draft.notes)
            throw Error("보관한 원고 근거를 확인하세요.");
        }
        if (saved.pending && !/^[\w-]{1,100}$/.test(saved.pending.requestId))
          throw Error("이전 AI 요청을 확인하세요.");
        if (saved.command) {
          submittedId.current =
            (saved.command.body as { id?: string }).id ?? "";
          if (!writer.restore(saved.command, "/cuesheets"))
            throw Error("이전 생성 요청을 확인하세요.");
        }
        setSession(saved);
        setNotice("보관한 원고와 검토 초안을 복원했습니다.");
      })
      .catch((cause) => {
        if (active) setError(cuesheetMessageFor(cause));
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
      live.current = false;
      abort.current?.abort();
    };
  }, [api, key, writer]);
  useEffect(() => {
    if (!loaded) return;
    let active = true;
    const saved = { ...session, command: write.pending };
    void (
      saved.source || saved.draft || saved.pending || saved.command
        ? writeCueDraft(key, saved)
        : clearCueDraft(key)
    )
      .then(() => {
        if (active) {
          setStoredSession(session);
          setStoredCommand(write.pending);
        }
      })
      .catch(() => {
        if (active) setError("원고 초안의 브라우저 보관을 확인하세요.");
      });
    return () => {
      active = false;
    };
  }, [loaded, key, session, write.pending]);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      api.request<CueAiConfig>("/ai/config", { signal: controller.signal }),
      libraryPages<Program>(api, "/programs", controller.signal),
    ])
      .then(([config, programs]) => {
        if (controller.signal.aborted) return;
        setConfig(config);
        setPrograms(programs);
        setSession((s) => ({
          ...s,
          modelId:
            s.modelId || preferredAiModel(config, preferredModel.current),
        }));
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cuesheetMessageFor(cause));
      });
    return () => controller.abort();
  }, [api]);
  useEffect(() => {
    const controller = new AbortController(),
      filter = session.programId
        ? `?programId=${encodeURIComponent(session.programId)}`
        : "";
    void Promise.all([
      libraryPages<PublicationSummary>(
        api,
        `/publications${filter}`,
        controller.signal,
      ),
      libraryPages<HtmlPublicationSummary>(
        api,
        `/html-publications${filter}`,
        controller.signal,
      ),
    ])
      .then(([native, html]) => {
        if (!controller.signal.aborted)
          setCatalog([
            ...native
              .filter((p) => p.fieldCount)
              .map((p) => ({
                kind: "native" as const,
                id: p.graphicId,
                revision: p.revision,
                title: p.metadata.title,
              })),
            ...html
              .filter((p) => p.fieldCount)
              .map((p) => ({
                kind: "html" as const,
                id: p.id,
                revision: p.revision,
                title: p.title,
              })),
          ]);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cuesheetMessageFor(cause));
      });
    return () => controller.abort();
  }, [api, session.programId]);
  const loadPublications = useCallback(
    async (refs: CueAiTemplateRef[], signal: AbortSignal) => {
      const pubs = emptyPublications();
      await Promise.all(
        refs.map(async (ref) => {
          const path = `/${ref.kind === "native" ? "publications" : "html-publications"}/${encodeURIComponent(ref.id)}/revisions/${ref.revision}`,
            raw = await api.request(path, { signal });
          if (ref.kind === "native") {
            const pub = parseGraphicPublication(raw);
            if (
              pub.workspaceId !== api.workspace ||
              pub.definition.id !== ref.id ||
              pub.definition.revision !== ref.revision
            )
              throw Error("초안 원본 게시본이 다릅니다.");
            pubs.native.set(`${ref.id}@${ref.revision}`, pub);
          } else {
            const pub = htmlPublicationSchema.parse(raw);
            if (
              pub.workspaceId !== api.workspace ||
              pub.id !== ref.id ||
              pub.revision !== ref.revision
            )
              throw Error("초안 HTML 게시본이 다릅니다.");
            pubs.html.set(`${ref.id}@${ref.revision}`, pub);
          }
        }),
      );
      return pubs;
    },
    [api],
  );
  const refs = session.draft?.response.templates;
  useEffect(() => {
    if (!refs) return;
    const controller = new AbortController();
    void loadPublications(refs, controller.signal)
      .then((pubs) => {
        if (!controller.signal.aborted) setPublications(pubs);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cuesheetMessageFor(cause));
      });
    return () => controller.abort();
  }, [refs, loadPublications]);
  const acceptDraft = async (
    response: CueAiDraftResponse,
    request: Pending,
    signal: AbortSignal,
  ) => {
    if (
      response.input.requestId !== request.requestId ||
      response.input.modelId !== request.modelId ||
      response.input.source !== request.source ||
      response.input.brief !== request.brief ||
      JSON.stringify(response.templates) !== JSON.stringify(request.templates)
    )
      throw Error("초안 결과의 원고와 요청이 다릅니다.");
    const pubs = await loadPublications(response.templates, signal),
      materialized = materializeAiCue(response, api.workspace, pubs, request);
    signal.throwIfAborted();
    if (!live.current) return;
    setPublications(pubs);
    setClosed([]);
    setHistory({ past: [], future: [] });
    group.current = "";
    update({
      draft: { ...materialized, response },
      selected:
        materialized.record.items.find((item) => !isCuesheetSection(item))
          ?.id ?? "",
      pending: null,
      createdId: "",
    });
    setNotice("초안을 만들었습니다. 순서·방송 입력·원고 근거를 검토하세요.");
  };
  const generate = async () => {
    if (locked || session.pending || !config?.enabled || !session.source.trim())
      return;
    const templates = catalog
      .filter((template) => session.templates.includes(templateKey(template)))
      .map(({ kind, id, revision }) => ({ kind, id, revision }));
    if (!templates.length || templates.length > 40) {
      setError("게시 그래픽을 1~40개 선택하세요.");
      return;
    }
    const request: Pending = {
        requestId: crypto.randomUUID(),
        modelId: session.modelId,
        source: session.source,
        brief: session.brief,
        templates,
        programId: session.programId || null,
        airDate: session.airDate || null,
      },
      controller = new AbortController();
    abort.current = controller;
    setBusy("generate");
    setError("");
    setNotice("");
    update({ pending: request });
    try {
      await writeCueDraft(key, {
        ...session,
        pending: request,
        command: write.pending,
      });
      const response = await cueAiPost<CueAiDraftResponse>(
        api,
        "/ai/cuesheets",
        {
          requestId: request.requestId,
          modelId: request.modelId,
          source: request.source,
          brief: request.brief,
          templates: request.templates,
        },
        controller.signal,
      );
      await acceptDraft(response, request, controller.signal);
    } catch (cause) {
      if (live.current)
        setError(
          controller.signal.aborted
            ? "요청을 취소했습니다. 처리 결과를 확인하세요."
            : cuesheetMessageFor(cause),
        );
    } finally {
      if (abort.current === controller) {
        abort.current = null;
        if (live.current) setBusy("");
      }
    }
  };
  const check = async () => {
    if (!session.pending || busy) return;
    const request = session.pending,
      controller = new AbortController();
    abort.current = controller;
    setBusy("check");
    setError("");
    try {
      const receipt = await api.request<{
        status: string;
        result: CueAiDraftResponse | null;
      }>(`/ai/executions/${encodeURIComponent(request.requestId)}`, {
        signal: controller.signal,
      });
      if (receipt.status === "success" && receipt.result)
        await acceptDraft(receipt.result, request, controller.signal);
      else if (receipt.status === "pending")
        setNotice("AI가 처리 중입니다. 잠시 후 다시 확인하세요.");
      else {
        update({ pending: null });
        setNotice(
          "이전 요청이 종료되었습니다. 원고와 검토 초안을 유지했습니다.",
        );
      }
    } catch (cause) {
      if (live.current) setError(cuesheetMessageFor(cause));
    } finally {
      abort.current = null;
      if (live.current) setBusy("");
    }
  };
  const edit = (next: CuesheetRecord, field = "") => {
    const current = session.draft;
    if (!current || locked) return;
    if (!field || group.current !== field)
      setHistory((h) => ({
        past: [...h.past, structuredClone(current.record)].slice(-30),
        future: [],
      }));
    group.current = field;
    update({ draft: { ...current, record: next }, createdId: "" });
  };
  const changeItem = (item: CuesheetItem, field = "") => {
    if (!session.draft) return;
    edit(
      {
        ...session.draft.record,
        items: session.draft.record.items.map((existing) =>
          existing.id === item.id ? item : existing,
        ),
      },
      field,
    );
  };
  const travel = (redo = false) => {
    if (!session.draft || locked) return;
    const list = redo ? history.future : history.past,
      next = list.at(-1);
    if (!next) return;
    setHistory(
      redo
        ? {
            past: [...history.past, session.draft.record],
            future: list.slice(0, -1),
          }
        : {
            past: list.slice(0, -1),
            future: [...history.future, session.draft.record],
          },
    );
    group.current = "";
    update({ draft: { ...session.draft, record: next }, createdId: "" });
  };
  const acceptCreated = (result: CuesheetRecord | null) => {
    if (result && live.current && api.allowed("cuesheet.edit")) {
      update({ createdId: result.cuesheet.id, command: null });
      setNotice("검토한 입력으로 새 큐시트를 저장했습니다.");
    }
  };
  const create = async () => {
    const draft = session.draft;
    if (
      !draft ||
      locked ||
      session.createdId ||
      !draft.record.cuesheet.title.trim()
    )
      return;
    const controller = new AbortController();
    abort.current = controller;
    setBusy("create");
    setError("");
    try {
      const pubs = await loadPublications(
        draft.response.templates,
        controller.signal,
      );
      for (const item of draft.record.items) {
        if (isCuesheetGraphic(item)) {
          const ref = item.instance.definitionRef,
            pub = pubs.native.get(`${ref.id}@${ref.revision}`);
          if (!pub) throw Error("초안 게시본을 확인하세요.");
          validateGraphicUsage(pub, item);
        } else if (isCuesheetHtml(item)) {
          const pub = pubs.html.get(`${item.ref.id}@${item.ref.revision}`);
          if (!pub) throw Error("HTML 게시본을 확인하세요.");
          const resolved = resolveHtmlCuesheetUsage(pub, item);
          await validateHtmlAiPreview(
            resolved.document,
            item.htmlInputs,
            controller.signal,
            fetchAsset,
          );
        }
      }
      controller.signal.throwIfAborted();
      if (!api.allowed("cuesheet.edit") || latest.current.draft !== draft)
        throw Error("검사 중 초안이나 권한이 바뀌었습니다.");
      submittedId.current = draft.record.cuesheet.id;
      acceptCreated(
        await writer.execute(
          "/cuesheets",
          "POST",
          {
            id: draft.record.cuesheet.id,
            title: draft.record.cuesheet.title.trim(),
            programId: session.programId || null,
            airDate: session.airDate || null,
            items: draft.record.items,
            itemDesignSources: Object.fromEntries(
              draft.record.items
                .filter((item) => !isCuesheetSection(item))
                .map((item) => [item.id, null]),
            ),
          },
          "cuesheet.create",
        ),
      );
    } catch (cause) {
      if (live.current) setError(cuesheetMessageFor(cause));
    } finally {
      abort.current = null;
      if (live.current) setBusy("");
    }
  };
  const draft = session.draft,
    record = draft?.record,
    current = record?.items.find((item) => item.id === session.selected),
    templates = catalog.filter((item) =>
      item.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
    ),
    pages = Math.max(1, Math.ceil(templates.length / 6)),
    page = Math.min(catalogPage, pages - 1),
    model = config?.models.find((model) => model.id === session.modelId);
  if (!canEdit)
    return (
      <section className="page">
        <h1>{tr("AI 큐시트")}</h1>
        <p role="alert">{tr("큐시트 편집 권한이 필요합니다.")}</p>
      </section>
    );
  return (
    <section className="ai-cue-work connected-ai-cue cue-compact-workspace">
      <WorkHeader
        parents={[
          {
            get label() {
              return tr("큐시트");
            },
            get ariaLabel() {
              return tr("큐시트 목록으로");
            },
            to: "/cuesheets/",
            search: { workspace: api.workspace },
          },
        ]}
        title={tr("AI 큐시트 초안")}
      >
        <Button asChild size="sm" variant="outline">
          <Link to="/show-builder" search={{ workspace: api.workspace }}>
            <Sparkles size={14} />
            {tr("4단계 쇼 빌더")}
          </Link>
        </Button>
        {(session.source || draft) && (
          <span
            className="work-revision"
            role="status"
            aria-label={tr("초안 보관 상태")}
            title={tr("이 브라우저에 원고와 검토 초안을 보관합니다.")}
          >
            {storedSession === session && storedCommand === write.pending
              ? tr("초안 보관됨")
              : tr("초안 보관 중…")}
          </span>
        )}
        {session.createdId ? (
          <Button asChild size="sm">
            <Link
              to="/cuesheets/$cueId"
              params={{ cueId: session.createdId }}
              search={{ workspace: api.workspace }}
            >
              {tr("만든 큐시트 열기")}
            </Link>
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={
              locked || !record?.items.some((item) => !isCuesheetSection(item))
            }
            onClick={() => void create()}
          >
            <Check size={15} />
            {busy === "create"
              ? tr("입력 검사 중…")
              : tr("검토한 초안으로 큐시트 만들기")}
          </Button>
        )}
      </WorkHeader>
      <WorkSettingsContent>
        <fieldset className="work-settings-section">
          <legend>{tr("큐시트 초안 AI")}</legend>
          <label>
            {tr("초안 생성 모델")}
            <select
              aria-label={tr("초안 생성 모델")}
              value={session.modelId}
              disabled={locked || !!session.pending}
              onChange={(e) => update({ modelId: e.target.value })}
            >
              <option value="">{tr("모델 선택")}</option>
              {config?.models.map((model) => (
                <option
                  key={model.id}
                  value={model.id}
                  disabled={!model.configured}
                >
                  {model.label}
                  {!model.configured ? tr(" · 연결 필요") : ""}
                </option>
              ))}
            </select>
          </label>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void api
                .request<CueAiConfig>("/ai/config")
                .then(setConfig)
                .catch((cause) => setError(cuesheetMessageFor(cause)))
            }
          >
            <RefreshCw size={14} />
            {tr("연결 확인")}
          </Button>
        </fieldset>
      </WorkSettingsContent>
      <nav className="ai-cue-progress" aria-label={tr("초안 작업 단계")}>
        <span>
          <b>1</b>
          {tr("원고·그래픽 선택")}
        </span>
        <span data-active={!!draft}>
          <b>2</b>
          {tr("구성·방송 입력 검토")}
        </span>
        <span data-active={!!session.createdId}>
          <b>3</b>
          {tr("새 큐시트")}
        </span>
      </nav>
      {error && (
        <p className="ai-cue-error" role="alert">
          {tr(error)}
        </p>
      )}
      {write.error && (
        <div className="cue-ai-recovery">
          <p role="alert">{write.error}</p>
          {write.pending && (
            <>
              <Button
                variant="outline"
                disabled={write.busy}
                onClick={() => void writer.recover().then(acceptCreated)}
              >
                {tr("저장 결과 확인")}
              </Button>
              <Button
                variant="outline"
                disabled={write.busy}
                onClick={() => void writer.retry().then(acceptCreated)}
              >
                {tr("동일 요청 재시도")}
              </Button>
            </>
          )}
        </div>
      )}
      {notice && (
        <p className="cue-ai-notice" role="status">
          {tr(notice)}
        </p>
      )}
      <div className="ai-cue-panels">
        <section
          className="panel ai-cue-source"
          aria-label={tr("원고와 생성 조건")}
        >
          <header>
            <h2>
              <FileText size={15} />
              {tr("방송 원고")}
            </h2>
          </header>
          <div className="ai-cue-form">
            <div className="cue-ai-source-meta">
              <label>
                {tr("프로그램")}
                <select
                  aria-label={tr("초안 프로그램")}
                  value={session.programId}
                  disabled={locked || !!draft || !!session.pending}
                  onChange={(e) =>
                    update({ programId: e.target.value, templates: [] })
                  }
                >
                  <option value="">{tr("프로그램 없음")}</option>
                  {programs.map((program) => (
                    <option key={program.id} value={program.id}>
                      {program.title}
                    </option>
                  ))}
                </select>
              </label>
              <label htmlFor="ai-cue-date">
                {tr("방송 일자")}
                <Input
                  id="ai-cue-date"
                  type="date"
                  aria-label={tr("초안 방송 일자")}
                  value={session.airDate}
                  disabled={locked}
                  onChange={(e) => update({ airDate: e.target.value })}
                />
              </label>
            </div>
            <label>
              {tr("방송 원고")}
              <textarea
                aria-label={tr("방송 원고")}
                value={session.source}
                maxLength={30000}
                disabled={locked || !!session.pending}
                placeholder={tr("방송 원고를 붙여 넣으세요.")}
                onChange={(e) => update({ source: e.target.value })}
              />
            </label>
            <small>
              {tr("{{value0}} / 30,000자", {
                value0: session.source.length.toLocaleString(),
              })}
            </small>
            <label>
              {tr("구성 요청")}
              <textarea
                className="ai-cue-brief"
                aria-label={tr("구성 요청")}
                value={session.brief}
                maxLength={2000}
                disabled={locked || !!session.pending}
                placeholder={tr("기사별 섹션과 그래픽 구성")}
                onChange={(e) => update({ brief: e.target.value })}
              />
            </label>
            <Dialog open={catalogOpen} onOpenChange={setCatalogOpen}>
              <DialogTrigger asChild>
                <Button
                  variant="outline"
                  disabled={locked || !!session.pending}
                >
                  <ListChecks size={16} />
                  {tr("사용할 게시 그래픽 · ")}
                  {session.templates.length}
                  {tr("개")}
                </Button>
              </DialogTrigger>
              <DialogContent className="cue-ai-catalog-dialog">
                <DialogHeader>
                  <DialogTitle>{tr("초안에 사용할 게시 그래픽")}</DialogTitle>
                  <DialogDescription>
                    {tr("고정 게시본의 텍스트 입력을 사용합니다. 최대 40개.")}
                  </DialogDescription>
                </DialogHeader>
                <Input
                  aria-label={tr("초안 그래픽 검색")}
                  placeholder={tr("그래픽 검색")}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setCatalogPage(0);
                  }}
                />
                <div className="cue-ai-template-list">
                  {templates.slice(page * 6, (page + 1) * 6).map((template) => {
                    const id = templateKey(template);
                    return (
                      <label key={id}>
                        <input
                          type="checkbox"
                          checked={session.templates.includes(id)}
                          disabled={
                            locked ||
                            (!session.templates.includes(id) &&
                              session.templates.length >= 40)
                          }
                          onChange={(e) =>
                            update({
                              templates: e.target.checked
                                ? [...session.templates, id]
                                : session.templates.filter(
                                    (value) => value !== id,
                                  ),
                            })
                          }
                        />
                        <span>
                          {template.title}
                          <small>
                            {template.kind === "html" ? "HTML" : tr("원본")} · r
                            {template.revision}
                          </small>
                        </span>
                      </label>
                    );
                  })}
                  {!templates.length && (
                    <p>{tr("사용할 게시 그래픽이 없습니다.")}</p>
                  )}
                </div>
                <div className="cue-ai-review-heading">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tr("이전 초안 그래픽")}
                    disabled={!page}
                    onClick={() => setCatalogPage(page - 1)}
                  >
                    <ChevronLeft size={16} />
                  </Button>
                  <span>
                    {page + 1} / {pages}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tr("다음 초안 그래픽")}
                    disabled={page + 1 >= pages}
                    onClick={() => setCatalogPage(page + 1)}
                  >
                    <ChevronRight size={16} />
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
            <small>
              {model?.label ?? tr("작업 설정에서 모델을 선택하세요.")}
            </small>
            {config && !config.enabled && (
              <p role="status">
                {tr(
                  "초안 AI가 연결되지 않았습니다. 서버의 AI 설정을 확인하세요.",
                )}
              </p>
            )}
            {session.pending && (
              <Button
                variant="outline"
                disabled={!!busy}
                onClick={() => void check()}
              >
                <RefreshCw size={15} />
                {tr("처리 결과 확인")}
              </Button>
            )}
            {busy === "generate" ? (
              <Button variant="outline" onClick={() => abort.current?.abort()}>
                <Square size={14} />
                {tr("요청 취소")}
              </Button>
            ) : (
              <Button
                disabled={
                  locked ||
                  !!session.pending ||
                  !config?.enabled ||
                  !model?.configured ||
                  !session.source.trim() ||
                  !session.templates.length
                }
                onClick={() => void generate()}
              >
                <Sparkles size={15} />
                {draft ? tr("초안 다시 생성") : tr("AI 초안 생성")}
              </Button>
            )}
            {draft && (
              <Dialog open={resetOpen} onOpenChange={setResetOpen}>
                <DialogTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={
                      !loaded || !!busy || !!write.pending || !!session.pending
                    }
                  >
                    <FileText size={14} />
                    {tr("새 원고로 시작")}
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>{tr("새 원고로 시작")}</DialogTitle>
                    <DialogDescription>
                      {tr(
                        "현재 원고와 검토 초안을 비웁니다. 이미 만든 큐시트는 유지됩니다.",
                      )}
                    </DialogDescription>
                  </DialogHeader>
                  <DialogFooter>
                    <Button
                      variant="outline"
                      onClick={() => setResetOpen(false)}
                    >
                      {tr("취소")}
                    </Button>
                    <Button
                      onClick={() => {
                        if (
                          !canEdit ||
                          busy ||
                          write.pending ||
                          session.pending
                        )
                          return;
                        setSession({
                          ...fresh(),
                          programId: session.programId,
                          modelId: session.modelId,
                        });
                        setHistory({ past: [], future: [] });
                        setPublications(emptyPublications());
                        group.current = "";
                        setError("");
                        setNotice("");
                        setResetOpen(false);
                      }}
                    >
                      {tr("확인")}
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            )}
          </div>
        </section>
        <section
          className="panel ai-cue-review"
          aria-label={tr("초안 구성 검토")}
        >
          <header>
            <h2>{tr("큐시트 구성")}</h2>
            <p>
              {record
                ? tr("섹션 {{value0}} · 그래픽 {{value1}}", {
                    value0: record.items.filter(isCuesheetSection).length,
                    value1: record.items.filter(
                      (item) => !isCuesheetSection(item),
                    ).length,
                  })
                : tr("기사 순서와 그래픽 묶음을 검토합니다.")}
            </p>
          </header>
          {record ? (
            <>
              <div className="ai-cue-review-tools">
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label={tr("초안 되돌리기")}
                  disabled={locked || !history.past.length}
                  onClick={() => travel()}
                >
                  <Undo2 size={15} />
                </Button>
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label={tr("초안 다시 실행")}
                  disabled={locked || !history.future.length}
                  onClick={() => travel(true)}
                >
                  <Redo2 size={15} />
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={locked}
                  onClick={() => {
                    const id = crypto.randomUUID();
                    edit({
                      ...record,
                      items: [
                        ...record.items,
                        newSection(
                          record.cuesheet.id,
                          api.workspace,
                          id,
                          "새 섹션",
                        ),
                      ],
                    });
                    update({ selected: id });
                  }}
                >
                  <Plus size={15} />
                  {tr("섹션")}
                </Button>
                {current && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tr("초안 선택 항목 삭제")}
                    disabled={locked}
                    onClick={() => {
                      if (
                        window.confirm(
                          "선택한 항목과 하위 그래픽을 초안에서 삭제합니까?",
                        )
                      ) {
                        const items = movedItems(record.items, {
                          type: isCuesheetSection(current)
                            ? "remove-section"
                            : "remove-entry",
                          id: current.id,
                        });
                        if (items) edit({ ...record, items });
                      }
                    }}
                  >
                    <Trash2 size={15} />
                  </Button>
                )}
              </div>
              <div className="cue-ai-tree">
                <CueOutline
                  cue={cuesheetOutline(record)}
                  selected={session.selected}
                  onSelect={(selected) => update({ selected })}
                  closed={closed}
                  onClosed={setClosed}
                  canGraphics={!locked}
                  canStructure={!locked}
                  onExit={() =>
                    document.getElementById("ai-cue-item-title")?.focus()
                  }
                  onCommand={(command) => {
                    if (isMoveCommand(command)) {
                      const items = movedItems(record.items, command);
                      if (items) edit({ ...record, items });
                    }
                  }}
                />
              </div>
            </>
          ) : (
            <div className="empty-state">
              <FileText size={28} />
              <h3>{tr("검토할 초안이 없습니다")}</h3>
              <p>{tr("원고·게시 그래픽 선택")}</p>
            </div>
          )}
        </section>
        <section
          className="panel ai-cue-inspector"
          aria-label={tr("초안 상세 검토")}
        >
          <header>
            <h2>
              {current && isCuesheetSection(current)
                ? tr("섹션")
                : tr("방송 그래픽")}
            </h2>
          </header>
          {record && draft && (
            <div className="ai-cue-form">
              <label htmlFor="ai-cue-title">
                {tr("큐시트 제목")}
                <Input
                  id="ai-cue-title"
                  aria-label={tr("초안 큐시트 제목")}
                  value={record.cuesheet.title}
                  maxLength={160}
                  disabled={locked}
                  onChange={(e) =>
                    edit(
                      {
                        ...record,
                        cuesheet: { ...record.cuesheet, title: e.target.value },
                      },
                      "title",
                    )
                  }
                />
              </label>
              {current && (
                <>
                  <label htmlFor="ai-cue-item-title">
                    {tr("항목 이름")}
                    <Input
                      id="ai-cue-item-title"
                      aria-label={tr("초안 항목 이름")}
                      value={current.title}
                      maxLength={160}
                      disabled={locked}
                      onChange={(e) =>
                        changeItem(
                          { ...current, title: e.target.value },
                          `${current.id}:title`,
                        )
                      }
                    />
                  </label>
                  <CuesheetAiFields
                    api={api}
                    record={record}
                    item={current}
                    publications={publications}
                    disabled={locked}
                    change={changeItem}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setQuoteOpen(true)}
                  >
                    <FileText size={14} />
                    {tr("원고 근거 보기")}
                  </Button>
                  <Dialog open={quoteOpen} onOpenChange={setQuoteOpen}>
                    <DialogContent className="cue-ai-quote-dialog">
                      <DialogHeader>
                        <DialogTitle>
                          {tr("원고 근거 · {{value0}}", {
                            value0: current.title,
                          })}
                        </DialogTitle>
                        <DialogDescription>
                          {tr("생성에 사용한 원고와 비교하세요.")}
                        </DialogDescription>
                      </DialogHeader>
                      <blockquote>
                        {draft.quotes[current.id] ??
                          draft.notes[current.id] ??
                          tr("추가한 섹션입니다.")}
                      </blockquote>
                    </DialogContent>
                  </Dialog>
                </>
              )}
              <small>
                {tr("{{value0}} · 생성 요청 기록", {
                  value0: aiCostLabel(draft.response.usage),
                })}
              </small>
            </div>
          )}
        </section>
      </div>
    </section>
  );
}
