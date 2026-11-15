import { z } from "zod";
import { htmlRequiredImages, htmlValuesSchema } from "./html-assets";
import { htmlControlsSchema, validHtmlControls } from "./html-controls";

import {
  htmlFieldSchema,
  htmlInputIssues,
  htmlInputRulesSchema,
} from "./html-inputs";

const common = {
  title: z.string().trim().min(1).max(160),
  description: z.string().max(4000),
  width: z.number().int().min(64).max(8192),
  height: z.number().int().min(64).max(8192),
};
/** Canonical free-layout guide, shared by editors and saved HTML context. */
export const gridDocumentSchema = z
  .strictObject({
    width: common.width,
    height: common.height,
    root: z.strictObject({
      kind: z.literal("layout"),
      cells: z
        .array(
          z.strictObject({
            id: z.string().min(1).max(160),
            name: z.string().max(160),
            kind: z.literal("area"),
            x: z.number().min(0).max(1),
            y: z.number().min(0).max(1),
            width: z.number().positive().max(1),
            height: z.number().positive().max(1),
          }),
        )
        .min(1)
        .max(4096),
    }),
    safe: z.number().min(0).max(45),
    showSafe: z.boolean(),
    guide: z.number().int().min(0).max(64),
    reference: z
      .strictObject({
        name: z.string().max(255),
        url: z
          .string()
          .max(20_000_000)
          .regex(/^data:image\/(?:png|jpeg|webp);base64,/),
        opacity: z.number().min(0).max(100),
        visible: z.boolean(),
      })
      .nullable(),
  })
  .superRefine((g, ctx) => {
    if (new Set(g.root.cells.map((c) => c.id)).size !== g.root.cells.length)
      ctx.addIssue({ code: "custom", message: "Duplicate grid cell" });
    if (
      g.root.cells.some(
        (c) => c.x + c.width > 1.000001 || c.y + c.height > 1.000001,
      )
    )
      ctx.addIssue({ code: "custom", message: "Grid cell outside canvas" });
  });
export const htmlFontBindingSchema = z
  .strictObject({
    family: z
      .string()
      .regex(/^WebCGAsset-[a-f0-9]{64}-[1-9][0-9]{2}-(normal|italic)$/),
    font: z.strictObject({
      id: z.string().min(1).max(160),
      revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      url: z.string().min(1).max(2048),
      weight: z.number().int().min(100).max(900),
      style: z.enum(["normal", "italic"]),
    }),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    byteLength: z
      .number()
      .int()
      .positive()
      .max(8 * 1024 * 1024),
  })
  .refine(
    (b) =>
      b.family === `WebCGAsset-${b.sha256}-${b.font.weight}-${b.font.style}`,
    "HTML font identity mismatch",
  );
export type HtmlFontBinding = z.infer<typeof htmlFontBindingSchema>;

