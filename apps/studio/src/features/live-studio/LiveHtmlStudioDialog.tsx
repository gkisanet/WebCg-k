import {
  applyLiveHtmlPatch,
  buildLiveHtmlMcpPrompt,
  defaultMotionStyleForKind,
  LIVE_HTML_MOTION_STYLES,
  type LiveCameraPreset,
  type LiveCustomLayout,
  type LiveHtmlDocument,
  type LiveHtmlMotionStyle,
  type LiveHtmlSource,
  type LiveQueueItem,
  type LiveStyleTheme,
  resolveLiveCameraLayout,
  synthesizeLiveHtmlDocument,
} from "@webcg/contracts";
import {
  BookmarkPlus,
  Check,
  Code2,
  Copy,
  Download,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Wand2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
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
import { LiveHtmlSandboxLayer } from "./LiveHtmlSandboxLayer";

export type LiveHtmlGenerateParams = {
  item: LiveQueueItem;
  baseDocument: LiveHtmlDocument;
  cameraPreset: LiveCameraPreset;
  styleTheme: LiveStyleTheme;
  styleBrief: string;
  motionStyle: LiveHtmlMotionStyle;
  instruction: string;
};

export function LiveHtmlStudioDialog({
  open,
  onOpenChange,
  item,
  cameraPreset,
  customLayout,
  styleTheme,
  styleBrief,
  serverHtmlAiAvailable,
  onServerGenerateHtml,
  onSaveToLibrary,
  onApply,
  onClearHtml,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  item: LiveQueueItem | null;
  cameraPreset: LiveCameraPreset;
  customLayout?: LiveCustomLayout | null;
  styleTheme: LiveStyleTheme;
  styleBrief: string;
  serverHtmlAiAvailable?: boolean;
  onServerGenerateHtml?: (
    params: LiveHtmlGenerateParams,
  ) => Promise<{ document: LiveHtmlDocument; reply?: string } | null>;
  onSaveToLibrary?: (
    item: LiveQueueItem,
    document: LiveHtmlDocument,
  ) => Promise<void> | void;
  onApply: (
    itemId: string,
    document: LiveHtmlDocument,
    style: LiveHtmlMotionStyle,
    source: LiveHtmlSource,
  ) => void;
  onClearHtml: (itemId: string) => void;
}) {
  useLocale();
  const [tab, setTab] = useState<"generate" | "mcp">("generate");
  const [motionStyle, setMotionStyle] =
    useState<LiveHtmlMotionStyle>("kinetic-wipe");
  const [instruction, setInstruction] = useState("");
  const [draftDoc, setDraftDoc] = useState<LiveHtmlDocument | null>(null);
  const [source, setSource] = useState<LiveHtmlSource>("synthesized");
  const [previewAction, setPreviewAction] = useState<"show" | "settle" | "out">(
    "show",
  );
  const [playTrigger, setPlayTrigger] = useState(0);
  const [generating, setGenerating] = useState(false);
  const [savingLibrary, setSavingLibrary] = useState(false);
  const [runtimeError, setRuntimeError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [mcpJson, setMcpJson] = useState("");
  const [mcpError, setMcpError] = useState("");
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  // 모달이 열릴 때 대상 큐 항목의 기존 HTML 그래픽 또는 즉석 합성 초안을 준비합니다.
  useEffect(() => {
    if (!open || !item) return;
    const initialStyle = item.htmlStyle ?? defaultMotionStyleForKind(item.kind);
    setMotionStyle(initialStyle);
    setInstruction("");
    setMcpJson("");
    setMcpError("");
    setRuntimeError("");
    setStatusMessage("");
    setTab("generate");
    setPreviewAction("show");
    setPlayTrigger((n) => n + 1);
    if (item.htmlGraphic) {
      setDraftDoc(item.htmlGraphic);
      setSource(item.htmlSource ?? "synthesized");
    } else {
      setDraftDoc(
        synthesizeLiveHtmlDocument({
          cameraPreset,
          customLayout,
          zone: item.zone,
          kind: item.kind,
          styleTheme,
          motionStyle: initialStyle,
          headline: item.headline,
          subtext: item.subtext,
          author: item.author,
          badge: item.badge,
        }),
      );
      setSource("synthesized");
    }
  }, [cameraPreset, customLayout, item, open, styleTheme]);

  const mcpPrompt = useMemo(() => {
    if (!item) return "";
    return buildLiveHtmlMcpPrompt({
      cameraPreset,
      customLayout,
      zone: item.zone,
      styleTheme,
      styleBrief,
      instruction,
      headline: item.headline,
      subtext: item.subtext,
      author: item.author,
      badge: item.badge,
    });
  }, [cameraPreset, customLayout, instruction, item, styleBrief, styleTheme]);

  if (!item) return null;

  const presetSpec = resolveLiveCameraLayout(cameraPreset, customLayout);
  const zoneSpec =
    presetSpec.zones.find((z) => z.zone === item.zone) ?? presetSpec.zones[0];
  const codeKb = draftDoc
    ? (
        (draftDoc.html.length + draftDoc.css.length + draftDoc.js.length) /
        1024
      ).toFixed(1)
    : "0.0";

  const rebuildLocal = (nextStyle: LiveHtmlMotionStyle) => {
    setMotionStyle(nextStyle);
    const next = synthesizeLiveHtmlDocument({
      cameraPreset,
      customLayout,
      zone: item.zone,
      kind: item.kind,
      styleTheme,
      motionStyle: nextStyle,
      headline: item.headline,
      subtext: item.subtext,
      author: item.author,
      badge: item.badge,
    });
    setDraftDoc(next);
    setSource("synthesized");
    setRuntimeError("");
    setStatusMessage("");
    setPreviewAction("show");
    setPlayTrigger((n) => n + 1);
  };

  const handleGenerate = async () => {
    const base =
      draftDoc ??
      synthesizeLiveHtmlDocument({
        cameraPreset,
        customLayout,
        zone: item.zone,
        kind: item.kind,
        styleTheme,
        motionStyle,
        headline: item.headline,
        subtext: item.subtext,
        author: item.author,
        badge: item.badge,
      });

    if (serverHtmlAiAvailable && onServerGenerateHtml) {
      setGenerating(true);
      setRuntimeError("");
      setStatusMessage("");
      try {
        const result = await onServerGenerateHtml({
          item,
          baseDocument: base,
          cameraPreset,
          styleTheme,
          styleBrief,
          motionStyle,
          instruction,
        });
        if (result?.document) {
          setDraftDoc(result.document);
          setSource("server-ai");
          setPreviewAction("show");
          setPlayTrigger((n) => n + 1);
          setStatusMessage(
            result.reply?.trim() ||
              tr("서버 HTML AI로 맞춤형 모션 그래픽을 생성했습니다."),
          );
          return;
        }
      } catch {
        // 서버 HTML AI 오류 시 로컬 모션 합성기로 안전 폴백합니다.
      } finally {
        setGenerating(false);
      }
    }

    rebuildLocal(motionStyle);
    setStatusMessage(
      tr("카메라 안전 영역에 맞춘 방송 HTML 모션 그래픽을 즉시 합성했습니다."),
    );
  };

  const handleApplyMcpPatch = () => {
    setMcpError("");
    if (!draftDoc) return;
    const trimmed = mcpJson.trim();
    if (!trimmed) {
      setMcpError(tr("외부 AI가 생성한 HTML 패치 JSON을 붙여넣어 주세요."));
      return;
    }
    const unwrapped = trimmed
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
    try {
      const parsed: unknown = JSON.parse(unwrapped);
      const next = applyLiveHtmlPatch(draftDoc, parsed);
      setDraftDoc(next);
      setSource("mcp");
      setRuntimeError("");
      setPreviewAction("show");
      setPlayTrigger((n) => n + 1);
      setStatusMessage(
        tr("외부 AI/MCP HTML 모션 패치를 보안 검사 후 적용했습니다."),
      );
    } catch (cause) {
      setMcpError(
        cause instanceof Error && /보안상|허용|비어|초과/.test(cause.message)
          ? cause.message
          : tr(
              '패치 JSON 형식 또는 보안 규칙을 확인하세요. { "html", "css", "js" } 구조이며 외부 URL·script 태그는 차단됩니다.',
            ),
      );
    }
  };

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(mcpPrompt);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      setCopiedPrompt(false);
    }
  };

  const handleSaveLibrary = async () => {
    if (!draftDoc || !onSaveToLibrary) return;
    setSavingLibrary(true);
    setRuntimeError("");
    try {
      await onSaveToLibrary(item, draftDoc);
      setStatusMessage(
        tr(
          "HTML 그래픽 라이브러리에 저장했습니다. HTML 에디터에서 세부 수정도 가능합니다.",
        ),
      );
    } catch (cause) {
      setRuntimeError(
        cause instanceof Error
          ? cause.message
          : tr("HTML 라이브러리에 저장하지 못했습니다."),
      );
    } finally {
      setSavingLibrary(false);
    }
  };

  const sourceLabel =
    source === "server-ai"
      ? tr("서버 HTML AI")
      : source === "mcp"
        ? tr("외부 MCP 패치")
        : tr("로컬 모션 합성");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="ls-dialog ls-dialog-html">
        <DialogHeader>
          <DialogTitle>
            <Wand2 size={16} aria-hidden="true" />
            {tr("AI 동적 HTML 모션 스튜디오")}
          </DialogTitle>
          <DialogDescription>
            {tr(
              "현재 카메라 구도의 안전 영역({{value0}}) 안에서만 움직이는 맞춤형 HTML/WAAPI 모션 그래픽을 생성·검증하고 OBS 출력에 바로 적용합니다.",
              { value0: tr(zoneSpec?.label ?? item.zone) },
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="ls-html-workbench">
          {/* Left Pane: Live Sandboxed 16:9 Preview Stage */}
          <section
            className="ls-html-preview-pane"
            aria-label={tr("HTML 모션 실시간 미리보기")}
          >
            <div className="ls-html-stage-head">
              <strong>{item.headline}</strong>
              <span className="ls-html-meta-pill">
                {sourceLabel} · {codeKb} KB
              </span>
            </div>

            <div className="ls-html-stage">
              {zoneSpec && (
                <div
                  className="ls-zone-guide"
                  data-active="true"
                  aria-hidden="true"
                  style={{
                    left: `${zoneSpec.x * 100}%`,
                    top: `${zoneSpec.y * 100}%`,
                    width: `${zoneSpec.width * 100}%`,
                    height: `${zoneSpec.height * 100}%`,
                  }}
                >
                  <span>{tr(zoneSpec.label)}</span>
                </div>
              )}
              {draftDoc && (
                <LiveHtmlSandboxLayer
                  document={draftDoc}
                  action={previewAction}
                  playTrigger={playTrigger}
                  onError={setRuntimeError}
                />
              )}
            </div>

            <div className="ls-html-preview-controls">
              <Button
                type="button"
                size="xs"
                onClick={() => {
                  setPreviewAction("show");
                  setPlayTrigger((n) => n + 1);
                }}
              >
                <Play size={12} aria-hidden="true" />
                {tr("IN 모션 재생")}
              </Button>
              <Button
                type="button"
                variant="quiet"
                size="xs"
                onClick={() => setPreviewAction("out")}
              >
                <Square size={11} aria-hidden="true" />
                {tr("OUT 모션")}
              </Button>
              <Button
                type="button"
                variant="quiet"
                size="xs"
                onClick={() => setPreviewAction("settle")}
              >
                <RotateCcw size={12} aria-hidden="true" />
                {tr("즉시 상태")}
              </Button>
            </div>

            {statusMessage && (
              <p className="ls-notice-bar" role="status">
                {statusMessage}
              </p>
            )}
            {runtimeError && (
              <p className="ls-alert" role="alert">
                {runtimeError}
              </p>
            )}
          </section>

          {/* Right Pane: AI Synthesizer & External MCP Patch Controls */}
          <section
            className="ls-html-controls-pane"
            aria-label={tr("HTML 모션 생성 도구")}
          >
            <fieldset
              className="ls-html-tabs"
              aria-label={tr("생성 방식 선택")}
            >
              <button
                type="button"
                className="ls-feed-tab"
                aria-pressed={tab === "generate"}
                onClick={() => setTab("generate")}
              >
                <Sparkles size={12} aria-hidden="true" />
                <span>{tr("AI 모션 생성")}</span>
              </button>
              <button
                type="button"
                className="ls-feed-tab"
                aria-pressed={tab === "mcp"}
                onClick={() => setTab("mcp")}
              >
                <Code2 size={12} aria-hidden="true" />
                <span>{tr("외부 AI · MCP 패치")}</span>
              </button>
            </fieldset>

            {tab === "generate" ? (
              <div className="ls-html-panel-body">
                <fieldset
                  className="ls-fieldset"
                  aria-label={tr("방송 모션 스타일")}
                >
                  <legend>{tr("방송 모션 스타일")}</legend>
                  <div className="ls-motion-style-grid">
                    {(
                      Object.keys(
                        LIVE_HTML_MOTION_STYLES,
                      ) as LiveHtmlMotionStyle[]
                    ).map((id) => {
                      const spec = LIVE_HTML_MOTION_STYLES[id];
                      return (
                        <button
                          key={id}
                          type="button"
                          className="ls-preset-card"
                          aria-pressed={motionStyle === id}
                          onClick={() => rebuildLocal(id)}
                        >
                          <strong>{tr(spec.name)}</strong>
                          <small>{tr(spec.description)}</small>
                        </button>
                      );
                    })}
                  </div>
                </fieldset>

                <label className="ls-field-label" htmlFor="ls-html-instruction">
                  <span>{tr("AI 연출 지시 (선택)")}</span>
                  <Input
                    id="ls-html-instruction"
                    maxLength={400}
                    placeholder={tr(
                      "예: 뉴스 속보처럼 강렬한 스윕과 강조 숫자 바 연출",
                    )}
                    value={instruction}
                    onChange={(e) => setInstruction(e.target.value)}
                  />
                  <small className="ls-muted">
                    {serverHtmlAiAvailable
                      ? tr(
                          "연결된 서버 HTML AI(/ai/html/generate)로 맞춤형 코드를 생성하며, 장애 시 로컬 모션 엔진으로 자동 폴백합니다.",
                        )
                      : tr(
                          "API 키 없이도 즉시 4종 방송 WAAPI 모션을 생성합니다. 외부 LLM 결과는 우측 ‘외부 AI · MCP 패치’ 탭에서 가져오세요.",
                        )}
                  </small>
                </label>

                <Button
                  type="button"
                  disabled={generating}
                  onClick={() => void handleGenerate()}
                >
                  <Wand2 size={14} aria-hidden="true" />
                  {generating
                    ? tr("HTML 모션 생성 중…")
                    : serverHtmlAiAvailable
                      ? tr("서버 AI HTML 모션 생성")
                      : tr("HTML 모션 재생성")}
                </Button>
              </div>
            ) : (
              <div className="ls-html-panel-body">
                <div className="ls-mcp-block">
                  <div className="ls-mcp-block-head">
                    <strong>
                      {tr("1단계 · 카메라 좌표 포함 HTML 프롬프트")}
                    </strong>
                    <Button
                      type="button"
                      variant="quiet"
                      size="xs"
                      onClick={() => void handleCopyPrompt()}
                    >
                      {copiedPrompt ? (
                        <>
                          <Check size={12} aria-hidden="true" />
                          {tr("복사됨")}
                        </>
                      ) : (
                        <>
                          <Copy size={12} aria-hidden="true" />
                          {tr("프롬프트 복사")}
                        </>
                      )}
                    </Button>
                  </div>
                  <textarea
                    className="ls-code-textarea"
                    readOnly
                    rows={5}
                    aria-label={tr("HTML MCP 프롬프트 미리보기")}
                    value={mcpPrompt}
                  />
                </div>

                <div className="ls-mcp-block">
                  <div className="ls-mcp-block-head">
                    <strong>{tr("2단계 · HTML/CSS/JS JSON 패치 적용")}</strong>
                  </div>
                  <textarea
                    className="ls-code-textarea"
                    rows={5}
                    aria-label={tr("HTML 모션 패치 JSON 붙여넣기")}
                    placeholder={
                      '{\n  "html": "<section class=\\"cg\\"><h1 data-field=\\"headline\\"></h1></section>",\n  "css": ".cg { padding: 16px; color: #fff; }",\n  "js": "export default (g) => ({ settle: () => {} });"\n}'
                    }
                    value={mcpJson}
                    onChange={(e) => setMcpJson(e.target.value)}
                  />
                  {mcpError && (
                    <p role="alert" className="ls-alert">
                      {mcpError}
                    </p>
                  )}
                  <Button
                    type="button"
                    variant="quiet"
                    className="ui-tonal-action"
                    size="sm"
                    onClick={handleApplyMcpPatch}
                  >
                    <Download size={13} aria-hidden="true" />
                    {tr("패치 보안 검사 및 미리보기")}
                  </Button>
                </div>
              </div>
            )}
          </section>
        </div>

        <DialogFooter className="ls-html-footer">
          <div className="ls-html-footer-left">
            {item.htmlGraphic && (
              <Button
                type="button"
                variant="quiet"
                size="sm"
                onClick={() => {
                  onClearHtml(item.id);
                  onOpenChange(false);
                }}
              >
                {tr("기본 카드로 되돌리기")}
              </Button>
            )}
            {onSaveToLibrary && draftDoc && (
              <Button
                type="button"
                variant="quiet"
                className="ui-tonal-action"
                size="sm"
                disabled={savingLibrary || Boolean(runtimeError)}
                onClick={() => void handleSaveLibrary()}
              >
                <BookmarkPlus size={14} aria-hidden="true" />
                {savingLibrary ? tr("저장 중…") : tr("HTML 라이브러리 저장")}
              </Button>
            )}
          </div>
          <div className="ls-html-footer-right">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              {tr("취소")}
            </Button>
            <Button
              type="button"
              disabled={!draftDoc || Boolean(runtimeError)}
              onClick={() => {
                if (!draftDoc) return;
                onApply(item.id, draftDoc, motionStyle, source);
                onOpenChange(false);
              }}
            >
              <Check size={14} aria-hidden="true" />
              {tr("큐 항목에 적용")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
