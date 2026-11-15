import type { ProgramData } from "../features/program/program-data";
import { broadcastOutlets, type Person, people } from "../model";
import {
  cueSchedule,
  cueScheduleParts,
  validBroadcastDate,
} from "./broadcast-date";

export type EditableCollection = "programs" | "cuesheets" | "playout";
export type BasicInfo = {
  title: string;
  owner: string;
  airDate: string;
  cueTime: string;
  outlet: string;
  start: string;
  end: string;
};

export function canEditBasicInfo(page: string, person: Person) {
  const roles =
    page === "programs"
      ? ["production", "design", "admin"]
      : page === "cuesheets"
        ? ["production", "editorial", "admin"]
        : page === "playout"
          ? ["production", "playout", "admin"]
          : [];
  return person.roles.some((role) => roles.includes(role));
}

export function basicInfo(
  data: ProgramData,
  page: EditableCollection,
  id: string,
): BasicInfo | null {
  const item = (
    page === "programs"
      ? data.programs
      : page === "cuesheets"
        ? data.cues
        : data.projects
  ).find((item) => item.id === id);
  if (!item || item.archivedAt) return null;
  const cue = data.cues.find((cue) => cue.id === id);
  const project = data.projects.find((project) => project.id === id);
  const [start = "", end = ""] =
    project?.time === "미정"
      ? []
      : (project?.time.replace("익일 ", "").split(" — ") ?? []);
  return {
    title: item.title,
    owner: item.owner,
    airDate:
      project?.broadcastDate ??
      cueScheduleParts(cue?.workflow.airDate ?? "미정").date,
    cueTime: cueScheduleParts(cue?.workflow.airDate ?? "미정").time,
    outlet: project?.outlet ?? "1TV",
    start,
    end,
  };
}

export function basicInfoIssue(
  data: ProgramData,
  page: EditableCollection,
  id: string,
  draft: BasicInfo,
) {
  if (!draft.title.trim()) return "이름을 입력해 주세요.";
  if (draft.title.trim().length > 160)
    return "이름은 160자 이내로 입력해 주세요.";
  if (
    page === "programs" &&
    data.programs.some(
      (program) => program.id !== id && program.title === draft.title.trim(),
    )
  )
    return "같은 이름의 프로그램이 있습니다.";
  if (
    page !== "playout" &&
    !people.some((person) => person.name === draft.owner)
  )
    return "담당자를 선택해 주세요.";
  if (
    page !== "programs" &&
    draft.airDate &&
    !validBroadcastDate(draft.airDate)
  )
    return "방송 일자를 확인해 주세요.";
  if (
    page === "cuesheets" &&
    draft.cueTime &&
    (!draft.airDate || !/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.cueTime))
  )
    return "방송 일자와 시간을 확인해 주세요.";
  if (page === "playout") {
    if (!broadcastOutlets.some((outlet) => outlet === draft.outlet))
      return "송출매체를 선택해 주세요.";
    if (!!draft.start !== !!draft.end)
      return "시작과 종료 시간을 모두 입력하거나 비워 주세요.";
    if (
      draft.start &&
      (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.start) ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.end) ||
        draft.start === draft.end)
    )
      return "서로 다른 시작·종료 시간을 입력해 주세요.";
  }
  return null;
}

// Only basic metadata is mutable here; cue content and captured project sources stay intact.
export function updateBasicInfo(
  data: ProgramData,
  page: EditableCollection,
  id: string,
  patch: Partial<BasicInfo>,
  person: Person,
) {
  const current = basicInfo(data, page, id);
  if (!current || !canEditBasicInfo(page, person)) return false;
  const next = { ...current, ...patch };
  const project = data.projects.find((project) => project.id === id);
  if (
    page === "playout" &&
    project?.status === "송출 중" &&
    next.outlet !== current.outlet
  )
    return false;
  if (basicInfoIssue(data, page, id, next)) return false;
  const item = (
    page === "programs"
      ? data.programs
      : page === "cuesheets"
        ? data.cues
        : data.projects
  ).find((item) => item.id === id);
  if (!item) return false;
  item.title = next.title.trim();
  item.date = "방금";
  if (page !== "playout") item.owner = next.owner;
  if (page === "programs") {
    item.program = item.title;
    for (const related of [...data.cues, ...data.graphics, ...data.projects]) {
      if (related.programId === id) related.program = item.title;
    }
    for (const grid of data.grids) {
      if (grid.program === current.title) grid.program = item.title;
    }
  }
  if (page === "cuesheets") {
    const cue = data.cues.find((cue) => cue.id === id);
    if (cue) cue.workflow.airDate = cueSchedule(next.airDate, next.cueTime);
  }
  if (page === "playout" && project) {
    project.broadcastDate = next.airDate;
    const outlet = broadcastOutlets.find((outlet) => outlet === next.outlet);
    if (outlet) project.outlet = outlet;
    project.time = next.start
      ? `${next.start} — ${next.end < next.start ? "익일 " : ""}${next.end}`
      : "미정";
  }
  return true;
}
