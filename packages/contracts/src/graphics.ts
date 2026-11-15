import { z } from "zod";
import {
  findElement,
  inputKey,
  parseRenderInput,
  type RenderInput,
  renderInputSchema,
  type SceneDocument,
  type SceneElement,
  sceneDocumentSchema,
  walkElements,
} from "./scene";
import { sceneLeafStructureSchema } from "./scene-v3";
import { staticEditorSourceSchema } from "./static-editor";
import {
  compileStaticEditor,
  staticEditorProjectionError,
} from "./static-editor-compile";
import {
  applyEditorOverrides,
  editorExposedPropertySchema,
  editorOverridesSchema,
  editorPropertyExposed,
  MAX_EDITOR_PROPERTIES,
} from "./static-editor-overrides";
import { resolveStaticEditorImage } from "./static-image-output";
import { canonicalJson, graphicReferenceSchema, id, revision } from "./values";

export const MAX_GRAPHIC_VARIANTS = 8;
export const MAX_GRAPHIC_PROPERTIES = 64;
const reference = graphicReferenceSchema;

export { graphicReferenceSchema } from "./values";

const property = z.enum([
  "opacity",
  "fill",
  "color",
  "fontSize",
  "letterSpacing",
  "wrap",
  "x",
  "y",
  "fit",
  "crop",
]);
const exposedProperty = z.strictObject({ id, nodeId: id, property });

export { exposedProperty as exposedGraphicPropertySchema };
export type ExposedGraphicProperty = ExposedProperty;

type ExposedProperty = z.infer<typeof exposedProperty>;

// Envelopes contain current snapshots, not implicit legacy migrations.
const snapshot = z
  .unknown()
  .refine(
    (value) =>
      typeof value === "object" &&
      value !== null &&
      "schemaVersion" in value &&
      (value.schemaVersion === 5 ||
        value.schemaVersion === 6 ||
        value.schemaVersion === 7 ||
        value.schemaVersion === 8 ||
        value.schemaVersion === 9 ||
        value.schemaVersion === 10),
    "정의에는 schema 5~10 snapshot이 필요합니다.",
  )
  .pipe(sceneDocumentSchema);

function report(
  context: z.RefinementCtx,
  path: (string | number)[],
  message: string,
) {
  context.addIssue({ code: "custom", path, message });
}

function supports(node: SceneElement, target: ExposedProperty["property"]) {
  // Position is only meaningful on a freely placed node. An automatic layout child
  // must keep x/y at 0 and the layout engine overwrites them from the flow anyway,
  // so exposing position there would store a value that is silently discarded.
  if (target === "x" || target === "y") return node.layoutItem === null;
  return (
    target === "opacity" ||
    (node.type === "rect" && target === "fill") ||
    (node.type === "text" &&
      (target === "color" ||
        target === "fontSize" ||
        target === "letterSpacing" ||
        target === "wrap")) ||
    (node.type === "image" && (target === "fit" || target === "crop"))
  );
}

/** Which properties this node can expose for per-item adjustment. The editor offers
 *  exactly these, so what it can mark never drifts from what a definition accepts. */
export function exposableGraphicProperties(
  node: SceneElement,
): ExposedProperty["property"][] {
  return property.options.filter((candidate) => supports(node, candidate));
}

