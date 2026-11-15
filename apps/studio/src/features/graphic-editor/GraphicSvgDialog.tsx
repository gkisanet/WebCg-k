import {
  aiSvgResponseSchema,
  normalizeSvg,
  type SvgImageSource,
  type SvgVector,
  svgDataUrl,
  svgTarget,
} from "@webcg/contracts";
import {
  Download,
  Expand,
  Grid2X2,
  LoaderCircle,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { useWorkPreference } from "../../connected/shell/use-work-preference";
import { preferredAiModel } from "../../connected/shell/work-preferences";
import { tr, useLocale } from "../../i18n";
import { createGrid, type GridDocument, gridLayout } from "../grid/grid-model";
import { GraphicArtwork } from "./GraphicArtwork";
import type { GraphicDocument, GraphicElement } from "./graphic-document";
import {
  newSvgDraft,
  type SvgAiConfig,
  type SvgAiTransport,
  type SvgDraft,
  svgDrafts,
  svgElement,
  svgLayout,
  svgSettings,
} from "./graphic-svg";
import "./graphic-svg.css";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  cacheKey: string;
  graphicId: string;
  revision: string;
  document: GraphicDocument;
  editable: boolean;
  grids: { id: string; title: string; grid: GridDocument }[];
  guideId: string;
  transport?: SvgAiTransport;
  target?: GraphicElement;
  onApply: (
    vector: SvgImageSource,
    source: string,
    baseRevision: string,
  ) => void;
};
function downloadSvg(svg: string) {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "graphic.svg";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function GraphicSvgDialog(props: Props) {
  useLocale();
  const {
    open,
    onOpenChange,
    cacheKey,
    document: doc,
    graphicId,
    revision,
    editable,
    grids,
    guideId,
    transport,
    target: edited,
  } = props;
  const uid = useId(),
    promptId = `${uid}-prompt`;
  const [draft, setDraft] = useState<SvgDraft>(() => {
    const cached = svgDrafts.get(cacheKey);
    if (cached) {
      const restored = structuredClone(cached);
      if (!edited)
        restored.layout.output = { width: doc.width, height: doc.height };
      return restored;
    }
    const next = newSvgDraft(doc),
      vector = edited?.vector;
    if (vector) {
      const layout =
        "layout" in vector
          ? vector.layout
          : {
              ...next.layout,
              selectedIds: gridLayout(next.layout.grid.root).areas.map(
                (area) => area.node.id,
              ),
            };
      return {
        ...next,
        layout: structuredClone(layout),
        prompt: "",
        candidate: {
          vector: structuredClone(vector),
          baseRevision: revision,
          settings: svgSettings({ ...next, layout }),
          reply: "현재 SVG입니다. 바꿀 내용을 입력하세요.",
          requestId: crypto.randomUUID(),
        },
      };
    }
    const grid = grids.find((entry) => entry.id === guideId);
    return grid ? { ...next, layout: svgLayout(grid.grid, doc, grid) } : next;
  });
  const aiPreferences = useWorkPreference("ai");
  const preferredModel = useRef(aiPreferences.value.svgModel);
  preferredModel.current = aiPreferences.value.svgModel;
  const [config, setConfig] = useState<SvgAiConfig | null>(null),
    [configAttempt, setConfigAttempt] = useState(0);
  const [configLoading, setConfigLoading] = useState(false),
    [configError, setConfigError] = useState("");
  const configGeneration = useRef(configAttempt);
  configGeneration.current = configAttempt;
  const [phase, setPhase] = useState<"" | "generate" | "check" | "register">(
    "",
  );
  const [error, setError] = useState(""),
    [view, setView] = useState<"composition" | "region">("composition");
  const controller = useRef<AbortController | null>(null),
    latest = useRef(props);
  latest.current = props;
  const currentDraft = useRef(draft);
  currentDraft.current = draft;
  useEffect(() => {
    svgDrafts.set(cacheKey, structuredClone(draft));
  }, [cacheKey, draft]);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (!open) {
      controller.current?.abort();
      setPhase("");
      return;
    }
    const abort = new AbortController();
    setConfig(null);
    setConfigError("");
    if (!transport) {
      setConfigError("SVG 생성 연결을 사용할 수 없습니다.");
      return;
    }
    setConfigLoading(true);
    void transport
      .config(abort.signal)
      .then((value) => {
        if (abort.signal.aborted || configGeneration.current !== configAttempt)
          return;
        setConfig(value);
        setDraft((current) => ({
          ...current,
          modelId: value.models.some(
            (model) => model.id === current.modelId && model.configured,
          )
            ? current.modelId
            : preferredAiModel(value, preferredModel.current),
        }));
      })
      .catch((reason) => {
        if (!abort.signal.aborted)
          setConfigError(
            reason instanceof Error
              ? reason.message
              : "AI 설정을 불러오지 못했습니다.",
          );
      })
      .finally(() => {
        if (!abort.signal.aborted) setConfigLoading(false);
      });
    return () => abort.abort();
  }, [open, transport, configAttempt]);
  let region: ReturnType<typeof svgTarget> | null = null,
    regionError = "";
  try {
    region = svgTarget(draft.layout);
  } catch (reason) {
    regionError =
      reason instanceof Error ? reason.message : "제작 영역을 선택하세요.";
  }
  const size = edited
    ? { width: Math.round(edited.width), height: Math.round(edited.height) }
    : region;
  const candidate = draft.candidate,
    settings = svgSettings(draft);
  const stale =
    !!candidate &&
    (candidate.baseRevision !== revision || candidate.settings !== settings);
  const busy = !!phase;
  const ready =
    editable &&
    !busy &&
    !!transport &&
    !!config?.enabled &&
    !!draft.modelId &&
    !!size &&
    !regionError &&
    !!draft.prompt.trim();
  const patch = (value: Partial<SvgDraft>) => {
    setDraft((current) => ({ ...current, ...value }));
    setError("");
  };
  const generate = async () => {
    if (!ready || !transport || !size || controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    const base = structuredClone(draft),
      baseRevision = revision;
    const requestId = crypto.randomUUID();
    setPhase("generate");
    setError("");
    try {
      const response = aiSvgResponseSchema.parse(
        await transport.generate(
          {
            requestId,
            modelId: base.modelId,
            graphicId,
            baseRevision,
            request: base.prompt,
            layout: base.layout,
            color: base.color,
            background: base.background,
            padding: base.padding,
            currentSvg: base.candidate?.vector.svg ?? null,
            ...(edited ? { targetSize: size } : {}),
          },
          abort.signal,
        ),
      );
      abort.signal.throwIfAborted();
      setPhase("check");
      if (
        response.requestId !== requestId ||
        response.baseRevision !== baseRevision
      )
        throw Error("다른 요청의 SVG 응답입니다. 현재 시안을 유지합니다.");
      const normalized = normalizeSvg(response.svg, size);
      const vector: SvgVector = {
        kind: "svg",
        version: 1,
        ...normalized,
        layout: base.layout,
        prompt: base.prompt,
        model: response.model,
      };
      setDraft((current) => ({
        ...current,
        candidate: {
          vector,
          baseRevision,
          settings: svgSettings(base),
          reply: response.reply,
          requestId,
        },
      }));
    } catch (reason) {
      if (!abort.signal.aborted)
        setError(
          reason instanceof Error
            ? reason.message
            : "SVG 생성에 실패했습니다. 요청과 이전 시안을 유지합니다.",
        );
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        setPhase("");
      }
    }
  };
  const insert = async () => {
    if (!candidate || stale || !editable || !transport || controller.current)
      return;
    const abort = new AbortController();
    controller.current = abort;
    setPhase("register");
    setError("");
    try {
      const source =
        "layout" in candidate.vector
          ? await transport.register(
              candidate.vector,
              candidate.requestId,
              abort.signal,
            )
          : edited?.source;
      if (source === undefined) throw Error("수정할 SVG 원본을 확인하세요.");
      abort.signal.throwIfAborted();
      if (
        !latest.current.open ||
        !latest.current.editable ||
        latest.current.revision !== candidate.baseRevision ||
        svgSettings(currentDraft.current) !== candidate.settings
      )
        throw Error(
          "제작 조건이 변경되었습니다. 현재 조건으로 다시 생성하세요.",
        );
      latest.current.onApply(candidate.vector, source, candidate.baseRevision);
      latest.current.onOpenChange(false);
    } catch (reason) {
      if (!abort.signal.aborted)
        setError(
          reason instanceof Error
            ? reason.message
            : "SVG 삽입에 실패했습니다. 같은 시안으로 다시 시도하세요.",
        );
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        setPhase("");
      }
    }
  };
  const preview = useMemo(() => {
    if (!candidate) return doc;
    const node = edited
      ? { ...edited, vector: candidate.vector }
      : "layout" in candidate.vector
        ? svgElement(candidate.vector, "")
        : undefined;
    if (!node) return doc;
    return {
      ...doc,
      elements: edited
        ? doc.elements.map((entry) => (entry.id === edited.id ? node : entry))
        : [...doc.elements, node],
    };
  }, [doc, candidate, edited]);
  const cells = gridLayout(draft.layout.grid.root).areas;
  const status =
    phase === "generate"
      ? "SVG 생성 중"
      : phase === "check"
        ? "SVG 검사 중"
        : phase === "register"
          ? "SVG 자산 등록 중"
          : candidate
            ? "미리보기 준비 완료"
            : "제작 영역과 요청을 입력하세요";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="gs-dialog"
        onKeyDown={(event) => {
          if (
            (event.ctrlKey || event.metaKey) &&
            ["s", "z", "d", "a"].includes(event.key.toLowerCase())
          ) {
            event.stopPropagation();
            const typing = (event.target as HTMLElement).closest(
              "input,textarea,select,[contenteditable=true]",
            );
            if (!typing || ["s", "d"].includes(event.key.toLowerCase()))
              event.preventDefault();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            <Sparkles size={19} aria-hidden="true" />
            {edited ? tr("AI로 SVG 수정") : tr("AI SVG 만들기")}
          </DialogTitle>
          <DialogDescription>
            {tr("제작 영역에 맞는 SVG 시안을 만듭니다.")}
          </DialogDescription>
          {transport?.reference && (
            <span className="gs-reference">
              {tr("목업 · 예시 생성 · 실제 AI 미연결")}
            </span>
          )}
        </DialogHeader>
        <div className="gs-body">
          <div className="gs-controls">
            <section aria-label={tr("SVG 제작 영역")} className="gs-section">
              <h3>
                <Grid2X2 size={15} aria-hidden="true" />
                {tr("제작 영역")}
              </h3>
              {!edited && (
                <>
                  <label htmlFor={`${uid}-grid`}>{tr("그리드")}</label>
                  <select
                    id={`${uid}-grid`}
                    value={draft.layout.sourceId ?? ""}
                    disabled={!editable || phase === "register"}
                    onChange={(event) => {
                      const grid = grids.find(
                        (entry) => entry.id === event.target.value,
                      );
                      patch({
                        layout: grid
                          ? svgLayout(grid.grid, doc, grid)
                          : svgLayout(
                              createGrid("empty", doc.width, doc.height),
                              doc,
                            ),
                      });
                    }}
                  >
                    <option value="">{tr("전체 화면")}</option>
                    {draft.layout.sourceId &&
                      !grids.some(
                        (grid) => grid.id === draft.layout.sourceId,
                      ) && (
                        <option value={draft.layout.sourceId}>
                          {tr("{{value0}} · 보관한 영역", {
                            value0: draft.layout.sourceTitle,
                          })}
                        </option>
                      )}
                    {grids.map((grid) => (
                      <option key={grid.id} value={grid.id}>
                        {grid.title}
                      </option>
                    ))}
                  </select>
                  <div
                    className="gs-grid"
                    style={{
                      aspectRatio: `${draft.layout.grid.width}/${draft.layout.grid.height}`,
                    }}
                  >
                    {cells.map((area) => (
                      <button
                        type="button"
                        key={area.node.id}
                        className="gs-cell"
                        aria-label={tr("SVG 영역 선택: {{value0}}", {
                          value0: area.node.name,
                        })}
                        aria-pressed={draft.layout.selectedIds.includes(
                          area.node.id,
                        )}
                        disabled={!editable || phase === "register"}
                        style={{
                          left: `${area.x * 100}%`,
                          top: `${area.y * 100}%`,
                          width: `${area.width * 100}%`,
                          height: `${area.height * 100}%`,
                        }}
                        onClick={() =>
                          patch({
                            layout: {
                              ...draft.layout,
                              selectedIds: draft.layout.selectedIds.includes(
                                area.node.id,
                              )
                                ? draft.layout.selectedIds.filter(
                                    (id) => id !== area.node.id,
                                  )
                                : [...draft.layout.selectedIds, area.node.id],
                            },
                          })
                        }
                      >
                        <span>{area.node.name}</span>
                      </button>
                    ))}
                  </div>
                  <details className="gs-cell-list">
                    <summary>
                      {tr("영역 이름으로 선택 · {{value0}}개", {
                        value0: draft.layout.selectedIds.length,
                      })}
                    </summary>
                    {cells.map((area) => (
                      <label key={area.node.id}>
                        <input
                          type="checkbox"
                          checked={draft.layout.selectedIds.includes(
                            area.node.id,
                          )}
                          disabled={!editable || phase === "register"}
                          onChange={(event) =>
                            patch({
                              layout: {
                                ...draft.layout,
                                selectedIds: event.target.checked
                                  ? [...draft.layout.selectedIds, area.node.id]
                                  : draft.layout.selectedIds.filter(
                                      (id) => id !== area.node.id,
                                    ),
                              },
                            })
                          }
                        />
                        {area.node.name}
                      </label>
                    ))}
                  </details>
                </>
              )}
              <p className={regionError ? "gs-issue" : "gs-region-label"}>
                {edited
                  ? edited.name
                  : (region?.label ?? tr("제작할 영역을 선택하세요"))}
                {size && (
                  <strong>
                    {size.width} × {size.height}px
                  </strong>
                )}
              </p>
              {regionError && draft.layout.selectedIds.length > 0 && (
                <p className="gs-issue">{regionError}</p>
              )}
            </section>
            <section className="gs-section" aria-label={tr("SVG 생성 요청")}>
              <label htmlFor={promptId}>{tr("만들고 싶은 그래픽")}</label>
              <textarea
                id={promptId}
                rows={4}
                maxLength={8000}
                disabled={!editable || phase === "register"}
                placeholder={
                  edited
                    ? tr("강조선을 더 얇게, 나머지 구도는 유지해줘")
                    : tr("남색 하단 자막 배경, 왼쪽 청록 강조선, 글자 없음")
                }
                value={draft.prompt}
                onChange={(event) => patch({ prompt: event.target.value })}
              />
              <p className="gs-help">{tr("배경·장식·배지용 SVG")}</p>
              <div className="gs-options">
                <label htmlFor={`${uid}-color`}>
                  {tr("주 색상")}
                  <input
                    id={`${uid}-color`}
                    type="color"
                    value={draft.color}
                    disabled={!editable || phase === "register"}
                    onChange={(event) => patch({ color: event.target.value })}
                  />
                </label>
                <label htmlFor={`${uid}-bg`}>
                  {tr("배경")}
                  <select
                    id={`${uid}-bg`}
                    value={draft.background}
                    disabled={!editable || phase === "register"}
                    onChange={(event) =>
                      patch({
                        background: event.target
                          .value as SvgDraft["background"],
                      })
                    }
                  >
                    <option value="transparent">{tr("투명")}</option>
                    <option value="solid">{tr("색상 채움")}</option>
                  </select>
                </label>
              </div>
              <details>
                <summary>{tr("상세 설정")}</summary>
                <label htmlFor={`${uid}-padding`}>{tr("내부 여백 (%)")}</label>
                <input
                  id={`${uid}-padding`}
                  type="number"
                  min={0}
                  max={30}
                  value={draft.padding}
                  disabled={!editable || phase === "register"}
                  onChange={(event) => {
                    const padding = Number(event.target.value);
                    if (
                      Number.isFinite(padding) &&
                      padding >= 0 &&
                      padding <= 30
                    )
                      patch({ padding });
                  }}
                />
              </details>
              <label htmlFor={`${uid}-model`}>{tr("AI 모델")}</label>
              <select
                id={`${uid}-model`}
                value={draft.modelId}
                disabled={configLoading || !editable || busy}
                onChange={(event) => patch({ modelId: event.target.value })}
              >
                <option value="">
                  {configLoading
                    ? tr("설정 확인 중")
                    : tr("사용 가능한 모델을 선택하세요")}
                </option>
                {config?.models.map((model) => (
                  <option
                    key={model.id}
                    value={model.id}
                    disabled={!model.configured}
                  >
                    {model.label}
                    {!model.configured ? tr(" · 설정 필요") : ""}
                  </option>
                ))}
              </select>
              {configError && (
                <p className="gs-issue">
                  {configError}{" "}
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => setConfigAttempt((n) => n + 1)}
                  >
                    {tr("다시 확인")}
                  </Button>
                </p>
              )}
              {config && !config.enabled && (
                <p className="gs-issue">
                  {tr(
                    "SVG 작업이 꺼져 있거나 모델·API 키가 설정되지 않았습니다. AI 설정에서 연결하세요.",
                  )}
                </p>
              )}
              <Button
                className="gs-generate"
                disabled={!ready}
                onClick={() => void generate()}
              >
                {busy ? (
                  <LoaderCircle
                    size={16}
                    className="gs-spin"
                    aria-hidden="true"
                  />
                ) : candidate ? (
                  <RefreshCw size={16} aria-hidden="true" />
                ) : (
                  <Sparkles size={16} aria-hidden="true" />
                )}
                {candidate ? tr("수정 요청으로 생성") : tr("SVG 생성")}
              </Button>
              {phase === "generate" && (
                <Button
                  variant="outline"
                  onClick={() => {
                    controller.current?.abort();
                    controller.current = null;
                    setPhase("");
                    setError(
                      "생성을 취소했습니다. 이전 시안과 요청을 유지합니다.",
                    );
                  }}
                >
                  {tr("생성 취소")}
                </Button>
              )}
            </section>
          </div>
          <section className="gs-preview" aria-label={tr("SVG 시안 미리보기")}>
            <div className="gs-preview-heading">
              <span role="status" aria-live="polite">
                {status}
              </span>
              <fieldset aria-label={tr("SVG 미리보기 방식")}>
                <Button
                  variant={view === "composition" ? "secondary" : "ghost"}
                  size="sm"
                  aria-pressed={view === "composition"}
                  onClick={() => setView("composition")}
                >
                  {tr("전체 배치")}
                </Button>
                <Button
                  variant={view === "region" ? "secondary" : "ghost"}
                  size="sm"
                  aria-pressed={view === "region"}
                  onClick={() => setView("region")}
                >
                  <Expand size={14} aria-hidden="true" />
                  {tr("영역 확대")}
                </Button>
              </fieldset>
            </div>
            <div className="gs-preview-stage">
              {candidate ? (
                view === "composition" ? (
                  <GraphicArtwork document={preview} title={tr("SVG 합성")} />
                ) : (
                  <img
                    src={svgDataUrl(candidate.vector.svg)}
                    alt={tr("선택 영역 SVG 시안")}
                  />
                )
              ) : (
                <div className="gs-empty">
                  <Sparkles size={30} aria-hidden="true" />
                  <strong>{tr("선택한 공간에 맞춰 제작합니다")}</strong>
                  <span>
                    {tr("SVG를 생성하면 이곳에서 배치를 확인할 수 있습니다.")}
                  </span>
                </div>
              )}
            </div>
            {candidate && (
              <div className="gs-reply">
                <p>{candidate.reply}</p>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => downloadSvg(candidate.vector.svg)}
                >
                  <Download size={14} aria-hidden="true" />
                  {tr("SVG 다운로드")}
                </Button>
              </div>
            )}
            {stale && (
              <p className="gs-issue" role="status">
                {tr(
                  "원본 또는 제작 조건이 변경된 시안입니다. 현재 조건으로 다시 생성하세요.",
                )}
              </p>
            )}
            {error && (
              <p className="gs-issue" role="alert">
                {tr(error)}
              </p>
            )}
          </section>
        </div>
        <DialogFooter>
          <span className="gs-footer-note">
            {tr("삽입 전까지 원본은 유지됩니다.")}
          </span>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tr("취소")}
          </Button>
          <Button
            disabled={!candidate || stale || !editable || busy || !transport}
            onClick={() => void insert()}
          >
            {phase === "register" && (
              <LoaderCircle size={15} className="gs-spin" aria-hidden="true" />
            )}
            {edited ? tr("SVG 교체 적용") : tr("SVG 삽입")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
