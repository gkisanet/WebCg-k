import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Clock3, Radio } from "lucide-react";
import { tr, useLocale } from "../i18n";
import type { PlayoutProject } from "../model";
import { GraphicPreview, SectionTitle } from "./ui";
import { Button } from "./ui/button";

export function BroadcastCards({
  projects,
  showLive,
  onToggle,
}: {
  projects: PlayoutProject[];
  showLive: boolean;
  onToggle: () => void;
}) {
  useLocale();
  const live = showLive
    ? projects.filter((project) => project.status === "송출 중")
    : [];
  const visible = live.slice(0, 4);
  return (
    <section className="panel broadcast-panel" aria-label={tr("지금 방송 중")}>
      <SectionTitle
        title={tr("지금 방송 중")}
        count={live.length}
        id="playout"
      />
      {visible.length > 0 ? (
        <div className="broadcast-project-grid">
          {visible.map((project) => (
            <article
              key={project.id}
              className="broadcast-card"
              aria-label={project.title}
            >
              <div className="monitor">
                <GraphicPreview
                  variant={project.variant}
                  title={project.program}
                />
                <div className="monitor-status">
                  <span>
                    <i />
                    ON AIR
                  </span>
                  <span>{tr("예시 화면")}</span>
                </div>
              </div>
              <div className="broadcast-card-info">
                <div className="broadcast-card-source">
                  <span>{project.outlet}</span>
                </div>
                <h3>{project.title}</h3>
                <div className="broadcast-card-meta">
                  <span>
                    <Clock3 size={12} />
                    {project.time}
                  </span>
                  <span>{project.owner}</span>
                </div>
                <Button
                  asChild
                  variant="quiet"
                  className="broadcast-card-link ui-tonal-action"
                >
                  <Link
                    to="/playout/"
                    search={{
                      project: project.id,
                      fromDashboard: `playout:${project.id}`,
                    }}
                    data-home-key={`playout:${project.id}`}
                    aria-label={tr("{{value0}} 보기", {
                      value0: project.title,
                    })}
                  >
                    {tr("프로젝트 보기")}
                    <ArrowUpRight size={14} />
                  </Link>
                </Button>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="broadcast-empty">
          <Radio size={28} strokeWidth={1.2} />
          <strong>{tr("현재 송출 중인 방송이 없습니다")}</strong>
          <span>{tr("송출 중인 프로젝트가 이곳에 표시됩니다.")}</span>
        </div>
      )}
      <div className="broadcast-bottom">
        <span>
          {live.length > 4 && (
            <span>
              {tr("총 {{value0}}개 중 4개 표시", { value0: live.length })}
            </span>
          )}
        </span>
        <Button
          size="sm"
          variant="quiet"
          onClick={onToggle}
          aria-pressed={!showLive}
        >
          {tr("송출 {{value0}} 예시", {
            value0: showLive ? tr("없음") : tr("있음"),
          })}
        </Button>
      </div>
    </section>
  );
}