function catalogKey(items: readonly { id: string }[]) {
  return canonicalJson(
    [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  );
}

function roleKey(document: SceneDocument) {
  return catalogKey(
    [...walkElements(document.elements)].map(({ node }) => ({
      id: node.id,
      type: node.type,
      fieldId:
        node.type === "text" || node.type === "image" ? node.fieldId : null,
      // Placement mode is part of the role: exposing position checks the base, so a
      // variant must not turn the same node into an automatic layout child.
      placement: node.layoutItem === null ? "free" : "flow",
    })),
  );
}

export const graphicDefinitionSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    id,
    revision,
    base: snapshot,
    editorSource: staticEditorSourceSchema.optional(),
    variants: z
      .array(z.strictObject({ id, label: id, document: snapshot }))
      .max(MAX_GRAPHIC_VARIANTS),
    exposedProperties: z.array(exposedProperty).max(MAX_GRAPHIC_PROPERTIES),
    editorExposedProperties: z
      .array(editorExposedPropertySchema)
      .max(MAX_EDITOR_PROPERTIES)
      .optional(),
  })
  .superRefine((definition, context) => {
    if (definition.editorSource) {
      const error = staticEditorProjectionError(
        definition.editorSource,
        definition.base,
      );
      if (error) report(context, ["editorSource"], error);
      if (definition.variants.length)
        report(
          context,
          ["variants"],
          "편집 원본의 변형은 각각 명시적으로 작성해야 합니다.",
        );
    }
    const variants = new Set<string>();
    const baseRoles = roleKey(definition.base);
    for (const [index, variant] of definition.variants.entries()) {
      const path = ["variants", index];
      if (variants.has(variant.id))
        report(context, [...path, "id"], "변형 ID가 중복되었습니다.");
      variants.add(variant.id);
      const document = variant.document;
      for (const dimension of ["width", "height"] as const)
        if (document[dimension] !== definition.base[dimension])
          report(
            context,
            [...path, "document", dimension],
            "변형 문서 크기가 다릅니다.",
          );
      for (const catalog of [
        "fields",
        "fonts",
        "assets",
        "assetFamilies",
      ] as const)
        if (
          catalogKey(document[catalog]) !== catalogKey(definition.base[catalog])
        )
          report(
            context,
            [...path, "document", catalog],
            "변형 catalog가 다릅니다.",
          );
      if (roleKey(document) !== baseRoles)
        report(
          context,
          [...path, "document", "elements"],
          "변형 노드 역할/필드 연결이 다릅니다.",
        );
    }
    const publicIds = new Set<string>();
    const targets = new Set<string>();
    for (const [index, exposed] of definition.exposedProperties.entries()) {
      const path = ["exposedProperties", index];
      const target = canonicalJson([exposed.nodeId, exposed.property]);
      if (publicIds.has(exposed.id))
        report(context, [...path, "id"], "공개 속성 ID가 중복되었습니다.");
      if (targets.has(target))
        report(context, path, "공개 대상 속성이 중복되었습니다.");
      publicIds.add(exposed.id);
      targets.add(target);
      const node = findElement(definition.base.elements, exposed.nodeId);
      if (!node || !supports(node, exposed.property))
        report(context, path, "노드에 공개할 수 없는 속성입니다.");
    }
    const editorTargets = new Set<string>();
    for (const [index, exposed] of (
      definition.editorExposedProperties ?? []
    ).entries()) {
      const path = ["editorExposedProperties", index];
      const key = canonicalJson([exposed.nodeId, exposed.property]);
      const node = definition.editorSource?.document.elements.find(
        (n) => n.id === exposed.nodeId,
      );
      if (publicIds.has(exposed.id) || editorTargets.has(key))
        report(context, path, "정적 공개 속성 ID 또는 대상 중복");
      publicIds.add(exposed.id);
      editorTargets.add(key);
      if (!node || !editorPropertyExposed(node, exposed.property))
        report(context, path, "원본에서 허용하지 않은 정적 보정 속성입니다.");
      const legacy = definition.exposedProperties.find(
        (p) =>
          p.nodeId === exposed.nodeId &&
          (p.property === exposed.property ||
            (p.property === "fill" &&
              node?.type === "rect" &&
              exposed.property === "color") ||
            (p.property === "crop" && exposed.property === "imageCrop") ||
            (p.property === "wrap" && exposed.property === "textFit")),
      );
      if (legacy)
        report(
          context,
          path,
          "같은 속성의 기존 단위와 정적 편집 단위를 함께 공개할 수 없습니다.",
        );
    }
  });
export type GraphicDefinitionRevision = z.infer<typeof graphicDefinitionSchema>;

// Values receive their property-specific validation after applying to a copied snapshot.
const overrideValue = z.union([
  z.number().finite(),
  z.string().max(160),
  z.strictObject({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite(),
    height: z.number().finite(),
  }),
]);
export type GraphicOverrideValue = z.infer<typeof overrideValue>;
const overridesSchema = z.unknown().transform((value, context) => {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.prototype.toString.call(value) !== "[object Object]"
  ) {
    report(context, [], "속성 변경 값은 공개 ID를 키로 갖는 객체여야 합니다.");
    return z.NEVER;
  }
  const rawEntries = Object.entries(value);
  if (rawEntries.length > MAX_GRAPHIC_PROPERTIES) {
    report(context, [], "속성 변경 한도를 초과했습니다.");
    return z.NEVER;
  }
  const entries: [string, GraphicOverrideValue][] = [];
  for (const [key, raw] of rawEntries) {
    const parsed = z.tuple([id, overrideValue]).safeParse([key, raw]);
    if (parsed.success) entries.push(parsed.data);
    else
      for (const error of parsed.error.issues)
        context.addIssue({ ...error, path: [key, ...error.path.slice(1)] });
  }
  return Object.fromEntries(entries);
});

