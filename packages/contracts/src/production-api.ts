import { z } from "zod";
import { cuesheetItemSchema } from "./authoring";
import {
  automationApiSchemas,
  automationOperationKeySchema,
} from "./automation-api";
import { saveCuesheetItemsSchema } from "./cuesheet-edit";
import {
  cuesheetAirDateSchema,
  cuesheetAirTimeSchema,
  cuesheetBasicInfoRequestSchema,
} from "./cuesheet-metadata";
import {
  programPageSchema,
  programRecordSchema,
  programSlotsSchema,
  saveProgramSchema,
} from "./programs";

const resourceId = z.string().min(1).max(160);
const expectedRevision = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER);
export const MAX_CUESHEET_ITEMS = 500;
export const cuesheetActionSchema = z.enum([
  "cuesheet.create",
  "cuesheet.append",
  "cuesheet.event.apply",
  "cuesheet.save",
  "cuesheet.items.save",
  "cuesheet.duplicate",
  "cuesheet.basic-info",
]);

const cuesheetTitle = z.string().min(1).max(160);
/** One broadcast day, or none for a cuesheet that is not scheduled yet. A real calendar
 *  date: the pattern alone would accept 2026-02-31. */
const airDateValue = cuesheetAirDateSchema;
const airDate = airDateValue.nullable();
const airTime = cuesheetAirTimeSchema.nullable().optional();
/** Copying last week's episode is the same editing flow as starting a new one, so the
 *  server does it in one transaction instead of a create followed by a save. */
export const duplicateCuesheetRequest = z.strictObject({
  id: resourceId,
  sourceId: resourceId,
  // Optional for older API clients. Reviewed copies pin the source version.
  sourceRevision: expectedRevision.optional(),
  title: cuesheetTitle,
  airDate,
  airTime,
  programId: resourceId.nullable().optional(),
});
export const newItemSourceSchema = z.union([
  z.strictObject({
    programId: resourceId,
    design: z.strictObject({ id: resourceId, revision: expectedRevision }),
  }),
  z.null(),
  z.literal("unknown"),
]);
type NewItemSource = z.infer<typeof newItemSourceSchema>;
export const newItemSourcesSchema = z
  .unknown()
  .transform((value, context): Record<string, NewItemSource> => {
    if (
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      Object.prototype.toString.call(value) !== "[object Object]" ||
      Object.keys(value).length > MAX_CUESHEET_ITEMS
    ) {
      context.addIssue({
        code: "custom",
        message: "새 항목의 디자인 출처가 올바르지 않습니다.",
      });
      return z.NEVER;
    }
    const entries: [string, NewItemSource][] = [];
    for (const [key, raw] of Object.entries(value)) {
      const result = z
        .tuple([resourceId, newItemSourceSchema])
        .safeParse([key, raw]);
      if (result.success) entries.push(result.data);
      else
        for (const issue of result.error.issues)
          context.addIssue({ ...issue, path: [key, ...issue.path.slice(1)] });
    }
    return Object.fromEntries(entries);
  });
export const saveCuesheetRequest = z.strictObject({
  expectedRevision,
  itemDesignSources: newItemSourcesSchema.optional(),
  title: cuesheetTitle,
  airDate,
  airTime,
  programId: resourceId.nullable().optional(),
  items: z
    .array(cuesheetItemSchema)
    .max(MAX_CUESHEET_ITEMS)
    .refine(
      (items) => new Set(items.map((item) => item.id)).size === items.length,
      "큐시트 항목 ID 중복",
    ),
});
export const createCuesheetRequest = z
  .strictObject({
    id: resourceId,
    title: cuesheetTitle,
    airDate,
    airTime,
    programId: resourceId.nullable().optional(),
    items: saveCuesheetRequest.shape.items.optional(),
    itemDesignSources: newItemSourcesSchema.optional(),
  })
  .refine(
    (request) =>
      request.itemDesignSources === undefined || request.items !== undefined,
  );

// Maps preserve own keys, including __proto__, and validate every value.
function ownMap<T extends z.ZodType>(valueSchema: T, max?: number) {
  return z.unknown().transform((value, context): Record<string, z.infer<T>> => {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.prototype.toString.call(value) !== "[object Object]" ||
      (max !== undefined && Object.keys(value).length > max)
    ) {
      context.addIssue({ code: "custom", message: "Invalid own-key map" });
      return z.NEVER;
    }
    const entries: [string, z.infer<T>][] = [];
    for (const [key, raw] of Object.entries(value)) {
      const parsed = valueSchema.safeParse(raw);
      if (!resourceId.safeParse(key).success || !parsed.success) {
        context.addIssue({
          code: "custom",
          path: [key],
          message: "Invalid map entry",
        });
        continue;
      }
      entries.push([key, parsed.data]);
    }
    return Object.fromEntries(entries);
  });
}
export const cueVersionMapSchema = ownMap(expectedRevision);
export const cueFieldVersionSchema = z.strictObject({
  baseline: expectedRevision,
  context: expectedRevision,
  data: cueVersionMapSchema,
  overrides: cueVersionMapSchema,
  editorOverrides: cueVersionMapSchema.optional(),
  motionStep: expectedRevision.optional(),
});
export const cueFieldVersionsSchema = ownMap(cueFieldVersionSchema);
export const cueDesignSourceSchema = z
  .strictObject({
    programId: resourceId,
    design: z.strictObject({ id: resourceId, revision: expectedRevision }),
  })
  .nullable();
