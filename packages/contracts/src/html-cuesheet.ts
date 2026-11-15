import { z } from "zod";
import { htmlDocumentSchema } from "./catalog-resources";
import {
  htmlRequiredImages,
  htmlValuesSchema,
  isHtmlImageValue,
} from "./html-assets";
import { htmlFieldIssue, htmlInputIssues } from "./html-inputs";
import { canonicalJson, graphicReferenceSchema, id, revision } from "./values";

export { htmlValueSchema } from "./html-assets";
export const htmlPublicationSchema = z.strictObject({
  id,
  workspaceId: id,
  revision,
  sourceVersion: revision,
  programId: id.nullable(),
  title: z.string().min(1).max(160),
  document: htmlDocumentSchema,
  createdAt: z.string().datetime(),
  validationId: z.string().max(128).optional(),
});
export type HtmlGraphicPublication = z.infer<typeof htmlPublicationSchema>;
export const htmlPublicationSummarySchema = htmlPublicationSchema
  .omit({ document: true })
  .extend({
    width: z.number().int().min(64).max(8192),
    height: z.number().int().min(64).max(8192),
    fieldCount: z.number().int().min(0).max(200),
    stepCount: z.number().int().min(1).max(200),
  });
export type HtmlPublicationSummary = z.infer<
  typeof htmlPublicationSummarySchema
>;
export const htmlCuesheetUsageSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    kind: z.literal("html"),
    workspaceId: id,
    cuesheetId: id,
    id,
    revision,
    title: z.string().min(1).max(160),
    parentId: id.nullable(),
    ref: graphicReferenceSchema,
    htmlInputs: htmlValuesSchema,
    htmlStep: id,
  })
  .refine(
    (item) => item.parentId !== item.id,
    "자기 자신을 부모로 둘 수 없습니다.",
  );
export type HtmlCuesheetUsage = z.infer<typeof htmlCuesheetUsageSchema>;

/** Inputs use stable field IDs; keys belong to the pinned executable document. */
export function resolveHtmlCuesheetUsage(
  publicationValue: unknown,
  itemValue: unknown,
) {
  const publication = htmlPublicationSchema.parse(publicationValue);
  const item = htmlCuesheetUsageSchema.parse(itemValue);
  if (
    publication.workspaceId !== item.workspaceId ||
    publication.id !== item.ref.id ||
    publication.revision !== item.ref.revision
  )
    throw new Error("html_publication_mismatch");
  return {
    publication,
    item,
    ...resolveHtmlCuesheetDocument(publication.document, item),
  };
}

/** Shared typed input resolution for a separately verified immutable document. */
export function resolveHtmlCuesheetDocument(
  documentValue: unknown,
  itemValue: unknown,
) {
  const doc = htmlDocumentSchema.parse(documentValue);
  const item = htmlCuesheetUsageSchema.parse(itemValue);
  if (!doc.steps.some((step) => step.id === item.htmlStep))
    throw new Error("html_step_unknown");
  const entries = Object.entries(doc.values);
  for (const [fieldId, value] of Object.entries(item.htmlInputs)) {
    const field = doc.fields.find((field) => field.id === fieldId);
    if (!field) throw new Error("html_field_unknown");
    const valid =
      field.type === "boolean"
        ? typeof value === "boolean"
        : field.type === "number"
          ? typeof value === "number" && Number.isFinite(value)
          : (field.type === "image" && isHtmlImageValue(value)) ||
            (typeof value === "string" &&
              (field.type !== "select" || !!field.options?.includes(value)) &&
              (field.type !== "color" || /^#[0-9a-f]{6}$/i.test(value)) &&
              (field.type !== "image" ||
                value === "" ||
                /^data:image\/(?:png|jpeg|webp);base64,/.test(value)));
    if (!valid || htmlFieldIssue(field, value))
      throw new Error("html_field_invalid");
    entries.push([field.key, value]);
  }
  const values = Object.fromEntries(entries);
  const issues = htmlInputIssues(doc, values);
  if (issues.length) throw new Error(`html_field_invalid: ${issues.join(" ")}`);
  htmlRequiredImages(doc, values);
  return { document: doc, values, step: item.htmlStep };
}
export function htmlCuesheetContent(item: HtmlCuesheetUsage) {
  return canonicalJson({ ...item, revision: 1 });
}
