import { RefreshCw, SpellCheck } from "lucide-react";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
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
import { WorkSettings, WorkSettingsTarget } from "../../shell/WorkSettings";
import { useMock } from "../../state";
import { type AiExecution, aiCostLabel } from "../ai/ai-execution";
import {
  type ProofreadResult,
  validateProofreadRequest,
  validateProofreadResult,
} from "../ai/ai-proofread";
import type { HtmlAiConfig } from "../html-editor/html-ai";
import { validateHtmlAiPreview } from "../html-editor/html-ai-client";
import { htmlUsage } from "../html-editor/html-publication";
import { type Cue, usePrograms } from "../program/program-data";
import { useCueEditing } from "./CueEditing";
import {
  applyCueProofread,
  type CueProofreadText,
  cueProofreadTexts,
} from "./cue-proofread";
import { cueBranch } from "./cue-tree";
import { workPermissions } from "./cue-work";
import "./cue-proofread.css";

type Review = {
  scope: string;
  modelId: string;
  texts: CueProofreadText[];
  result: ProofreadResult | null;
  selected: string[];
  execution: AiExecution | null;
};
const drafts = new Map<string, Review>();
const fresh = (): Review => ({
  scope: "all",
  modelId: "",
  texts: [],
  result: null,
  selected: [],
  execution: null,
});

