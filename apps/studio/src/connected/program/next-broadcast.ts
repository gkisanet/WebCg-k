import { validBroadcastDate } from "../../components/broadcast-date";

/** Projects store a broadcast date, not a start time. Include today and never
 * infer that a broadcast has ended from its preparation or output state. */
export function nextBroadcastProject<
  T extends { id: string; airDate: string | null; outlet: string },
>(projects: readonly T[], today: string): T | undefined {
  return projects
    .filter(
      (project) =>
        project.airDate &&
        validBroadcastDate(project.airDate) &&
        project.airDate >= today,
    )
    .sort(
      (a, b) =>
        (a.airDate ?? "").localeCompare(b.airDate ?? "") ||
        a.outlet.localeCompare(b.outlet) ||
        a.id.localeCompare(b.id),
    )[0];
}
