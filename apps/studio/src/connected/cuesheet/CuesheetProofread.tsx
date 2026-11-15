import {
  aiCostLabel,
  type CueAiText,
  type ProofreadChange,
} from "@webcg/contracts";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  SpellCheck,
  Square,
} from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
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
import { tr, useLocale } from "../../i18n";
import { type CuesheetRecord, cuesheetMessageFor } from "../../services/api";
import { useWorkspaceApi } from "../context";
import {
  type CueAiConfig,
  type CueProofreadResponse,
  cueAiPost,
  validateCueAiBase,
  validateCueProofread,
} from "./cuesheet-ai-client";
import {
  clearCueDraft,
  readCueDraft,
  writeCueDraft,
} from "./cuesheet-draft-store";
import "./cuesheet-ai.css";

type Pending = {
  base: CuesheetRecord;
  requestId: string;
  modelId: string;
  selection: string | null;
};
type Review = {
  base: CuesheetRecord;
  response: CueProofreadResponse;
  selected: string[];
};
export function CuesheetProofread({
  record,
  selectedId,
  disabled,
  apply,
  recovery,
}: {
  record: CuesheetRecord;
  selectedId: string;
  disabled: boolean;
  apply: (
    base: CuesheetRecord,
    texts: CueAiText[],
    changes: ProofreadChange[],
  ) => Promise<boolean>;
  recovery?: ReactNode;
}) {
  useLocale();
  const api = useWorkspaceApi(),
    key = JSON.stringify([
      api.owner,
      api.workspace,
      record.cuesheet.id,
      "proofread",
    ]);
  const [open, setOpen] = useState(false),
    [config, setConfig] = useState<CueAiConfig | null>(null),
    [model, setModel] = useState(""),
    [scope, setScope] = useState("selected"),
    [review, setReview] = useState<Review | null>(null),
    [pending, setPending] = useState<Pending | null>(null),
    [loaded, setLoaded] = useState(false),
    [busy, setBusy] = useState<"" | "generate" | "check" | "apply">(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [page, setPage] = useState(0);
  const controller = useRef<AbortController | null>(null),
    live = useRef(true),
    latest = useRef({ record, disabled });
  latest.current = { record, disabled };
  useEffect(() => {
    live.current = true;
    let active = true;
    void readCueDraft<{ review: Review | null; pending: Pending | null }>(key)
      .then((saved) => {
        if (!active || !saved) return;
        if (saved.review) {
          const value = saved.review;
          validateCueAiBase(value.base, api, record.cuesheet.id);
          validateCueProofread(
            value.response,
            value.base,
            value.response.input.requestId,
          );
          if (!Array.isArray(value.selected))
            throw Error("보관한 교정 선택을 확인하세요.");
          value.selected = [...new Set(value.selected)].filter((id) =>
            value.response.result.changes.some((change) => change.id === id),
          );
          setReview(value);
          setNotice("보관한 교정 검토를 복원했습니다.");
        }
        if (saved.pending) {
          validateCueAiBase(saved.pending.base, api, record.cuesheet.id);
          if (!/^[\w-]{1,100}$/.test(saved.pending.requestId))
            throw Error("보관한 AI 요청을 확인하세요.");
          setPending(saved.pending);
          setNotice("이전 AI 요청의 처리 결과를 확인하세요.");
        }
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
      controller.current?.abort();
    };
  }, [api, key, record.cuesheet.id]);
  useEffect(() => {
    if (!loaded) return;
    void (
      review || pending
        ? writeCueDraft(key, { review, pending })
        : clearCueDraft(key)
    ).catch(() => setError("교정 검토의 브라우저 보관을 확인하세요."));
  }, [key, loaded, review, pending]);
  const connect = useCallback(async () => {
    try {
      const value = await api.request<CueAiConfig>(
        "/ai/config?feature=proofread",
      );
      if (!live.current) return;
      setConfig(value);
      setModel((current) =>
        value.models.some((m) => m.id === current && m.configured)
          ? current
          : value.defaultModelId,
      );
    } catch (cause) {
      if (live.current) setError(cuesheetMessageFor(cause));
    }
  }, [api]);
  useEffect(() => {
    if (open) void connect();
  }, [open, connect]);
  const accept = (response: CueProofreadResponse, request: Pending) => {
    validateCueProofread(response, request.base, request.requestId);
    setReview({
      base: request.base,
      response,
      selected: response.result.changes.map((change) => change.id),
    });
    setPending(null);
    setPage(0);
    setNotice(
      response.result.changes.length
        ? "문구와 사실을 확인한 뒤 적용하세요."
        : "제안된 교정이 없습니다.",
    );
  };
  const start = async () => {
    if (disabled || busy || !loaded || pending || !config?.enabled || !model)
      return;
    const request: Pending = {
      base: structuredClone(record),
      requestId: crypto.randomUUID(),
      modelId: model,
      selection: scope === "all" ? null : selectedId,
    };
    const abort = new AbortController();
    controller.current = abort;
    setError("");
    setNotice("");
    setBusy("generate");
    setPending(request);
    try {
      // Persist the ID before any paid call; reload only queries its receipt.
      await writeCueDraft(key, { review, pending: request });
      if (latest.current.disabled || latest.current.record !== record)
        throw Error("입력과 저장본을 다시 확인하세요.");
      const response = await cueAiPost<CueProofreadResponse>(
        api,
        `/cuesheets/${encodeURIComponent(record.cuesheet.id)}/proofread`,
        {
          requestId: request.requestId,
          modelId: model,
          expectedRevision: record.cuesheet.revision,
          selection: request.selection,
        },
        abort.signal,
      );
      if (!abort.signal.aborted && live.current) accept(response, request);
    } catch (cause) {
      if (live.current)
        setError(
          abort.signal.aborted
            ? "요청을 취소했습니다. 처리 결과를 확인하면 새 요청을 할 수 있습니다."
            : cuesheetMessageFor(cause),
        );
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        if (live.current) setBusy("");
      }
    }
  };
  const check = async () => {
    if (!pending || busy) return;
    setBusy("check");
    setError("");
    try {
      const value = await api.request<{
        status: string;
        result: CueProofreadResponse | null;
      }>(`/ai/executions/${encodeURIComponent(pending.requestId)}`);
      if (!live.current) return;
      if (value.status === "success" && value.result)
        accept(value.result, pending);
      else if (value.status === "pending")
        setNotice("AI가 처리 중입니다. 잠시 후 결과를 다시 확인하세요.");
      else {
        setPending(null);
        setNotice(
          value.status === "unknown"
            ? "접수된 요청이 없습니다. 원문을 유지했습니다."
            : "이전 요청이 종료되었습니다. 원문과 이전 검토를 유지했습니다.",
        );
      }
    } catch (cause) {
      if (live.current) setError(cuesheetMessageFor(cause));
    } finally {
      if (live.current) setBusy("");
    }
  };
  const save = async () => {
    if (!review || disabled || busy || !review.selected.length) return;
    setBusy("apply");
    setError("");
    try {
      if (
        !(await apply(
          review.base,
          review.response.texts,
          review.response.result.changes.filter((change) =>
            review.selected.includes(change.id),
          ),
        ))
      )
        throw Error("저장 결과를 확인하세요. 검토한 교정안은 유지됩니다.");
      setReview(null);
      setOpen(false);
    } catch (cause) {
      if (live.current) setError(cuesheetMessageFor(cause));
    } finally {
      if (live.current) setBusy("");
    }
  };
  const changes = review?.response.result.changes ?? [],
    pages = Math.max(1, Math.ceil(changes.length / 2)),
    at = Math.min(page, pages - 1);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={tr("방송 문구 교정")}
          title={tr("방송 문구 교정")}
          disabled={!loaded}
        >
          <SpellCheck size={17} />
        </Button>
      </DialogTrigger>
      <DialogContent className="connected-cue-proofread">
        <DialogHeader>
          <DialogTitle>{tr("방송 문구 교정")}</DialogTitle>
          <DialogDescription>
            {tr("저장한 문구를 검토하고 선택한 수정안만 적용합니다.")}
          </DialogDescription>
        </DialogHeader>
        <div className="cue-ai-controls">
          <label>
            {tr("교정 범위")}
            <select
              aria-label={tr("교정 범위")}
              value={scope}
              disabled={!!busy || !!pending}
              onChange={(e) => setScope(e.target.value)}
            >
              <option value="selected" disabled={!selectedId}>
                {tr("선택한 섹션·그래픽")}
              </option>
              <option value="all">{tr("큐시트 전체")}</option>
            </select>
          </label>
          <label>
            {tr("교정 모델")}
            <select
              aria-label={tr("교정 모델")}
              value={model}
              disabled={!!busy || !!pending}
              onChange={(e) => setModel(e.target.value)}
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
            size="icon-sm"
            variant="outline"
            aria-label={tr("교정 연결 확인")}
            disabled={!!busy}
            onClick={() => void connect()}
          >
            <RefreshCw size={15} />
          </Button>
        </div>
        {config && !config.enabled && (
          <p role="status">
            {tr("교정 AI가 연결되지 않았습니다. 서버의 AI 설정을 확인하세요.")}
          </p>
        )}
        {disabled && (
          <p role="status">
            {tr("미저장 입력과 진행 중인 저장을 먼저 확인하세요.")}
          </p>
        )}
        {error && (
          <p role="alert" className="connected-cue-error">
            {tr(error)}
          </p>
        )}
        {notice && <p role="status">{tr(notice)}</p>}
        {review && (
          <div className="cue-ai-review">
            <div className="cue-ai-review-heading">
              <strong>
                {tr("교정안 {{value0}}개 · 선택 {{value1}}개", {
                  value0: changes.length,
                  value1: review.selected.length,
                })}
              </strong>
              <span>{aiCostLabel(review.response.usage)}</span>
            </div>
            {changes.slice(at * 2, (at + 1) * 2).map((change) => (
              <article key={change.id} className="cue-ai-change">
                <label>
                  <input
                    type="checkbox"
                    checked={review.selected.includes(change.id)}
                    disabled={!!busy}
                    onChange={(e) =>
                      setReview({
                        ...review,
                        selected: e.target.checked
                          ? [...review.selected, change.id]
                          : review.selected.filter((id) => id !== change.id),
                      })
                    }
                  />
                  {
                    review.response.texts.find((text) => text.id === change.id)
                      ?.label
                  }
                </label>
                <div className="cue-ai-diff">
                  <div>
                    <small>{tr("원문")}</small>
                    <p>{change.before}</p>
                  </div>
                  <div>
                    <small>{tr("수정안")}</small>
                    <p>{change.after}</p>
                  </div>
                </div>
                <small>{change.reason}</small>
              </article>
            ))}
            {pages > 1 && (
              <nav aria-label={tr("교정안 페이지")}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("이전 교정안")}
                  disabled={!at}
                  onClick={() => setPage(at - 1)}
                >
                  <ChevronLeft size={16} />
                </Button>
                <span>
                  {at + 1} / {pages}
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("다음 교정안")}
                  disabled={at + 1 >= pages}
                  onClick={() => setPage(at + 1)}
                >
                  <ChevronRight size={16} />
                </Button>
              </nav>
            )}
          </div>
        )}
        {recovery}
        <DialogFooter>
          {pending && (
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
            <Button
              variant="outline"
              onClick={() => controller.current?.abort()}
            >
              <Square size={14} />
              {tr("요청 취소")}
            </Button>
          ) : (
            <Button
              variant="outline"
              disabled={
                disabled || !!busy || !!pending || !config?.enabled || !model
              }
              onClick={() => void start()}
            >
              <SpellCheck size={16} />
              {tr("교정안 만들기")}
            </Button>
          )}
          <Button
            disabled={disabled || !!busy || !review?.selected.length}
            onClick={() => void save()}
          >
            <Check size={16} />
            {busy === "apply" ? tr("저장 중…") : tr("선택 적용·저장")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