export const htmlDocumentSchema = z
  .strictObject({
    revision: z.string().min(1).max(160),
    layout: z.strictObject({
      sourceId: z.string().max(160).nullable(),
      sourceTitle: z.string().max(160),
      sourceSignature: z.string().max(24_000_000),
      sourceDraft: z.boolean(),
      grid: gridDocumentSchema,
      selectedIds: z.array(z.string().max(160)).min(1).max(4096),
      mode: z.enum(["combined", "separate"]),
    }),
    html: z.string().max(500000),
    css: z.string().max(500000),
    fonts: z.array(htmlFontBindingSchema).max(32).optional(),
    defaultFont: htmlFontBindingSchema.shape.family.optional(),
    js: z.string().max(500000),
    // Opt-in resource/lifecycle contract. Omission preserves legacy HTML;
    // it must not be interpreted as proof that a document does not use WebGL.
    renderProfile: z.literal("webgl-managed").optional(),
    // Opt-in lifecycle: settle renders a step immediately; show/out own motion.
    playoutMotion: z
      .strictObject({ in: z.boolean(), out: z.boolean() })
      .optional(),
    fields: z.array(htmlFieldSchema).max(200),
    inputRules: htmlInputRulesSchema.optional(),
    controls: htmlControlsSchema.optional(),
    values: htmlValuesSchema,
    steps: z
      .array(
        z.strictObject({
          id: z.string().min(1).max(160),
          label: z.string().max(160),
        }),
      )
      .min(1)
      .max(200),
  })
  .superRefine((d, ctx) => {
    if (!validHtmlControls(d.controls, d.fields))
      ctx.addIssue({
        code: "custom",
        message: "Invalid HTML controls",
        path: ["controls"],
      });
    if (
      new Set(d.fonts?.map((f) => f.family)).size !== (d.fonts?.length ?? 0) ||
      (d.defaultFont && !d.fonts?.some((f) => f.family === d.defaultFont)) ||
      (d.fonts?.reduce((n, f) => n + f.byteLength, 0) ?? 0) > 32 * 1024 * 1024
    )
      ctx.addIssue({ code: "custom", message: "Invalid HTML font catalog" });
    if (
      new Set(d.fields.map((f) => f.id)).size !== d.fields.length ||
      new Set(d.fields.map((f) => f.key)).size !== d.fields.length ||
      new Set(d.steps.map((s) => s.id)).size !== d.steps.length
    )
      ctx.addIssue({ code: "custom", message: "Duplicate HTML field or step" });
    if (
      d.layout.selectedIds.some(
        (id) => !d.layout.grid.root.cells.some((c) => c.id === id),
      ) ||
      new Set(d.layout.selectedIds).size !== d.layout.selectedIds.length
    )
      ctx.addIssue({ code: "custom", message: "Invalid HTML selection" });
    try {
      htmlRequiredImages(d);
    } catch {
      ctx.addIssue({ code: "custom", message: "Invalid HTML image catalog" });
    }
    for (const message of htmlInputIssues(d, d.values))
      ctx.addIssue({ code: "custom", message, path: ["values"] });
  });
export const gridGuideSchema = z.strictObject({
  ...common,
  kind: z.literal("grid"),
  programId: z.string().min(1).max(160).nullable().optional(),
  document: gridDocumentSchema.optional(),
  columns: z.number().int().min(1).max(64),
  rows: z.number().int().min(1).max(64),
  safePercent: z.number().min(0).max(45),
});
export const htmlPluginSchema = z.strictObject({
  ...common,
  kind: z.literal("html"),
  programId: z.string().min(1).max(160).nullable().optional(),
  document: htmlDocumentSchema.optional(),
  html: z.string().max(500000),
});
export const catalogResourceSchema = z.discriminatedUnion("kind", [
  gridGuideSchema,
  htmlPluginSchema,
]);
export type GridGuide = z.infer<typeof gridGuideSchema>;
export type HtmlPlugin = z.infer<typeof htmlPluginSchema>;
export type CatalogResource = z.infer<typeof catalogResourceSchema>;
export const catalogRecordSchema = z.strictObject({
  id: z.string().min(1).max(160),
  workspaceId: z.string().min(1).max(160),
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  value: catalogResourceSchema,
  access: z.strictObject({
    scope: z.enum(["workspace", "private"]),
    ownerActorId: z.string().min(1).max(160).nullable(),
  }),
  updatedAt: z.string().datetime(),
  sharedFrom: z
    .strictObject({
      id: z.string().min(1).max(160),
      revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    })
    .optional(),
});
export type CatalogRecord = z.infer<typeof catalogRecordSchema>;
export const catalogSummarySchema = catalogRecordSchema
  .omit({ value: true })
  .extend({
    kind: z.enum(["grid", "html"]),
    title: common.title,
    width: common.width,
    height: common.height,
  });
export type CatalogSummary = z.infer<typeof catalogSummarySchema>;
