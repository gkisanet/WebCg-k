import { z } from "zod";
import {
  boundedTree,
  type SceneDocument as LegacyDocument,
  type SceneElement as LegacyElement,
  sceneDocumentSchema as legacyDocumentSchema,
  MAX_SCENE_DEPTH,
  MAX_SCENE_NODES,
  upgradeSceneDocumentV1 as parseLegacyV1,
} from "./legacy";
import { canonicalJson, id, revision } from "./values";

export { MAX_SCENE_DEPTH, MAX_SCENE_NODES };
export const RUNTIME_VERSION = "scene/0.5.0" as const;
export const MAX_SCENE_FIELDS = 1000;
export const MAX_ASSET_FAMILIES = 128;
export const MAX_FAMILY_VARIANTS = 8;
export const MAX_NODE_EFFECTS = 8;
export const MAX_SCENE_EFFECTS = 256;

const coordinate = z.number().finite().min(-1_000_000).max(1_000_000);
const size = z.number().positive().max(1_000_000);
const ratio = z.number().finite().min(0).max(1);
const color = z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/);
const reference = z.strictObject({ id, revision });
const sourceUrl = z
  .string()
  .min(1)
  .max(2048)
  .refine(
    (value) => /^\/(?!\/)/.test(value) || /^https?:\/\//.test(value),
    "자산 URL은 /로 시작하는 경로 또는 HTTP(S)여야 합니다.",
  );
const font = z.strictObject({
  id,
  revision,
  url: sourceUrl,
  weight: z.number().int().min(100).max(900),
  style: z.enum(["normal", "italic"]),
});
const image = z.strictObject({ id, revision, url: sourceUrl });
const imageSourceSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("asset"), asset: reference }),
  z.strictObject({ type: z.literal("family"), family: reference }),
]);
export type ImageSource = z.infer<typeof imageSourceSchema>;
export const MAX_SCENE_FIELD_TEXT_LENGTH = 20_000;
const fieldValue = z.union([
  z.string().max(MAX_SCENE_FIELD_TEXT_LENGTH),
  imageSourceSchema,
]);
export type FieldValue = z.infer<typeof fieldValue>;
// z.record strips __proto__. Preserve every own data key safely instead of
// silently replacing an explicit field value with its optional default.
const dataValuesSchema = z
  .unknown()
  .transform((value, context): Record<string, FieldValue> => {
    if (
      typeof value !== "object" ||
      value === null ||
      Array.isArray(value) ||
      Object.prototype.toString.call(value) !== "[object Object]"
    ) {
      issue(context, [], "데이터 값은 필드 ID를 키로 갖는 객체여야 합니다.");
      return z.NEVER;
    }
    const entries: [string, FieldValue][] = [];
    for (const [key, raw] of Object.entries(value)) {
      const parsed = z.tuple([id, fieldValue]).safeParse([key, raw]);
      if (parsed.success) entries.push(parsed.data);
      else
        for (const error of parsed.error.issues)
          context.addIssue({ ...error, path: [key, ...error.path.slice(1)] });
    }
    return Object.fromEntries<FieldValue>(entries);
  });