export const graphicInstanceSchema = z.strictObject({
  id,
  revision,
  definitionRef: reference,
  variantId: id.nullable(),
  overrides: overridesSchema,
  editorOverrides: editorOverridesSchema.optional(),
});
export type GraphicInstance = z.infer<typeof graphicInstanceSchema>;

export function parseGraphicDefinition(
  value: unknown,
): GraphicDefinitionRevision {
  return graphicDefinitionSchema.parse(value);
}

export function parseGraphicInstance(value: unknown): GraphicInstance {
  return graphicInstanceSchema.parse(value);
}

const requestSchema = z.strictObject({
  definition: graphicDefinitionSchema,
  instance: graphicInstanceSchema,
  data: renderInputSchema.shape.data,
  output: renderInputSchema.shape.output,
  runtimeVersion: renderInputSchema.shape.runtimeVersion,
  timeMs: renderInputSchema.shape.timeMs,
});
export type GraphicRenderRequest = z.infer<typeof requestSchema>;

export function parseGraphicRequest(value: unknown): GraphicRenderRequest {
  return requestSchema.parse(value);
}

export interface MaterializedGraphic {
  input: RenderInput;
  inputKey: string;
  instanceKey: string;
  provenance: {
    definitionRef: GraphicInstance["definitionRef"];
    instanceId: string;
    instanceRevision: number;
    variantId: string | null;
  };
}

/** Strictly validates first, then derives a new scene without mutating definition or data. */
export function materializeGraphicInstance(
  value: unknown,
): MaterializedGraphic {
  const request = requestSchema.parse(value);
  const { definition, instance } = request;
  const instanceKey = canonicalJson(request);
  const document = resolveParsedGraphicDocument(
    definition,
    instance,
    request.data.values,
  );
  const input = parseRenderInput({
    document,
    data: request.data,
    output: request.output,
    runtimeVersion: request.runtimeVersion,
    timeMs: request.timeMs,
  });
  return {
    input,
    inputKey: inputKey(input),
    instanceKey,
    provenance: {
      definitionRef: { ...instance.definitionRef },
      instanceId: instance.id,
      instanceRevision: instance.revision,
      variantId: instance.variantId,
    },
  };
}

/** A copied design only. Data and dependent assets must still pass RenderInput validation. */
export function resolveGraphicInstanceDocument(
  definitionValue: unknown,
  instanceValue: unknown,
  inputs: Record<string, unknown> = {},
): SceneDocument {
  const definition = parseGraphicDefinition(definitionValue);
  const instance = parseGraphicInstance(instanceValue);
  return sceneDocumentSchema.parse(
    resolveParsedGraphicDocument(definition, instance, inputs),
  );
}

