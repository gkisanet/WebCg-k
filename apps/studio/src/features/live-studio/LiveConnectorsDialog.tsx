import { MessageSquare, Mic, MicOff, Play, Radio, Square } from "lucide-react";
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
import type {
  YouTubeConnectorMode,
  YouTubeConnectorStatus,
} from "./useYouTubeLiveChat";

export function LiveConnectorsDialog({
  open,
  onOpenChange,
  youtube,
  speech,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  youtube: {
    mode: YouTubeConnectorMode;
    setMode: (mode: YouTubeConnectorMode) => void;
    status: YouTubeConnectorStatus;
    videoInput: string;
    setVideoInput: (v: string) => void;
    apiKey: string;
    setApiKey: (v: string) => void;
    questionsOnly: boolean;
    setQuestionsOnly: (v: boolean) => void;
    superChatFirst: boolean;
    setSuperChatFirst: (v: boolean) => void;
    receivedCount: number;
    error: string;
    start: () => Promise<void> | void;
    stop: () => void;
  };
  speech: {
    supported: boolean;
    listening: boolean;
    language: "ko-KR" | "en-US";
    setLanguage: (lang: "ko-KR" | "en-US") => void;
    autoPropose: boolean;
    setAutoPropose: (v: boolean) => void;
    error: string;
    start: () => void;
    stop: () => void;
  };
}) {
  useLocale();
  const ytConnected =
    youtube.status === "connected" || youtube.status === "connecting";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="ls-dialog ls-dialog-wide">
        <DialogHeader>
          <DialogTitle>
            <Radio size={16} aria-hidden="true" />
            {tr("실시간 커넥터 · YouTube 채팅 & 마이크 STT")}
          </DialogTitle>
          <DialogDescription>
            {tr(
              "수집된 시청자 채팅과 실시간 발화는 바로 송출되지 않고, 모두 좌측 AI 제안함(Confirm Gate)으로 안전하게 모입니다.",
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="ls-dialog-body">
          {/* Section 1: YouTube Live Chat Connector */}
          <section
            className="ls-connector-section"
            aria-label={tr("YouTube 라이브 채팅 커넥터")}
          >
            <div className="ls-connector-head">
              <strong>
                <MessageSquare size={15} aria-hidden="true" />
                {tr("YouTube 라이브 채팅")}
              </strong>
              <span
                className="ls-connector-badge"
                data-active={ytConnected ? "true" : "false"}
              >
                {youtube.status === "connected"
                  ? tr("수신 중 · {{value0}}건", {
                      value0: youtube.receivedCount,
                    })
                  : youtube.status === "connecting"
                    ? tr("연결 중…")
                    : tr("대기")}
              </span>
            </div>

            <fieldset
              className="ls-fieldset"
              aria-label={tr("YouTube 연결 방식")}
            >
              <div className="ls-theme-pills">
                <button
                  type="button"
                  className="ls-theme-pill"
                  aria-pressed={youtube.mode === "rehearsal"}
                  disabled={ytConnected}
                  onClick={() => youtube.setMode("rehearsal")}
                >
                  {tr("리허설 채팅 시뮬레이션 (API 키 불필요)")}
                </button>
                <button
                  type="button"
                  className="ls-theme-pill"
                  aria-pressed={youtube.mode === "youtube-api"}
                  disabled={ytConnected}
                  onClick={() => youtube.setMode("youtube-api")}
                >
                  {tr("실제 YouTube Data API v3 연결")}
                </button>
              </div>
            </fieldset>

            {youtube.mode === "youtube-api" ? (
              <div className="ls-connector-grid">
                <label className="ls-field-label" htmlFor="ls-yt-video">
                  <span>{tr("YouTube 라이브 URL 또는 영상 ID")}</span>
                  <Input
                    id="ls-yt-video"
                    placeholder="https://www.youtube.com/watch?v=..."
                    value={youtube.videoInput}
                    disabled={ytConnected}
                    onChange={(e) => youtube.setVideoInput(e.target.value)}
                  />
                </label>
                <label className="ls-field-label" htmlFor="ls-yt-key">
                  <span>{tr("YouTube Data API v3 키")}</span>
                  <Input
                    id="ls-yt-key"
                    type="password"
                    autoComplete="off"
                    placeholder="AIza..."
                    value={youtube.apiKey}
                    disabled={ytConnected}
                    onChange={(e) => youtube.setApiKey(e.target.value)}
                  />
                  <small className="ls-muted">
                    {tr(
                      "API 키는 브라우저 메모리에만 임시 보관되며 저장소에 기록되지 않습니다.",
                    )}
                  </small>
                </label>
              </div>
            ) : (
              <p className="ls-info-banner">
                {tr(
                  "실제 방송 전에 시청자 질문과 슈퍼챗이 들어오는 흐름을 리허설합니다. 연결 시작을 누르면 샘플 채팅이 순차적으로 AI 제안함에 쌓입니다.",
                )}
              </p>
            )}

            <div className="ls-connector-options">
              <label className="ls-checkbox-row">
                <input
                  type="checkbox"
                  checked={youtube.questionsOnly}
                  onChange={(e) => youtube.setQuestionsOnly(e.target.checked)}
                />
                <span>{tr("질문 문장만 자동 추출 (? · 질문 · 궁금)")}</span>
              </label>
              <label className="ls-checkbox-row">
                <input
                  type="checkbox"
                  checked={youtube.superChatFirst}
                  onChange={(e) => youtube.setSuperChatFirst(e.target.checked)}
                />
                <span>{tr("슈퍼챗 우선 정렬")}</span>
              </label>
            </div>

            {youtube.error && (
              <p role="alert" className="ls-alert">
                {tr(youtube.error)}
              </p>
            )}

            <div className="ls-connector-actions">
              {ytConnected ? (
                <Button
                  type="button"
                  variant="quiet"
                  className="ui-tonal-action"
                  size="sm"
                  onClick={youtube.stop}
                >
                  <Square size={13} aria-hidden="true" />
                  {tr("채팅 수신 중지")}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void youtube.start()}
                >
                  <Play size={13} aria-hidden="true" />
                  {tr("YouTube 채팅 수신 시작")}
                </Button>
              )}
            </div>
          </section>

          {/* Section 2: Live Mic STT Connector */}
          <section
            className="ls-connector-section"
            aria-label={tr("마이크 실시간 음성 인식")}
          >
            <div className="ls-connector-head">
              <strong>
                <Mic size={15} aria-hidden="true" />
                {tr("마이크 실시간 음성 인식 (STT)")}
              </strong>
              <span
                className="ls-connector-badge"
                data-active={speech.listening ? "true" : "false"}
              >
                {speech.listening ? tr("청취 중") : tr("대기")}
              </span>
            </div>

            <div className="ls-connector-grid">
              <label className="ls-field-label" htmlFor="ls-stt-lang">
                <span>{tr("음성 인식 언어")}</span>
                <select
                  id="ls-stt-lang"
                  value={speech.language}
                  disabled={speech.listening}
                  onChange={(e) =>
                    speech.setLanguage(
                      e.target.value === "en-US" ? "en-US" : "ko-KR",
                    )
                  }
                >
                  <option value="ko-KR">{tr("한국어 (ko-KR)")}</option>
                  <option value="en-US">{tr("English (en-US)")}</option>
                </select>
              </label>

              <div className="ls-connector-options">
                <label className="ls-checkbox-row">
                  <input
                    type="checkbox"
                    checked={speech.autoPropose}
                    onChange={(e) => speech.setAutoPropose(e.target.checked)}
                  />
                  <span>{tr("2문장마다 자동으로 AI 제안함에 담기")}</span>
                </label>
              </div>
            </div>

            {!speech.supported && (
              <p className="ls-muted">
                {tr(
                  "현재 브라우저에서 Web Speech API를 감지하지 못했습니다. Chrome·Edge 데스크탑에서 바로 사용할 수 있습니다.",
                )}
              </p>
            )}
            {speech.error && (
              <p role="alert" className="ls-alert">
                {tr(speech.error)}
              </p>
            )}

            <div className="ls-connector-actions">
              {speech.listening ? (
                <Button
                  type="button"
                  variant="quiet"
                  className="ui-tonal-action"
                  size="sm"
                  onClick={speech.stop}
                >
                  <MicOff size={13} aria-hidden="true" />
                  {tr("마이크 인식 중지")}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="quiet"
                  className="ui-tonal-action"
                  size="sm"
                  disabled={!speech.supported}
                  onClick={speech.start}
                >
                  <Mic size={13} aria-hidden="true" />
                  {tr("마이크 인식 시작")}
                </Button>
              )}
            </div>
          </section>
        </div>

        <DialogFooter>
          <Button type="button" onClick={() => onOpenChange(false)}>
            {tr("닫기")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
