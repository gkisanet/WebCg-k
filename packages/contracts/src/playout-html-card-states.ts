import { z } from "zod";
import { htmlValuesSchema } from "./html-assets";
import { id, revision } from "./values";

const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const playoutHtmlCardStateValueSchema = z.strictObject({
  htmlInputs: htmlValuesSchema,
  htmlStep: id,
  publicationRef: z.strictObject({ id, revision }),
});
export type PlayoutHtmlCardStateValue = z.infer<
  typeof playoutHtmlCardStateValueSchema
>;

export const playoutHtmlCardStateRecordSchema = z.strictObject({
  blockId: id,
  state: playoutHtmlCardStateValueSchema,
  updatedBy: z.string().min(1).max(160),
  updatedAtMs: counter,
});
export type PlayoutHtmlCardStateRecord = z.infer<
  typeof playoutHtmlCardStateRecordSchema
>;

export const playoutHtmlCardStatesResponseSchema = z.strictObject({
  items: z.array(playoutHtmlCardStateRecordSchema).max(500),
});
export type PlayoutHtmlCardStatesResponse = z.infer<
  typeof playoutHtmlCardStatesResponseSchema
>;

export const upsertPlayoutHtmlCardStateRequestSchema = z.strictObject({
  state: playoutHtmlCardStateValueSchema,
});
export type UpsertPlayoutHtmlCardStateRequest = z.infer<
  typeof upsertPlayoutHtmlCardStateRequestSchema
>;

export const upsertPlayoutHtmlCardStateResponseSchema = z.strictObject({
  item: playoutHtmlCardStateRecordSchema,
});
export type UpsertPlayoutHtmlCardStateResponse = z.infer<
  typeof upsertPlayoutHtmlCardStateResponseSchema
>;

export const deletePlayoutHtmlCardStateResponseSchema = z.strictObject({
  blockId: id,
  deleted: z.boolean(),
});
export type DeletePlayoutHtmlCardStateResponse = z.infer<
  typeof deletePlayoutHtmlCardStateResponseSchema
>;
