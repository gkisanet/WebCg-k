import type { PlayoutExecutionSession, PlayoutProject } from "@webcg/contracts";
import { Maximize2, MousePointer2, RefreshCw } from "lucide-react";
import { type ReactNode, useMemo, useState, useSyncExternalStore } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { tr, useLocale } from "../../i18n";

import type { GraphicApi } from "../../services/api";
import { HintButton } from "./HintButton";
import { LocalProgramMonitor } from "./LocalProgramMonitor";
import type { LocalPgm } from "./local-pgm";
import {
  MonitorBackdropProvider,
  MonitorTools,
  useMonitorAppearance,
} from "./MonitorTools";
import { ProgramMonitor } from "./ProgramMonitor";
import {
  buildPgmWatchFrame,
  confirmedPgmObservation,
  pgmWatchIdentityKey,
} from "./pgm-watch-model";
import { usePgmWatch } from "./usePgmWatch";

const emptySubscribe = () => () => {};
const emptySnapshot = () => null;

function frameFailure(reason: unknown) {
  switch (reason instanceof Error ? reason.message : "") {
    case "pgm_watch_profile_mismatch":
      return "출력 프로필 또는 리허설·본방 구분이 달라 합성할 수 없습니다. 프로젝트 탭에서 개별 확인하세요.";
    case "pgm_watch_layer_limit":
      return "합성 재현은 전체 그래픽 16개까지 가능합니다. 일부 그래픽을 생략하지 않습니다.";
    case "pgm_watch_asset_conflict":
      return "같은 자산 버전의 고정 자료가 서로 달라 합성할 수 없습니다.";
    default:
      return "선택한 출력 전체의 고정 자료를 확인하지 못했습니다.";
  }
}

