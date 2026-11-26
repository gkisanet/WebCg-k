import { z } from "zod";

const id = z.string().trim().min(1).max(160);
// Stored resource identifiers are opaque; create/path schemas do not trim them.
const storedId = z.string().min(1).max(160);
export const programSlotFieldSchema = z.strictObject({
  key: id,
  label: id,
  type: z.enum(["text", "image"]),
  required: z.boolean().optional(),
});
export type ProgramSlotField = z.infer<typeof programSlotFieldSchema>;
export const programSlotsSchema = z
  .array(
    z.strictObject({
      id,
      name: id,
      fields: z
        .array(programSlotFieldSchema)
        .max(20)
        .refine(
          (fields) =>
            new Set(fields.map((field) => field.key)).size === fields.length,
          "용도 입력 키가 중복되었습니다.",
        )
        .optional(),
    }),
  )
  .max(500)
  .refine(
    (slots) => new Set(slots.map((slot) => slot.id)).size === slots.length,
    "그래픽 용도 ID가 중복되었습니다.",
  );
export type ProgramSlot = z.infer<typeof programSlotsSchema>[number];
export const programRecordSchema = z.strictObject({
  id: storedId,
  workspaceId: storedId,
  title: id,
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  updatedAt: z.iso.datetime(),
  slots: programSlotsSchema,
  assigneeActorId: storedId.nullable(),
});
export type ProgramRecord = z.infer<typeof programRecordSchema>;
export const programPageSchema = z.strictObject({
  items: z.array(programRecordSchema).max(100),
  nextCursor: storedId.nullable(),
});
export const saveProgramSchema = z.strictObject({
  expectedRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  title: id,
  slots: programSlotsSchema,
  assigneeActorId: id.nullable().optional(),
});
