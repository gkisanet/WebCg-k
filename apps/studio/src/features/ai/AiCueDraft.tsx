import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  ArrowDown,
  ArrowUp,
  Check,
  FileText,
  IndentDecrease,
  IndentIncrease,
  Plus,
  Redo2,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  Undo2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { tr, useLocale } from "../../i18n";
import { allowed, pageById } from "../../model";
import { Missing } from "../../shell/Pages";
import { WorkHeader } from "../../shell/WorkHeader";
import { WorkSettings } from "../../shell/WorkSettings";
import { useMock } from "../../state";
import { CueEntryPreview } from "../cuesheet/CueImageInput";
import { CueOutline } from "../cuesheet/CueOutline";
import {
  type CueDraft,
  createCueFromDraft,
  draftBase,
  draftTemplates,
  materializeCueDraft,
} from "../cuesheet/cue-draft";
import {
  cueBranch,
  cueSiblings,
  indentCueBranch,
  validateCueTree,
} from "../cuesheet/cue-tree";
import { type CueCommand, changeCue } from "../cuesheet/cue-work";
import {
  inputValue,
  setUsageInput,
  usageBase,
} from "../graphic-editor/graphic-usage";
import type { HtmlAiConfig } from "../html-editor/html-ai";
import { validateHtmlAiPreview } from "../html-editor/html-ai-client";
import { htmlEntryHeadline, htmlUsage } from "../html-editor/html-publication";
import {
  type Cue,
  cuePath,
  newId,
  refLabel,
  usePrograms,
} from "../program/program-data";
import {
  type CueDraftRequest,
  validateCueDraftRequest,
  validateCueDraftResult,
} from "./ai-cuesheet";
import { type AiExecution, aiCostLabel } from "./ai-execution";
import "./ai-cue-draft.css";

