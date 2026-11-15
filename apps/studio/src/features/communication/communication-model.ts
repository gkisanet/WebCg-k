import { allowed, type Person, pageById, people } from "../../model";
import {
  canDesignUsage,
  canInputUsage,
  same,
  type UsageEntry,
  type UsageSession,
  usageBase,
  usageContent,
  validateUsage,
} from "../graphic-editor/graphic-usage";
import type { Cue, ProgramData } from "../program/program-data";

export type WorkStatus =
  | "요청됨"
  | "작업 중"
  | "확인 요청"
  | "반영 완료"
  | "취소됨";
export type WorkMessage = {
  id: string;
  authorId: string;
  body: string;
  at: string;
  system?: boolean;
};
export type DesignTask = {
  id: string;
  cueId: string;
  sectionId?: string;
  entryId?: string;
  title: string;
  body: string;
  authorId: string;
  assigneeId: string;
  due: string;
  status: WorkStatus;
  revision: number;
  createdAt: string;
  updatedAt: string;
  messages: WorkMessage[];
  result?: UsageSession;
  resultId?: string;
  applied?: UsageEntry[];
};
export type Announcement = {
  id: string;
  title: string;
  body: string;
  programId: string;
  authorId: string;
  pinned: boolean;
  createdAt: string;
  revision: number;
};
export type CommunicationEvent = {
  id: string;
  targetId: string;
  kind: "task" | "announcement" | "notice";
  title: string;
  body: string;
  recipients: string[];
  at: string;
};
export type CommunicationData = {
  tasks: DesignTask[];
  announcements: Announcement[];
  events: CommunicationEvent[];
  read: Record<string, string[]>;
};
export const personName = (id: string) =>
  people.find((p) => p.id === id)?.name ?? "디자인팀 대기";
export const canAnnounce = (person: Person) =>
  canInputUsage(person) || canDesignUsage(person);
export const finished = (task: DesignTask) =>
  ["반영 완료", "취소됨"].includes(task.status);
export const taskVisible = (
  data: ProgramData,
  person: Person,
  task: DesignTask,
) =>
  allowed(pageById("cuesheets"), person) &&
  data.cues.some((c) => c.id === task.cueId);
export const myTurn = (task: DesignTask, person: Person, cue?: Cue) =>
  task.status === "확인 요청" || (cue && taskNeedsReview(cue, task))
    ? canInputUsage(person) && task.authorId === person.id
    : !finished(task) && task.assigneeId === person.id;
export function taskTarget(cue: Cue, task: DesignTask) {
  return task.entryId
    ? cue.entries.some((e) => e.id === task.entryId)
    : cue.sections?.some((s) => s.id === task.sectionId);
}
export function initialCommunication(
  data: ProgramData,
  workspaceId: string,
): CommunicationData {
  const empty: CommunicationData = {
    tasks: [],
    announcements: [],
    events: [],
    read: {},
  };
  if (workspaceId === "empty") return empty;
  const announcements: Announcement[] = [
    {
      id: "announcement-guide",
      title: "방송 전 그래픽 확인 절차 안내",
      body: "큐시트의 방송 문구와 사진을 확인해 주세요. 디자인 요청의 결과는 미리보기에서 확인한 뒤 큐시트에 적용합니다. 송출 프로젝트에는 변경분을 별도로 반영합니다.",
      programId: "",
      pinned: true,
      authorId: "producer",
      createdAt: "2026-09-26T00:00:00Z",
      revision: 1,
    },
    {
      id: "communication-1",
      title: "뉴스 디자인 업데이트 안내",
      body: "새 디자인은 프로그램의 디자인 테마에서 확인할 수 있습니다. 기존 회차는 적용한 디자인을 유지합니다.",
      programId: data.programs[0]?.id ?? "",
      pinned: true,
      authorId: "designer",
      createdAt: "2026-09-25T06:00:00Z",
      revision: 1,
    },
    {
      id: "announcement-schedule",
      title: "디자인팀 작업 일정 안내",
      body: "방송 전 확인할 시간이 필요한 작업은 요청에 마감을 적어 주세요. 담당자가 정해지지 않은 요청은 팀 대기 목록에서 확인합니다.",
      programId: "",
      pinned: false,
      authorId: "designer",
      createdAt: "2026-09-24T03:00:00Z",
      revision: 1,
    },
  ];
  return {
    ...empty,
    announcements,
    events: [
      ...announcements.map((a) => ({
        id: `event:${a.id}`,
        targetId: a.id,
        kind: "announcement" as const,
        title: a.title,
        body: a.body,
        recipients: people.filter((p) => p.id !== a.authorId).map((p) => p.id),
        at: a.createdAt,
      })),
      {
        id: "communication-3",
        targetId: "communication-3",
        kind: "notice",
        title: "폰트 이용 정보 확인 예정",
        body: "SUIT 이용 정보를 확인할 시점입니다. 목업용 알림입니다.",
        recipients: people.map((p) => p.id),
        at: "2026-09-26T01:00:00Z",
      },
    ],
  };
}
export const communicationData = (data: ProgramData, workspaceId: string) =>
  data.communication ?? initialCommunication(data, workspaceId);