export const fieldStructureSchema = z.discriminatedUnion("type", [
  z.strictObject({
    id,
    label: z.string().min(1).max(160),
    type: z.literal("string"),
    required: z.boolean(),
    default: z.string().max(20_000).optional(),
  }),
  z.strictObject({
    id,
    label: z.string().min(1).max(160),
    type: z.literal("image"),
    required: z.boolean(),
    default: imageSourceSchema.optional(),
  }),
]);
const fieldSchema = fieldStructureSchema.superRefine((field, context) => {
  if (field.required && Object.hasOwn(field, "default"))
    issue(context, ["default"], "필수 필드에는 default를 지정할 수 없습니다.");
  if (!field.required && field.default === undefined)
    issue(
      context,
      ["default"],
      "선택 필드에는 타입이 맞는 default가 필요합니다.",
    );
});
const pixelSize = z.number().int().min(1).max(16_384);
const variantSchema = z.strictObject({
  id,
  asset: reference,
  pixelWidth: pixelSize,
  pixelHeight: pixelSize,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  compositionId: id,
  orientation: z.literal("normalized"),
});
const familySchema = z
  .strictObject({
    id,
    revision,
    compositionId: id,
    canonicalWidth: pixelSize,
    canonicalHeight: pixelSize,
    variants: z.array(variantSchema).min(1).max(MAX_FAMILY_VARIANTS),
  })
  .superRefine((family, context) => {
    uniqueIds(family.variants, context, ["variants"]);
    for (const [index, variant] of family.variants.entries()) {
      if (variant.compositionId !== family.compositionId)
        issue(
          context,
          ["variants", index, "compositionId"],
          "같은 family의 구도 ID가 일치해야 합니다.",
        );
      if (
        variant.pixelWidth * family.canonicalHeight !==
        variant.pixelHeight * family.canonicalWidth
      )
        issue(
          context,
          ["variants", index],
          "같은 family의 이미지 비율이 일치해야 합니다.",
        );
    }
  });
const cropSchema = z
  .strictObject({
    x: ratio,
    y: ratio,
    width: z.number().finite().positive().max(1),
    height: z.number().finite().positive().max(1),
  })
  .transform((crop, context) => {
    const normalized = { ...crop };
    for (const [position, length] of [
      ["x", "width"],
      ["y", "height"],
    ] as const) {
      const excess = crop[position] + crop[length] - 1;
      if (excess > 1e-12) {
        issue(context, [length], "crop은 원본의 0..1 범위 안에 있어야 합니다.");
      } else if (excess > 0) {
        normalized[length] = 1 - crop[position];
        if (normalized[length] <= 0)
          issue(context, [length], "정규화한 crop 크기는 양수여야 합니다.");
      }
    }
    return normalized;
  });
const localBox = { x: coordinate, y: coordinate, width: size, height: size };
const rectMask = z
  .strictObject({
    ...localBox,
    type: z.literal("rect"),
    feather: z.number().finite().nonnegative(),
  })
  .superRefine((mask, context) => {
    if (mask.feather > Math.min(mask.width, mask.height) / 2)
      issue(
        context,
        ["feather"],
        "feather는 짧은 변 길이의 절반 이하여야 합니다.",
      );
  });