function resolveParsedGraphicDocument(
  definition: GraphicDefinitionRevision,
  instance: GraphicInstance,
  inputs: Record<string, unknown> = {},
): SceneDocument {
  if (
    instance.definitionRef.id !== definition.id ||
    instance.definitionRef.revision !== definition.revision
  )
    throw new Error(
      "definition_reference_mismatch: 정의 ID/revision이 일치하지 않습니다.",
    );
  let document =
    instance.variantId === null
      ? definition.base
      : definition.variants.find((variant) => variant.id === instance.variantId)
          ?.document;
  if (!document)
    throw new Error("graphic_variant_missing: 선택한 변형이 없습니다.");
  if (Object.keys(instance.editorOverrides ?? {}).length) {
    if (!definition.editorSource || instance.variantId !== null)
      throw new Error(
        "editor_override_source_missing: 정적 편집 원본이 필요합니다.",
      );
    const source = applyEditorOverrides(
      definition.editorSource,
      definition.editorExposedProperties ?? [],
      instance.editorOverrides ?? {},
      inputs,
    );
    document = compileStaticEditor(source, definition.base);
  }
  const exposed = new Map(
    definition.exposedProperties.map((item) => [item.id, item]),
  );
  for (const [publicId, override] of Object.entries(instance.overrides)) {
    const target = exposed.get(publicId);
    if (!target)
      throw new Error(
        `graphic_override_unknown: 공개하지 않은 속성입니다: ${publicId}`,
      );
    const node = findElement(document.elements, target.nodeId);
    if (!node)
      throw new Error(`graphic_override_target_missing: ${target.nodeId}`);
    // All targets are a fixed enum and were checked against node type. The full
    // scene parser below validates the actual property type, bounds and crop sum.
    if (
      target.property === "crop" &&
      node.type === "image" &&
      definition.editorSource &&
      instance.variantId === null &&
      definition.editorSource.imageOutputs?.some(
        (binding) => binding.nodeId === node.id,
      )
    ) {
      const original = definition.editorSource.document.elements.find(
        (sourceNode) =>
          sourceNode.id === node.id && sourceNode.type === "image",
      );
      if (original) {
        const crop =
          sceneLeafStructureSchema.options[2].shape.crop.parse(override);
        const projected = resolveStaticEditorImage(
          definition.editorSource,
          definition.base,
          original,
          crop,
        );
        node.source = projected.source;
        node.crop = projected.crop;
        if (projected.imageOutput)
          node.appearance = {
            ...node.appearance,
            imageOutput: projected.imageOutput,
          };
        else if (node.appearance) delete node.appearance.imageOutput;
        continue;
      }
    }
    Object.assign(node, { [target.property]: override });
  }
  return document;
}

/** Explicit revision adoption; never drops incompatible fields/properties or overrides. */
export function rebindGraphicInstance(
  value: unknown,
  nextDefinition: unknown,
): MaterializedGraphic & {
  request: GraphicRenderRequest;
} {
  const request = requestSchema.parse(value);
  materializeGraphicInstance(request);
  const next = parseGraphicDefinition(nextDefinition);
  if (next.id !== request.definition.id)
    throw new Error(
      "definition_reference_mismatch: 같은 정의의 revision을 선택해야 합니다.",
    );
  if (
    next.revision === request.definition.revision &&
    canonicalJson(next) !== canonicalJson(request.definition)
  )
    throw new Error(
      "definition_revision_conflict: 같은 revision의 내용이 다릅니다.",
    );
  if (next.revision === request.definition.revision)
    return { ...materializeGraphicInstance(request), request };
  if (
    catalogKey(next.base.fields) !==
      catalogKey(request.definition.base.fields) ||
    catalogKey(next.exposedProperties) !==
      catalogKey(request.definition.exposedProperties) ||
    catalogKey(next.editorExposedProperties ?? []) !==
      catalogKey(request.definition.editorExposedProperties ?? [])
  )
    throw new Error(
      "graphic_rebind_incompatible: 필드/공개 속성 계약이 다릅니다.",
    );
  const candidate: GraphicRenderRequest = {
    ...request,
    definition: next,
    instance: {
      ...request.instance,
      revision: request.instance.revision + 1,
      definitionRef: { id: next.id, revision: next.revision },
    },
  };
  const result = materializeGraphicInstance(candidate);
  return { ...result, request: candidate };
}

/** Runtime-local, reference-counted snapshots. No global registry or mutable shared scene. */
export class GraphicDefinitionRegistry {
  private readonly entries = new Map<
    string,
    {
      definition: GraphicDefinitionRevision;
      key: string;
      references: number;
    }
  >();

  get size() {
    return this.entries.size;
  }

  acquire(value: unknown): {
    definition: GraphicDefinitionRevision;
    release: () => void;
  } {
    const definition = parseGraphicDefinition(value);
    const ref = canonicalJson([definition.id, definition.revision]);
    const key = canonicalJson(definition);
    const existing = this.entries.get(ref);
    if (existing && existing.key !== key)
      throw new Error(
        "definition_revision_conflict: 같은 revision의 내용이 다릅니다.",
      );
    const entry = existing ?? { definition, key, references: 0 };
    // Copy before retaining so a failed copy cannot leave an unowned reference.
    const copy = parseGraphicDefinition(entry.definition);
    entry.references++;
    this.entries.set(ref, entry);
    let released = false;
    return {
      definition: copy,
      release: () => {
        if (released) return;
        released = true;
        if (--entry.references === 0) this.entries.delete(ref);
      },
    };
  }
}

export {
  overridesSchema as graphicOverridesSchema,
  overrideValue as graphicOverrideValueSchema,
};
