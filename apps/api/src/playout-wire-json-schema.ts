import { z } from "zod";
import { graphicUsageSchema } from "../../../packages/contracts/src/authoring";
import { authoringSceneSchema } from "../../../packages/contracts/src/authoring-scene";
import { graphicBundleSlotKeysSchema } from "../../../packages/contracts/src/bundles";
import { designSourceIssuesSchema } from "../../../packages/contracts/src/design-library-api";
import {
  graphicOverridesSchema,
  graphicOverrideValueSchema,
  MAX_GRAPHIC_PROPERTIES,
} from "../../../packages/contracts/src/graphics";
import {
  htmlValueSchema,
  htmlValuesSchema,
} from "../../../packages/contracts/src/html-assets";
import { playoutFieldInputSchema } from "../../../packages/contracts/src/playout";
import { playoutProjectSourceReviewSchema } from "../../../packages/contracts/src/playout-source-project";
import {
  playoutSourceCheckpointSchema,
  playoutSourceDesignSchema,
  playoutSourceFacetValueSchema,
  playoutSourceOrderSchema,
} from "../../../packages/contracts/src/playout-source-review";
import {
  cueDesignSourceSchema,
  cueDesignSourcesSchema,
  cueFieldVersionSchema,
  cueFieldVersionsSchema,
  cueVersionMapSchema,
  newItemSourceSchema,
  newItemSourcesSchema,
} from "../../../packages/contracts/src/production-api";
import {
  cuesheetDesignPlanSchema,
  programDesignMappingSchema,
  programDesignReleaseSchema,
} from "../../../packages/contracts/src/program-designs";
import {
  sceneCropSchema,
  sceneDataValuesSchema,
  sceneFieldValueSchema,
} from "../../../packages/contracts/src/scene-v3";
import {
  editorOverridesSchema,
  editorOverrideValueSchema,
  MAX_EDITOR_PROPERTIES,
} from "../../../packages/contracts/src/static-editor-overrides";
import { staticDocumentSchema } from "../../../packages/contracts/src/static-layout";

// Explicit wire representations for own-key-preserving maps and normalized
// scene documents. Never silently replace an unknown transform with an empty schema.
const map = (value: z.ZodType, max?: number) =>
  z
    .record(z.string().min(1).max(160), value)
    .meta(max === undefined ? {} : { maxProperties: max });
// Checkpoints normalize each cell according to its facet. Preserve that relation
// explicitly; a generic unknown cell would silently weaken the public contract.
const facetId = z.string().min(1).max(160);
const facetValues = {
  title: graphicUsageSchema.shape.title,
  design: playoutSourceDesignSchema,
  parent: facetId.nullable(),
  section: facetId.nullable(),
  order: playoutSourceOrderSchema,
  htmlStep: facetId,
  motionStep: facetId,
  htmlInputs: htmlValueSchema,
  data: sceneFieldValueSchema,
  overrides: graphicOverrideValueSchema,
  editorOverrides: editorOverrideValueSchema,
};
const fixedFacets = new Set(["title", "design", "parent", "section", "order"]);
const keyedFacets = new Set([
  "data",
  "overrides",
  "editorOverrides",
  "htmlInputs",
]);
const facetWires = Object.entries(facetValues).map(([kind, value]) =>
  z.strictObject({
    facet: z.strictObject({
      kind: z.literal(kind),
      ...(keyedFacets.has(kind) ? { key: facetId } : {}),
    }),
    cell: fixedFacets.has(kind)
      ? z.strictObject({ state: z.literal("value"), value })
      : z.union([
          z.strictObject({ state: z.literal("absent") }),
          z.strictObject({ state: z.literal("value"), value }),
        ]),
  }),
);
const capture = playoutSourceCheckpointSchema.shape.acknowledgements.element;
const sourceRow =
  playoutProjectSourceReviewSchema.shape.blocks.element.shape.rows.element;
const sourceRowWire = z.union(
  facetWires.map((schema) =>
    z.strictObject({
      ...sourceRow.shape,
      facet: schema.shape.facet,
      baseline: schema.shape.cell,
      source: schema.shape.cell,
      project: schema.shape.cell,
    }),
  ),
);
const representations = new Map<z.ZodType, z.ZodType>([
  [
    programDesignMappingSchema.shape.fieldBindings.unwrap(),
    map(z.string().trim().min(1).max(160)),
  ],
  [graphicBundleSlotKeysSchema, map(z.string().min(1).max(160), 100)],
  [designSourceIssuesSchema, map(z.string())],
  [
    cuesheetDesignPlanSchema.shape.itemSourceDesigns.unwrap(),
    map(programDesignReleaseSchema.nullable()),
  ],
  [sourceRow, sourceRowWire],
  [playoutSourceFacetValueSchema, z.union(facetWires)],
  [
    capture,
    z.union(
      facetWires.map((schema) =>
        schema.extend({ sourceVersion: capture.def.in.shape.sourceVersion }),
      ),
    ),
  ],
  [playoutFieldInputSchema, sceneFieldValueSchema],
  [htmlValuesSchema, map(htmlValueSchema, 200)],
  [sceneDataValuesSchema, map(sceneFieldValueSchema)],
  [
    graphicOverridesSchema,
    map(graphicOverrideValueSchema, MAX_GRAPHIC_PROPERTIES),
  ],
  [
    editorOverridesSchema,
    map(editorOverrideValueSchema, MAX_EDITOR_PROPERTIES),
  ],
  [sceneCropSchema, sceneCropSchema.def.in],
  [
    cueVersionMapSchema,
    map(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)),
  ],
  [cueFieldVersionsSchema, map(cueFieldVersionSchema)],
  [cueDesignSourcesSchema, map(cueDesignSourceSchema)],
  [newItemSourcesSchema, map(newItemSourceSchema, 500)],
]);
export const playoutStaticDocumentWireSchema = authoringSceneSchema;
export function playoutWireJsonSchema(
  schema: z.ZodType,
  name: string,
  io: "input" | "output" = "output",
) {
  const converted = new Map<unknown, z.core.JSONSchema.JSONSchema>();
  for (const [source, representation] of representations) {
    const { $schema, ...json } = z.toJSONSchema(representation, {
      target: "draft-2020-12",
      unrepresentable: (ctx) => converted.get(ctx.zodSchema) ?? "throw",
      override: (ctx) => {
        const replacement = converted.get(ctx.zodSchema);
        if (replacement) Object.assign(ctx.jsonSchema, replacement);
      },
    });
    void $schema;
    converted.set(source, json);
    if (source instanceof z.ZodPipe) converted.set(source.def.out, json);
  }
  const sceneRef = { $ref: "#/components/schemas/StaticDocument" };
  if (io === "input") converted.set(authoringSceneSchema, sceneRef);
  converted.set(staticDocumentSchema, sceneRef);
  converted.set(staticDocumentSchema.def.out, sceneRef);
  const { $schema, ...json } = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    io,
    unrepresentable: (ctx) => converted.get(ctx.zodSchema) ?? "throw",
    override: (ctx) => {
      const replacement = converted.get(ctx.zodSchema);
      if (replacement) Object.assign(ctx.jsonSchema, replacement);
    },
  });
  void $schema;
  // Zod's recursive references are local to each emitted root. Components are
  // embedded in an OpenAPI document, so preserve that root explicitly.
  const prefix = `#/components/schemas/${name}`;
  return JSON.parse(
    JSON.stringify(json, (key, value: unknown) =>
      key === "$ref" &&
      typeof value === "string" &&
      (value === "#" || value.startsWith("#/$defs/"))
        ? prefix + value.slice(1)
        : value,
    ),
  );
}
