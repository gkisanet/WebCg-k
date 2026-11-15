import type { PlayoutSummary } from "@webcg/contracts";
import type { CuesheetSummary } from "../../services/api";

type Cue = CuesheetSummary;
type Project = PlayoutSummary;
export type HomeRow = {
  key: string;
  id: string;
  title: string;
  page: "cuesheets" | "playout";
  kind: string;
  status: string;
  when: string;
  airDate: string | null;
  airTime: string | null;
  cueId: string;
  programId?: string | null;
  program?: string;
};
const cueRow = (cue: Cue): HomeRow => ({
  key: `cuesheets:${cue.id}`,
  id: cue.id,
  title: cue.title,
  page: "cuesheets",
  kind: "큐시트",
  status: `저장 r${cue.revision}`,
  when: cue.airDate
    ? `${cue.airDate}${cue.airTime ? ` · ${cue.airTime}` : ""}`
    : "일정 미정",
  airDate: cue.airDate,
  airTime: cue.airTime,
  cueId: cue.id,
  programId: cue.programId,
});
const projectRow = (project: Project): HomeRow => ({
  key: `playout:${project.id}`,
  id: project.id,
  title: project.title,
  page: "playout",
  kind: "송출 프로젝트",
  status: "준비 중",
  when: `${project.outlet} · ${project.airDate ?? "일정 미정"}`,
  airDate: project.airDate,
  airTime: null,
  cueId: project.source.cuesheetId,
  programId: project.programId,
});
const order = (a: HomeRow, b: HomeRow) =>
  (a.airDate ?? "9999").localeCompare(b.airDate ?? "9999") ||
  (a.airTime ?? "99:99").localeCompare(b.airTime ?? "99:99") ||
  a.title.localeCompare(b.title, "ko") ||
  a.key.localeCompare(b.key);

/** Assignment is an actor ID, never inferred from a display name or authorship.
 * The API filters before paging; this check also rejects a stale/mixed receipt. */
export function assignedHomeRows(
  cues: Cue[],
  projects: Project[],
  actorId: string,
) {
  const ownCues = cues.filter((cue) => cue.assigneeActorId === actorId);
  const ownCueIds = new Set(ownCues.map((cue) => cue.id));
  return [
    ...ownCues.map(cueRow),
    ...projects
      .filter(
        (project) =>
          project.assigneeActorId === actorId &&
          !ownCueIds.has(project.source.cuesheetId),
      )
      .map(projectRow),
  ].sort(order);
}

/** A dated project represents its source cue once. Work already shown in the
 * main panel is omitted from the schedule; no live session state is inferred. */
export function scheduledHomeRows(
  cues: Cue[],
  projects: Project[],
  work: HomeRow[],
  today: string,
) {
  const scheduled = projects.filter(
    (project) => project.airDate && project.airDate >= today,
  );
  const projectCues = new Set(
    scheduled.map((project) => project.source.cuesheetId),
  );
  const workKeys = new Set(work.map((row) => row.key)),
    workCues = new Set(work.map((row) => row.cueId));
  return [
    ...scheduled
      .filter(
        (project) =>
          !workKeys.has(`playout:${project.id}`) &&
          !workCues.has(project.source.cuesheetId),
      )
      .map(projectRow),
    ...cues
      .filter(
        (cue) =>
          cue.airDate &&
          cue.airDate >= today &&
          !projectCues.has(cue.id) &&
          !workCues.has(cue.id),
      )
      .map(cueRow),
  ]
    .sort(order)
    .slice(0, 4);
}

export function calendarDate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** The notification API returns newest receipts first. A home represents an
 * episode once, even when different sections were delivered separately. */
export function latestHomeRequests<T extends { cuesheetId: string }>(
  items: T[],
) {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.cuesheetId)) return false;
    seen.add(item.cuesheetId);
    return true;
  });
}