/** PGM tabs are personal watch state; execution stays in ProjectWorkspace. */
export function PgmPanel({
  api,
  project,
  showCommandTarget = true,
  mode = "rehearsal",
  actions,
  localPgm,
  executionSession,
  serverNow,
}: {
  api: GraphicApi;
  project: Pick<PlayoutProject, "id" | "title" | "outlet">;
  showCommandTarget?: boolean;
  mode?: "rehearsal" | "live";
  actions?: ReactNode;
  localPgm?: LocalPgm;
  executionSession?: PlayoutExecutionSession | null;
  serverNow?: () => number;
}) {
  useLocale();
  const localIntent = useSyncExternalStore(
    localPgm?.subscribe ?? emptySubscribe,
    localPgm?.snapshot ?? emptySnapshot,
  );
  const appearance = useMonitorAppearance();
  const watch = usePgmWatch(api, project, true, undefined, mode);
  const [renderAttempt, setRenderAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const composite = watch.selection.kind === "composite";
  const showComposite = composite || watch.targets.length > 1;
  const selectedId =
    watch.selection.kind === "project" ? watch.selection.projectId : null;
  const chosen = useMemo(
    () =>
      composite
        ? watch.targets
        : watch.targets.filter(
            ({ summary }) => summary.identity.projectId === selectedId,
          ),
    [composite, watch.targets, selectedId],
  );
  const identities = useMemo(
    () => chosen.map(({ summary }) => summary.identity),
    [chosen],
  );
  const frameResult = useMemo(() => {
    if (!watch.canRender || !identities.length)
      return { frame: null, error: "" };
    try {
      return {
        frame: buildPgmWatchFrame(watch.details, {
          workspaceId: api.workspace,
          outlet: project.outlet,
          nowMs: performance.now(),
          expectedIdentities: identities,
        }),
        error: "",
      };
    } catch (reason) {
      return { frame: null, error: frameFailure(reason) };
    }
  }, [
    api.workspace,
    project.outlet,
    watch.canRender,
    watch.details,
    identities,
  ]);
  const confirmed =
    !!frameResult.frame &&
    chosen.length === watch.details.length &&
    chosen.every((target) => {
      const detail = watch.details.find(
        ({ detail }) =>
          pgmWatchIdentityKey(detail.observation.identity) ===
          pgmWatchIdentityKey(target.summary.identity),
      );
      return (
        !!detail &&
        target.summary.observed.hash ===
          detail.detail.observation.observed.hash &&
        target.summary.observed.sequence ===
          detail.detail.observation.observed.sequence &&
        target.summary.observed.bootId ===
          detail.detail.observation.observed.bootId &&
        confirmedPgmObservation(target, watch.nowMs, watch.paused) &&
        confirmedPgmObservation(detail, watch.nowMs, watch.paused)
      );
    });
  const current = watch.targets.find(
    ({ summary }) => summary.identity.projectId === project.id,
  );
  const tabs = [
    {
      key: "current",
      projectId: project.id,
      title: project.title,
      summary: current,
    },
    ...watch.targets
      .filter(({ summary }) => summary.identity.projectId !== project.id)
      .map((target) => ({
        key: `project:${target.summary.identity.projectId}`,
        projectId: target.summary.identity.projectId,
        title: target.summary.project.title,
        summary: target,
      })),
  ];
  const activeKey = composite
    ? "combined"
    : (tabs.find((tab) => tab.projectId === selectedId)?.key ?? "current");
  const label = composite
    ? "합성 재현"
    : (tabs.find((tab) => tab.projectId === selectedId)?.title ??
      project.title);
  const message =
    (!watch.allowed ? "출력 조회 권한 확인 필요" : "") ||
    watch.error ||
    frameResult.error ||
    (!identities.length
      ? "실행 세션을 연결하면 현재 출력이 표시됩니다."
      : "확인된 출력 자료를 준비하고 있습니다.");
  function select(key: string) {
    if (key === "combined") watch.select({ kind: "composite" });
    else {
      const tab = tabs.find((tab) => tab.key === key);
      if (tab) watch.select({ kind: "project", projectId: tab.projectId });
    }
  }
  return (
    <>
      <div
        className="playout-pgm-view"
        data-checker={appearance.checker}
        data-safe={appearance.safe}
        data-live={
          confirmed &&
          (!!frameResult.frame?.layers.length ||
            frameResult.frame?.contributors.some(
              (c) => !!c.detail.snapshot.whiteboard,
            ))
        }
      >
        <div className="playout-panel-heading playout-pgm-heading">
          <h2>
            PGM{" "}
            <small>
              {mode === "live" ? tr("본방 출력") : tr("리허설 출력")}
            </small>
          </h2>
          <select
            className="playout-pgm-target"
            aria-label={tr("PGM 보기")}
            value={activeKey}
            title={tr("{{value0}} · 감시 대상 선택 (송출 조작 대상은 유지)", {
              value0: label,
            })}
            onChange={(event) => select(event.target.value)}
          >
            {tabs.map((tab) => (
              <option
                key={tab.key}
                value={tab.key}
                data-project-id={tab.projectId}
              >
                {tab.title} ·{" "}
                {tab.summary
                  ? tab.summary.summary.identity.profile.toUpperCase()
                  : tr("실행 세션 없음")}
              </option>
            ))}
            {showComposite && (
              <option value="combined">{tr("전체 합성 재현")}</option>
            )}
          </select>
          <span
            className="playout-pgm-confirmation"
            title={tr("{{value0}} · 출력 상태 재현{{value1}}", {
              value0: label,
              value1: frameResult.frame
                ? ` · ${frameResult.frame.profile.toUpperCase()}`
                : "",
            })}
          >
            {localIntent?.active &&
            !composite &&
            selectedId === project.id &&
            localIntent.status !== "confirmed"
              ? localIntent.status === "uncertain"
                ? tr("출력 미확인")
                : tr("출력 확인 중")
              : confirmed
                ? tr("적용 확인")
                : !identities.length
                  ? tr("미연결")
                  : watch.error ||
                      frameResult.error ||
                      watch.paused ||
                      frameResult.frame ||
                      chosen.some(
                        (target) =>
                          !confirmedPgmObservation(
                            target,
                            watch.nowMs,
                            watch.paused,
                          ),
                      )
                    ? tr("확인 중단")
                    : tr("확인 중")}
          </span>
          {showCommandTarget && (composite || selectedId !== project.id) && (
            <span
              className="playout-pgm-command-target"
              data-command-project-id={project.id}
              title={tr("Space·OUT·즉시 끄기 대상: {{value0}}", {
                value0: project.title,
              })}
            >
              <span>{tr("조작:")}</span>
              <MousePointer2 size={13} aria-hidden="true" /> {project.title}
            </span>
          )}
          <MonitorTools name="PGM" appearance={appearance} />
          <HintButton
            variant="ghost"
            size="icon-xs"
            aria-label={tr("PGM 모니터 확대")}
            hint={tr("개인 감시 화면 확대")}
            onClick={() => setExpanded(true)}
          >
            <Maximize2 aria-hidden="true" />
          </HintButton>
          <Button
            variant="ghost"
            size="icon-xs"
            type="button"
            aria-label={tr("PGM 상태 새로고침")}
            title={tr("PGM 상태 새로고침")}
            disabled={!api.allowed() || watch.refreshing}
            aria-busy={watch.refreshing}
            onClick={() => {
              watch.refresh();
              setRenderAttempt((value) => value + 1);
            }}
          >
            <RefreshCw size={13} aria-hidden="true" />
          </Button>
          {actions}
        </div>
        <div className="playout-pgm-panel">
          <MonitorBackdropProvider value={appearance.backdrop.state}>
            {localPgm &&
            executionSession &&
            !composite &&
            selectedId === project.id ? (
              <LocalProgramMonitor
                api={api}
                session={executionSession}
                local={localPgm}
                serverNow={serverNow}
              />
            ) : (
              <ProgramMonitor
                api={api}
                frame={frameResult.frame}
                confirmed={confirmed}
                message={message}
                composite={composite}
                retryVersion={renderAttempt}
              />
            )}
          </MonitorBackdropProvider>
        </div>
      </div>
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent
          className="playout-monitor-dialog"
          data-checker={appearance.checker}
          data-safe={appearance.safe}
        >
          <DialogHeader>
            <DialogTitle>PGM · {label}</DialogTitle>
            <DialogDescription>
              {tr("출력 상태 재현 · 조작 대상: {{value0}}", {
                value0: project.title,
              })}
            </DialogDescription>
          </DialogHeader>
          <MonitorBackdropProvider value={appearance.backdrop.state}>
            {localPgm &&
            executionSession &&
            !composite &&
            selectedId === project.id ? (
              <LocalProgramMonitor
                api={api}
                session={executionSession}
                local={localPgm}
                serverNow={serverNow}
              />
            ) : (
              <ProgramMonitor
                api={api}
                frame={frameResult.frame}
                confirmed={confirmed}
                message={message}
                composite={composite}
                retryVersion={renderAttempt}
              />
            )}
          </MonitorBackdropProvider>
        </DialogContent>
      </Dialog>
    </>
  );
}