const maskSchema = z.discriminatedUnion("type", [
  rectMask,
  z.strictObject({
    ...localBox,
    type: z.literal("alpha-image"),
    source: imageSourceSchema,
  }),
]);
const effectSchema = z.discriminatedUnion("type", [
  z.strictObject({
    id,
    type: z.literal("blur"),
    enabled: z.boolean(),
    sigma: z.number().finite().min(0).max(64),
  }),
  z.strictObject({
    id,
    type: z.literal("dropShadow"),
    enabled: z.boolean(),
    sigma: z.number().finite().min(0).max(64),
    offsetX: z.number().finite().min(-4096).max(4096),
    offsetY: z.number().finite().min(-4096).max(4096),
    color,
  }),
]);
const spatial = {
  rotationDeg: z.number().finite().min(-360).max(360),
  origin: z.strictObject({ x: ratio, y: ratio }),
  clip: z.strictObject({ ...localBox, type: z.literal("rect") }).nullable(),
};
const common = {
  id,
  ...localBox,
  ...spatial,
  opacity: ratio,
  blendMode: z.enum(["normal", "multiply", "screen"]),
  mask: maskSchema.nullable(),
  effects: z.array(effectSchema).max(MAX_NODE_EFFECTS),
};
const text = z.strictObject({
  ...common,
  type: z.literal("text"),
  text: z.string().max(20_000),
  fieldId: id.nullable(),
  font: reference,
  fontSize: size,
  lineHeight: size,
  letterSpacing: z.number().finite().min(-100).max(100),
  align: z.enum(["left", "center", "right"]),
  verticalAlign: z.enum(["top", "middle", "bottom"]),
  wrap: z.enum(["grapheme", "none"]),
  overflow: z.literal("clip"),
  color,
});
const leaf = z.discriminatedUnion("type", [
  z.strictObject({ ...common, type: z.literal("rect"), fill: color }),
  text,
  z.strictObject({
    ...common,
    type: z.literal("image"),
    fieldId: id.nullable(),
    source: imageSourceSchema,
    crop: cropSchema,
    fit: z.enum(["contain", "cover", "stretch"]),
  }),
]);
const groupBase = z.strictObject({ ...common, type: z.literal("group") });
export type SceneLeaf = z.infer<typeof leaf>;
export type SceneGroup = z.infer<typeof groupBase> & {
  children: SceneElement[];
};
export type SceneElement = SceneLeaf | SceneGroup;
export type TextElement = Extract<SceneLeaf, { type: "text" }>;
export type SceneClip = NonNullable<SceneElement["clip"]>;
export type SceneEffect = z.infer<typeof effectSchema>;
export type SceneMask = z.infer<typeof maskSchema>;
export type SceneField = z.infer<typeof fieldSchema>;
export type AssetFamilyRevision = z.infer<typeof familySchema>;
const element: z.ZodType<SceneElement> = z.lazy(() =>
  z.union([
    leaf,
    groupBase.extend({ children: z.array(element).max(MAX_SCENE_NODES) }),
  ]),
);
const documentV3 = z.strictObject({
  schemaVersion: z.literal(3),
  id,
  revision,
  width: size,
  height: size,
  background: color,
  fonts: z.array(font).max(64),
  assets: z.array(image).max(128),
  fields: z.array(fieldSchema).max(MAX_SCENE_FIELDS),
  assetFamilies: z.array(familySchema).max(MAX_ASSET_FAMILIES),
  elements: z.array(element).max(MAX_SCENE_NODES),
});

// Internal authoring building blocks: structure only, NOT render validation.
export {
  documentV3 as sceneDocumentStructureSchema,
  groupBase as sceneGroupStructureSchema,
  leaf as sceneLeafStructureSchema,
};
export type SceneDocument = z.infer<typeof documentV3>;
export type FontAsset = SceneDocument["fonts"][number];
export type ImageAsset = SceneDocument["assets"][number];
type NodePath = (string | number)[];

function issue(context: z.RefinementCtx, path: NodePath, message: string) {
  context.addIssue({ code: "custom", path, message });
}
function uniqueIds(
  items: readonly { id: string }[],
  context: z.RefinementCtx,
  path: NodePath,
) {
  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    if (seen.has(item.id))
      issue(context, [...path, index, "id"], "ID가 중복되었습니다.");
    seen.add(item.id);
  }
}
function hasReference(
  items: readonly { id: string; revision: number }[],
  ref: { id: string; revision: number },
) {
  return items.some(
    (item) => item.id === ref.id && item.revision === ref.revision,
  );
}
function validateSource(
  source: ImageSource,
  document: SceneDocument,
  context: z.RefinementCtx,
  path: NodePath,
) {
  const valid =
    source.type === "asset"
      ? hasReference(document.assets, source.asset)
      : hasReference(document.assetFamilies, source.family);
  if (!valid)
    issue(context, path, "해당 revision의 필수 이미지 소스가 없습니다.");
}

/** Parsed trees only. Ordering and IDs are shared by every consumer. */
export function* walkElements(
  elements: readonly SceneElement[],
  path: NodePath = ["elements"],
  parent: SceneGroup | null = null,
): Generator<{
  node: SceneElement;
  path: NodePath;
  parent: SceneGroup | null;
  depth: number;
}> {
  for (const [index, node] of elements.entries()) {
    const nodePath = [...path, index];
    yield { node, path: nodePath, parent, depth: nodePath.length / 2 };
    if (node.type === "group")
      yield* walkElements(node.children, [...nodePath, "children"], node);
  }
}
export function findElement(
  elements: readonly SceneElement[],
  targetId: string,
): SceneElement | undefined {
  for (const { node } of walkElements(elements))
    if (node.id === targetId) return node;
}

