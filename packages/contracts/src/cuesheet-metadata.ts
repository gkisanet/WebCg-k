import { z } from "zod";

const actorId = z
  .string()
  .min(1)
  .max(160)
  .refine((value) => !value.includes("\0"));
export const cuesheetAirDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return (
      !Number.isNaN(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value
    );
  }, "달력에 없는 날짜입니다.");
export const cuesheetAirTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const cuesheetScheduleSchema = z
  .strictObject({
    airDate: cuesheetAirDateSchema.nullable(),
    airTime: cuesheetAirTimeSchema.nullable(),
  })
  .refine(
    (schedule) => schedule.airTime === null || schedule.airDate !== null,
    {
      path: ["airTime"],
      message: "방송 시각을 지정하려면 방송 날짜가 필요합니다.",
    },
  );

/** Patch only the fields edited in the existing basic-information form. Names are
 * display values; assignment always uses the current workspace member's actor ID. */
export const cuesheetBasicInfoChangesSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(160).optional(),
    assigneeActorId: actorId.nullable().optional(),
    airDate: cuesheetAirDateSchema.nullable().optional(),
    airTime: cuesheetAirTimeSchema.nullable().optional(),
  })
  .refine(
    (changes) => Object.keys(changes).length > 0,
    "변경 항목이 없습니다.",
  );
export const cuesheetBasicInfoRequestSchema = z.strictObject({
  expectedRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  changes: cuesheetBasicInfoChangesSchema,
});
export type CuesheetBasicInfoRequest = z.infer<
  typeof cuesheetBasicInfoRequestSchema
>;
