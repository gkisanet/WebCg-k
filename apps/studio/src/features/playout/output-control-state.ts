import type {
  PlayoutExecutionCommand,
  PlayoutExecutionSession,
} from "@webcg/contracts";

/** Only a current renderer observation can confirm what is on screen. */
export function hasConfirmedExecutionOutput(
  session: PlayoutExecutionSession | null,
  nowMs = Date.now(),
) {
  return (
    !!session &&
    !session.forcedStop &&
    session.observed.confirmedAtMs !== null &&
    !hasStaleExecutionConfirmation(session, nowMs) &&
    !!session.renderer?.restored &&
    session.observed.bootId === session.renderer.bootId &&
    !session.reconciliationRequired
  );
}
export function isRendererSilent(
  session: PlayoutExecutionSession | null,
  nowMs = Date.now(),
) {
  return !!session?.renderer && nowMs - session.renderer.lastSeenAtMs > 5000;
}
export function hasStaleExecutionConfirmation(
  session: PlayoutExecutionSession | null,
  nowMs = Date.now(),
) {
  return (
    session?.observed.confirmedAtMs !== null &&
    session?.observed.confirmedAtMs !== undefined &&
    nowMs - session.observed.confirmedAtMs > 10000
  );
}
type Input = {
  mode: "rehearsal" | "live";
  session: PlayoutExecutionSession | null;
  command: Pick<
    PlayoutExecutionCommand,
    "id" | "action" | "status" | "sequence"
  > | null;
  cutBusy: boolean;
  reservedCommandId?: string | null;
  uncertain: boolean;
};
export function outputControlState(input: Input, nowMs: number) {
  const { session, command } = input;
  const reserved =
    !!session?.pendingCommandId &&
    session.pendingCommandId === input.reservedCommandId;
  const cutPending =
    command?.action.kind === "cut" &&
    session?.pendingCommandId === command.id &&
    (command.status === "accepted" || command.status === "preparing");
  const state = (
    tone: "idle" | "rehearsal" | "live" | "pending" | "stopped" | "warning",
    label: string,
    description: string,
  ) => ({ tone, label, description, cutPending });
  if (session?.forcedStop)
    return state(
      "stopped",
      "강제 종료됨",
      "서버에서 실행과 출력 자격을 종료했습니다. 다시 송출하려면 새로 조작을 시작하세요.",
    );
  if (input.cutBusy)
    return state(
      "pending",
      "중단 요청 중",
      "현재 출력의 종료를 요청하고 있습니다.",
    );
  if (cutPending)
    return state(
      "pending",
      "중단 확인 중",
      "출력 창이 실제로 꺼졌다는 확인을 기다리고 있습니다.",
    );
  if (input.uncertain || session?.reconciliationRequired)
    return state(
      "warning",
      "출력 미확인",
      "현재 출력 상태를 확인하지 못했습니다. 연결과 명령 결과를 확인하세요.",
    );
  if (!session)
    return state(
      "idle",
      "출력 대기",
      "조작권을 가져온 뒤 출력 창을 연결하세요.",
    );
  if (session.identity.kind !== input.mode)
    return state(
      "pending",
      "전환 확인 중",
      "선택한 출력 모드의 상태를 확인하고 있습니다.",
    );
  if (
    command?.action.kind === "cut" &&
    command.sequence > session.progress &&
    (command.status === "failed" || command.status === "unconfirmed")
  )
    return state(
      "warning",
      command.status === "failed" ? "중단 실패" : "중단 미확인",
      "중단 완료를 확인하지 못했습니다. 오류와 출력 연결을 확인하세요.",
    );
  if (!session.renderer)
    return state("idle", "연결 대기", "출력 창을 열어 현재 모드에 연결하세요.");
  if (isRendererSilent(session, nowMs))
    return state(
      "warning",
      "연결 끊김",
      "출력 창이 응답하지 않습니다. 출력 창을 다시 연결하세요.",
    );
  if (
    (session.pendingCommandId && !reserved) ||
    !hasConfirmedExecutionOutput(session, nowMs) ||
    session.observed.sequence !== session.progress ||
    (session.observed.hash !== session.desired.hash && !reserved)
  )
    return state(
      "pending",
      "출력 확인 중",
      "출력 창의 현재 화면 확인을 기다리고 있습니다.",
    );
  const count =
    session.observed.snapshot.layers.length +
    (session.observed.snapshot.whiteboard ? 1 : 0);
  if (count)
    return state(
      input.mode,
      input.mode === "live"
        ? `본방 송출 중 · ${count}개`
        : `리허설 중 · ${count}개`,
      "출력 창에서 표시 중인 그래픽을 확인했습니다.",
    );
  const stopped =
    command?.action.kind === "cut" &&
    command.status === "applied" &&
    command.sequence === session.progress &&
    session.observed.hash === session.desired.hash;
  return stopped
    ? state(
        "stopped",
        "중단됨",
        "출력 창이 투명하게 꺼진 것을 확인했습니다. 연결과 조작권은 유지됩니다.",
      )
    : state(
        "idle",
        "출력 없음",
        "출력 창은 연결되어 있으며 표시 중인 그래픽은 없습니다.",
      );
}
