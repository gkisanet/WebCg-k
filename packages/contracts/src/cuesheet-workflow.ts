export const workflowStages = [
  "request",
  "graphics",
  "data",
  "finish",
  "review",
] as const;
export type WorkflowStage = (typeof workflowStages)[number];
export const workflowLabels: Record<WorkflowStage, string> = {
  request: "의뢰",
  graphics: "그래픽 준비",
  data: "데이터 입력",
  finish: "최종 보정",
  review: "확인",
};
export type WorkflowActor = { id: string; label: string; at: string };
export type WorkflowStep = {
  revision: number;
  state: "waiting" | "working" | "done";
  actor: WorkflowActor;
  fingerprint: string;
};
export type SectionWorkflow = {
  handoff?: SectionHandoff;
  sectionId: string;
  createdBy: WorkflowActor | null;
  dataEditedBy: WorkflowActor | null;
  graphicEditedBy: WorkflowActor | null;
  steps: Partial<Record<WorkflowStage, WorkflowStep>>;
  fingerprint: string;
  fingerprints: Record<WorkflowStage, string>;
};
export type WorkflowCatalog = {
  cuesheetRevision: number;
  sections: SectionWorkflow[];
};

export type HandoffAttachment = { id: string; revision: number; name: string };
export type HandoffPerson = { id: string; label: string };
export type SectionHandoff = {
  revision: number;
  requestRevision: number;
  body: string;
  attachments: HandoffAttachment[];
  /** Self-claimed by a designer; never selected by the requester. */
  assignee: HandoffPerson | null;
  delivery?: { audience: "designers"; recipientCount: number };
  updatedBy: WorkflowActor | null;
  submission: {
    revision: number;
    actor: WorkflowActor;
    fingerprint: string;
    valid: boolean;
    requestRevision: number;
    body: string;
    attachments: HandoffAttachment[];
    items: import("./authoring").CuesheetItem[];
  } | null;
  review: {
    submissionRevision: number;
    decision: "approved" | "changes";
    comment: string;
    actor: WorkflowActor;
  } | null;
};
export function handoffStatus(handoff: SectionHandoff | undefined): string {
  if (!handoff) return "의뢰서";
  if (!handoff.submission) return "의뢰 등록";
  if (handoff.review?.decision === "changes") return "수정 요청";
  if (!handoff.submission.valid) return "재제출 필요";
  if (handoff.review?.decision === "approved") return "확인 완료";
  return "검토 대기";
}
