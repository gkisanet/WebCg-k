import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Monitor, MonitorOff, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { playoutCommandLabels } from "../../features/playout/command-label";
import { formatLocale, tr, useLocale } from "../../i18n";
import {
  confirmedCuesheetPlayout,
  cuesheetPlayoutConfirmationLabel,
} from "./cuesheet-playout-status";
import type { useCuesheetPlayoutStatus } from "./useCuesheetPlayoutStatus";
import "./cuesheet-playout-status.css";

export function CuesheetPlayoutStatus({
  title,
  workspace,
  status,
}: {
  title: string;
  workspace: string;
  status: ReturnType<typeof useCuesheetPlayoutStatus>;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const active = status.observations.filter(
    (observation) => observation.session.observed.layers.length > 0,
  );
  const confirmed = active.filter((observation) =>
    confirmedCuesheetPlayout(observation, status.nowMs, status.paused),
  ).length;
  const unconfirmed = status.observations.filter(
    (observation) =>
      !confirmedCuesheetPlayout(observation, status.nowMs, status.paused),
  ).length;
  const needsAttention = unconfirmed > 0 || status.paused || !status.allowed;
  const initialLoading = !status.loaded && !needsAttention;
  const label = initialLoading
    ? "출력 상태 확인 중"
    : confirmed
      ? `리허설 출력 ${confirmed}개${needsAttention ? " · 확인 필요" : ""}`
      : needsAttention
        ? "출력 확인 필요"
        : "리허설 출력 없음";
  return (
    <Dialog open={open && status.canRefresh} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!status.canRefresh}
          className="connected-cue-playout-summary"
          data-attention={needsAttention || undefined}
          data-active={confirmed > 0 || undefined}
          title={tr("리허설 출력 프로젝트 확인")}
        >
          {needsAttention && !confirmed ? (
            <MonitorOff size={15} aria-hidden="true" />
          ) : (
            <Monitor size={15} aria-hidden="true" />
          )}
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="connected-cue-playout-dialog"
        onEscapeKeyDown={(event) => event.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>{tr("연결된 리허설 출력")}</DialogTitle>
          <DialogDescription>
            {tr("{{value0}} · {{value1}}개 프로젝트", {
              value0: title,
              value1: status.observations.length,
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="connected-cue-playout-tools">
          <span>{tr("별도 출력 화면에서 확인한 상태입니다.")}</span>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            disabled={status.refreshing || !status.canRefresh}
            aria-busy={status.refreshing || undefined}
            onClick={status.refresh}
            aria-label={tr("리허설 출력 다시 확인")}
            title={
              status.refreshing
                ? tr("리허설 출력 다시 확인 중")
                : tr("리허설 출력 다시 확인")
            }
          >
            <RefreshCw size={15} aria-hidden="true" />
          </Button>
        </div>
        {status.error && <p role="alert">{status.error}</p>}
        {!status.allowed && (
          <p role="alert">
            {tr("리허설 출력 조회 권한을 다시 확인해 주세요.")}
          </p>
        )}
        <div className="connected-cue-playout-projects">
          {status.observations.map((observation) => {
            const session = observation.session;
            const isConfirmed = confirmedCuesheetPlayout(
              observation,
              status.nowMs,
              status.paused,
            );
            const lastConfirmedAtMs = session.confirmation.lastConfirmedAtMs;
            const confirmedDate =
              lastConfirmedAtMs === null ? null : new Date(lastConfirmedAtMs);
            const validDate =
              confirmedDate && Number.isFinite(confirmedDate.getTime())
                ? confirmedDate
                : null;
            return (
              <div key={session.identity.sessionId}>
                <div>
                  <strong>{session.project.title}</strong>
                  <p>
                    {session.project.outlet} ·{" "}
                    {session.identity.profile.toUpperCase()}
                  </p>
                  <p
                    className="connected-cue-playout-confirmation"
                    data-confirmed={isConfirmed || undefined}
                  >
                    {isConfirmed ? (
                      <Monitor size={13} aria-hidden="true" />
                    ) : (
                      <MonitorOff size={13} aria-hidden="true" />
                    )}
                    {cuesheetPlayoutConfirmationLabel(
                      observation,
                      status.nowMs,
                      status.paused,
                    )}
                  </p>
                  <p>
                    {tr("마지막 화면 확인")}{" "}
                    {!validDate ? (
                      lastConfirmedAtMs === null ? (
                        tr("아직 없음")
                      ) : (
                        tr("시각 확인 필요")
                      )
                    ) : (
                      <time dateTime={validDate.toISOString()}>
                        {validDate.toLocaleString(formatLocale(), {
                          hour12: false,
                        })}
                      </time>
                    )}
                  </p>
                  {session.observed.layers.length > 0 ? (
                    <ul
                      aria-label={tr("{{value0}} 관측된 큐시트 항목", {
                        value0: session.project.title,
                      })}
                    >
                      {session.observed.layers.map((layer) => (
                        <li key={layer.blockId}>
                          <strong>{layer.title}</strong>
                          {!layer.sourcePresent ? (
                            <small>
                              {tr("원본 항목 삭제됨 · 출력에 고정된 자료")}
                            </small>
                          ) : (
                            <>
                              {layer.currentTitle !== layer.title && (
                                <small>
                                  {tr("원본 이름: {{value0}}", {
                                    value0: layer.currentTitle,
                                  })}
                                </small>
                              )}
                              {layer.sourceChanged && (
                                <small>
                                  {tr(
                                    "큐시트 수정 미반영 · 출력의 고정본 유지",
                                  )}
                                </small>
                              )}
                            </>
                          )}
                          <small>
                            {tr(
                              "{{value0}} · 위치{{value1}}{{value2}} · 폭 {{value3}}{{value4}}",
                              {
                                value0:
                                  layer.sequenceTitle ?? tr("이전 시퀀스"),
                                value1: " ",
                                value2: layer.startGu,
                                value3: layer.widthGu,
                                value4: layer.htmlStep
                                  ? ` · HTML 단계 ${layer.htmlStepLabel || layer.htmlStep}`
                                  : "",
                              },
                            )}
                          </small>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>{tr("이 큐시트에서 관측된 출력 항목이 없습니다.")}</p>
                  )}
                  {!isConfirmed && session.observed.layers.length > 0 && (
                    <p>
                      {tr(
                        "마지막 관측 내용이며 현재 출력 여부는 확인되지 않았습니다.",
                      )}
                    </p>
                  )}
                  {session.pending && (
                    <p>
                      {tr("{{value0}} 요청 ·{{value1}}{{value2}}", {
                        value0: playoutCommandLabels[session.pending.kind],
                        value1: " ",
                        value2:
                          session.pending.status === "failed"
                            ? tr("실패")
                            : session.pending.status === "unconfirmed"
                              ? tr("적용 결과 미확인")
                              : session.pending.status === "applied"
                                ? tr("화면 반영 확인")
                                : tr("화면 반영 확인 전"),
                      })}
                    </p>
                  )}
                </div>
                <Button asChild variant="outline" size="sm">
                  <Link
                    to="/playout/$projectId"
                    params={{ projectId: session.project.id }}
                    search={{ workspace }}
                    aria-label={tr("{{value0}} 송출 프로젝트 확인", {
                      value0: session.project.title,
                    })}
                  >
                    {tr("확인 ")}
                    <ArrowUpRight size={14} aria-hidden="true" />
                  </Link>
                </Button>
              </div>
            );
          })}
          {!status.observations.length && (
            <p>
              {initialLoading
                ? tr("리허설 출력 상태를 확인하고 있습니다.")
                : needsAttention
                  ? tr(
                      "현재 리허설 출력 상태를 확인하지 못했습니다. 다시 확인해 주세요.",
                    )
                  : tr("이 큐시트에 연결된 리허설 출력이 없습니다.")}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