function upgradeLegacy(document: LegacyDocument): SceneDocument {
  const fields = new Map<string, SceneField>();
  function upgrade(node: LegacyElement): SceneElement {
    const paint = {
      opacity: 1,
      blendMode: "normal" as const,
      mask: null,
      effects: [],
    };
    if (node.type === "group")
      return { ...node, ...paint, children: node.children.map(upgrade) };
    if (node.type === "text") {
      const { dataKey, ...text } = node;
      if (dataKey !== undefined)
        fields.set(dataKey, {
          id: dataKey,
          label: dataKey,
          type: "string",
          required: true,
        });
      return { ...text, ...paint, fieldId: dataKey ?? null };
    }
    if (node.type === "image") {
      const { asset, ...image } = node;
      return {
        ...image,
        ...paint,
        fieldId: null,
        source: { type: "asset", asset },
        crop: { x: 0, y: 0, width: 1, height: 1 },
      };
    }
    return { ...node, ...paint };
  }
  const elements = document.elements.map(upgrade);
  return {
    ...document,
    schemaVersion: 3,
    elements,
    assetFamilies: [],
    fields: Array.from(fields.values()).sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    ),
  };
}

export const sceneDocumentSchema = boundedTree
  .pipe(z.union([documentV3, legacyDocumentSchema.transform(upgradeLegacy)]))
  .superRefine((document, context) => {
    for (const key of ["fonts", "assets", "fields", "assetFamilies"] as const)
      uniqueIds(document[key], context, [key]);
    for (const [index, family] of document.assetFamilies.entries())
      for (const [variantIndex, variant] of family.variants.entries())
        if (!hasReference(document.assets, variant.asset))
          issue(
            context,
            ["assetFamilies", index, "variants", variantIndex, "asset"],
            "해당 revision의 필수 자산이 없습니다.",
          );
    for (const [index, field] of document.fields.entries())
      if (field.type === "image" && field.default !== undefined)
        validateSource(field.default, document, context, [
          "fields",
          index,
          "default",
        ]);
    const ids = new Set<string>();
    let effectCount = 0;
    for (const { node, path } of walkElements(document.elements)) {
      if (ids.has(node.id))
        issue(context, [...path, "id"], "ID가 중복되었습니다.");
      ids.add(node.id);
      uniqueIds(node.effects, context, [...path, "effects"]);
      effectCount += node.effects.length;
      if (effectCount > MAX_SCENE_EFFECTS) {
        issue(
          context,
          [...path, "effects"],
          `전체 효과는 ${MAX_SCENE_EFFECTS}개 이하여야 합니다.`,
        );
        break;
      }
      if (node.type === "text" && !hasReference(document.fonts, node.font))
        issue(
          context,
          [...path, "font"],
          "해당 revision의 필수 폰트가 없습니다.",
        );
      if (node.type === "image")
        validateSource(node.source, document, context, [...path, "source"]);
      if (node.mask?.type === "alpha-image")
        validateSource(node.mask.source, document, context, [
          ...path,
          "mask",
          "source",
        ]);
      if (
        (node.type === "text" || node.type === "image") &&
        node.fieldId !== null
      ) {
        const field = document.fields.find(
          (field) => field.id === node.fieldId,
        );
        const expected = node.type === "text" ? "string" : "image";
        if (!field || field.type !== expected)
          issue(
            context,
            [...path, "fieldId"],
            "연결한 필드가 없거나 노드의 데이터 타입과 다릅니다.",
          );
      }
    }
  });

export function upgradeSceneDocumentV1(value: unknown): SceneDocument {
  return sceneDocumentSchema.parse(upgradeLegacy(parseLegacyV1(value)));
}
export function upgradeSceneDocumentV2(value: unknown): SceneDocument {
  if (
    typeof value !== "object" ||
    value === null ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== 2
  )
    throw new Error("schema 2 문서가 필요합니다.");
  return sceneDocumentSchema.parse(value);
}