export function visibleEvents(
  data: ProgramData,
  state: CommunicationData,
  person: Person,
) {
  return state.events.filter(
    (e) =>
      e.recipients.includes(person.id) &&
      (e.kind !== "task" ||
        state.tasks.some(
          (t) => t.id === e.targetId && taskVisible(data, person, t),
        )),
  );
}
export function resultEntries(
  data: ProgramData,
  cue: Cue,
  result: UsageSession,
): UsageEntry[] {
  if (result.cueId !== cue.id || !same(result.theme, cue.theme))
    throw new Error("큐시트 디자인이 바뀌었습니다. 결과를 다시 준비해 주세요.");
  if (
    !result.drafts.length ||
    result.drafts.length !== result.baseline.length ||
    new Set(result.drafts.map((e) => e.id)).size !== result.drafts.length
  )
    throw new Error("결과에 연결할 그래픽을 선택하세요.");
  return result.drafts.map((draft) => {
    const before = result.baseline.find((e) => e.id === draft.id);
    const now = cue.entries.find((e) => e.id === draft.id);
    if (
      !before ||
      !now ||
      !same(now.ref, before.ref) ||
      now.sectionId !== before.sectionId ||
      !same(now.adjustments ?? {}, before.adjustments ?? {})
    )
      throw new Error(
        "대상 그래픽의 디자인 또는 소속이 바뀌었습니다. 결과를 다시 준비해 주세요.",
      );
    const next = {
      ...now,
      adjustments: structuredClone(draft.adjustments ?? {}),
    };
    validateUsage(usageBase(data, next), next);
    return next;
  });
}
export const reviewStamp = (cue: Cue, task: DesignTask) =>
  JSON.stringify(
    (task.result?.drafts ?? []).map((e) => {
      const now = cue.entries.find((item) => item.id === e.id);
      return now ? { id: now.id, ref: now.ref, ...usageContent(now) } : null;
    }),
  );
export function contentChanged(cue: Cue, task: DesignTask) {
  return (
    task.result?.baseline.some((before) => {
      const now = cue.entries.find((e) => e.id === before.id);
      return (
        !now ||
        !same(
          { ...usageContent(now), adjustments: {} },
          { ...usageContent(before), adjustments: {} },
        )
      );
    }) ?? false
  );
}
export function taskNeedsReview(cue: Cue, task: DesignTask) {
  return (
    task.status === "반영 완료" &&
    task.applied?.some((before) => {
      const now = cue.entries.find((e) => e.id === before.id);
      return (
        !now ||
        !same(before.ref, now.ref) ||
        !same(usageContent(before), usageContent(now))
      );
    })
  );
}
export type CommunicationCommand =
  | {
      type: "announce";
      title: string;
      body: string;
      programId: string;
      pinned: boolean;
    }
  | { type: "pin"; targetId: string; pinned: boolean }
  | { type: "read"; eventIds: string[] }
  | {
      type: "request";
      cueId: string;
      sectionId?: string;
      entryId?: string;
      body: string;
      assigneeId: string;
      due: string;
    }
  | { type: "start" | "cancel" | "recheck"; targetId: string; revision: number }
  | {
      type: "comment" | "revise";
      targetId: string;
      revision: number;
      body: string;
    }
  | { type: "submit"; targetId: string; revision: number; result: UsageSession }
  | { type: "apply"; targetId: string; revision: number; stamp: string };

