import type { SectionWorkflow, WorkflowStage } from "@webcg/contracts";
import { messageFor, RequestError } from "../../services/api";
export const preparationStages = [
  "request",
  "graphics",
  "data",
  "finish",
] as const;
export function stepStatus(section: SectionWorkflow, stage: WorkflowStage) {
  const step = section.steps[stage];
  return !step || step.state === "waiting"
    ? "대기"
    : step.state === "working"
      ? "진행 중"
      : step.fingerprint === section.fingerprints[stage]
        ? "완료"
        : "재확인 필요";
}
export function readyForSubmission(section: SectionWorkflow) {
  return (
    !!section.handoff?.body.trim() &&
    preparationStages.every((stage) => stepStatus(section, stage) === "완료")
  );
}
export function canReviewSubmission(section: SectionWorkflow) {
  const sub = section.handoff?.submission;
  return (
    readyForSubmission(section) &&
    !!sub?.valid &&
    sub.fingerprint === section.fingerprint
  );
}
export function handoffMessage(error: unknown) {
  if (error instanceof RequestError) {
    if (error.code === "workflow_not_ready")
      return "현재 자료의 앞 단계 확인이 끝나지 않았습니다. 최신 현황을 확인하세요.";
    if (error.code === "workflow_empty")
      return "의뢰 내용과 섹션 안의 방송 그래픽을 준비하세요.";
    if (error.code === "asset_unavailable")
      return "첨부 이미지를 사용할 수 없습니다. 팀 자료의 접근 권한을 확인하세요.";
    if (error.status === 409)
      return "다른 작업자가 내용이나 상태를 바꿨습니다. 최신 현황을 확인하고 다시 결정하세요.";
    if (error.status === 404)
      return "이 섹션을 찾을 수 없습니다. 큐시트 최신본을 확인하세요.";
    if (error.status === 400) return "의뢰 내용·첨부·검토 의견을 확인하세요.";
  }
  return messageFor(error);
}
