import { canEditBasicInfo } from "../../components/basic-info";
import {
  cueSchedule,
  validBroadcastDate,
} from "../../components/broadcast-date";
import { broadcastOutlets, type Person } from "../../model";
import { newId, type ProgramData } from "../program/program-data";

export type ManagedCollection = "cuesheets" | "playout";
export type ManagementAction = "duplicate" | "archive" | "restore";
export type ArchiveFilter = "active" | "archived" | "all";
export type CopyInfo = {
  title: string;
  broadcastDate: string;
  cueTime: string;
  outlet: string;
};
export const isManagedCollection = (page: string): page is ManagedCollection =>
  page === "cuesheets" || page === "playout";
export const managedItem = (
  data: ProgramData,
  page: ManagedCollection,
  id: string,
) =>
  (page === "cuesheets" ? data.cues : data.projects).find(
    (item) => item.id === id,
  );

export function archiveIssue(
  data: ProgramData,
  page: ManagedCollection,
  id: string,
) {
  const item = managedItem(data, page, id);
  if (!item) return "항목을 찾을 수 없습니다.";
  if (item.archivedAt) return null;
  if (item.status === "송출 중") return "송출 중에는 보관할 수 없습니다.";
  if (
    page === "cuesheets" &&
    data.projects.some(
      (project) =>
        !project.archivedAt &&
        project.status === "송출 중" &&
        project.source?.cueId === id,
    )
  )
    return "송출 중인 프로젝트에서 사용 중인 큐시트입니다.";
  return null;
}

export function copyIssue(page: ManagedCollection, draft: CopyInfo) {
  if (!draft.title.trim()) return "이름을 입력해 주세요.";
  if (draft.title.trim().length > 160)
    return "이름은 160자 이내로 입력해 주세요.";
  if (draft.broadcastDate && !validBroadcastDate(draft.broadcastDate))
    return "방송 일자를 확인해 주세요.";
  if (
    page === "cuesheets" &&
    draft.cueTime &&
    (!draft.broadcastDate || !/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.cueTime))
  )
    return "방송 일자와 시간을 확인해 주세요.";
  if (
    page === "playout" &&
    !broadcastOutlets.some((outlet) => outlet === draft.outlet)
  )
    return "송출매체를 선택해 주세요.";
  return null;
}

// Copy the captured content, never resolve it against a newer theme or cue.
export function duplicateItem(
  data: ProgramData,
  page: ManagedCollection,
  id: string,
  input: CopyInfo,
  person: Person,
) {
  if (!canEditBasicInfo(page, person) || copyIssue(page, input)) return null;
  const source = managedItem(data, page, id);
  if (!source) return null;
  const common = {
    id: newId(),
    title: input.title.trim(),
    owner: person.name,
    date: "방금",
    archivedAt: undefined,
  };
  if (page === "cuesheets") {
    const original = data.cues.find((cue) => cue.id === id);
    if (!original) return null;
    const copy = {
      ...structuredClone(original),
      ...common,
      status: "작성 중",
      workflow: {
        airDate: cueSchedule(input.broadcastDate, input.cueTime),
        content: "작성 중" as const,
        design: "대기" as const,
        requests: [],
      },
      entries: structuredClone(original.entries).map((entry) => ({
        ...entry,
        id: newId(),
      })),
    };
    data.cues.unshift(copy);
    const sectionIds = new Map(
      (original.sections ?? []).map((section) => [section.id, newId()]),
    );
    copy.sections = (original.sections ?? []).map((section) => ({
      ...structuredClone(section),
      id: sectionIds.get(section.id) ?? newId(),
    }));
    const entryIds = new Map(
      original.entries.map((entry, index) => [
        entry.id,
        copy.entries[index]?.id,
      ]),
    );
    copy.entries = copy.entries.map((entry) => ({
      ...entry,
      sectionId: entry.sectionId ? sectionIds.get(entry.sectionId) : undefined,
      parentId: entry.parentId ? entryIds.get(entry.parentId) : entry.parentId,
    }));
    return copy;
  }
  const original = data.projects.find((project) => project.id === id);
  const outlet = broadcastOutlets.find((outlet) => outlet === input.outlet);
  if (!original || !outlet) return null;
  const copy = {
    ...structuredClone(original),
    ...common,
    status: "준비 중",
    broadcastDate: input.broadcastDate,
    outlet,
  };
  data.projects.unshift(copy);
  return copy;
}

export function setItemArchived(
  data: ProgramData,
  page: ManagedCollection,
  id: string,
  archived: boolean,
  person: Person,
) {
  const item = managedItem(data, page, id);
  if (
    !item ||
    !canEditBasicInfo(page, person) ||
    (archived && archiveIssue(data, page, id))
  )
    return false;
  if (!!item.archivedAt === archived) return false;
  if (archived) item.archivedAt = new Date().toISOString();
  else delete item.archivedAt;
  item.date = "방금";
  return true;
}
