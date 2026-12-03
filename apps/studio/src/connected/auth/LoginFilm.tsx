import { Layers, MonitorPlay, Radio, Sparkles } from "lucide-react";
import { useState } from "react";
import { tr, useLocale } from "../../i18n";
import "./login-film.css";

type StageView = {
  id: string;
  label: string;
  caption: string;
  src: string;
  alt: string;
  icon: typeof Radio;
};

const stageViews: StageView[] = [
  {
    id: "dashboard",
    label: "대시보드",
    caption: "진행 중인 방송, 오늘의 큐시트, 팀 작업을 한눈에 파악합니다.",
    src: "/landing/dashboard.webp",
    alt: "지금 방송 중인 송출 프로젝트와 내 작업, 방송 예정을 보여주는 대시보드",
    icon: Radio,
  },
  {
    id: "editor",
    label: "그래픽 에디터",
    caption:
      "레이어, 서체, 단계별 모션 타임라인으로 방송 자막을 정밀하게 설계합니다.",
    src: "/landing/graphic-editor.webp",
    alt: "레이어·캔버스·속성 패널과 애니메이션 단계가 보이는 그래픽 에디터",
    icon: Layers,
  },
  {
    id: "cuesheet",
    label: "큐시트 · AI",
    caption:
      "원고와 대본을 AI 자막 제안으로 구조화하고 회차별 준비 상태를 관리합니다.",
    src: "/landing/cuesheet.webp",
    alt: "회차별 그래픽 준비 상태와 적용 디자인 테마를 보여주는 큐시트 목록",
    icon: Sparkles,
  },
  {
    id: "playout",
    label: "송출 콘솔",
    caption:
      "PVW 확인 후 TAKE 한 번으로 OBS 투명 오버레이와 독립 렌더러에 송출합니다.",
    src: "/landing/playout.webp",
    alt: "송출 상태와 연결 화면 미리보기가 보이는 송출 프로젝트 목록",
    icon: MonitorPlay,
  },
];

export function LoginFilm() {
  useLocale();
  const [activeId, setActiveId] = useState(stageViews[0]?.id ?? "dashboard");
  const active =
    stageViews.find((view) => view.id === activeId) ?? stageViews[0];

  return (
    <section className="login-stage" aria-label={tr("WebCG 스튜디오 미리보기")}>
      <header className="login-stage-top">
        <div className="login-stage-brand">
          <span className="brand-mark" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <strong>
            WebCG<span className="brand-version">STUDIO</span>
          </strong>
        </div>
        <span className="login-stage-signal">
          <span className="login-stage-dot" aria-hidden="true" />
          1920×1080 · ALPHA
        </span>
      </header>

      <div className="login-stage-copy">
        <h2>
          {tr("방송 그래픽의 모든 흐름을")}
          <br />
          {tr("하나의 데스크탑 스튜디오에서.")}
        </h2>
        <p>
          {tr(
            "그래픽 저작부터 AI 자막 제안, 큐시트 협업, OBS·독립 렌더러 실시간 송출까지 끊김 없이 이어집니다.",
          )}
        </p>
      </div>

      <div className="login-monitor">
        <div className="login-monitor-bar">
          <fieldset
            className="login-monitor-tabs"
            aria-label={tr("화면 미리보기 전환")}
          >
            {stageViews.map((view) => {
              const Icon = view.icon;
              return (
                <button
                  key={view.id}
                  type="button"
                  className="login-monitor-tab"
                  aria-pressed={active?.id === view.id}
                  onClick={() => setActiveId(view.id)}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span>{tr(view.label)}</span>
                </button>
              );
            })}
          </fieldset>
          <span className="login-monitor-res">PGM PREVIEW</span>
        </div>

        <div className="login-monitor-viewport">
          {active && (
            <img
              key={active.id}
              src={active.src}
              alt={tr(active.alt)}
              className="login-monitor-img"
              decoding="async"
            />
          )}
        </div>

        {active && (
          <div className="login-monitor-caption">
            <strong>{tr(active.label)}</strong>
            <span className="login-monitor-caption-text">
              {tr(active.caption)}
            </span>
          </div>
        )}
      </div>

      <dl className="login-stage-specs">
        <div>
          <dt>{tr("투명 알파 출력")}</dt>
          <dd>{tr("OBS 브라우저 소스 · 로컬 렌더러 즉시 연결")}</dd>
        </div>
        <div>
          <dt>{tr("AI · MCP 파이프라인")}</dt>
          <dd>{tr("대본·시청자 Q&A 자동 제안 및 승인 송출")}</dd>
        </div>
        <div>
          <dt>{tr("데스크탑 프로 설계")}</dt>
          <dd>{tr("고밀도 타임라인 · 역할 기반 송출 제어")}</dd>
        </div>
      </dl>
    </section>
  );
}
