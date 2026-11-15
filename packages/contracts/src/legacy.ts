// Schema 1/2 remain strict: validate before upgrading to the current document.
import { z } from "zod";

export const MAX_SCENE_NODES = 1000;
export const MAX_SCENE_DEPTH = 16;
const id = z.string().min(1).max(160);
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const coordinate = z.number().finite().min(-1_000_000).max(1_000_000);
const size = z.number().positive().max(1_000_000);
const color = z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/);
const reference = z.strictObject({ id, revision });
const source = z
  .string()
  .min(1)
  .max(2048)
  .refine(
    (value) => /^\/(?!\/)/.test(value) || /^https?:\/\//.test(value),
    "자산 URL은 /로 시작하는 경로 또는 HTTP(S)여야 합니다.",
  );
const box = { id, x: coordinate, y: coordinate, width: size, height: size };
const font = z.strictObject({
  id,
  revision,
  url: source,
  weight: z.number().int().min(100).max(900),
  style: z.enum(["normal", "italic"]),
});
const image = z.strictObject({ id, revision, url: source });
const rectV1 = z.strictObject({ ...box, type: z.literal("rect"), fill: color });
const textV1 = z.strictObject({
  ...box,
  type: z.literal("text"),
  text: z.string().max(20_000),
  dataKey: id.optional(),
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
const imageV1 = z.strictObject({
  ...box,
  type: z.literal("image"),
  asset: reference,
  fit: z.enum(["contain", "cover", "stretch"]),
});
const elementV1 = z.discriminatedUnion("type", [rectV1, textV1, imageV1]);
const documentFields = {
  id,
  revision,
  width: size,
  height: size,
  background: color,
  fonts: z.array(font).max(32),
  assets: z.array(image).max(128),
};
const documentV1 = z.strictObject({
  ...documentFields,
  schemaVersion: z.literal(1),
  elements: z.array(elementV1).max(MAX_SCENE_NODES),
});
const spatial = {
  rotationDeg: z.number().finite().min(-360).max(360),
  origin: z.strictObject({
    x: z.number().finite().min(0).max(1),
    y: z.number().finite().min(0).max(1),
  }),
  clip: z
    .strictObject({
      type: z.literal("rect"),
      x: coordinate,
      y: coordinate,
      width: size,
      height: size,
    })
    .nullable(),
};
const leaf = z.discriminatedUnion("type", [
  rectV1.extend(spatial),
  textV1.extend(spatial),
  imageV1.extend(spatial),
]);
const groupBase = z.strictObject({
  ...box,
  ...spatial,
  type: z.literal("group"),
});
export type SceneLeaf = z.infer<typeof leaf>;
export type SceneGroup = z.infer<typeof groupBase> & {
  children: SceneElement[];
};
export type SceneElement = SceneLeaf | SceneGroup;
export type TextElement = Extract<SceneLeaf, { type: "text" }>;
export type SceneClip = NonNullable<SceneElement["clip"]>;
const element: z.ZodType<SceneElement> = z.lazy(() =>
  z.union([
    leaf,
    groupBase.extend({ children: z.array(element).max(MAX_SCENE_NODES) }),
  ]),
);
const documentV2 = z.strictObject({
  ...documentFields,
  schemaVersion: z.literal(2),
  elements: z.array(element).max(MAX_SCENE_NODES),
});
export type SceneDocument = z.infer<typeof documentV2>;
export type FontAsset = SceneDocument["fonts"][number];
export type ImageAsset = SceneDocument["assets"][number];
type NodePath = (string | number)[];

/** Parsed trees only. All consumers share one ordering and ID lookup rule. */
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
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Run before recursive Zod parsing, including for direct in-memory harness inputs.
export const boundedTree = z.unknown().superRefine((value, context) => {
  if (!record(value) || !Array.isArray(value.elements)) return;
  const seen = new Set<object>();
  let count = 0;
  const visit = (nodes: unknown[], depth: number, path: NodePath): boolean => {
    if (depth > MAX_SCENE_DEPTH && nodes.length) {
      context.addIssue({
        code: "custom",
        path,
        message: `노드 깊이는 ${MAX_SCENE_DEPTH} 이하여야 합니다.`,
      });
      return false;
    }
    if (nodes.length + count > MAX_SCENE_NODES) {
      context.addIssue({
        code: "custom",
        path,
        message: `전체 노드는 ${MAX_SCENE_NODES}개 이하여야 합니다.`,
      });
      return false;
    }
    for (const [index, node] of nodes.entries()) {
      count++;
      const nodePath = [...path, index];
      if (!record(node)) continue;
      if (seen.has(node)) {
        context.addIssue({
          code: "custom",
          path: nodePath,
          message: "순환 또는 공유 노드 객체는 허용하지 않습니다.",
        });
        return false;
      }
      seen.add(node);
      if (
        Array.isArray(node.children) &&
        !visit(node.children, depth + 1, [...nodePath, "children"])
      )
        return false;
      if (count > MAX_SCENE_NODES) {
        context.addIssue({
          code: "custom",
          path: nodePath,
          message: `전체 노드는 ${MAX_SCENE_NODES}개 이하여야 합니다.`,
        });
        return false;
      }
    }
    return true;
  };
  visit(value.elements, 1, ["elements"]);
});

export const sceneDocumentSchema = boundedTree
  .pipe(z.union([documentV1, documentV2]))
  .transform((document): SceneDocument => {
    if (document.schemaVersion === 2) return document;
    return {
      ...document,
      schemaVersion: 2,
      elements: document.elements.map((node) => ({
        ...node,
        rotationDeg: 0,
        origin: { x: 0.5, y: 0.5 },
        clip: null,
      })),
    };
  })
  .superRefine((document, context) => {
    for (const key of ["fonts", "assets"] as const) {
      const ids = document[key].map((item) => item.id);
      if (new Set(ids).size !== ids.length)
        context.addIssue({
          code: "custom",
          path: [key],
          message: "ID가 중복되었습니다.",
        });
    }
    const ids = new Set<string>();
    for (const { node, path } of walkElements(document.elements)) {
      if (ids.has(node.id))
        context.addIssue({
          code: "custom",
          path: [...path, "id"],
          message: "ID가 중복되었습니다.",
        });
      ids.add(node.id);
      const ref =
        node.type === "text"
          ? node.font
          : node.type === "image"
            ? node.asset
            : null;
      const resources = node.type === "text" ? document.fonts : document.assets;
      if (
        ref &&
        !resources.some(
          (asset) => asset.id === ref.id && asset.revision === ref.revision,
        )
      )
        context.addIssue({
          code: "custom",
          path,
          message: "해당 revision의 필수 자산이 없습니다.",
        });
    }
  });
export function upgradeSceneDocumentV1(value: unknown): SceneDocument {
  return sceneDocumentSchema.parse(documentV1.parse(value));
}