/** Local mock transaction: requests, delivery, cue application and notifications share one state. */
export function changeCommunication(
  data: ProgramData,
  workspaceId: string,
  person: Person,
  command: CommunicationCommand,
  id: string,
  at: string,
) {
  data.communication ??= initialCommunication(data, workspaceId);
  const state = data.communication;
  const notify = (
    targetId: string,
    kind: CommunicationEvent["kind"],
    title: string,
    body: string,
    recipients: string[],
  ) => {
    state.events.push({
      id,
      targetId,
      kind,
      title,
      body,
      at,
      recipients: [...new Set(recipients)].filter((p) => p !== person.id),
    });
  };
  if (command.type === "read") {
    const allowedIds = new Set(
      visibleEvents(data, state, person).map((e) => e.id),
    );
    state.read[person.id] = [
      ...new Set([
        ...(state.read[person.id] ?? []),
        ...command.eventIds.filter((e) => allowedIds.has(e)),
      ]),
    ];
    return;
  }
  if (command.type === "announce") {
    if (!canAnnounce(person)) throw new Error("공지 작성 권한이 없습니다.");
    if (
      !command.title.trim() ||
      !command.body.trim() ||
      command.title.length > 160 ||
      command.body.length > 10000
    )
      throw new Error("공지 제목과 내용을 확인하세요.");
    if (
      command.programId &&
      !data.programs.some((p) => p.id === command.programId && !p.archivedAt)
    )
      throw new Error("공지할 프로그램을 확인하세요.");
    if (
      command.pinned &&
      state.announcements.filter((a) => a.pinned).length >= 3
    )
      throw new Error(
        "상단 고정은 3개까지 가능합니다. 기존 공지의 고정을 해제해 주세요.",
      );
    state.announcements.push({
      id,
      title: command.title.trim(),
      body: command.body.trim(),
      programId: command.programId,
      pinned: command.pinned,
      authorId: person.id,
      createdAt: at,
      revision: 1,
    });
    notify(
      id,
      "announcement",
      command.title.trim(),
      command.body.trim(),
      people.map((p) => p.id),
    );
    return;
  }
  if (command.type === "pin") {
    if (!canAnnounce(person)) throw new Error("공지 관리 권한이 없습니다.");
    const notice = state.announcements.find((a) => a.id === command.targetId);
    if (!notice) throw new Error("공지를 찾을 수 없습니다.");
    if (
      command.pinned &&
      !notice.pinned &&
      state.announcements.filter((a) => a.pinned).length >= 3
    )
      throw new Error("상단 고정은 3개까지 가능합니다.");
    notice.pinned = command.pinned;
    return; // Pinning changes placement, not unread state and not notification delivery.
  }
  if (command.type === "request") {
    const cue = data.cues.find((c) => c.id === command.cueId);
    if (!cue || cue.archivedAt || !canInputUsage(person))
      throw new Error("이 큐시트에 요청을 작성할 수 없습니다.");
    const entry = cue.entries.find((e) => e.id === command.entryId);
    const section = cue.sections?.find(
      (s) => s.id === (entry?.sectionId ?? command.sectionId),
    );
    if (command.entryId ? !entry : !section)
      throw new Error("요청할 섹션 또는 그래픽을 선택하세요.");
    if (!command.body.trim() || command.body.length > 2000)
      throw new Error("요청 내용을 2,000자 이내로 입력하세요.");
    if (
      command.assigneeId &&
      !people.some((p) => p.id === command.assigneeId && canDesignUsage(p))
    )
      throw new Error("디자인 담당자를 확인하세요.");
    if (command.due && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(command.due))
      throw new Error("작업 마감을 확인하세요.");
    const task: DesignTask = {
      id,
      cueId: cue.id,
      sectionId: section?.id,
      entryId: entry?.id,
      title: entry?.headline || section?.title || "디자인 요청",
      body: command.body.trim(),
      authorId: person.id,
      assigneeId: command.assigneeId,
      due: command.due,
      status: "요청됨",
      revision: 1,
      createdAt: at,
      updatedAt: at,
      messages: [],
    };
    state.tasks.push(task);
    cue.workflow.requests.push({
      id,
      sectionId: section?.id,
      author: person.name,
      body: task.body,
      time: "방금",
    });
    cue.workflow.design = "요청됨";
    notify(
      id,
      "task",
      `디자인 요청 · ${task.title}`,
      task.body,
      task.assigneeId
        ? [task.assigneeId]
        : people.filter(canDesignUsage).map((p) => p.id),
    );
    return;
  }
  const task = state.tasks.find((t) => t.id === command.targetId);
  if (!task || !taskVisible(data, person, task))
    throw new Error("요청에 접근할 수 없습니다.");
  const cue = data.cues.find((c) => c.id === task.cueId) as Cue;
  if (task.revision !== command.revision)
    throw new Error("요청이 변경되었습니다. 최신 내용을 확인하세요.");
  if (cue.archivedAt) throw new Error("보관된 큐시트는 읽기 전용입니다.");
  const designer = canDesignUsage(person) && task.assigneeId === person.id;
  const reviewer =
    canInputUsage(person) &&
    (task.authorId === person.id ||
      cue.owner === person.name ||
      person.roles.includes("admin"));
  let message = "";
  let recipients: string[] = [];
  switch (command.type) {
    case "start":
      if (
        task.status !== "요청됨" ||
        !canDesignUsage(person) ||
        (task.assigneeId && task.assigneeId !== person.id)
      )
        throw new Error("이 요청을 시작할 수 없습니다.");
      if (!taskTarget(cue, task))
        throw new Error("요청 대상이 삭제되었습니다.");
      task.assigneeId = person.id;
      task.status = "작업 중";
      message = "작업을 시작했습니다.";
      break;
    case "submit": {
      if (!designer || task.status !== "작업 중" || !taskTarget(cue, task))
        throw new Error("결과를 제출할 수 없습니다.");
      const result = command.result;
      if (
        result.drafts.some((e) =>
          task.entryId ? e.id !== task.entryId : e.sectionId !== task.sectionId,
        )
      )
        throw new Error("요청 대상에 해당하는 그래픽만 제출하세요.");
      resultEntries(data, cue, result);
      task.result = structuredClone(result);
      task.resultId = id;
      task.status = "확인 요청";
      message = "디자인 결과를 제출했습니다. 현재 문구와 함께 확인해 주세요.";
      recipients = [task.authorId];
      break;
    }
    case "apply": {
      if (task.status !== "확인 요청" || !reviewer || !task.result)
        throw new Error("결과를 적용할 수 없습니다.");
      if (command.stamp !== reviewStamp(cue, task))
        throw new Error(
          "방송 내용이 변경되었습니다. 최신 미리보기를 다시 확인하세요.",
        );
      const entries = resultEntries(data, cue, task.result);
      cue.entries = cue.entries.map((e) => {
        const next = entries.find((n) => n.id === e.id);
        return next ? { ...next, modifiedBy: person.name, modifiedAt: at } : e;
      });
      task.applied = structuredClone(entries);
      task.status = "반영 완료";
      message = "디자인 결과를 큐시트에 적용했습니다.";
      recipients = [task.authorId, task.assigneeId];
      break;
    }
    case "revise":
      if (task.status !== "확인 요청" || !reviewer || !command.body.trim())
        throw new Error("수정할 내용을 입력하세요.");
      task.status = "작업 중";
      message = `수정 요청: ${command.body.trim()}`;
      recipients = [task.assigneeId];
      break;
    case "comment":
      if (![task.authorId, task.assigneeId].includes(person.id) && !reviewer)
        throw new Error("요청자와 담당자만 댓글을 작성할 수 있습니다.");
      if (!command.body.trim() || command.body.length > 4000)
        throw new Error("댓글을 4,000자 이내로 입력하세요.");
      message = command.body.trim();
      recipients = [task.authorId, task.assigneeId];
      break;
    case "cancel":
      if (!reviewer || finished(task))
        throw new Error("요청을 취소할 수 없습니다.");
      task.status = "취소됨";
      message = "요청을 취소했습니다.";
      recipients = [task.assigneeId];
      break;
    case "recheck":
      if (!reviewer || !taskNeedsReview(cue, task) || !task.applied)
        throw new Error("다시 확인할 결과가 없습니다.");
      if (task.applied.some((e) => !cue.entries.some((n) => n.id === e.id)))
        throw new Error("삭제된 항목은 다시 확인할 수 없습니다.");
      task.applied = task.applied.map((e) =>
        structuredClone(cue.entries.find((n) => n.id === e.id) as UsageEntry),
      );
      message = "변경된 항목을 다시 확인했습니다.";
      break;
  }
  task.revision += 1;
  task.updatedAt = at;
  task.messages.push({
    id,
    authorId: person.id,
    body: message,
    at,
    system: command.type !== "comment",
  });
  if (recipients.length)
    notify(
      task.id,
      "task",
      `${command.type === "comment" ? "새 댓글" : task.status} · ${task.title}`,
      message,
      recipients,
    );
  const open = state.tasks.filter((t) => t.cueId === cue.id && !finished(t));
  cue.workflow.design = open.length
    ? open.some((t) => t.status === "요청됨")
      ? "요청됨"
      : "작업 중"
    : "완료";
}
