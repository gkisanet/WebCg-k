import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Layers, Monitor, Radio, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { PgmPanel } from "../../features/playout/PgmPanel";
import { ProgramMonitor } from "../../features/playout/ProgramMonitor";
import {
  confirmedPgmObservation,
  type TimedPgmSummary,
} from "../../features/playout/pgm-watch-model";
import { usePgmWatch } from "../../features/playout/usePgmWatch";
import { tr, useLocale } from "../../i18n";
import type { GraphicApi } from "../../services/api";
import { useWorkspaceApi } from "../context";
import { homeBroadcastCounts } from "./home-broadcast";
import { useHomePgmFrame } from "./useHomePgmFrame";
import "./home-broadcast.css";

type Project = TimedPgmSummary["summary"]["project"];
/** Shared preview cards for every job role, with actual observations.
 * Local PGM selection is read-only and never becomes an execution target. */
export function HomeBroadcast({ returning }: { returning?: string | null }) {
  useLocale();
  const api = useWorkspaceApi(),
    one = usePgmWatch(api, null, true, "1TV"),
    two = usePgmWatch(api, null, true, "2TV");
  const [opened, setOpened] = useState<{
    api: GraphicApi;
    project: Project;
    mode: "rehearsal" | "live";
  } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const focused = useRef<{ api: GraphicApi; key: string } | null>(null);
  const a = homeBroadcastCounts(one.summaries, one.nowMs, one.paused),
    b = homeBroadcastCounts(two.summaries, two.nowMs, two.paused);
  const rows = [
    ...a.rows.map((target) => ({ target, watch: one })),
    ...b.rows.map((target) => ({ target, watch: two })),
  ].sort(
    (x, y) =>
      Number(confirmedPgmObservation(y.target, y.watch.nowMs, y.watch.paused)) -
        Number(
          confirmedPgmObservation(x.target, x.watch.nowMs, x.watch.paused),
        ) ||
      (y.target.summary.confirmation.lastConfirmedAtMs ?? 0) -
        (x.target.summary.confirmation.lastConfirmedAtMs ?? 0),
  );
  const paused = one.paused || two.paused,
    error = one.error || two.error;
  const count = a.confirmed + b.confirmed,
    unknown = a.unconfirmed + b.unconfirmed,
    pending = a.pending + b.pending;
  const denied = !api.allowed() || !one.allowed || !two.allowed;
  const loading = !denied && !error && (!one.loaded || !two.loaded);
  const label = denied
    ? "출력 조회 권한 확인 필요"
    : error
      ? "출력 조회 중단 · 마지막 관측 자료"
      : loading
        ? "출력 상태 확인 중"
        : `확인된 출력 ${count}개${unknown ? ` · 확인 필요 ${unknown}개` : ""}${pending ? ` · 적용 대기 ${pending}개` : ""}`;
  useEffect(() => {
    if (
      !returning?.startsWith("playout:") ||
      one.busy ||
      two.busy ||
      (one.paused && !one.error && !one.summaries.length) ||
      (two.paused && !two.error && !two.summaries.length) ||
      (focused.current?.api === api && focused.current.key === returning)
    )
      return;
    const link = root.current?.querySelector<HTMLElement>(
      `[data-home-key="${CSS.escape(returning)}"]`,
    );
    (
      link ??
      root.current?.closest(".dashboard")?.querySelector<HTMLElement>("h1")
    )?.focus();
    focused.current = { api, key: returning };
  }, [
    api,
    returning,
    one.busy,
    two.busy,
    one.paused,
    two.paused,
    one.error,
    two.error,
    one.summaries.length,
    two.summaries.length,
  ]);
  function open(
    project: Project,
    button: HTMLElement,
    mode: "rehearsal" | "live" = "rehearsal",
  ) {
    opener.current = button;
    setOpened({ api, project, mode });
  }
  return (
    <div ref={root} className="home-broadcast">
      <section
        className="panel broadcast-panel"
        aria-label={tr("지금 방송 중")}
      >
        <div className="section-heading">
          <h2>{tr("지금 방송 중")}</h2>
          <Link to="/playout/" search={{ workspace: api.workspace }}>
            {tr("전체 보기 ")}
            <ArrowUpRight size={14} />
          </Link>
        </div>
        {rows.length ? (
          <div className="broadcast-project-grid">
            {rows.slice(0, 4).map(({ target, watch }) => (
              <BroadcastCard
                key={target.summary.identity.sessionId}
                api={api}
                target={target}
                nowMs={watch.nowMs}
                paused={watch.paused}
                open={open}
              />
            ))}
          </div>
        ) : (
          <div className="broadcast-empty">
            <Radio size={28} strokeWidth={1.2} />
            <strong>
              {loading
                ? tr("출력 상태를 확인하고 있습니다")
                : denied
                  ? tr("출력 조회 권한을 확인하세요")
                  : error
                    ? tr("현재 출력을 확인하지 못했습니다")
                    : tr("현재 확인된 그래픽 출력이 없습니다")}
            </strong>
            <span>
              {unknown
                ? tr("현재 확인이 필요한 실행 세션 {{value0}}개", {
                    value0: unknown,
                  })
                : tr("렌더러가 적용한 출력이 이곳에 표시됩니다.")}
            </span>
          </div>
        )}
        <div className="broadcast-bottom">
          <span role="status">
            {label}
            {rows.length > 4
              ? tr(" · 전체 {{value0}}개 중 4개 표시", { value0: rows.length })
              : ""}
          </span>
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("홈 출력 상태 새로고침")}
            title={tr("출력 상태 새로고침")}
            disabled={one.busy || two.busy || !api.allowed()}
            onClick={() => {
              one.refresh();
              two.refresh();
            }}
          >
            <RefreshCw size={15} />
          </Button>
        </div>
      </section>
      {opened?.api === api && api.allowed() && (
        <Dialog
          open
          onOpenChange={(value) => {
            if (!value) setOpened(null);
          }}
        >
          <DialogContent
            className="home-pgm-dialog"
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              opener.current?.focus({ preventScroll: true });
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {tr("PGM 확인 · {{value0}}", { value0: opened.project.outlet })}
              </DialogTitle>
              <DialogDescription>
                {tr(
                  "프로젝트별 탭과 합성 탭은 현재 출력 상태를 재현합니다. 프로젝트 조작과 실제 출력 경로는 바꾸지 않습니다.",
                )}
              </DialogDescription>
            </DialogHeader>
            <PgmPanel
              api={api}
              project={opened.project}
              mode={opened.mode}
              showCommandTarget={false}
            />
            {paused && (
              <p role="status">
                {tr(
                  "홈 출력 조회가 중단되어 현재 상태를 다시 확인하고 있습니다.",
                )}
              </p>
            )}
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function BroadcastCard({
  api,
  target,
  nowMs,
  paused,
  open,
}: {
  api: GraphicApi;
  target: TimedPgmSummary;
  nowMs: number;
  paused: boolean;
  open: (p: Project, b: HTMLElement, mode?: "rehearsal" | "live") => void;
}) {
  useLocale();
  const pgm = useHomePgmFrame(api, target, nowMs, paused),
    s = target.summary;
  return (
    <article
      className="broadcast-card"
      aria-label={s.project.title}
      data-home-project={s.project.id}
    >
      <div className="monitor">
        <ProgramMonitor
          api={api}
          frame={pgm.frame}
          confirmed={pgm.confirmed}
          message={pgm.message}
          composite={false}
          retryVersion={0}
        />
        <div className="monitor-status">
          <span>
            <i />
            {s.identity.kind === "rehearsal" ? tr("리허설") : tr("본방")} ·{" "}
            {pgm.confirmed ? tr("출력 확인") : tr("현재 확인 필요")}
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={tr("{{value0}} PGM 확인", { value0: s.project.title })}
            title={tr("프로젝트별·합성 PGM 확인")}
            onClick={(e) => open(s.project, e.currentTarget, s.identity.kind)}
          >
            <Layers size={14} />
          </Button>
        </div>
      </div>
      <div className="broadcast-card-info">
        <div className="broadcast-card-source">
          <span>
            {s.project.outlet} · {s.identity.profile.toUpperCase()}
          </span>
        </div>
        <h3>{s.project.title}</h3>
        <div className="broadcast-card-meta">
          <span>
            <Monitor size={12} />
            {tr(" 그래픽 ")}
            {s.observed.layerCount}
            {tr("개")}
          </span>
          <span>
            {s.pending
              ? tr("명령 적용 대기")
              : pgm.confirmed
                ? tr("렌더러 적용 확인")
                : tr("마지막 관측 자료")}
          </span>
        </div>
        <Button asChild variant="outline" className="broadcast-card-link">
          <Link
            to={`/playout/${encodeURIComponent(s.project.id)}/`}
            search={{
              workspace: api.workspace,
              fromDashboard: `playout:${s.project.id}`,
            }}
            data-home-key={`playout:${s.project.id}`}
            aria-label={tr("{{value0}} 보기", { value0: s.project.title })}
          >
            {tr("프로젝트 보기")}
            <ArrowUpRight size={14} />
          </Link>
        </Button>
      </div>
    </article>
  );
}
