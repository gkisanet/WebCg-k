import { z } from "zod";

const id = z.string().trim().min(1).max(160);
// Preserve own keys such as __proto__, just like SceneData values. z.record
// silently strips that otherwise valid field ID.
const fieldBindings = z
  .unknown()
  .transform((value, context): Record<string, string> => {
    if (
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      Object.prototype.toString.call(value) !== "[object Object]"
    ) {
      context.addIssue({
        code: "custom",
        message: "입력 대응은 필드 ID를 키로 갖는 객체여야 합니다.",
      });
      return z.NEVER;
    }
    const entries: [string, string][] = [];
    const keys = new Set<string>();
    for (const [key, raw] of Object.entries(value)) {
      const parsed = z
        .tuple([z.string().min(1).max(160), id])
        .safeParse([key, raw]);
      if (parsed.success) {
        if (keys.has(parsed.data[0]))
          context.addIssue({
            code: "custom",
            message: "입력 필드 ID가 중복되었습니다.",
          });
        keys.add(parsed.data[0]);
        entries.push(parsed.data);
      } else
        for (const issue of parsed.error.issues)
          context.addIssue({ ...issue, path: [key, ...issue.path.slice(1)] });
    }
    return Object.fromEntries(entries);
  });
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

/** A stable editorial role maps to a fixed publication, never to latest. */
export const programDesignMappingSchema = z.strictObject({
  key: id,
  title: id,
  graphicId: id,
  revision,
  kind: z.enum(["scene", "html"]).optional(),
  htmlStep: id.optional(),
  variantId: id.optional(),
  fieldBindings: fieldBindings.optional(),
});
export const programDesignMappingsSchema = z
  .array(programDesignMappingSchema)
  .max(500)
  .refine(
    (mappings) =>
      new Set(mappings.map((item) => item.key)).size === mappings.length,
    {
      message: "Mapping keys must be unique",
    },
  );
/** A pending draft points to a graphic, not to an imaginary revision zero. */
export const pendingProgramDesignMappingSchema =
  programDesignMappingSchema.extend({
    revision: z.null(),
  });
export const pendingProgramDesignMappingsSchema = z
  .array(pendingProgramDesignMappingSchema)
  .max(500)
  .refine(
    (mappings) =>
      new Set(mappings.map((item) => item.key)).size === mappings.length,
    "게시 대기 용도가 중복되었습니다.",
  );
export const programDesignReferenceSchema = z.strictObject({ id, revision });
export const programDesignReleaseSchema = z.strictObject({
  id,
  programId: z.string().min(1).max(160),
  title: id,
  revision,
  mappings: programDesignMappingsSchema,
});
export const programDesignVersionSchema = programDesignReleaseSchema.extend({
  inputIssues: z
    .array(z.object({ key: id, messages: z.array(z.string()) }))
    .optional(),
  publishedRevision: revision.nullable(),
  pendingMappings: pendingProgramDesignMappingsSchema.optional(),
});
export const createProgramDesignSchema = z.strictObject({ id, title: id });
export const saveProgramDesignSchema = z.strictObject({
  expectedRevision: revision,
  title: id,
  mappings: programDesignMappingsSchema,
  pendingMappings: pendingProgramDesignMappingsSchema.optional(),
});
export const publishProgramDesignSchema = z.strictObject({
  expectedRevision: revision,
});
export const setProgramDesignDefaultSchema = z.strictObject({
  expectedRevision: revision,
  design: programDesignReferenceSchema.nullable(),
});
export type ProgramDesignMapping = z.infer<typeof programDesignMappingSchema>;
export type PendingProgramDesignMapping = z.infer<
  typeof pendingProgramDesignMappingSchema
>;
export type ProgramDesignReference = z.infer<
  typeof programDesignReferenceSchema
>;
export type ProgramDesignRelease = z.infer<typeof programDesignReleaseSchema>;
export type ProgramDesignVersion = z.infer<typeof programDesignVersionSchema>;
export interface ProgramDesignCatalog {
  versions: ProgramDesignVersion[];
  defaultDesign: ProgramDesignReference | null;
  programRevision: number;
}
export const programDesignCatalogSchema = z.strictObject({
  versions: z.array(programDesignVersionSchema),
  defaultDesign: programDesignReferenceSchema.nullable(),
  programRevision: revision,
});
export const programDesignReleasePageSchema = z.strictObject({
  items: z.array(programDesignReleaseSchema).max(100),
  nextCursor: revision.nullable(),
});

export const cuesheetDesignChoiceSchema = z.strictObject({
  itemId: id,
  mappingKey: id.nullable(),
  keepOverrides: z.boolean(),
});
export const cuesheetDesignPlanRequestSchema = z.strictObject({
  expectedRevision: revision,
  design: programDesignReferenceSchema,
  choices: z.array(cuesheetDesignChoiceSchema).max(500).optional(),
});
export const cuesheetDesignApplyRequestSchema =
  cuesheetDesignPlanRequestSchema.extend({
    choices: z.array(cuesheetDesignChoiceSchema).max(500),
  });
export type CuesheetDesignChoice = z.infer<typeof cuesheetDesignChoiceSchema>;
export interface CuesheetDesignPlanRow {
  itemId: string;
  title: string;
  current: {
    graphicId: string;
    revision: number;
    variantId: string | null;
    kind?: "scene" | "html";
    htmlStep?: string;
  };
  suggestedMappingKey: string | null;
  selectedMappingKey: string | null;
  reason: "matched" | "ambiguous" | "unmapped";
  excluded: boolean;
  resetValid: boolean;
  keepValid: boolean;
  issues: string[];
}
export interface CuesheetDesignPlan {
  cuesheetId: string;
  revision: number;
  design: ProgramDesignRelease;
  sourceDesign?: ProgramDesignRelease | null;
  itemSourceDesigns?: Record<string, ProgramDesignRelease | null>;
  sourceIssues?: Record<string, string>;
  rows: CuesheetDesignPlanRow[];
}
export const cuesheetDesignPlanSchema = z
  .object({
    cuesheetId: id,
    revision,
    design: programDesignReleaseSchema,
    sourceDesign: programDesignReleaseSchema.nullable().optional(),
    itemSourceDesigns: z
      .unknown()
      .transform(
        (value, context): Record<string, ProgramDesignRelease | null> => {
          if (!value || typeof value !== "object" || Array.isArray(value)) {
            context.addIssue({
              code: "custom",
              message: "항목 출처를 확인하세요.",
            });
            return z.NEVER;
          }
          const entries: [string, ProgramDesignRelease | null][] = [];
          for (const [key, raw] of Object.entries(value)) {
            const parsed = programDesignReleaseSchema.nullable().safeParse(raw);
            if (!id.safeParse(key).success || !parsed.success) {
              context.addIssue({
                code: "custom",
                message: "항목 출처가 올바르지 않습니다.",
              });
              return z.NEVER;
            }
            entries.push([key, parsed.data]);
          }
          return Object.fromEntries(entries);
        },
      )
      .optional(),
    rows: z
      .array(
        z.strictObject({
          itemId: id,
          title: id,
          current: z.strictObject({
            graphicId: id,
            revision,
            variantId: id.nullable(),
            kind: z.enum(["scene", "html"]).optional(),
            htmlStep: id.optional(),
          }),
          suggestedMappingKey: id.nullable(),
          selectedMappingKey: id.nullable(),
          reason: z.enum(["matched", "ambiguous", "unmapped"]),
          excluded: z.boolean(),
          resetValid: z.boolean(),
          keepValid: z.boolean(),
          issues: z.array(z.string()),
        }),
      )
      .max(500),
  })
  .passthrough();