type Session = {
  programId: string;
  source: string;
  brief: string;
  airDate: string;
  modelId: string;
  templateIds: string[] | null;
  draft: CueDraft | null;
  originalSource: string;
  selected: string;
  closed: string[];
  execution: AiExecution | null;
  createdId: string;
};
const sessions = new Map<string, Session>();
const fresh = (programId: string): Session => ({
  programId,
  source: "",
  brief: "",
  airDate: "",
  modelId: "",
  templateIds: null,
  draft: null,
  originalSource: "",
  selected: "",
  closed: [],
  execution: null,
  createdId: "",
});
function readSession(key: string, programId: string): Session {
  if (sessions.has(key)) return sessions.get(key) as Session;
  try {
    const s = JSON.parse(
      sessionStorage.getItem(key) ?? "null",
    ) as Session | null;
    if (
      s &&
      typeof s.programId === "string" &&
      typeof s.source === "string" &&
      s.source.length <= 30000 &&
      typeof s.brief === "string" &&
      typeof s.modelId === "string" &&
      typeof s.airDate === "string" &&
      typeof s.originalSource === "string" &&
      typeof s.selected === "string" &&
      typeof s.createdId === "string" &&
      Array.isArray(s.closed) &&
      s.closed.every((id) => typeof id === "string") &&
      (s.templateIds === null ||
        (Array.isArray(s.templateIds) &&
          s.templateIds.every((id) => typeof id === "string")))
    ) {
      if (s.draft) {
        validateCueTree(s.draft.cue);
        if (!s.draft.quotes || !s.draft.cue.title) return fresh(programId);
      }
      // Provider metadata can always be re-read in the administrator's history.
      s.execution = null;
      return s;
    }
  } catch {
    /* Damaged browser drafts never mutate a cuesheet. */
  }
  return fresh(programId);
}
export function AiCueDraft() {
  useLocale();
  const { workspace, person } = useMock();
  if (!allowed(pageById("ai-cuesheets"), person)) return <Missing denied />;
  return <DraftWork key={`${workspace.id}:${person.id}`} />;
}
function DraftWork() {
  useLocale();
  const { data, update } = usePrograms();
  const { workspace, person } = useMock();
  const search = useLocation({ select: (l) => l.searchStr });
  const navigate = useNavigate();
  const key = `webcg:cue-draft:v1:${workspace.id}:${person.id}`;
  const preferred =
    new URLSearchParams(search).get("program") ??
    data.programs.find((p) => !p.archivedAt)?.id ??
    "";
  const [session, setSession] = useState(() => readSession(key, preferred));
  const [config, setConfig] = useState<HtmlAiConfig | null>(null);
  const [busy, setBusy] = useState<"" | "generate" | "apply">("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [mobile, setMobile] = useState("source");
  const [confirm, setConfirm] = useState<"" | "clear" | "remove">("");
  const [history, setHistory] = useState<{
    past: CueDraft[];
    future: CueDraft[];
  }>({ past: [], future: [] });
  const fieldEdit = useRef("");
  const abort = useRef<AbortController | null>(null);
  const connection = useRef<AbortController | null>(null);
  const latest = useRef({ data, person, session });
  latest.current = { data, person, session };
  const persist = useCallback(
    (next: Session) => {
      sessions.set(key, next);
      try {
        sessionStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* Memory session remains available. */
      }
    },
    [key],
  );
  const save = useCallback(
    (change: Partial<Session>) =>
      setSession((s) => {
        const next = { ...s, ...change };
        persist(next);
        return next;
      }),
    [persist],
  );
  useEffect(
    () => () => {
      abort.current?.abort();
      connection.current?.abort();
    },
    [],
  );
  const headers = useMemo(
    () => ({
      "X-WebCG-HTML-AI": "1",
      "X-WebCG-Workspace": workspace.id,
      "X-WebCG-Person": person.id,
    }),
    [workspace.id, person.id],
  );
  const connect = useCallback(async () => {
    connection.current?.abort();
    const controller = new AbortController();
    connection.current = controller;
    setLoading(true);
    try {
      const response = await fetch("/api/ai/cuesheet/config", {
        headers,
        signal: controller.signal,
      });
      const json = await response.json();
      if (!response.ok)
        throw new Error(json.error ?? "큐시트 AI 설정을 불러오지 못했습니다.");
      controller.signal.throwIfAborted();
      setConfig(json);
      setSession((s) => {
        const next = {
          ...s,
          modelId: json.models.some((m: { id: string }) => m.id === s.modelId)
            ? s.modelId
            : (json.defaultModelId ?? ""),
        };
        persist(next);
        return next;
      });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setConfig(null);
        setError(
          cause instanceof Error ? cause.message : "AI 연결을 확인하세요.",
        );
      }
    } finally {
      if (connection.current === controller) setLoading(false);
    }
  }, [headers, persist]);
  useEffect(() => {
    void connect();
  }, [connect]);
  const base = useMemo(() => {
    try {
      return draftBase(data, session.programId, person.name);
    } catch {
      return null;
    }
  }, [data, session.programId, person.name]);
  const catalog = useMemo(
    () => (base ? draftTemplates(data, base) : []),
    [data, base],
  );
  const enabledIds =
    session.templateIds ?? catalog.slice(0, 40).map((t) => t.id);
  const selectedTemplates = catalog.filter((t) => enabledIds.includes(t.id));
  const draft = session.draft;
  const cue = draft?.cue;
  const selected =
    cue?.sections?.find((s) => s.id === session.selected) ??
    cue?.entries.find((e) => e.id === session.selected);
  const section = cue?.sections?.find((s) => s.id === session.selected);
  const entry = cue?.entries.find((e) => e.id === session.selected);
  const model = config?.models.find((m) => m.id === session.modelId);
  const created = data.cues.find((c) => c.id === session.createdId);
  const remember = (next: CueDraft, group = "") => {
    if (!draft || JSON.stringify(next) === JSON.stringify(draft)) return;
    if (!group || fieldEdit.current !== group)
      setHistory((h) => ({
        past: [...h.past, structuredClone(draft)].slice(-30),
        future: [],
      }));
    fieldEdit.current = group;
    save({ draft: next, createdId: "" });
  };
  const edit = (fn: (c: Cue) => void, group = "") => {
    if (!draft || busy) return;
    const next = structuredClone(draft);
    fn(next.cue);
    remember(next, group);
  };
  const command = (c: CueCommand) => {
    if (!draft || busy) return;
    const next = structuredClone(draft);
    if (changeCue({ ...data, cues: [next.cue] }, next.cue.id, person, c)) {
      remember(next);
      setNotice(" 초안의 순서와 구성을 변경했습니다.");
    }
  };
  const travel = (redo = false) => {
    if (!draft) return;
    const list = redo ? history.future : history.past;
    const next = list.at(-1);
    if (!next) return;
    setHistory(
      redo
        ? { past: [...history.past, draft], future: list.slice(0, -1) }
        : { past: list.slice(0, -1), future: [...history.future, draft] },
    );
    fieldEdit.current = "";
    save({ draft: next, createdId: "" });
  };
  const cancel = () => {
    abort.current?.abort();
    abort.current = null;
    setBusy("");
    setNotice("취소했습니다. 원고와 이전 초안을 유지합니다.");
  };
  const generate = async () => {
    setError("");
    setNotice("");
    if (!base || !config?.enabled || !model?.configured) {
      setError(
        model?.reason ??
          "작업별 적용에서 큐시트 초안 생성과 모델·키 연결을 확인하세요.",
      );
      return;
    }
    const input: CueDraftRequest = {
      requestId: newId(),
      modelId: session.modelId,
      source: session.source,
      brief: session.brief,
      templates: selectedTemplates.map(({ library: _library, ...t }) => t),
    };
    try {
      validateCueDraftRequest(input);
    } catch (cause) {
      setError((cause as Error).message);
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    setBusy("generate");
    try {
      const response = await fetch("/api/ai/cuesheet/run", {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/json",
          "X-WebCG-AI-Token": config.token ?? "",
        },
        body: JSON.stringify(input),
        signal: controller.signal,
      });
      const json = await response.json();
      controller.signal.throwIfAborted();
      if (json.execution) save({ execution: json.execution });
      if (!response.ok)
        throw new Error(json.error ?? "초안을 만들지 못했습니다.");
      const result = validateCueDraftResult(input, json.proposal);
      const next = materializeCueDraft(
        latest.current.data,
        base,
        input,
        result,
        selectedTemplates,
      );
      if (draft)
        setHistory((h) => ({
          past: [...h.past, draft].slice(-30),
          future: [],
        }));
      fieldEdit.current = "";
      save({
        draft: next,
        originalSource: input.source,
        selected: next.cue.sections?.[0]?.id ?? "",
        closed: [],
        createdId: "",
      });
      setMobile("review");
      setNotice(
        "초안을 만들었습니다. 원고 근거·문구·순서와 묶음을 검토하세요.",
      );
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "초안 생성에 실패했습니다.",
        );
    } finally {
      if (abort.current === controller) {
        abort.current = null;
        setBusy("");
      }
    }
  };
  const create = async () => {
    if (!draft || busy) return;
    setError("");
    const controller = new AbortController();
    abort.current = controller;
    setBusy("apply");
    const baseline = JSON.stringify(draft);
    try {
      createCueFromDraft(data, draft.cue, person, session.airDate);
      for (const e of draft.cue.entries.filter((e) => e.ref.kind === "html"))
        await validateHtmlAiPreview(
          htmlUsage(data, e).doc,
          e.htmlInputs ?? {},
          controller.signal,
        );
      controller.signal.throwIfAborted();
      const now = latest.current;
      if (JSON.stringify(now.session.draft) !== baseline)
        throw new Error("검토 중 초안이 바뀌었습니다. 다시 확인하세요.");
      const created = createCueFromDraft(
        now.data,
        draft.cue,
        now.person,
        now.session.airDate,
      );
      update((d) => {
        if (d.cues.some((c) => c.id === created.id)) return;
        d.cues.unshift(created);
      });
      save({ createdId: created.id });
      setNotice("새 큐시트를 만들었습니다.");
      void navigate({ to: cuePath(created.id) });
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error
            ? cause.message
            : "큐시트를 만들지 못했습니다.",
        );
    } finally {
      if (abort.current === controller) {
        abort.current = null;
        setBusy("");
      }
    }
  };
  const select = (id: string, detail = true) => {
    fieldEdit.current = "";
    save({ selected: id });
    if (detail) setMobile("detail");
  };
  const siblings =
    cue && entry ? cueSiblings(cue, entry.id) : (cue?.sections ?? []);
  const position = siblings.findIndex((s) => s.id === session.selected);
  const fields = useMemo(() => {
    if (!entry) return [];
    try {
      if (entry.ref.kind === "html") {
        const { doc, values } = htmlUsage(data, entry);
        return doc.fields
          .filter((f) => ["text", "multiline"].includes(f.type))
          .map((f) => ({
            id: f.id,
            label: f.label,
            text: String(values[f.key] ?? ""),
            max: 10000,
          }));
      }
      const doc = usageBase(data, entry);
      return (doc.fields ?? [])
        .filter((f) => f.type === "text")
        .map((f) => ({
          id: f.id,
          label: f.label,
          text: String(inputValue(doc, entry, f)),
          max: f.id === "headline" ? 500 : 4000,
        }));
    } catch {
      return [];
    }
  }, [entry, data]);
  return (
    <div className="ai-cue-work">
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
          },
        ]}
        title={tr("AI 큐시트 초안")}
      >
        {created ? (
          <Button asChild size="sm">
            <Link to={cuePath(created.id)}>{tr("만든 큐시트 열기")}</Link>
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={!cue?.entries.length || !!busy}
            onClick={() => void create()}
          >
            <Check size={15} />
            {busy === "apply"
              ? tr("입력 검사 중…")
              : tr("검토한 초안으로 큐시트 만들기")}
          </Button>
        )}
      </WorkHeader>
      <WorkSettings>
        <fieldset className="work-settings-section">
          <legend>{tr("큐시트 초안 AI")}</legend>
          <label>
            {tr("초안 생성 모델")}
            <select
              aria-label={tr("초안 생성 모델")}
              value={session.modelId}
              disabled={!!busy || loading}
              onChange={(e) => save({ modelId: e.target.value })}
            >
              <option value="">{tr("모델 선택")}</option>
              {config?.models.map((m) => (
                <option key={m.id} value={m.id} disabled={!m.configured}>
                  {m.label}
                  {!m.configured ? tr(" · 연결 필요") : ""}
                </option>
              ))}
            </select>
          </label>
          <Button
            variant="outline"
            size="sm"
            disabled={!!busy || loading}
            onClick={() => void connect()}
          >
            <RefreshCw size={14} />
            {tr("연결 확인")}
          </Button>
        </fieldset>
      </WorkSettings>
      <nav className="ai-cue-progress" aria-label={tr("초안 작업 단계")}>
        <span>
          <b>1</b>
          {tr("원고·그래픽 선택")}
        </span>
        <span data-active={!!cue}>
          <b>2</b>
          {tr("순서·묶음·문구 검토")}
        </span>
        <span data-active={!!created}>
          <b>3</b>
          {tr("새 큐시트")}
        </span>
      </nav>
      <nav className="ai-cue-mobile-tabs" aria-label={tr("AI 초안 작업 패널")}>
        {[
          ["source", "원고"],
          ["review", "구성"],
          ["detail", "상세"],
        ].map(([id, label]) => (
          <Button
            key={id}
            variant={mobile === id ? "default" : "outline"}
            onClick={() => setMobile(id ?? "source")}
          >
            {tr(label ?? "")}
          </Button>
        ))}
      </nav>
      {error && (
        <p className="ai-cue-error" role="alert">
          {tr(error)}
        </p>
      )}
      <div className="ai-cue-panels" data-mobile={mobile}>
        <section
          className="panel ai-cue-source"
          aria-label={tr("원고와 생성 조건")}
        >
          <header>
            <h2>{tr("원고에서 초안 만들기")}</h2>
            <p>{tr("기사별 섹션과 사용할 방송 그래픽을 구성합니다.")}</p>
          </header>
          <div className="ai-cue-form">
            <label>
              {tr("프로그램")}
              <select
                aria-label={tr("초안 프로그램")}
                value={session.programId}
                disabled={!!busy || !!draft}
                onChange={(e) =>
                  save({ programId: e.target.value, templateIds: null })
                }
              >
                <option value="">{tr("프로그램 선택")}</option>
                {data.programs
                  .filter((p) => !p.archivedAt)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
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
                disabled={!!busy}
                onChange={(e) => save({ airDate: e.target.value })}
              />
            </label>
            <label>
              {tr("방송 원고")}
              <textarea
                aria-label={tr("방송 원고")}
                value={session.source}
                maxLength={30000}
                disabled={!!busy}
                placeholder={tr(
                  "기사나 방송 원고를 붙여 넣으세요. 기사 순서와 사실을 바탕으로 초안을 만듭니다.",
                )}
                onChange={(e) => save({ source: e.target.value })}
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
                maxLength={2000}
                value={session.brief}
                disabled={!!busy}
                placeholder={tr(
                  "예: 기사마다 섹션을 나누고 관련 인물 자막을 묶어 주세요.",
                )}
                onChange={(e) => save({ brief: e.target.value })}
              />
            </label>
            <details className="ai-cue-catalog">
              <summary>
                {tr("사용할 게시 그래픽 · {{value0}}개", {
                  value0: selectedTemplates.length,
                })}
              </summary>
              {catalog.length ? (
                catalog.map((t) => (
                  <label key={t.id}>
                    <input
                      type="checkbox"
                      checked={enabledIds.includes(t.id)}
                      disabled={!!busy}
                      onChange={(e) =>
                        save({
                          templateIds: e.target.checked
                            ? [...enabledIds, t.id]
                            : enabledIds.filter((id) => id !== t.id),
                        })
                      }
                    />
                    <span>
                      {t.title}
                      <small>{t.fields.map((f) => f.label).join(" · ")}</small>
                    </span>
                  </label>
                ))
              ) : (
                <p>
                  {tr(
                    "이 프로그램에 텍스트 입력이 있는 게시 그래픽이 없습니다.",
                  )}{" "}
                  <Link to="/graphics/">{tr("그래픽 준비하기")}</Link>
                </p>
              )}
            </details>
            <p className="ai-cue-model">
              {model?.label ??
                (loading
                  ? tr("모델 확인 중…")
                  : tr("작업 설정에서 모델을 확인하세요"))}
            </p>
            {config && !config.enabled && (
              <p role="status">
                {tr(
                  "큐시트 초안 생성이 꺼져 있습니다. 관리자의 작업별 적용 설정을 확인하세요.",
                )}
              </p>
            )}
            {busy ? (
              <Button variant="outline" onClick={cancel}>
                <Square size={14} />
                {tr("취소")}
              </Button>
            ) : (
              <Button
                onClick={() => void generate()}
                disabled={
                  !session.source.trim() ||
                  !selectedTemplates.length ||
                  !config?.enabled ||
                  !model?.configured
                }
              >
                <Sparkles size={15} />
                {draft ? tr("초안 다시 생성") : tr("AI 초안 생성")}
              </Button>
            )}
            {draft && (
              <>
                <small>
                  {tr(
                    "다시 생성에 성공하면 검토 중인 초안이 새 결과로 바뀝니다. 되돌리기로 복원할 수 있습니다.",
                  )}
                </small>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setConfirm("clear")}
                  disabled={!!busy}
                >
                  {tr("새 원고로 시작")}
                </Button>
              </>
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
              {cue
                ? tr("섹션 {{value0}} · 그래픽 {{value1}}", {
                    value0: cue.sections?.length ?? 0,
                    value1: cue.entries.length,
                  })
                : tr("생성한 순서와 묶음을 여기서 검토합니다.")}
            </p>
          </header>
          {cue ? (
            <>
              <div className="ai-cue-review-tools">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!history.past.length || !!busy}
                  onClick={() => travel()}
                >
                  <Undo2 size={14} />
                  {tr("되돌리기")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!history.future.length || !!busy}
                  onClick={() => travel(true)}
                >
                  <Redo2 size={14} />
                  {tr("다시 실행")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!!busy}
                  onClick={() => {
                    const id = newId();
                    command({
                      type: "add-section",
                      section: {
                        id,
                        title: "새 섹션",
                        author: person.name,
                        task: "",
                        notes: "",
                      },
                    });
                    select(id);
                  }}
                >
                  <Plus size={14} />
                  {tr("섹션 추가")}
                </Button>
              </div>
              <CueOutline
                cue={cue}
                selected={session.selected}
                onSelect={select}
                onExit={() => {
                  setMobile("detail");
                  requestAnimationFrame(() =>
                    document.getElementById("ai-cue-detail-title")?.focus(),
                  );
                }}
                closed={session.closed}
                onClosed={(closed) => save({ closed })}
                canStructure={!busy}
                canGraphics={!busy}
                onCommand={command}
                describe={(e) => refLabel(data, e.ref)}
              />
            </>
          ) : (
            <div className="empty-state">
              <FileText size={32} />
              <h3>{tr("아직 생성한 초안이 없습니다")}</h3>
              <p>{tr("원고와 게시 그래픽을 선택해 초안을 만드세요.")}</p>
            </div>
          )}
        </section>
        <section
          className="panel ai-cue-inspector"
          aria-label={tr("초안 상세 검토")}
        >
          <header>
            <h2 id="ai-cue-detail-title" tabIndex={-1}>
              {section
                ? tr("섹션")
                : entry
                  ? tr("방송 그래픽")
                  : tr("상세 검토")}
            </h2>
            <p>{tr("원고 근거와 실제 방송 입력을 확인하세요.")}</p>
          </header>
          {cue && (
            <div className="ai-cue-form">
              <label htmlFor="ai-cue-title">
                {tr("큐시트 제목")}
                <Input
                  id="ai-cue-title"
                  aria-label={tr("초안 큐시트 제목")}
                  value={cue.title}
                  maxLength={160}
                  disabled={!!busy}
                  onChange={(e) =>
                    edit((c) => {
                      c.title = e.target.value;
                    }, "cue-title")
                  }
                  onBlur={() => {
                    fieldEdit.current = "";
                  }}
                />
              </label>
              {selected && (
                <div className="ai-cue-review-tools">
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label={tr("초안 항목 위로")}
                    disabled={!!busy || position <= 0}
                    onClick={() =>
                      command({
                        type: section ? "move-section" : "move-entry",
                        id: selected.id,
                        offset: -1,
                      })
                    }
                  >
                    <ArrowUp size={14} />
                  </Button>
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label={tr("초안 항목 아래로")}
                    disabled={
                      !!busy || position < 0 || position >= siblings.length - 1
                    }
                    onClick={() =>
                      command({
                        type: section ? "move-section" : "move-entry",
                        id: selected.id,
                        offset: 1,
                      })
                    }
                  >
                    <ArrowDown size={14} />
                  </Button>
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label={tr("초안 항목 삭제")}
                    disabled={!!busy}
                    onClick={() => setConfirm("remove")}
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
              )}
              {section && (
                <>
                  <label htmlFor="ai-cue-section">
                    {tr("섹션 이름")}
                    <Input
                      id="ai-cue-section"
                      aria-label={tr("초안 섹션 이름")}
                      value={section.title}
                      disabled={!!busy}
                      maxLength={160}
                      onChange={(e) =>
                        edit((c) => {
                          const s = c.sections?.find(
                            (s) => s.id === section.id,
                          );
                          if (s) s.title = e.target.value;
                        }, `section:${section.id}`)
                      }
                      onBlur={() => {
                        fieldEdit.current = "";
                      }}
                    />
                  </label>
                  <label>
                    {tr("제작 메모")}
                    <textarea
                      aria-label={tr("초안 제작 메모")}
                      maxLength={2000}
                      disabled={!!busy}
                      value={section.notes}
                      onChange={(e) =>
                        edit((c) => {
                          const s = c.sections?.find(
                            (s) => s.id === section.id,
                          );
                          if (s) s.notes = e.target.value;
                        }, `notes:${section.id}`)
                      }
                      onBlur={() => {
                        fieldEdit.current = "";
                      }}
                    />
                  </label>
                  <label>
                    {tr("그래픽 추가")}
                    <select
                      aria-label={tr("초안에 그래픽 추가")}
                      disabled={!!busy}
                      value=""
                      onChange={(e) => {
                        const id = newId();
                        command({
                          type: "add-library",
                          id,
                          sectionId: section.id,
                          libraryId: e.target.value,
                        });
                        select(id);
                      }}
                    >
                      <option value="">{tr("게시 그래픽 선택")}</option>
                      {catalog.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              {entry && (
                <>
                  <div className="ai-cue-review-tools">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!!busy || !indentCueBranch(cue, entry.id)}
                      title={tr("들여쓰기 · Tab (트리에서)")}
                      onClick={() =>
                        command({ type: "indent-entry", id: entry.id })
                      }
                    >
                      <IndentIncrease size={14} />
                      {tr("이전 항목 아래 묶기")}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!!busy || !entry.parentId}
                      title={tr("내어쓰기 · Shift+Tab (트리에서)")}
                      onClick={() =>
                        command({ type: "outdent-entry", id: entry.id })
                      }
                    >
                      <IndentDecrease size={14} />
                      {tr("묶음 밖으로")}
                    </Button>
                  </div>
                  <div className="cue-work-preview">
                    <CueEntryPreview
                      entry={entry}
                      title={tr("초안 그래픽 미리보기")}
                      variant={0}
                      headline={entry.headline}
                    />
                  </div>
                  {fields.map((f) => (
                    <label key={f.id}>
                      {f.label}
                      <textarea
                        aria-label={tr("초안 입력 {{value0}}", {
                          value0: f.label,
                        })}
                        maxLength={f.max}
                        disabled={!!busy}
                        value={f.text}
                        onChange={(event) =>
                          edit((c) => {
                            const at = c.entries.findIndex(
                              (e) => e.id === entry.id,
                            );
                            const item = c.entries[at];
                            if (!item) return;
                            if (item.ref.kind === "html") {
                              item.htmlInputs = {
                                ...item.htmlInputs,
                                [f.id]: event.target.value,
                              };
                              item.headline = htmlEntryHeadline(data, item);
                            } else {
                              const field = usageBase(data, item).fields?.find(
                                (d) => d.id === f.id,
                              );
                              if (field)
                                c.entries[at] = setUsageInput(
                                  item,
                                  field,
                                  event.target.value,
                                );
                            }
                          }, `field:${entry.id}:${f.id}`)
                        }
                        onBlur={() => {
                          fieldEdit.current = "";
                        }}
                      />
                    </label>
                  ))}
                  <div className="ai-cue-quote">
                    <h3>{tr("원고 근거")}</h3>
                    <blockquote>
                      {draft?.quotes[entry.id] ||
                        tr(
                          "직접 추가한 그래픽입니다. 방송 입력을 원고와 대조하세요.",
                        )}
                    </blockquote>
                  </div>
                </>
              )}
              <details>
                <summary>{tr("생성에 사용한 원고")}</summary>
                <p className="ai-cue-original">
                  {draft?.source ?? session.originalSource}
                </p>
              </details>
            </div>
          )}
        </section>
      </div>
      <footer className="ai-cue-footer">
        <p role="status">
          {notice ||
            tr(
              "초안은 이 브라우저 탭에 보관됩니다. 문구와 출처를 검토한 뒤 새 큐시트로 만드세요.",
            )}
        </p>
        {session.execution && (
          <small>
            {tr(
              "최근 확인된 호출 · {{value0}} · 입력{{value1}}{{value2}} / 출력{{value3}}{{value4}} 토큰 ·{{value5}}{{value6}}",
              {
                value0: session.execution.model,
                value1: " ",
                value2: session.execution.usage.inputTokens ?? tr("미확인"),
                value3: " ",
                value4: session.execution.usage.outputTokens ?? tr("미확인"),
                value5: " ",
                value6: aiCostLabel(session.execution.usage),
              },
            )}
          </small>
        )}
      </footer>
      <Dialog
        open={!!confirm}
        onOpenChange={(open) => {
          if (!open) setConfirm("");
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirm === "clear"
                ? tr("새 원고로 시작")
                : tr("초안 항목 삭제")}
            </DialogTitle>
            <DialogDescription>
              {confirm === "clear"
                ? tr(
                    "현재 원고와 검토 초안을 비웁니다. 이미 만든 큐시트는 유지됩니다.",
                  )
                : section
                  ? tr("섹션과 포함된 그래픽 {{value0}}개를 삭제합니다.", {
                      value0:
                        cue?.entries.filter((e) => e.sectionId === section.id)
                          .length ?? 0,
                    })
                  : tr(
                      "하위 항목을 포함한 그래픽 {{value0}}개를 삭제합니다. 되돌리기로 복원할 수 있습니다.",
                      {
                        value0: cue
                          ? cueBranch(cue.entries, session.selected).length
                          : 0,
                      },
                    )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm("")}>
              {tr("취소")}
            </Button>
            <Button
              onClick={() => {
                if (confirm === "clear") {
                  const next = fresh(session.programId);
                  next.modelId = session.modelId;
                  setSession(next);
                  persist(next);
                  setHistory({ past: [], future: [] });
                  setMobile("source");
                } else
                  command({
                    type: section ? "remove-section" : "remove-entry",
                    id: session.selected,
                  });
                setConfirm("");
              }}
            >
              {tr("확인")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