export const renderInputSchema = z
  .strictObject({
    document: sceneDocumentSchema,
    data: z.strictObject({ revision, values: dataValuesSchema }),
    runtimeVersion: z.literal(RUNTIME_VERSION),
    output: z.strictObject({
      width: z.number().int().positive().max(8192),
      height: z.number().int().positive().max(8192),
      imageQuality: z.enum(["strict", "allow-upscale"]),
    }),
    timeMs: z.literal(0),
  })
  .superRefine(validateRenderData);

export function validateRenderData(
  input: {
    document: Omit<SceneDocument, "schemaVersion">;
    data: { values: Record<string, FieldValue> };
  },
  context: z.RefinementCtx,
) {
  for (const field of input.document.fields) {
    const present = Object.hasOwn(input.data.values, field.id);
    if (!present) {
      if (field.required)
        issue(context, ["data", "values", field.id], "필수 데이터가 없습니다.");
      continue;
    }
    const value = input.data.values[field.id];
    if (field.type === "string") {
      if (typeof value !== "string")
        issue(
          context,
          ["data", "values", field.id],
          "문자열 데이터가 필요합니다.",
        );
    } else if (typeof value === "string" || value === undefined) {
      issue(
        context,
        ["data", "values", field.id],
        "이미지 소스 데이터가 필요합니다.",
      );
    } else {
      validateSource(value, { ...input.document, schemaVersion: 3 }, context, [
        "data",
        "values",
        field.id,
      ]);
    }
  }
}
export type RenderInput = z.infer<typeof renderInputSchema>;
export function parseRenderInput(value: unknown): RenderInput {
  return renderInputSchema.parse(value);
}
export interface ResolvedField {
  id: string;
  type: "string" | "image";
  value: FieldValue;
  source: "data" | "default";
}
export interface ResolvedSceneData {
  fields: ResolvedField[];
  text: Map<string, string>;
  images: Map<string, ImageSource>;
}
/** Validates and copies the input; results never alias or patch the author's document/data. */
export function resolveSceneData(value: unknown): ResolvedSceneData {
  const input = parseRenderInput(value);
  return resolveParsedSceneData(input);
}
export function resolveParsedSceneData(input: {
  document: Omit<SceneDocument, "schemaVersion">;
  data: { values: Record<string, FieldValue> };
}): ResolvedSceneData {
  const fields: ResolvedField[] = input.document.fields.map((field) => {
    const present = Object.hasOwn(input.data.values, field.id);
    const value = present ? input.data.values[field.id] : field.default;
    if (value === undefined)
      throw new Error(`필수 데이터가 없습니다: ${field.id}`);
    return {
      id: field.id,
      type: field.type,
      value,
      source: present ? "data" : "default",
    };
  });
  const values = new Map(fields.map((field) => [field.id, field.value]));
  const text = new Map<string, string>();
  const images = new Map<string, ImageSource>();
  for (const { node } of walkElements(input.document.elements)) {
    if (node.type === "text") {
      const value =
        node.fieldId === null ? node.text : values.get(node.fieldId);
      if (typeof value !== "string")
        throw new Error(`텍스트 데이터 해결 실패: ${node.id}`);
      text.set(node.id, value);
    } else if (node.type === "image") {
      const value =
        node.fieldId === null ? node.source : values.get(node.fieldId);
      if (typeof value !== "object" || value === null)
        throw new Error(`이미지 데이터 해결 실패: ${node.id}`);
      images.set(node.id, value);
    }
  }
  return { fields, text, images };
}

/** Normalized content catches omitted revision updates and aliases equivalent legacy documents. */
export function inputKey(input: unknown): string {
  return canonicalJson(parseRenderInput(input));
}

export {
  cropSchema as sceneCropSchema,
  dataValuesSchema as sceneDataValuesSchema,
  fieldValue as sceneFieldValueSchema,
};
