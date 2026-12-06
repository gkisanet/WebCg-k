import {
  LIVE_CAMERA_PRESETS,
  type LiveCameraPreset,
  type LiveProposalImport,
  type LiveStyleTheme,
  liveProposalImportSchema,
} from "@webcg/contracts";
import {
  Camera,
  Check,
  Copy,
  Download,
  ExternalLink,
  Film,
  Grid2X2,
  Move,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Tv,
  Upload,
  Video,
} from "lucide-react";
import { useRef, useState } from "react";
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
import type { ReferenceBackdropState } from "../preview-backdrop/useReferenceBackdropMedia";

const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const ALLOWED_VIDEO_TYPES = new Set(["video/mp4", "video/webm"]);
const MAX_CAMERA_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_CAMERA_VIDEO_BYTES = 50 * 1024 * 1024;

export type ObsProjectOption = {
  id: string;
  title: string;
  outlet?: string;
};

export type StudioGridOption = {
  id: string;
  title: string;
};

export function CameraSetupDialog({
  open,
  onOpenChange,
  cameraPreset,
  onCameraPresetChange,
  hasCustomLayout,
  editLayout,
  onEditLayoutChange,
  onAddSpeakerMask,
  onResetCustomLayout,
  availableGrids = [],
  onImportGrid,
  importingGrid = false,
  styleTheme,
  onStyleThemeChange,
  styleBrief,
  onStyleBriefChange,
  showSafeZones,
  onShowSafeZonesChange,
  cameraImageName,
  referenceMedia,
  onCameraImageSelect,
  onVideoSelect,
  onStartLiveCamera,
  onCameraImageClear,
  onSaveAsGrid,
  savingGrid,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  cameraPreset: LiveCameraPreset;
  onCameraPresetChange: (preset: LiveCameraPreset) => void;
  hasCustomLayout?: boolean;
  editLayout?: boolean;
  onEditLayoutChange?: (editing: boolean) => void;
  onAddSpeakerMask?: () => void;
  onResetCustomLayout?: () => void;
  availableGrids?: StudioGridOption[];
  onImportGrid?: (gridId: string) => Promise<void> | void;
  importingGrid?: boolean;
  styleTheme: LiveStyleTheme;
  onStyleThemeChange: (theme: LiveStyleTheme) => void;
  styleBrief: string;
  onStyleBriefChange: (brief: string) => void;
  showSafeZones: boolean;
  onShowSafeZonesChange: (show: boolean) => void;
  cameraImageName: string | null;
  referenceMedia?: ReferenceBackdropState;
  onCameraImageSelect: (file: File) => void;
  onVideoSelect?: (file: File) => void;
  onStartLiveCamera?: (deviceId?: string) => Promise<boolean> | undefined;
  onCameraImageClear: () => void;
  onSaveAsGrid?: () => Promise<void> | void;
  savingGrid?: boolean;
}) {
  useLocale();
  const fileRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLInputElement>(null);
  const [uploadError, setUploadError] = useState("");
  const [selectedGridId, setSelectedGridId] = useState("");

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      setUploadError(tr("PNG, JPEG, WebP 이미지 파일만 업로드할 수 있습니다."));
      return;
    }
    if (file.size > MAX_CAMERA_IMAGE_BYTES) {
      setUploadError(tr("카메라 캡처 이미지는 10MB 이하만 지원합니다."));
      return;
    }
    setUploadError("");
    onCameraImageSelect(file);
  };

  const handleVideoChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!ALLOWED_VIDEO_TYPES.has(file.type)) {
      setUploadError(tr("MP4 또는 WebM 동영상 파일만 업로드할 수 있습니다."));
      return;
    }
    if (file.size > MAX_CAMERA_VIDEO_BYTES) {
      setUploadError(tr("배경 동영상 파일은 50MB 이하만 지원합니다."));
      return;
    }
    setUploadError("");
    onVideoSelect?.(file);
  };

  const activeMediaLabel =
    referenceMedia && referenceMedia.kind !== "none"
      ? referenceMedia.label
      : cameraImageName;
  const effectiveError = uploadError || referenceMedia?.error || "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="ls-dialog ls-dialog-wide">
        <DialogHeader>
          <DialogTitle>
            <Camera size={16} aria-hidden="true" />
            {tr("스튜디오 카메라 구도 · 채널 스타일")}
          </DialogTitle>
          <DialogDescription>
            {tr(
              "출연자 얼굴을 가리지 않는 안전 영역과 자막 비주얼 톤을 설정합니다. 이 좌표는 AI·MCP 자막 제안에도 그대로 전달됩니다.",
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="ls-dialog-body">
          <fieldset
            className="ls-fieldset"
            aria-label={tr("카메라 구도 프리셋")}
          >
            <legend>{tr("카메라 구도 프리셋")}</legend>
            <div className="ls-preset-grid">
              {(Object.keys(LIVE_CAMERA_PRESETS) as LiveCameraPreset[]).map(
                (id) => {
                  const preset = LIVE_CAMERA_PRESETS[id];
                  return (
                    <button
                      key={id}
                      type="button"
                      className="ls-preset-card"
                      aria-pressed={cameraPreset === id && !hasCustomLayout}
                      onClick={() => onCameraPresetChange(id)}
                    >
                      <strong>{tr(preset.name)}</strong>
                      <small>{tr(preset.description)}</small>
                    </button>
                  );
                },
              )}
            </div>
          </fieldset>

          <div className="ls-upload-row">
            <div>
              <strong>{tr("맞춤 안전 영역 · 작업공간 그리드 연동")}</strong>
              <p className="ls-muted">
                {tr(
                  "모니터에서 영역을 직접 드래그·크기 조절하거나 작업공간 그리드를 불러올 수 있습니다.",
                )}
              </p>
            </div>
            <div className="ls-upload-actions">
              {onEditLayoutChange && (
                <Button
                  type="button"
                  variant={editLayout ? "default" : "quiet"}
                  className={editLayout ? undefined : "ui-tonal-action"}
                  size="sm"
                  aria-pressed={editLayout}
                  onClick={() => {
                    onEditLayoutChange(!editLayout);
                    if (!editLayout) onShowSafeZonesChange(true);
                  }}
                >
                  <Move size={14} aria-hidden="true" />
                  {editLayout ? tr("모니터 편집 중") : tr("구역 직접 편집")}
                </Button>
              )}
              {onAddSpeakerMask && (
                <Button
                  type="button"
                  variant="quiet"
                  size="sm"
                  onClick={() => {
                    onShowSafeZonesChange(true);
                    onEditLayoutChange?.(true);
                    onAddSpeakerMask();
                  }}
                >
                  <Plus size={14} aria-hidden="true" />
                  {tr("인물 영역 추가")}
                </Button>
              )}
              {hasCustomLayout && onResetCustomLayout && (
                <Button
                  type="button"
                  variant="quiet"
                  size="sm"
                  onClick={onResetCustomLayout}
                >
                  <RotateCcw size={14} aria-hidden="true" />
                  {tr("구도 초기화")}
                </Button>
              )}
            </div>
            {availableGrids.length > 0 && onImportGrid && (
              <div className="ls-grid-import-row">
                <select
                  aria-label={tr("작업공간 그리드 선택")}
                  value={selectedGridId || availableGrids[0]?.id || ""}
                  onChange={(e) => setSelectedGridId(e.target.value)}
                >
                  {availableGrids.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={importingGrid}
                  onClick={() =>
                    void onImportGrid(
                      selectedGridId || availableGrids[0]?.id || "",
                    )
                  }
                >
                  <Grid2X2 size={14} aria-hidden="true" />
                  {importingGrid ? tr("불러오는 중…") : tr("그리드 불러오기")}
                </Button>
              </div>
            )}
          </div>

          <div className="ls-upload-row">
            <div>
              <strong>{tr("스튜디오 카메라 · 영상 참고 배경")}</strong>
              <p className="ls-muted">
                {activeMediaLabel
                  ? tr("적용 중: {{value0}}", { value0: activeMediaLabel })
                  : tr(
                      "실제 방송 캡처 이미지, MP4/WebM 동영상 또는 실시간 카메라/OBS 가상 카메라를 배경으로 띄워 자막 배치를 검증합니다. (브라우저 로컬 미리보기 전용)",
                    )}
              </p>
            </div>
            <div className="ls-upload-actions">
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                aria-label={tr("카메라 캡처 파일 선택")}
                onChange={handleFileChange}
              />
              <input
                ref={videoRef}
                type="file"
                accept="video/mp4,video/webm"
                className="sr-only"
                aria-label={tr("동영상 배경 파일 선택")}
                onChange={handleVideoChange}
              />
              <Button
                type="button"
                variant="quiet"
                className="ui-tonal-action"
                size="sm"
                onClick={() => fileRef.current?.click()}
              >
                <Upload size={14} aria-hidden="true" />
                {tr("캡처 업로드")}
              </Button>
              {onVideoSelect && (
                <Button
                  type="button"
                  variant="quiet"
                  size="sm"
                  onClick={() => videoRef.current?.click()}
                >
                  <Film size={14} aria-hidden="true" />
                  {tr("영상 루프")}
                </Button>
              )}
              {onStartLiveCamera && (
                <Button
                  type="button"
                  variant={
                    referenceMedia?.kind === "camera" ? "default" : "quiet"
                  }
                  size="sm"
                  onClick={() => void onStartLiveCamera()}
                >
                  <Video size={14} aria-hidden="true" />
                  {tr("실시간 카메라")}
                </Button>
              )}
              {activeMediaLabel && (
                <Button
                  type="button"
                  variant="quiet"
                  size="sm"
                  onClick={onCameraImageClear}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  {tr("초기화")}
                </Button>
              )}
            </div>
          </div>
          {effectiveError && (
            <p role="alert" className="ls-alert">
              {effectiveError}
            </p>
          )}

          <label className="ls-checkbox-row">
            <input
              type="checkbox"
              checked={showSafeZones}
              onChange={(e) => onShowSafeZonesChange(e.target.checked)}
            />
            <span>
              {tr("모니터에 인물 보호 영역 및 안전 영역 가이드 표시")}
            </span>
          </label>

          <fieldset className="ls-fieldset" aria-label={tr("자막 스타일 테마")}>
            <legend>{tr("자막 스타일 테마")}</legend>
            <div className="ls-theme-pills">
              {(
                [
                  ["studio-dark", tr("스튜디오 다크")],
                  ["broadcast-clean", tr("뉴스 클린")],
                  ["vivid-accent", tr("비비드 포인트")],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className="ls-theme-pill"
                  aria-pressed={styleTheme === value}
                  onClick={() => onStyleThemeChange(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </fieldset>

          <label className="ls-field-label" htmlFor="ls-style-brief">
            <span>{tr("AI 스타일 지시 메모 (선택)")}</span>
            <Input
              id="ls-style-brief"
              value={styleBrief}
              maxLength={300}
              placeholder={tr(
                "예: 과학 채널 톤, 핵심 숫자 강조, 간결한 존댓말",
              )}
              onChange={(e) => onStyleBriefChange(e.target.value)}
            />
          </label>
        </div>

        <DialogFooter>
          {onSaveAsGrid && (
            <Button
              type="button"
              variant="outline"
              disabled={savingGrid}
              onClick={() => void onSaveAsGrid()}
            >
              {savingGrid
                ? tr("그리드 저장 중…")
                : tr("이 구도를 그리드로 저장")}
            </Button>
          )}
          <Button type="button" onClick={() => onOpenChange(false)}>
            {tr("설정 완료")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ObsConnectDialog({
  open,
  onOpenChange,
  projects,
  selectedProjectId,
  onSelectProject,
  obsUrl,
  issuingUrl,
  urlError,
  onIssueObsUrl,
  onOpenOutputWindow,
  isReference,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: ObsProjectOption[];
  selectedProjectId: string;
  onSelectProject: (id: string) => void;
  obsUrl: string;
  issuingUrl: boolean;
  urlError: string;
  onIssueObsUrl: () => Promise<void> | void;
  onOpenOutputWindow?: () => void;
  isReference?: boolean;
}) {
  useLocale();
  const [copied, setCopied] = useState(false);

  const copyUrl = async () => {
    if (!obsUrl) return;
    try {
      await navigator.clipboard.writeText(obsUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="ls-dialog">
        <DialogHeader>
          <DialogTitle>
            <Tv size={16} aria-hidden="true" />
            {tr("OBS Studio 브라우저 소스 연결")}
          </DialogTitle>
          <DialogDescription>
            {tr(
              "별도 캡처 카드나 SDI 장비 없이 OBS의 ‘브라우저(Browser)’ 소스에 아래 주소를 붙여넣으면 투명 배경 방송 자막이 실시간으로 합성됩니다.",
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="ls-dialog-body">
          {projects.length > 0 && (
            <label className="ls-field-label">
              <span>{tr("연결할 송출 프로젝트")}</span>
              <select
                aria-label={tr("OBS 연결 송출 프로젝트")}
                value={selectedProjectId}
                onChange={(e) => onSelectProject(e.target.value)}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                    {p.outlet ? ` (${p.outlet})` : ""}
                  </option>
                ))}
              </select>
            </label>
          )}

          {isReference && (
            <p className="ls-info-banner">
              {tr(
                "데모(Reference) 모드에서는 같은 브라우저의 실시간 투명 출력창(/live-output/)과 동기화됩니다. 실제 OBS Studio 연결은 로컬/서버 연결 모드에서 전용 릴레이 키 URL로 동작합니다.",
              )}
            </p>
          )}

          <div className="ls-obs-url-box">
            <Input
              readOnly
              aria-label={tr("OBS 브라우저 소스 주소")}
              value={
                obsUrl || tr("URL 발급 버튼을 눌러 연결 주소를 생성하세요")
              }
            />
            <Button
              type="button"
              variant="quiet"
              className="ui-tonal-action"
              size="sm"
              disabled={issuingUrl}
              onClick={() => void onIssueObsUrl()}
            >
              {issuingUrl ? tr("발급 중…") : tr("URL 발급")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!obsUrl}
              onClick={() => void copyUrl()}
            >
              {copied ? (
                <>
                  <Check size={14} aria-hidden="true" />
                  {tr("복사됨")}
                </>
              ) : (
                <>
                  <Copy size={14} aria-hidden="true" />
                  {tr("URL 복사")}
                </>
              )}
            </Button>
          </div>

          {urlError && (
            <p role="alert" className="ls-alert">
              {urlError}
            </p>
          )}

          <ol className="ls-obs-steps">
            <li>
              <strong>{tr("1. OBS 소스 추가:")}</strong>{" "}
              {tr("OBS 하단 ‘소스 목록’ → ‘+’ → ‘브라우저(Browser)’ 선택")}
            </li>
            <li>
              <strong>{tr("2. 주소와 해상도 입력:")}</strong>{" "}
              {tr("복사한 URL 붙여넣기 · 너비 1920 · 높이 1080 설정")}
            </li>
            <li>
              <strong>{tr("3. 투명 배경 확인:")}</strong>{" "}
              {tr(
                "별도 크로마키 없이 자동 투명(Alpha) 출력됩니다. 카메라 소스보다 위 레이어에 두세요.",
              )}
            </li>
          </ol>
        </div>

        <DialogFooter>
          {onOpenOutputWindow && obsUrl && (
            <Button
              type="button"
              variant="outline"
              onClick={onOpenOutputWindow}
            >
              <ExternalLink size={14} aria-hidden="true" />
              {tr("새 창으로 출력 확인")}
            </Button>
          )}
          <Button type="button" onClick={() => onOpenChange(false)}>
            {tr("닫기")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function McpPromptDialog({
  open,
  onOpenChange,
  promptText,
  onImportProposals,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  promptText: string;
  onImportProposals: (payload: LiveProposalImport) => void;
}) {
  useLocale();
  const [copied, setCopied] = useState(false);
  const [rawJson, setRawJson] = useState("");
  const [importError, setImportError] = useState("");

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(promptText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const handleImport = () => {
    setImportError("");
    const trimmed = rawJson.trim();
    if (!trimmed) {
      setImportError(tr("AI가 생성한 JSON 응답을 붙여넣어 주세요."));
      return;
    }
    const unwrapped = trimmed
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
    try {
      const parsedJson: unknown = JSON.parse(unwrapped);
      const validated = liveProposalImportSchema.parse(parsedJson);
      onImportProposals(validated);
      setRawJson("");
      onOpenChange(false);
    } catch {
      setImportError(
        tr(
          'JSON 형식이 규격과 맞지 않습니다. { "proposals": [...] } 구조를 확인해 주세요.',
        ),
      );
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="ls-dialog ls-dialog-wide">
        <DialogHeader>
          <DialogTitle>
            <Sparkles size={16} aria-hidden="true" />
            {tr("MCP · 외부 AI 프롬프트 연동")}
          </DialogTitle>
          <DialogDescription>
            {tr(
              "API 키가 없어도 Claude, Antigravity, ChatGPT 등 외부 AI 또는 WebCG MCP에 현재 카메라 구도와 데이터 피드를 넘겨 자막 제안을 받아올 수 있습니다.",
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="ls-dialog-body">
          <div className="ls-mcp-block">
            <div className="ls-mcp-block-head">
              <strong>{tr("1단계 · 카메라 구도 + 피드 프롬프트 복사")}</strong>
              <Button
                type="button"
                variant="quiet"
                size="sm"
                onClick={() => void copyPrompt()}
              >
                {copied ? (
                  <>
                    <Check size={14} aria-hidden="true" />
                    {tr("프롬프트 복사됨")}
                  </>
                ) : (
                  <>
                    <Copy size={14} aria-hidden="true" />
                    {tr("프롬프트 복사")}
                  </>
                )}
              </Button>
            </div>
            <textarea
              className="ls-code-textarea"
              readOnly
              rows={8}
              aria-label={tr("MCP 프롬프트 미리보기")}
              value={promptText}
            />
          </div>

          <div className="ls-mcp-block">
            <div className="ls-mcp-block-head">
              <strong>
                {tr("2단계 · AI 응답 JSON을 제안함으로 가져오기")}
              </strong>
            </div>
            <textarea
              className="ls-code-textarea"
              rows={6}
              aria-label={tr("AI 제안 JSON 붙여넣기")}
              placeholder={
                '{\n  "proposals": [\n    { "kind": "lower-third", "headline": "게스트 김민서", "subtext": "천체물리학 박사" }\n  ]\n}'
              }
              value={rawJson}
              onChange={(e) => setRawJson(e.target.value)}
            />
            {importError && (
              <p role="alert" className="ls-alert">
                {importError}
              </p>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            {tr("취소")}
          </Button>
          <Button type="button" onClick={handleImport}>
            <Download size={14} aria-hidden="true" />
            {tr("제안함으로 가져오기")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
