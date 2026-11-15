import type { Item } from "../model";

export const validBroadcastDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000"))
    return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
};
export const displayBroadcastDate = (date: string) =>
  date ? date.replaceAll("-", ".") : "일자 미정";
export const cueSchedule = (date: string, time: string) =>
  date ? `${displayBroadcastDate(date)}${time ? ` · ${time}` : ""}` : "미정";
export const cueScheduleParts = (value: string) => {
  const [day = "", time = ""] = value.split(" · ");
  const date = day.replaceAll(".", "-");
  return { date: validBroadcastDate(date) ? date : "", time };
};
export function itemBroadcastDate(item: Item) {
  if ("broadcastDate" in item && typeof item.broadcastDate === "string")
    return item.broadcastDate;
  if (
    "workflow" in item &&
    item.workflow &&
    typeof item.workflow === "object" &&
    "airDate" in item.workflow &&
    typeof item.workflow.airDate === "string"
  )
    return cueScheduleParts(item.workflow.airDate).date;
  return "";
}
export type DateFilter = { dateFrom: string; dateTo: string; undated: boolean };
export const emptyDateFilter: DateFilter = {
  dateFrom: "",
  dateTo: "",
  undated: false,
};
export function matchesBroadcastDate(date: string, filter: DateFilter) {
  if (filter.undated) return !date;
  if (!filter.dateFrom && !filter.dateTo) return true;
  return (
    !!date &&
    (!filter.dateFrom || date >= filter.dateFrom) &&
    (!filter.dateTo || date <= filter.dateTo)
  );
}
export const projectScheduleLabel = (project: {
  broadcastDate: string;
  time: string;
}) =>
  `${displayBroadcastDate(project.broadcastDate)} · ${project.time === "미정" ? "시간 미정" : project.time}`;
