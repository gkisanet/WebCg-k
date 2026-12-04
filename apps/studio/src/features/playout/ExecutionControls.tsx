import { Link } from "@tanstack/react-router";
import {
  hasAutomaticPlayoutQualification,
  isHtmlPlayoutInput,
  isNativeMotionPlayoutInput,
  jobRoleLabels,
  type PlayoutProject,
} from "@webcg/contracts";
import {
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  Copy,
  ExternalLink,
  Layers,
  Monitor,
  MoreHorizontal,
  RefreshCw,
  ShieldCheck,
  Square,
  Unplug,
} from "lucide-react";
import { type RefObject, useContext, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { TooltipProvider } from "../../components/ui/tooltip";
import { formatLocale, tr, useLocale } from "../../i18n";
import {
  WorkSettingsContent,
  WorkSettingsTarget,
} from "../../shell/work-context";
import { describeCommandFailure } from "./command-failure";
import { HintButton } from "./HintButton";
import { OutputControl } from "./OutputControl";
import {
  hasConfirmedExecutionOutput,
  hasStaleExecutionConfirmation,
  isRendererSilent,
} from "./output-control-state";
import { PresenceDashboard } from "./PresenceDashboard";
import { UpdateOutput, type UpdateOutputControl } from "./UpdateOutput";
import type { usePlayoutExecution } from "./usePlayoutExecution";

type Execution = ReturnType<typeof usePlayoutExecution>;
type Props = {
  execution: Execution;
  sequenceId: string;
  selectedBlockId: string | null;
  project: PlayoutProject;
  hasDraft: boolean;
  playheadGu?: number;
  section:
    | "header"
    | "dashboard"
    | "transport"
    | "timeline"
    | "status"
    | "active";
};

function executionStepLabel(
  input:
    | import("@webcg/contracts").HtmlPlayoutInput
    | import("@webcg/contracts").NativeMotionPlayoutInput,
) {
  if (isNativeMotionPlayoutInput(input))
    return (
      input.program.motion.steps.find((s) => s.id === input.step)?.name ||
      input.step
    );
  return (
    input.document.steps.find((s) => s.id === input.step)?.label || input.step
  );
}

export {
  hasConfirmedExecutionOutput,
  isRendererSilent,
} from "./output-control-state";

const OUTPUT_SILENT =
  "출력 연결이 끊겼습니다. 자동 재연결을 기다리거나 출력 주소를 확인하세요.";

function outputState(execution: Execution) {
  if (execution.session?.forcedStop) return "강제 종료됨";
  if (!execution.session) return "출력 대기";
  if (!execution.session.renderer) return "출력 창을 열어 주세요";
  if (isRendererSilent(execution.session, execution.serverNow()))
    return "출력 창 응답 없음";
  if (hasStaleExecutionConfirmation(execution.session, execution.serverNow()))
    return "출력 확인 중단";
  if (!hasConfirmedExecutionOutput(execution.session, execution.serverNow()))
    return "출력 확인 중";
  return execution.session.observed.snapshot.layers.length ||
    execution.session.observed.snapshot.whiteboard
    ? "출력 확인됨"
    : "투명 출력 확인됨";
}

function HeaderControls({ execution, project }: Props) {
  useLocale();
  const [copied, setCopied] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const session = execution.session;
  const connections = (execution.outputConnections ?? []).filter(
    (c) => execution.serverNow() - c.lastSeenAtMs < 5000,
  );
  const confirmed = connections.filter(
    (c) =>
      c.sequence === session?.progress && c.hash === session?.observed.hash,
  );
  const outputProfile =
    session?.identity.profile ?? execution.outputProfile ?? "hd";
  const modeLabel = execution.mode === "live" ? "본방송" : "리허설";
  return (
    <div className="playout-execution-header playout-operation-bar">
      <OutputControl execution={execution} projectTitle={project.title}>
        <DropdownMenu
          onOpenChange={(open) => {
            if (open) setCopied(null);
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button
              variant="quiet"
              size="sm"
              disabled={!execution.eligible}
              className="playout-open-output"
              aria-label={tr("출력창 메뉴")}
              title={tr("출력 창 열기 · {{value0}} · {{value1}}", {
                value0: modeLabel,
                value1: outputState(execution),
              })}
            >
              <ExternalLink aria-hidden="true" />
              {tr("출력창")}
              <ChevronDown aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            sideOffset={8}
            className="playout-output-menu"
            aria-label={tr("출력창 설정")}
          >
            <div className="playout-output-menu-status" role="status">
              <span
                className="playout-output-menu-dot"
                data-confirmed={
                  connections.length > 0 &&
                  confirmed.length === connections.length
                }
                aria-hidden="true"
              />
              {connections.length
                ? tr("출력 {{value0}}/{{value1}} 확인", {
                    value0: confirmed.length,
                    value1: connections.length,
                  })
                : tr("연결된 출력창 없음")}
            </div>
            <DropdownMenuItem
              className="playout-output-menu-open"
              aria-label={tr("출력 창 열기")}
              onSelect={() => void execution.openOutput()}
            >
              <ExternalLink aria-hidden="true" />
              <span>{tr("출력창 열기")}</span>
              <span className="playout-output-menu-current">
                {outputProfile === "uhd" ? "UHD" : "HD"}
              </span>
            </DropdownMenuItem>
            {(
              [
                {
                  profile: "hd",
                  label: "HD",
                  size: "1920 × 1080",
                  alias: "2K",
                },
                {
                  profile: "uhd",
                  label: "UHD",
                  size: "3840 × 2160",
                  alias: "4K",
                },
              ] as const
            ).map(({ profile, label, size, alias }) => (
              <DropdownMenuItem
                key={profile}
                className="playout-output-menu-copy"
                disabled={copying}
                aria-label={tr("{{value0}} 출력 주소 복사", { value0: alias })}
                onSelect={(event) => {
                  event.preventDefault();
                  setCopying(true);
                  void execution
                    .copyOutputUrl(profile)
                    .then((ok) => setCopied(ok ? profile : null))
                    .finally(() => setCopying(false));
                }}
              >
                <span className="playout-output-menu-profile">{label}</span>
                <span className="playout-output-menu-size">{size}</span>
                <span
                  className="playout-output-menu-copy-action"
                  data-copied={copied === profile}
                >
                  {copied === profile ? (
                    <>
                      <CheckCircle2 aria-hidden="true" />
                      {tr("복사됨")}
                    </>
                  ) : (
                    <>
                      <Copy aria-hidden="true" />
                      {tr("복사")}
                    </>
                  )}
                </span>
              </DropdownMenuItem>
            ))}
            <p className="playout-output-menu-note">
              {tr("현재 {{value0}} 출력 · {{value1}}는 전환 후 연결", {
                value0: outputProfile === "uhd" ? "UHD" : "HD",
                value1: outputProfile === "uhd" ? "HD" : "UHD",
              })}
            </p>
          </DropdownMenuContent>
        </DropdownMenu>
      </OutputControl>
    </div>
  );
}

function DashboardControls({ execution, project, hasDraft }: Props) {
  useLocale();
  const [resetOpen, setResetOpen] = useState(false);
  const profile = execution.outputProfile;
  const setProfile = execution.setOutputProfile;
  const [selectedOperatorId, setSelectedOperatorId] = useState("");
  const session = execution.session;
  const main = execution.role === "main";
  const now = execution.serverNow();
  const holder =
    session?.lease.holder && (session.lease.expiresAtMs ?? 0) > now
      ? session.lease.holder
      : null;
  const holderName =
    execution.controllers.find((c) => c.controllerId === holder?.controllerId)
      ?.label ?? "다른 사용자";
  const ownWindow = holder?.actorId === execution.owner;
  const requests = (session?.controlRequests ?? []).filter(
    (r) => now - r.requestedAtMs < 60_000,
  );
  const requested = requests.some(
    (r) => r.controllerId === execution.controllerId,
  );
  const operator = execution.operators.find(
    (item) => item.actorId === selectedOperatorId,
  );
  const blocked = execution.busy || execution.uncertain;
  const resetLabel =
    execution.resetState === "requesting"
      ? "초기화 요청 중"
      : execution.resetState === "waiting"
        ? "출력 확인 중"
        : execution.resetState === "failed"
          ? "초기화 재시도"
          : execution.resetState === "complete"
            ? "초기화 완료"
            : "타임라인 초기화";
  const settings = useContext(WorkSettingsTarget);
  const loadOperators = useRef(execution.loadOperators);
  loadOperators.current = execution.loadOperators;
  useEffect(() => {
    if (
      settings.open &&
      settings.activeSection === "output" &&
      execution.canManage
    )
      void loadOperators.current();
  }, [settings.open, settings.activeSection, execution.canManage]);
  const incomingRequests = main
    ? requests.filter(
        (request) =>
          request.controllerId !== execution.controllerId &&
          execution.controllers.some(
            (c) => c.controllerId === request.controllerId && c.qualified,
          ),
      )
    : [];
  return (
    <TooltipProvider delayDuration={350}>
      <section
        className="playout-operator-dashboard"
        aria-label={tr("송출 운영 대시보드")}
        data-mode={execution.mode}
      >
        <div className="playout-operator-dock" data-controlling={main}>
          {main ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="quiet"
                  size="sm"
                  disabled={blocked}
                  className="playout-control-owner"
                  aria-label={tr("조작 중")}
                  title={tr("현재 이 창에서 조작 중 · 조작권 반납 및 인계")}
                >
                  <ShieldCheck aria-hidden="true" />
                  {tr(" 조작 중")}
                  {incomingRequests.length > 0 && (
                    <span className="playout-request-count" aria-hidden="true">
                      {incomingRequests.length}
                    </span>
                  )}
                  <ChevronDown aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>{tr("이 창에서 조작 중")}</DropdownMenuLabel>
                {incomingRequests.map((request) => (
                  <DropdownMenuItem
                    key={request.controllerId}
                    disabled={blocked}
                    onSelect={() =>
                      void execution.lease("transfer", request.controllerId)
                    }
                  >
                    <ArrowRightLeft aria-hidden="true" />
                    {
                      execution.controllers.find(
                        (c) => c.controllerId === request.controllerId,
                      )?.label
                    }
                    {tr("님에게 넘겨주기")}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={blocked}
                  onSelect={() => void execution.lease("release")}
                >
                  <Unplug aria-hidden="true" />
                  {tr(" 조작권 내려놓기")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button
              size="sm"
              className="playout-claim-control"
              disabled={
                !execution.eligible || blocked || (!session && hasDraft)
              }
              title={
                !execution.eligible
                  ? tr(
                      "출력 조작 권한 없음 · 디자이너·송출 운영 직종 또는 별도 조작 자격이 필요합니다.",
                    )
                  : !session && hasDraft
                    ? tr("미적용 입력을 저장한 뒤 조작을 시작하세요.")
                    : !holder
                      ? tr(
                          "타임라인 플레이헤드 조작권 가져오기 · HTML 그래픽은 송출 권한으로 개별 제어합니다.",
                        )
                      : ownWindow
                        ? tr("같은 계정의 다른 창에서 조작 중")
                        : tr("{{value0}} 조작 중{{value1}}", {
                            value0: holderName,
                            value1: requested
                              ? tr(" · 인계 요청 취소")
                              : tr(" · 인계 요청하기"),
                          })
              }
              onClick={() =>
                !holder || ownWindow
                  ? void execution.claim(profile)
                  : void execution.lease(
                      requested ? "cancel-request" : "request",
                    )
              }
            >
              <ShieldCheck aria-hidden="true" />
              {!holder
                ? tr("조작하기")
                : ownWindow
                  ? tr("이 창에서 조작")
                  : requested
                    ? tr("요청 취소")
                    : tr("조작 요청")}
            </Button>
          )}
          <Dialog open={resetOpen} onOpenChange={setResetOpen}>
            <DialogTrigger asChild>
              <Button
                variant="quiet"
                size="sm"
                aria-label={
                  resetLabel === "타임라인 초기화"
                    ? resetLabel
                    : tr("타임라인 초기화 · {{value0}}", { value0: resetLabel })
                }
                className="playout-reset-rehearsal"
                aria-busy={
                  execution.resetState === "requesting" ||
                  execution.resetState === "waiting"
                }
                disabled={
                  execution.mode !== "rehearsal" ||
                  !execution.eligible ||
                  (!main &&
                    execution.resetState !== "failed" &&
                    execution.resetState !== "waiting") ||
                  execution.resetState === "requesting"
                }
                title={
                  execution.mode !== "rehearsal"
                    ? tr("리허설 모드에서 초기화할 수 있습니다.")
                    : execution.resetState === "complete"
                      ? tr("초기화 완료 · 새 리허설을 시작할 수 있습니다.")
                      : execution.resetState === "failed"
                        ? tr("초기화 미완료 · 연결을 확인하고 다시 시도하세요.")
                        : execution.resetState === "requesting" ||
                            execution.resetState === "waiting"
                          ? tr("초기화 대기 · 출력 확인을 기다리고 있습니다.")
                          : tr(
                              "리허설 출력을 끄고 현재 시퀀스의 재생 위치·송출 완료 표시를 초기화합니다.",
                            )
                }
              >
                {execution.resetState === "complete" ? (
                  <CheckCircle2 aria-hidden="true" />
                ) : execution.resetState === "failed" ? (
                  <CircleAlert aria-hidden="true" />
                ) : (
                  <RefreshCw aria-hidden="true" />
                )}
                <span className="playout-reset-label" role="status">
                  {resetLabel}
                </span>
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{tr("타임라인 초기화")}</DialogTitle>
                <DialogDescription>
                  {tr(
                    "리허설 출력을 끕니다. 출력 종료가 확인되면 현재 시퀀스의 재생 위치를 처음으로 돌리고 PGM·PVW·준비 상태·송출 완료 색상을 초기화합니다. 확인 전에는 기존 송출 완료 표시를 유지합니다. 편집 내용·작업 기록·출력 연결·조작권은 유지합니다.",
                  )}
                </DialogDescription>
              </DialogHeader>
              <Button
                onClick={() => {
                  setResetOpen(false);
                  void execution.resetRehearsal();
                }}
              >
                {execution.resetState === "waiting"
                  ? tr("초기화 결과 다시 확인")
                  : execution.resetState === "failed"
                    ? tr("초기화 다시 시도")
                    : tr("리허설 출력 끄고 초기화")}
              </Button>
            </DialogContent>
          </Dialog>
          <PresenceDashboard execution={execution} />
        </div>
      </section>
      {incomingRequests.length > 0 && (
        <span className="sr-only" role="status">
          {tr("조작권 인계 요청 {{value0}}건 · 조작 중 메뉴에서 확인하세요.", {
            value0: incomingRequests.length,
          })}
        </span>
      )}
      <WorkSettingsContent
        section="output"
        label={tr("출력·조작권")}
        order={30}
      >
        <fieldset className="work-settings-section" disabled={blocked}>
          <legend>{tr("출력 화면")}</legend>
          <label>
            {tr("출력 크기")}
            <select
              aria-label={tr("출력 크기")}
              value={session?.identity.profile ?? profile}
              disabled={!!session}
              onChange={(event) =>
                setProfile(event.target.value === "uhd" ? "uhd" : "hd")
              }
            >
              <option value="hd">HD · 1920 × 1080</option>
              <option value="uhd">UHD · 3840 × 2160</option>
            </select>
          </label>
          <p>{outputState(execution)}</p>
          <Button
            variant="quiet"
            className="ui-tonal-action"
            disabled={!execution.eligible}
            onClick={() => void execution.openOutput()}
          >
            {tr("출력 창 열기")}
          </Button>
          <Button variant="quiet" onClick={() => void execution.refresh()}>
            {tr("연결 다시 확인")}
          </Button>
          {hasDraft && !session && (
            <p className="playout-muted">
              {tr("미적용 입력을 저장한 뒤 조작을 시작하세요.")}
            </p>
          )}
          {!execution.eligible && (
            <p className="playout-muted">{tr("출력 조작 권한 없음")}</p>
          )}
        </fieldset>
        {execution.eligible && (
          <Link
            to="/settings/devices"
            search={{ workspace: project.workspaceId }}
          >
            {tr("출력 클라이언트 등록·연결")}
          </Link>
        )}
        {execution.canManage && (
          <details className="playout-operator-settings">
            <summary>{tr("조작 가능 사용자 관리")}</summary>
            <p className="playout-muted">
              {tr(
                "디자이너·송출 운영은 바로 조작할 수 있습니다. 먼저 조작하기를 누른 사람이 타임라인 플레이헤드를 조작합니다. HTML 그래픽은 송출 권한이 있는 참여자가 개별 제어합니다.",
              )}
            </p>
            <fieldset className="work-settings-section" disabled={blocked}>
              <legend>{tr("웹 출력 조작 자격")}</legend>
              <label>
                {tr("참여자")}
                <select
                  aria-label={tr("조작 자격 참여자")}
                  value={selectedOperatorId}
                  onChange={(event) =>
                    setSelectedOperatorId(event.target.value)
                  }
                >
                  <option value="">{tr("참여자 선택")}</option>
                  {execution.operators.map((item) => (
                    <option key={item.actorId} value={item.actorId}>
                      {item.label} · {tr(jobRoleLabels[item.jobRole])}
                      {hasAutomaticPlayoutQualification(item.jobRole)
                        ? tr(" · 직종으로 자동 허용")
                        : item.allowed
                          ? tr(" · 허용")
                          : ""}
                    </option>
                  ))}
                </select>
              </label>
              {operator &&
                !hasAutomaticPlayoutQualification(operator.jobRole) && (
                  <Button
                    variant="quiet"
                    className="ui-tonal-action"
                    onClick={() =>
                      void execution.qualify(operator, !operator.allowed)
                    }
                  >
                    {operator.allowed
                      ? tr("조작 자격 회수")
                      : tr("조작 자격 허용")}
                  </Button>
                )}
            </fieldset>
          </details>
        )}
      </WorkSettingsContent>
    </TooltipProvider>
  );
}

function TransportControls(props: Props) {
  useLocale();
  const { execution, selectedBlockId, project, hasDraft } = props;
  const session = execution.session;
  const reason = positionOutputReason(execution, hasDraft);
  const outgoing = hasConfirmedExecutionOutput(session, execution.serverNow())
    ? session?.observed.snapshot.layers.find(
        (layer) => layer.blockId === selectedBlockId,
      )
    : undefined;
  const details = useRef<HTMLButtonElement>(null);
  const update = useRef<UpdateOutputControl>(null);
  const [listOpen, setListOpen] = useState(false);
  const confirmed =
    hasConfirmedExecutionOutput(session, execution.serverNow()) &&
    !isRendererSilent(session, execution.serverNow());
  return (
    <section
      className="playout-output-tools"
      aria-label={tr("{{value0}} 출력 조작", {
        value0: execution.mode === "live" ? tr("본방") : tr("리허설"),
      })}
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={details}
            variant="quiet"
            size="icon-sm"
            aria-label={tr("출력 세부 조작")}
            title={tr("출력 목록·내용 갱신·선택 OUT")}
          >
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="playout-output-menu">
          <DropdownMenuLabel>
            {project.title} ·{" "}
            {execution.mode === "live" ? tr("본방") : tr("리허설")}
          </DropdownMenuLabel>
          {reason && <DropdownMenuLabel>{reason}</DropdownMenuLabel>}
          <DropdownMenuItem
            disabled={!session}
            onSelect={() => setListOpen(true)}
          >
            <Layers aria-hidden="true" />
            {tr(" 출력 그래픽 목록")}
            <span className="playout-output-menu-count">
              {confirmed
                ? (session?.observed.snapshot.layers.length ?? 0) +
                  (session?.observed.snapshot.whiteboard ? 1 : 0)
                : tr("확인 중단")}
            </span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>
            {outgoing
              ? tr("선택: {{value0}}", { value0: outgoing.block.usage.title })
              : tr(
                  "출력 중인 그래픽을 선택하면 갱신·OUT을 사용할 수 있습니다.",
                )}
          </DropdownMenuLabel>
          <DropdownMenuItem
            disabled={!!reason || !outgoing || !confirmed}
            onSelect={() => void update.current?.open()}
          >
            <RefreshCw aria-hidden="true" />
            {tr(" 출력 내용 갱신")}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!!reason || !outgoing || !confirmed}
            onSelect={() => outgoing && void execution.out(outgoing.blockId)}
            onFocus={() =>
              outgoing &&
              execution.warmAction({ kind: "out", blockId: outgoing.blockId })
            }
            onPointerEnter={() =>
              outgoing &&
              execution.warmAction({ kind: "out", blockId: outgoing.blockId })
            }
            onBlur={execution.restoreWarmPosition}
            onPointerLeave={execution.restoreWarmPosition}
          >
            <Square aria-hidden="true" />
            {tr(" 선택 그래픽 OUT")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ActiveOutput
        {...props}
        open={listOpen}
        onOpenChange={setListOpen}
        hideTrigger
        returnFocus={details}
      />
      <UpdateOutput
        execution={execution}
        project={project}
        selectedBlockId={selectedBlockId}
        blocked={!!reason}
        outputReady={confirmed}
        control={update}
        hideTrigger
        returnFocus={details}
      />
    </section>
  );
}

export function positionOutputReason(execution: Execution, hasDraft: boolean) {
  const session = execution.session;
  if (!session) return "출력을 연결하세요.";
  if (execution.role !== "main" || !execution.eligible)
    return "상단의 조작하기로 조작권을 가져오세요.";
  if (execution.uncertain) return "이전 명령의 결과를 확인하세요.";
  if (
    execution.cutBusy ||
    execution.cutPending ||
    execution.autoRunning ||
    execution.resetState === "requesting" ||
    execution.resetState === "waiting"
  )
    return "현재 요청의 완료를 기다리세요.";
  if (session.reconciliationRequired)
    return "출력 연결을 복원하고 결과를 확인하세요.";
  if (hasDraft) return "미적용 입력을 저장하거나 버리세요.";
  if (isRendererSilent(session, execution.serverNow())) return OUTPUT_SILENT;
  if (!hasConfirmedExecutionOutput(session, execution.serverNow()))
    return "출력 창을 연결하고 적용 확인을 기다리세요.";
  return null;
}

function TimelineControl({ execution, project, sequenceId, hasDraft }: Props) {
  useLocale();
  const sequence = project.sequences.find((item) => item.id === sequenceId);
  const armed = execution.session?.armedSequence;
  const current =
    armed?.id === sequenceId &&
    armed.revision === sequence?.revision &&
    armed.projectRevision === project.revision;
  return (
    <div className="playout-timeline-execution">
      {armed && (
        <span
          title={
            project.sequences.find((item) => item.id === armed.id)?.title ??
            tr("실행 시퀀스")
          }
        >
          {tr("실행:{{value0}}{{value1}}", {
            value0: " ",
            value1:
              project.sequences.find((item) => item.id === armed.id)?.title ??
              tr("고정 시퀀스"),
          })}
        </span>
      )}
      <HintButton
        variant="quiet"
        size="sm"
        type="button"
        disabled={
          !execution.session ||
          execution.role !== "main" ||
          !execution.eligible ||
          execution.busy ||
          execution.uncertain ||
          !!execution.commandPending ||
          execution.session.reconciliationRequired ||
          hasDraft ||
          current
        }
        onClick={() => void execution.arm(sequenceId)}
        aria-label={tr("다음 TAKE부터 사용")}
        reason={
          !execution.session
            ? tr("조작하기로 출력을 준비하세요.")
            : execution.role !== "main" || !execution.eligible
              ? tr("상단의 조작하기로 조작권을 가져오세요.")
              : execution.commandPending &&
                  isRendererSilent(execution.session, execution.serverNow())
                ? OUTPUT_SILENT
                : execution.busy || execution.commandPending
                  ? tr("현재 요청의 완료를 기다리세요.")
                  : execution.uncertain ||
                      execution.session.reconciliationRequired
                    ? tr("출력 상태를 확인하세요.")
                    : hasDraft
                      ? tr("미적용 입력을 저장하거나 버리세요.")
                      : current
                        ? tr("현재 실행 시퀀스입니다.")
                        : null
        }
        title={tr(
          "현재 출력을 유지하고 다음 TAKE부터 선택 시퀀스를 사용합니다.",
        )}
      >
        <ArrowRightLeft aria-hidden="true" />
        {tr(" 다음 TAKE부터 사용")}
      </HintButton>
    </div>
  );
}

function StatusControls({ execution }: Props) {
  useLocale();
  // Keyed by command so a later failure never opens on its own.
  const [explainedId, setExplainedId] = useState<string | null>(null);
  const session = execution.session;
  const command = execution.command;
  const names = {
    accepted: "명령 접수",
    preparing: "화면 준비",
    applied: "화면 적용 확인",
    failed: "명령 실패",
    unconfirmed: "적용 확인 불가",
  };
  const confirmed =
    hasConfirmedExecutionOutput(session, execution.serverNow()) &&
    !isRendererSilent(session, execution.serverNow());
  const failure = command ? describeCommandFailure(command) : null;
  return (
    <div className="playout-execution-status" role="status">
      <span>
        {confirmed ? (
          <CheckCircle2 aria-hidden="true" />
        ) : (
          <Monitor aria-hidden="true" />
        )}
        {outputState(execution)}
        {command && failure ? (
          <>
            {" · "}
            <Button
              variant="link"
              size="xs"
              type="button"
              className="playout-command-failure"
              aria-haspopup="dialog"
              aria-label={tr("{{value0}} 이유 보기", {
                value0: names[command.status],
              })}
              title={tr("{{value0}} 이유 보기", {
                value0: names[command.status],
              })}
              onClick={() => setExplainedId(command.id)}
            >
              <CircleAlert aria-hidden="true" />
              {names[command.status]}
            </Button>
          </>
        ) : command ? (
          ` · ${names[command.status]}`
        ) : (
          ""
        )}
      </span>
      {command && failure && (
        <Dialog
          open={explainedId === command.id}
          onOpenChange={(open) => setExplainedId(open ? command.id : null)}
        >
          <DialogContent className="playout-dialog playout-failure-dialog">
            <DialogHeader>
              <DialogTitle>{failure.title}</DialogTitle>
              <DialogDescription>{failure.summary}</DialogDescription>
            </DialogHeader>
            <dl className="playout-failure-detail">
              <dt>{tr("이유")}</dt>
              <dd>{tr(failure.reason)}</dd>
              {failure.detail && (
                <>
                  <dt>{tr("세부")}</dt>
                  <dd>{failure.detail}</dd>
                </>
              )}
              {failure.outcome && (
                <>
                  <dt>{tr("화면")}</dt>
                  <dd>{failure.outcome}</dd>
                </>
              )}
              {failure.hint && (
                <>
                  <dt>{tr("조치")}</dt>
                  <dd>{tr(failure.hint)}</dd>
                </>
              )}
            </dl>
          </DialogContent>
        </Dialog>
      )}
      {session?.observed.confirmedAtMs !== null &&
        session?.observed.confirmedAtMs !== undefined && (
          <time
            dateTime={new Date(session.observed.confirmedAtMs).toISOString()}
            title={tr("마지막 실제 출력 적용 확인")}
          >
            {new Date(session.observed.confirmedAtMs).toLocaleTimeString(
              formatLocale(),
            )}
          </time>
        )}
    </div>
  );
}

function ActiveOutput({
  execution,
  open,
  onOpenChange,
  hideTrigger = false,
  returnFocus,
}: Props & {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
  returnFocus?: RefObject<HTMLButtonElement | null>;
}) {
  useLocale();
  const session = execution.session;
  const silent = isRendererSilent(session, execution.serverNow());
  const confirmed =
    hasConfirmedExecutionOutput(session, execution.serverNow()) && !silent;
  if (!session || session.forcedStop) return null;
  const layers = session.observed.snapshot.layers;
  const blocked =
    execution.role !== "main" ||
    !execution.eligible ||
    execution.busy ||
    execution.uncertain ||
    !!execution.commandPending ||
    session.reconciliationRequired ||
    !confirmed;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {!hideTrigger && (
        <DialogTrigger asChild>
          <Button
            variant="quiet"
            size="sm"
            aria-label={tr("출력 그래픽 목록")}
            title={tr("이 프로젝트의 출력 목록과 그래픽별 퇴장 조작")}
          >
            <Layers aria-hidden="true" />{" "}
            {confirmed
              ? tr("출력 {{value0}}", { value0: layers.length })
              : tr("확인 중단 · 마지막 {{value0}}", { value0: layers.length })}
          </Button>
        </DialogTrigger>
      )}
      <DialogContent
        className="playout-dialog playout-output-list-dialog"
        onCloseAutoFocus={(event) => {
          if (returnFocus?.current) {
            event.preventDefault();
            returnFocus.current.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{tr("출력 그래픽")}</DialogTitle>
          <DialogDescription>
            {tr(
              "이 프로젝트에서 확인한 출력입니다. 개별 OUT은 해당 그래픽과 하위 그래픽을 설정된 퇴장 방식으로 내립니다.",
            )}
          </DialogDescription>
        </DialogHeader>
        <fieldset
          className="playout-active-graphics"
          aria-label={tr("현재 조작 프로젝트 출력")}
        >
          <span>
            {confirmed
              ? tr("현재 출력 {{value0}}개", { value0: layers.length })
              : tr("확인 중단 · 마지막 출력")}
          </span>
          <ul>
            {layers.map((layer) => (
              <li key={layer.blockId}>
                <span title={layer.block.usage.title}>
                  {layer.block.usage.title}
                  {isHtmlPlayoutInput(layer.input) ||
                  isNativeMotionPlayoutInput(layer.input)
                    ? ` · ${executionStepLabel(layer.input)}`
                    : ""}
                  {isNativeMotionPlayoutInput(layer.input)
                    ? session.observed.motion?.find(
                        (s) => s.blockId === layer.blockId,
                      )?.playing
                      ? tr(" · 재생 중")
                      : tr(" · 대기")
                    : ""}
                </span>
                <HintButton
                  variant="ghost"
                  size="sm"
                  disabled={blocked}
                  reason={
                    !blocked
                      ? null
                      : silent
                        ? OUTPUT_SILENT
                        : tr("메인 조작권과 최신 출력 확인이 필요합니다.")
                  }
                  aria-label={tr("{{value0}} 개별 OUT", {
                    value0: layer.block.usage.title,
                  })}
                  onClick={() => void execution.out(layer.blockId)}
                  onPointerEnter={() =>
                    execution.warmAction({
                      kind: "out",
                      blockId: layer.blockId,
                    })
                  }
                  onFocus={() =>
                    execution.warmAction({
                      kind: "out",
                      blockId: layer.blockId,
                    })
                  }
                  onPointerLeave={execution.restoreWarmPosition}
                  onBlur={execution.restoreWarmPosition}
                >
                  <Square aria-hidden="true" /> OUT
                </HintButton>
              </li>
            ))}
          </ul>
          {session.observed.snapshot.whiteboard && (
            <div>
              <span>
                {tr("판서 · {{value0}}", {
                  value0: session.observed.snapshot.whiteboard.content.name,
                })}
              </span>
              <HintButton
                variant="outline"
                size="sm"
                disabled={blocked}
                reason={
                  blocked ? tr("현재 조작권과 출력 확인이 필요합니다.") : null
                }
                onClick={() =>
                  session.observed.snapshot.whiteboard &&
                  void execution.controlWhiteboard({
                    operation: "off",
                    executionId:
                      session.observed.snapshot.whiteboard.executionId,
                  })
                }
              >
                {tr("판서 끄기")}
              </HintButton>
            </div>
          )}
          {!layers.length && !session.observed.snapshot.whiteboard && (
            <p>{tr("출력 그래픽이 없습니다.")}</p>
          )}
        </fieldset>
      </DialogContent>
    </Dialog>
  );
}

export function ExecutionControls(props: Props) {
  useLocale();
  if (props.section === "header") return <HeaderControls {...props} />;
  if (props.section === "dashboard") return <DashboardControls {...props} />;
  if (props.section === "transport") return <TransportControls {...props} />;
  if (props.section === "timeline") return <TimelineControl {...props} />;
  if (props.section === "active") return <ActiveOutput {...props} />;
  return <StatusControls {...props} />;
}