export function CueProofread({
  cue,
  selectedId,
  hasDrafts,
  onApplied,
}: {
  cue: Cue;
  selectedId: string;
  hasDrafts: () => boolean;
  onApplied: (count: number) => void;
}) {
  useLocale();
  const { workspace, person } = useMock();
  const { open: settingsOpen } = useContext(WorkSettingsTarget);
  const { data } = usePrograms();
  const { commit } = useCueEditing();
  const key = `${workspace.id}:${person.id}:${cue.id}`;
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<Review>(
    () => drafts.get(key) ?? fresh(),
  );
  const [config, setConfig] = useState<HtmlAiConfig | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<"request" | "apply" | "">("");
  const [loading, setLoading] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const connection = useRef<AbortController | null>(null);
  const latest = useRef({ data, cue, commit, hasDrafts, person });
  latest.current = { data, cue, commit, hasDrafts, person };
  useEffect(
    () => () => {
      abort.current?.abort();
      connection.current?.abort();
    },
    [],
  );
  const save = (next: Review) => {
    setReview(next);
    drafts.set(key, next);
  };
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
    setError("");
    try {
      const response = await fetch("/api/ai/config", {
        headers,
        signal: controller.signal,
      });
      const result = await response.json();
      if (
        !response.ok ||
        typeof result.token !== "string" ||
        !Array.isArray(result.models)
      )
        throw new Error(
          result.error ?? "교정 모델 설정을 불러오지 못했습니다.",
        );
      controller.signal.throwIfAborted();
      setConfig(result);
      setReview((current) => {
        const next = {
          ...current,
          modelId: result.models.some(
            (m: { id: string }) => m.id === current.modelId,
          )
            ? current.modelId
            : (result.defaultModelId ?? ""),
        };
        drafts.set(key, next);
        return next;
      });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setConfig(null);
        setError(
          cause instanceof Error ? cause.message : "AI 설정을 확인하세요.",
        );
      }
    } finally {
      if (connection.current === controller) setLoading(false);
    }
  }, [headers, key]);
  useEffect(() => {
    if (settingsOpen && !busy) void connect();
  }, [settingsOpen, busy, connect]);
  const scopeIds =
    review.scope === "all"
      ? undefined
      : cue.sections?.some((s) => s.id === selectedId)
        ? cue.entries.filter((e) => e.sectionId === selectedId).map((e) => e.id)
        : cueBranch(cue.entries, selectedId).map((e) => e.id);
  const texts = cueProofreadTexts(data, cue, scopeIds);
  const selectedModel = config?.models.find((m) => m.id === review.modelId);
  const cancel = () => {
    abort.current?.abort();
    abort.current = null;
    setBusy("");
    setNotice(
      "요청을 취소했습니다. 원문과 이전 검토 결과를 유지합니다. 비용은 제공사 기록에서 확인하세요.",
    );
  };
  const start = async () => {
    setError("");
    setNotice("");
    if (hasDrafts()) {
      setError(
        "저장하지 않은 입력이나 이번만 편집 초안이 있습니다. 먼저 저장하거나 변경을 취소하세요.",
      );
      return;
    }
    if (!config?.enabled || !selectedModel?.configured) {
      setError(
        selectedModel?.reason ??
          "작업별 적용에서 방송 문구 교정을 켜고 모델·키를 연결하세요.",
      );
      return;
    }
    const input = {
      requestId: crypto.randomUUID(),
      modelId: review.modelId,
      texts: texts.map(({ id, label, text, maxLength }) => ({
        id,
        label,
        text,
        maxLength,
      })),
    };
    try {
      validateProofreadRequest(input);
    } catch (cause) {
      setError((cause as Error).message);
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    setBusy("request");
    try {
      const response = await fetch("/api/ai/run", {
        method: "POST",
        signal: controller.signal,
        headers: {
          ...headers,
          "Content-Type": "application/json",
          "X-WebCG-AI-Token": config.token,
        },
        body: JSON.stringify(input),
      });
      const result = await response.json();
      controller.signal.throwIfAborted();
      if (!response.ok) {
        if (result.execution) save({ ...review, execution: result.execution });
        throw new Error(result.error ?? "문구 교정에 실패했습니다.");
      }
      const proposal = validateProofreadResult(input, result.proposal);
      save({
        ...review,
        texts,
        result: proposal,
        selected: [],
        execution: result.execution ?? null,
      });
      setNotice(
        proposal.changes.length
          ? "수정안을 검토하고 적용할 항목을 선택하세요."
          : "수정할 문구를 찾지 못했습니다. AI 검사 결과이며 최종 검토는 필요합니다.",
      );
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "문구 교정에 실패했습니다.",
        );
    } finally {
      if (abort.current === controller) {
        abort.current = null;
        setBusy("");
      }
    }
  };
  const apply = async () => {
    setError("");
    const changes =
      review.result?.changes.filter((c) => review.selected.includes(c.id)) ??
      [];
    const controller = new AbortController();
    abort.current = controller;
    setBusy("apply");
    try {
      const now = latest.current;
      if (now.hasDrafts())
        throw new Error(
          "저장하지 않은 입력이 있습니다. 저장하거나 취소한 뒤 다시 검사하세요.",
        );
      if (!workPermissions(now.cue, now.person).content)
        throw new Error("방송 문구를 수정할 권한이 없습니다.");
      const next = structuredClone(now.cue);
      applyCueProofread(now.data, next, review.texts, changes, now.person.name);
      const changedIds = new Set(
        review.texts
          .filter((t) => changes.some((c) => c.id === t.id))
          .map((t) => t.entryId),
      );
      for (const entry of next.entries.filter(
        (e) => e.ref.kind === "html" && changedIds.has(e.id),
      )) {
        const { doc } = htmlUsage(now.data, entry);
        await validateHtmlAiPreview(
          doc,
          entry.htmlInputs ?? {},
          controller.signal,
        );
      }
      controller.signal.throwIfAborted();
      const current = latest.current;
      if (
        current.hasDrafts() ||
        !current.commit({
          type: "proofread",
          id: selectedId,
          baseline: review.texts,
          changes,
        })
      )
        throw new Error(
          "원문·게시본 또는 편집 권한이 바뀌었습니다. 다시 검사하세요.",
        );
      save({
        ...review,
        result: review.result
          ? {
              ...review.result,
              changes: review.result.changes.filter(
                (c) => !review.selected.includes(c.id),
              ),
            }
          : null,
        selected: [],
      });
      setNotice(
        `${changes.length}개 문구에 적용했습니다. 큐시트의 되돌리기로 복구할 수 있습니다.`,
      );
      onApplied(changes.length);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error
            ? cause.message
            : "교정안을 적용하지 못했습니다.",
        );
    } finally {
      if (abort.current === controller) {
        abort.current = null;
        setBusy("");
      }
    }
  };
  return (
    <>
      <WorkSettings>
        <fieldset className="work-settings-section">
          <legend>{tr("방송 문구 교정 AI")}</legend>
          <label>
            {tr("교정 모델")}
            <select
              aria-label={tr("교정 모델")}
              value={review.modelId}
              disabled={!!busy || loading}
              onChange={(e) => save({ ...review, modelId: e.target.value })}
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
            variant="ghost"
            size="icon"
            aria-label={tr("교정 연결 확인")}
            disabled={!!busy || loading}
            onClick={() => void connect()}
          >
            <RefreshCw size={16} />
          </Button>
          {error && <p role="status">{tr(error)}</p>}
        </fieldset>
      </WorkSettings>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          setOpen(value);
          if (value) {
            void connect();
            setError("");
          } else {
            if (busy) cancel();
            connection.current?.abort();
          }
        }}
      >
        <DialogTrigger asChild>
          <Button variant="outline" size="sm">
            <SpellCheck size={15} />
            {tr("문구 교정")}
          </Button>
        </DialogTrigger>
        <DialogContent className="cue-proofread-dialog">
          <DialogHeader>
            <DialogTitle>{tr("방송 문구 교정")}</DialogTitle>
            <DialogDescription>
              {tr(
                "저장한 방송 입력만 검사합니다. 수정안을 선택해 적용하면 원본·게시본은 유지되고 이번 큐시트만 바뀝니다.",
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="proofread-controls">
            <label>
              {tr("검사 범위")}
              <select
                value={review.scope}
                disabled={!!busy}
                onChange={(e) => save({ ...review, scope: e.target.value })}
              >
                <option value="all">{tr("현재 큐시트 전체")}</option>
                <option value="selected">{tr("선택한 섹션·그래픽")}</option>
              </select>
            </label>
            <p className="muted">
              {selectedModel?.label ??
                tr("작업 설정에서 교정 모델을 확인하세요.")}
            </p>
          </div>
          <div className="proofread-summary">
            <span>
              {tr("텍스트 입력 {{value0}}개 ·{{value1}}{{value2}}자", {
                value0: texts.length,
                value1: " ",
                value2: texts
                  .reduce((sum, t) => sum + t.text.length, 0)
                  .toLocaleString(),
              })}
            </span>
            <Button
              onClick={() => void start()}
              disabled={
                !!busy ||
                loading ||
                !texts.length ||
                !config?.enabled ||
                !selectedModel?.configured
              }
            >
              {tr("AI로 검사")}
            </Button>
          </div>
          {!loading && config && !config.enabled && (
            <p className="muted">
              {tr(
                "방송 문구 교정이 꺼져 있습니다. 관리자에게 작업별 적용 설정을 요청하세요.",
              )}
            </p>
          )}
          {selectedModel && !selectedModel.configured && (
            <p className="muted">{selectedModel.reason}</p>
          )}
          {review.result && (
            <section
              className="proofread-results"
              aria-label={tr("교정안 비교")}
            >
              <div className="proofread-summary">
                <strong>
                  {tr("교정안 {{value0}}개", {
                    value0: review.result.changes.length,
                  })}
                </strong>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!!busy || !review.result.changes.length}
                  onClick={() =>
                    save({
                      ...review,
                      selected:
                        review.selected.length === review.result?.changes.length
                          ? []
                          : (review.result?.changes.map((c) => c.id) ?? []),
                    })
                  }
                >
                  {review.selected.length &&
                  review.selected.length === review.result.changes.length
                    ? tr("선택 해제")
                    : tr("전체 선택")}
                </Button>
              </div>
              {review.result.changes.map((change, index) => (
                <article key={change.id} className="proofread-change">
                  <label className="proofread-choice">
                    <input
                      type="checkbox"
                      disabled={!!busy}
                      checked={review.selected.includes(change.id)}
                      onChange={(e) =>
                        save({
                          ...review,
                          selected: e.target.checked
                            ? [...review.selected, change.id]
                            : review.selected.filter((id) => id !== change.id),
                        })
                      }
                    />
                    <strong>
                      {index + 1}.{" "}
                      {review.texts.find((t) => t.id === change.id)?.label}
                    </strong>
                  </label>
                  <div className="proofread-diff">
                    <div>
                      <small>{tr("원문")}</small>
                      <p>{change.before}</p>
                    </div>
                    <div>
                      <small>{tr("수정안")}</small>
                      <p>{change.after}</p>
                    </div>
                  </div>
                  <p className="muted">{change.reason}</p>
                </article>
              ))}
            </section>
          )}
          {review.execution && (
            <p className="proofread-usage">
              {tr(
                "최근 확인된 호출 · {{value0}} · 입력{{value1}}{{value2}} / 출력{{value3}}{{value4}} 토큰 ·{{value5}}{{value6}}{{value7}}",
                {
                  value0: review.execution.model,
                  value1: " ",
                  value2: review.execution.usage.inputTokens ?? tr("미확인"),
                  value3: " ",
                  value4: review.execution.usage.outputTokens ?? tr("미확인"),
                  value5: " ",
                  value6: aiCostLabel(review.execution.usage),
                  value7:
                    review.execution.status !== "success"
                      ? tr(" · 실패한 호출")
                      : "",
                },
              )}
            </p>
          )}
          {(busy || loading || notice) && (
            <p role="status">
              {loading
                ? tr("모델 설정을 불러오는 중입니다.")
                : busy === "request"
                  ? tr("방송 문구를 검사하고 있습니다. 원문은 유지됩니다.")
                  : busy === "apply"
                    ? tr("입력과 HTML 실행을 검사하고 있습니다.")
                    : notice}
            </p>
          )}
          {error && <p role="alert">{tr(error)}</p>}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                if (busy) cancel();
                else setOpen(false);
              }}
            >
              {busy ? tr("요청 취소") : tr("닫기")}
            </Button>
            <Button
              disabled={!!busy || !review.selected.length}
              onClick={() => void apply()}
            >
              {tr("선택 {{value0}}개 적용", { value0: review.selected.length })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
