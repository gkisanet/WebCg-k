import {
  type CuesheetBasicInfoRequest,
  cuesheetBasicInfoRequestSchema,
  cuesheetScheduleSchema,
} from "@webcg/contracts";
import type { CuesheetHead } from "../../services/api";

export type BasicInfoPatch = CuesheetBasicInfoRequest["changes"];
export function basicInfoValues(head: CuesheetHead) {
  return {
    title: head.title,
    assigneeActorId: head.assigneeActorId ?? null,
    airDate: head.airDate,
    airTime: head.airTime ?? null,
  };
}
/** Submit only edited fields, with the revision the operator actually reviewed. */
export function basicInfoSave(head: CuesheetHead, patch: BasicInfoPatch) {
  const current = basicInfoValues(head);
  const changes = Object.fromEntries(
    Object.entries(patch).flatMap(([key, value]) => {
      const next =
        key === "title" && typeof value === "string" ? value.trim() : value;
      return next !== current[key as keyof typeof current] ? [[key, next]] : [];
    }),
  );
  const parsed = cuesheetBasicInfoRequestSchema.safeParse({
    expectedRevision: head.revision,
    changes,
  });
  const schedule = { ...current, ...changes };
  if (
    !parsed.success ||
    !cuesheetScheduleSchema.safeParse({
      airDate: schedule.airDate,
      airTime: schedule.airTime,
    }).success
  )
    return null;
  return parsed.data;
}