export const cueDesignSourcesSchema = ownMap(cueDesignSourceSchema);
export const cuesheetHeadSchema = z.strictObject({
  schemaVersion: z.literal(1),
  workspaceId: resourceId,
  id: resourceId,
  revision: expectedRevision,
  title: cuesheetTitle,
  airDate,
  airTime,
  assigneeActorId: resourceId.nullable().optional(),
  programId: resourceId.nullable(),
  structureRevision: expectedRevision.optional(),
  fieldVersions: cueFieldVersionsSchema.optional(),
  designRef: z
    .strictObject({ id: resourceId, revision: expectedRevision })
    .nullable()
    .optional(),
  designExcludedItemIds: z.array(resourceId).optional(),
  designSourceRefs: cueDesignSourcesSchema.optional(),
});
export const cuesheetRecordSchema = z.strictObject({
  cuesheet: cuesheetHeadSchema,
  items: z.array(cuesheetItemSchema).max(MAX_CUESHEET_ITEMS),
});
export const programActionSchema = z.enum(["program.create", "program.save"]);
export const createProgramRequest = z.strictObject({
  id: resourceId,
  title: z.string().trim().min(1).max(160),
  slots: programSlotsSchema.optional(),
});
export const productionSearchQuery = z.string().trim().max(160).optional();
const page = z.strictObject({
  after: resourceId.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const programListQuerySchema = page.extend({ q: productionSearchQuery });
export const cuesheetListQuerySchema = page.extend({
  q: productionSearchQuery,
  date: cuesheetAirDateSchema.optional(),
  programId: resourceId.optional(),
  assigneeActorId: resourceId.optional(),
});
const cueSummary = cuesheetHeadSchema
  .pick({
    id: true,
    title: true,
    revision: true,
    airDate: true,
    programId: true,
  })
  .extend({
    airTime: cuesheetAirTimeSchema.nullable(),
    assigneeActorId: resourceId.nullable(),
    itemCount: z.number().int().min(0).max(MAX_CUESHEET_ITEMS),
    updatedAt: z.string().datetime(),
  });
const programResult = z.strictObject({ program: programRecordSchema });
export const programReceiptResultSchema = z.strictObject({
  program: programRecordSchema.extend({
    slots: programSlotsSchema.optional(),
    assigneeActorId: resourceId.nullable().optional(),
  }),
});
export const productionReceiptSchema = z.union([
  z.strictObject({ status: z.literal("unknown") }),
  z.strictObject({
    status: z.literal("committed"),
    action: programActionSchema,
    key: automationOperationKeySchema,
    result: programReceiptResultSchema,
  }),
  z.strictObject({
    status: z.literal("committed"),
    action: cuesheetActionSchema,
    key: automationOperationKeySchema,
    result: cuesheetRecordSchema,
  }),
]);
export const productionApiSchemas = {
  Program: programResult,
  ProgramResult: programReceiptResultSchema,
  ProgramPage: programPageSchema,
  CreateProgram: createProgramRequest,
  SaveProgram: saveProgramSchema,
  Cuesheet: cuesheetRecordSchema,
  CuesheetPage: z.strictObject({
    items: z.array(cueSummary).max(100),
    nextCursor: resourceId.nullable(),
  }),
  CreateCuesheet: createCuesheetRequest,
  SaveCuesheet: saveCuesheetRequest,
  CopyCuesheet: duplicateCuesheetRequest,
  SaveItems: saveCuesheetItemsSchema,
  BasicInfo: cuesheetBasicInfoRequestSchema,
  Receipt: productionReceiptSchema,
  ApiError: automationApiSchemas.ApiError,
};
export type ProductionSchemaName = keyof typeof productionApiSchemas;
export type ProductionApiOperation = {
  operationId: string;
  method: "GET" | "POST" | "PUT" | "PATCH";
  path: string;
  summary: string;
  status: 200 | 201;
  response: ProductionSchemaName;
  body?: ProductionSchemaName;
  query?: z.ZodObject;
  parameters?: Record<string, z.ZodType>;
  idempotencyKey?: boolean;
  bodyLimit?: number;
  authority: string;
  recovery: string;
};
const w = "/workspaces/{workspaceId}";
const read =
  "Current workspace membership and draft.read. Archived resources are excluded.";
const retry =
  "Recover the original actor/workspace/action/key receipt before retrying the identical target and body. unknown may include in-flight commits. A historical result is not current state.";
export const productionApiOperations: readonly ProductionApiOperation[] = [
  {
    operationId: "listPrograms",
    method: "GET",
    path: `${w}/programs`,
    summary: "List active programs",
    status: 200,
    response: "ProgramPage",
    query: programListQuerySchema,
    authority: read,
    recovery: "ID cursor; title or ID substring search, no frozen snapshot.",
  },
  {
    operationId: "getProgram",
    method: "GET",
    path: `${w}/programs/{programId}`,
    summary: "Read a program",
    status: 200,
    response: "Program",
    authority: read,
    recovery: "Current title, slots and assignee; not a published theme.",
  },
  {
    operationId: "createProgram",
    method: "POST",
    path: `${w}/programs`,
    summary: "Create a program",
    status: 201,
    body: "CreateProgram",
    response: "ProgramResult",
    idempotencyKey: true,
    authority: "draft.read + draft.edit",
    recovery: retry,
  },
  {
    operationId: "saveProgram",
    method: "PUT",
    path: `${w}/programs/{programId}`,
    summary: "Save program metadata and slots",
    status: 200,
    body: "SaveProgram",
    response: "ProgramResult",
    idempotencyKey: true,
    authority: "draft.read + draft.edit",
    recovery: `${retry} Referenced slot removal is blocked; changed assignee requires current readable membership.`,
  },
  {
    operationId: "listCuesheets",
    method: "GET",
    path: `${w}/cuesheets`,
    summary: "List active cuesheets",
    status: 200,
    response: "CuesheetPage",
    query: cuesheetListQuerySchema,
    authority: read,
    recovery:
      "ID cursor, title/ID search, date/program/assignee filters; no frozen snapshot.",
  },
  {
    operationId: "getCuesheet",
    method: "GET",
    path: `${w}/cuesheets/{cuesheetId}`,
    summary: "Read cuesheet metadata and ordered items",
    status: 200,
    response: "Cuesheet",
    authority: read,
    recovery:
      "Use structure/item/field versions for partial edits; list revision alone is not an item merge token.",
  },
  {
    operationId: "createCuesheet",
    method: "POST",
    path: `${w}/cuesheets`,
    summary: "Create a cuesheet with optional items",
    status: 201,
    body: "CreateCuesheet",
    response: "Cuesheet",
    bodyLimit: 24 * 1024 * 1024,
    idempotencyKey: true,
    authority: "draft.read + cuesheet.edit",
    recovery: retry,
  },
  {
    operationId: "copyCuesheet",
    method: "POST",
    path: `${w}/cuesheets/copies`,
    summary: "Copy an episode with new item identities",
    status: 201,
    body: "CopyCuesheet",
    response: "Cuesheet",
    idempotencyKey: true,
    authority: "draft.read + cuesheet.edit",
    recovery: `${retry} sourceRevision is optional for legacy clients; supply it for reviewed copies.`,
  },
  {
    operationId: "saveCuesheet",
    method: "PUT",
    path: `${w}/cuesheets/{cuesheetId}`,
    summary: "Save full cuesheet structure and content",
    status: 200,
    body: "SaveCuesheet",
    response: "Cuesheet",
    bodyLimit: 24 * 1024 * 1024,
    idempotencyKey: true,
    authority: "draft.read + cuesheet.edit",
    recovery: `${retry} expectedRevision matches the current whole document; item counters are assigned by the server.`,
  },
  {
    operationId: "saveCuesheetItems",
    method: "PUT",
    path: `${w}/cuesheets/{cuesheetId}/items`,
    summary: "Save selected graphic items or merge native fields",
    status: 200,
    body: "SaveItems",
    response: "Cuesheet",
    bodyLimit: 24 * 1024 * 1024,
    idempotencyKey: true,
    authority: "draft.read + cuesheet.edit",
    recovery: `${retry} Structure plus item/field tokens protect concurrent edits. HTML uses item-level checks.`,
  },
  {
    operationId: "patchCuesheetBasicInfo",
    method: "PATCH",
    path: `${w}/cuesheets/{cuesheetId}/basic-info`,
    summary: "Patch name, schedule or assignee",
    status: 200,
    body: "BasicInfo",
    response: "Cuesheet",
    idempotencyKey: true,
    authority: "draft.read + cuesheet.edit",
    recovery: `${retry} Omitted fields are unchanged; explicit null clears optional values. A time requires a calendar date.`,
  },
];
