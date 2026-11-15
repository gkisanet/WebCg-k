import { z } from "zod";
import {
  renderInputSchema as previousInputSchema,
  upgradeSceneDocumentV1 as previousV1,
  upgradeSceneDocumentV2 as previousV2,
  resolveParsedSceneData,
  validateRenderData,
} from "./scene-v3";
import { resolveStaticImageOutput } from "./static-image-output";
import {
  type StaticDocument as LayoutDocument,
  type StaticElement as LayoutElement,
  type StaticGroup as LayoutGroup,
  type StaticText as LayoutText,
  staticDocumentSchema as layoutDocumentSchema,
} from "./static-layout";
import { canonicalJson } from "./values";

export {
  type AssetFamilyRevision,
  type FieldValue,
  type FontAsset,
  type ImageAsset,
  type ImageSource,
  MAX_ASSET_FAMILIES,
  MAX_FAMILY_VARIANTS,
  MAX_NODE_EFFECTS,
  MAX_SCENE_DEPTH,
  MAX_SCENE_EFFECTS,
  MAX_SCENE_FIELD_TEXT_LENGTH,
  MAX_SCENE_FIELDS,
  MAX_SCENE_NODES,
  type ResolvedField,
  type ResolvedSceneData,
  type SceneClip,
  type SceneEffect,
  type SceneField,
  type SceneMask,
} from "./scene-v3";
export const RUNTIME_VERSION = "scene/0.12.0" as const;
export type SceneDocument = LayoutDocument;
export type SceneElement = LayoutElement;
export type SceneGroup = LayoutGroup;
export type TextElement = LayoutText;
export type SceneLeaf = Exclude<SceneElement, SceneGroup>;
export const sceneDocumentSchema = layoutDocumentSchema;
export const renderInputSchema = z
  .strictObject({
    ...previousInputSchema.shape,
    document: sceneDocumentSchema,
    runtimeVersion: z.enum([
      RUNTIME_VERSION,
      "scene/0.11.0",
      "scene/0.10.0",
      "scene/0.9.0",
      "scene/0.8.0",
      "scene/0.7.0",
    ]),
  })
  .superRefine((input, context) => {
    if (
      input.document.schemaVersion === 6 &&
      input.runtimeVersion === "scene/0.7.0"
    )
      context.addIssue({
        code: "custom",
        path: ["runtimeVersion"],
        message: "정적 표현 문서는 scene/0.8.0 실행기가 필요합니다.",
      });
    if (
      input.document.schemaVersion === 7 &&
      input.runtimeVersion !== RUNTIME_VERSION &&
      input.runtimeVersion !== "scene/0.11.0" &&
      input.runtimeVersion !== "scene/0.10.0" &&
      input.runtimeVersion !== "scene/0.9.0"
    )
      context.addIssue({
        code: "custom",
        path: ["runtimeVersion"],
        message: "그룹 변환 문서는 scene/0.9.0 실행기가 필요합니다.",
      });
    if (
      input.document.schemaVersion === 8 &&
      input.runtimeVersion !== RUNTIME_VERSION &&
      input.runtimeVersion !== "scene/0.11.0" &&
      input.runtimeVersion !== "scene/0.10.0"
    )
      context.addIssue({
        code: "custom",
        path: ["runtimeVersion"],
        message:
          "출력 사진과 원본 문자 단위는 scene/0.10.0 실행기가 필요합니다.",
      });
    validateRenderData(input, context);
    if (
      input.document.schemaVersion === 9 &&
      input.runtimeVersion !== RUNTIME_VERSION &&
      input.runtimeVersion !== "scene/0.11.0"
    )
      context.addIssue({
        code: "custom",
        path: ["runtimeVersion"],
        message: "자동 상자는 scene/0.11.0 실행기가 필요합니다.",
      });
    if (
      input.document.schemaVersion === 10 &&
      input.runtimeVersion !== RUNTIME_VERSION
    )
      context.addIssue({
        code: "custom",
        path: ["runtimeVersion"],
        message: "방송 자막 맞춤은 scene/0.12.0 실행기가 필요합니다.",
      });
    if (context.issues.length) return;
    const data = resolveStaticSceneData(input);
    for (const { node, path } of walkElements(input.document.elements))
      if (
        node.type === "text" &&
        node.textFormatting &&
        node.textFormatting.sourceText !== data.text.get(node.id)
      )
        context.addIssue({
          code: "custom",
          path: ["document", ...path, "textFormatting"],
          message:
            "서식 원문과 적용 데이터가 다릅니다. 새 문구의 서식을 검토해야 합니다.",
        });
  });
export type RenderInput = z.infer<typeof renderInputSchema>;
export function parseRenderInput(value: unknown): RenderInput {
  return renderInputSchema.parse(value);
}
export function upgradeSceneDocumentV1(value: unknown): SceneDocument {
  return sceneDocumentSchema.parse(previousV1(value));
}
export function upgradeSceneDocumentV2(value: unknown): SceneDocument {
  return sceneDocumentSchema.parse(previousV2(value));
}
export function resolveSceneData(value: unknown) {
  return resolveStaticSceneData(parseRenderInput(value));
}
function resolveStaticSceneData(input: {
  document: SceneDocument;
  data: { values: Record<string, import("./scene-v3").FieldValue> };
}) {
  const resolved = resolveParsedSceneData(input);
  for (const { node } of walkElements(input.document.elements)) {
    if (
      node.type === "group" ||
      node.type === "rect" ||
      node.appearance?.contentDefault !== "node" ||
      node.fieldId === null ||
      Object.hasOwn(input.data.values, node.fieldId)
    )
      continue;
    if (node.type === "text") resolved.text.set(node.id, node.text);
    else resolved.images.set(node.id, node.source);
  }
  for (const { node } of walkElements(input.document.elements))
    if (node.type === "image") {
      const value = resolved.images.get(node.id);
      if (value)
        resolved.images.set(
          node.id,
          resolveStaticImageOutput(node, value, input.document).source,
        );
    }
  return resolved;
}
export function inputKey(value: unknown): string {
  return canonicalJson(parseRenderInput(value));
}
export function* walkElements(
  elements: readonly SceneElement[],
  path: (string | number)[] = ["elements"],
  parent: SceneGroup | null = null,
): Generator<{
  node: SceneElement;
  path: (string | number)[];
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
  id: string,
): SceneElement | undefined {
  for (const { node } of walkElements(elements))
    if (node.id === id) return node;
}
