import {
  displayBroadcastDate,
  projectScheduleLabel,
} from "../../components/broadcast-date";
import { allowed, type Item, type Person, pageById } from "../../model";
import {
  type Cue,
  collectionItems,
  type ProgramData,
  type Project,
  programPath,
} from "../program/program-data";

export const dashboardDate = "2026.09.26";
export type HomeItem = {
  key: string;
  item: Item;
  page: string;
  kind: string;
  status: string;
  when: string;
  order: string;
  cueId?: string;
  note?: string;
  requester?: string;
};
const cueStatus = (cue: Cue) =>
  cue.workflow.design === "요청됨"
    ? "디자인 요청됨"
    : cue.workflow.design !== "완료"
      ? `디자인 ${cue.workflow.design}`
      : cue.workflow.content === "작성 중"
        ? "내용 작성 중"
        : "송출 준비";
const cueItem = (cue: Cue, request = false): HomeItem => ({
  key: `cuesheets:${cue.id}`,
  item: cue,
  page: "cuesheets",
  kind: request ? "팀 큐시트" : "큐시트",
  status: cueStatus(cue),
  when: cue.workflow.airDate === "미정" ? "일정 미정" : cue.workflow.airDate,
  order: cue.workflow.airDate === "미정" ? "9999" : cue.workflow.airDate,
  cueId: cue.id,
  requester: request ? cue.workflow.requests.at(-1)?.author : undefined,
  note:
    cue.workflow.design !== "완료"
      ? cue.workflow.requests.at(-1)?.body
      : undefined,
});
const projectItem = (project: Project): HomeItem => ({
  key: `playout:${project.id}`,
  item: project,
  page: "playout",
  kind: "송출 프로젝트",
  status: project.source ? project.status : "큐시트 연결 필요",
  when: `${project.outlet} · ${projectScheduleLabel(project)}`,
  order: project.broadcastDate
    ? `${displayBroadcastDate(project.broadcastDate)} · ${project.time === "미정" ? "99:99" : project.time}`
    : "9999",
  cueId: project.source?.cueId,
});
const orderItems = (a: HomeItem, b: HomeItem) =>
  a.order.localeCompare(b.order) ||
  a.item.title.localeCompare(b.item.title, "ko");

export function homeDestination(entry: HomeItem) {
  return {
    to:
      entry.page === "programs"
        ? programPath(entry.item.id)
        : pageById(entry.page).path,
    search: {
      ...(entry.page === "programs"
        ? {}
        : entry.page === "playout"
          ? { project: entry.item.id }
          : { item: entry.item.id }),
      fromDashboard: entry.key,
    },
  };
}

export function dashboardItems(
  data: ProgramData,
  person: Person,
  workspaceId: string,
) {
  const content = person.roles.some((role) =>
    ["production", "editorial"].includes(role),
  );
  const design = person.roles.includes("design");
  const playout = person.roles.some((role) =>
    ["production", "playout"].includes(role),
  );
  const admin = person.roles.includes("admin");
  const technical = person.roles.includes("technical");
  const liveCueIds = new Set(
    data.projects
      .filter((project) => project.status === "송출 중")
      .flatMap((project) => (project.source ? [project.source.cueId] : [])),
  );
  const pendingProjects = data.projects.filter(
    (project) =>
      !project.archivedAt && ["준비 중", "리허설"].includes(project.status),
  );
  const work: HomeItem[] = [];
  const ownCues = data.cues.filter(
    (cue) =>
      !cue.archivedAt &&
      content &&
      cue.owner === person.name &&
      !["송출 중", "방송 완료"].includes(cue.status),
  );
  const requests = data.cues.filter(
    (cue) =>
      !cue.archivedAt &&
      design &&
      cue.workflow.requests.length &&
      cue.workflow.design !== "완료" &&
      cue.status !== "방송 완료",
  );
  // A hybrid user sees their cue and its request in one row.
  for (const cue of new Map(
    [...ownCues, ...requests].map((cue) => [cue.id, cue]),
  ).values())
    work.push(cueItem(cue, !ownCues.some((own) => own.id === cue.id)));
  if (design)
    for (const graphic of data.graphics.filter(
      (graphic) => graphic.owner === person.name,
    ))
      work.push({
        key: `graphics:${graphic.id}`,
        item: graphic,
        page: "graphics",
        kind: "그래픽",
        status: graphic.status,
        when: "",
        order: "9999",
      });
  if (playout)
    for (const project of pendingProjects.filter(
      (project) => project.owner === person.name,
    )) {
      if (
        !project.source ||
        !work.some(
          (entry) =>
            entry.page === "cuesheets" && entry.cueId === project.source?.cueId,
        )
      )
        work.push(projectItem(project));
    }
  if (admin)
    for (const program of data.programs)
      work.push({
        key: `programs:${program.id}`,
        item: program,
        page: "programs",
        kind: "프로그램",
        status: program.status,
        when: `담당 ${program.owner}`,
        order: program.title,
      });
  if (technical)
    for (const device of collectionItems(
      data,
      pageById("devices"),
      workspaceId,
      person,
    ).filter((device) => device.status === "점검 필요"))
      work.push({
        key: `devices:${device.id}`,
        item: device,
        page: "devices",
        kind: "장비",
        status: device.status,
        when: "",
        order: "",
      });
  work.sort(orderItems);
  const shown = work.slice(0, 6);
  const workKeys = new Set(shown.map((entry) => entry.key));
  const workCues = new Set(
    shown.flatMap((entry) => (entry.cueId ? [entry.cueId] : [])),
  );
  const workCueRows = new Set(
    shown
      .filter((entry) => entry.page === "cuesheets")
      .map((entry) => entry.cueId),
  );
  const schedule: HomeItem[] = [];
  const linked = new Set<string>(liveCueIds);
  if (allowed(pageById("playout"), person))
    for (const project of pendingProjects) {
      const scheduled =
        !!project.broadcastDate &&
        displayBroadcastDate(project.broadcastDate) >= dashboardDate;
      if (project.source && scheduled) linked.add(project.source.cueId);
      if (
        scheduled &&
        !workKeys.has(`playout:${project.id}`) &&
        (!project.source || !workCueRows.has(project.source.cueId))
      )
        schedule.push(projectItem(project));
    }
  if (allowed(pageById("cuesheets"), person))
    for (const cue of data.cues) {
      if (
        !cue.archivedAt &&
        !["송출 중", "방송 완료"].includes(cue.status) &&
        cue.workflow.airDate !== "미정" &&
        cue.workflow.airDate >= dashboardDate &&
        !linked.has(cue.id) &&
        !workCues.has(cue.id)
      )
        schedule.push(cueItem(cue));
    }
  return {
    allWork: work,
    work: shown,
    total: work.length,
    schedule: schedule.sort(orderItems).slice(0, 4),
    title: admin ? "운영 프로그램" : technical ? "점검할 장비" : "내 작업",
  };
}
