import {
  canonicalJson,
  compileStaticEditor,
  type FontAsset,
  type GraphicDraft,
  type SceneDocument,
  type SceneElement,
  type StaticEditorNode,
  type StaticEditorProperty,
  type StaticEditorSource,
  staticEditorAssetFace,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { inverse, localMatrix, multiply } from "@webcg/scene";

export type TrustedStaticEditorFont = { descriptor: FontAsset; sha256: string };
export type StaticEditorImportOptions = {
  fonts: readonly TrustedStaticEditorFont[];
};
export type StaticEditorImportIssue = {
  code: string;
  path: (string | number)[];
  nodeId?: string;
  message: string;
};
export type StaticEditorImportResult = {
  source: StaticEditorSource | null;
  issues: StaticEditorImportIssue[];
};
export class StaticEditorImportError extends Error {
  constructor(readonly issues: StaticEditorImportIssue[]) {
    super(issues.map((issue) => issue.message).join("\n"));
    this.name = "StaticEditorImportError";
  }
}

/** Semantic comparison accounts only for representation changes: a group matrix
 * may replace its pivot geometry; null/zero appearance defaults do not paint.
 * Catalogs, fields, text metrics, image refs and hierarchy remain exact. */
export function staticEditorSceneEquivalent(
  before: SceneDocument,
  after: SceneDocument,
) {
  const normalize = (scene: SceneDocument) => {
    const { schemaVersion: _version, elements, ...document } = scene;
    const node = (value: SceneElement): unknown => {
      const {
        x: _x,
        y: _y,
        rotationDeg: _angle,
        origin: _origin,
        affineTransform: _affine,
        ...rest
      } = value;
      const result: Record<string, unknown> = {
        ...rest,
        transform: localMatrix(value).map((n) => Math.round(n * 1e9) / 1e9),
      };
      if (value.type === "group") result.children = value.children.map(node);
      else {
        const appearance = { ...value.appearance };
        if (appearance.gradient === null) delete appearance.gradient;
        if (appearance.stroke === null) delete appearance.stroke;
        if (appearance.radius === 0) delete appearance.radius;
        if (
          appearance.imageAdjust &&
          Object.values(appearance.imageAdjust).every((n) => n === 0)
        )
          delete appearance.imageAdjust;
        if (Object.keys(appearance).length) result.appearance = appearance;
        else delete result.appearance;
      }
      return result;
    };
    return { ...document, elements: elements.map(node) };
  };
  return canonicalJson(normalize(before)) === canonicalJson(normalize(after));
}

/** No provider/sample data or inferred font names enter this conversion. A face
 * is recognized only through its exact persisted descriptor and trusted bytes. */
export function inspectStaticEditorImport(
  draft: GraphicDraft,
  options: StaticEditorImportOptions,
): StaticEditorImportResult {
  if (draft.editorSource)
    return { source: structuredClone(draft.editorSource), issues: [] };
  const scene = draft.scene;
  const issues: StaticEditorImportIssue[] = [];
  const source: StaticEditorSource = {
    schemaVersion: 1,
    document: {
      width: scene.width,
      height: scene.height,
      background: scene.background,
      elements: [],
      groups: [],
      fields: scene.fields.map((field) => ({
        ...structuredClone(field),
        type: field.type === "string" ? "text" : "image",
      })),
    },
    fonts: [],
    assetFamilies: structuredClone(scene.assetFamilies),
  };
  const issue = (
    code: string,
    path: (string | number)[],
    message: string,
    nodeId?: string,
  ) => issues.push({ code, path, message, ...(nodeId ? { nodeId } : {}) });
  const faceFor = (
    ref: { id: string; revision: number },
    path: (string | number)[],
    nodeId: string,
  ) => {
    const descriptor = scene.fonts.find(
      (font) => font.id === ref.id && font.revision === ref.revision,
    );
    const trusted = options.fonts.find(
      (font) =>
        descriptor &&
        canonicalJson(font.descriptor) === canonicalJson(descriptor),
    );
    const face =
      trusted &&
      staticEditorAssetFace({
        ...trusted.descriptor,
        sha256: trusted.sha256,
      });
    if (!face) {
      issue(
        trusted ? "font-face-unsupported" : "font-metadata-unavailable",
        path,
        `등록 서체의 원본 바이트를 확인할 수 없습니다: ${ref.id}@${ref.revision}`,
        nodeId,
      );
      return undefined;
    }
    const existing = source.fonts.find(
      (font) => font.family === face.family && font.weight === face.weight,
    );
    if (
      existing &&
      (existing.font.id !== ref.id || existing.font.revision !== ref.revision)
    ) {
      issue(
        "font-binding-ambiguous",
        path,
        `동일한 편집 서체에 서로 다른 원본이 연결되어 있습니다: ${ref.id}`,
        nodeId,
      );
      return undefined;
    }
    if (!existing) source.fonts.push({ ...face, font: { ...ref } });
    return face;
  };
  const imageSource = (
    ref: Extract<SceneElement, { type: "image" }>["source"],
    path: (string | number)[],
    nodeId: string,
  ) => {
    if (ref.type === "asset") {
      const asset = scene.assets.find(
        (asset) =>
          asset.id === ref.asset.id && asset.revision === ref.asset.revision,
      );
      if (!asset)
        issue(
          "image-catalog-unavailable",
          path,
          "사진 원본을 찾을 수 없습니다.",
          nodeId,
        );
      return { source: asset?.url ?? "" };
    }
    const family = scene.assetFamilies.find(
      (family) =>
        family.id === ref.family.id && family.revision === ref.family.revision,
    );
    // Pick the smallest member covering HD, then the largest available member.
    const variants = [...(family?.variants ?? [])].sort(
      (a, b) => a.pixelWidth * a.pixelHeight - b.pixelWidth * b.pixelHeight,
    );
    const preview =
      variants.find(
        (v) => v.pixelWidth >= scene.width && v.pixelHeight >= scene.height,
      ) ?? variants.at(-1);
    const asset = scene.assets.find(
      (asset) =>
        asset.id === preview?.asset.id &&
        asset.revision === preview.asset.revision,
    );
    if (!asset)
      issue(
        "image-family-unavailable",
        path,
        "사진 묶음의 실제 구성 자료를 찾을 수 없습니다.",
        nodeId,
      );
    return {
      source: asset?.url ?? "",
      imageFamily: { ...ref.family, previewSource: asset?.url ?? "" },
    };
  };
  const walk = (
    nodes: SceneElement[],
    parent?: string,
    path: (string | number)[] = ["scene", "elements"],
  ) =>
    nodes.forEach((node, index) => {
      const p = [...path, index];
      for (const property of ["clip", "mask", "layoutItem"] as const)
        if (node[property] !== null)
          issue(
            "scene-property-unsupported",
            [...p, property],
            `편집 변환이 아직 지원하지 않는 속성: ${property}`,
            node.id,
          );
      if (node.blendMode !== "normal" || node.effects.length)
        issue(
          "scene-effects-unsupported",
          p,
          "이 원본의 합성·효과는 편집 변환이 아직 지원하지 않습니다.",
          node.id,
        );
      const metadata = draft.elementMetadata.find(
        (metadata) => metadata.nodeId === node.id,
      );
      if (node.type === "group") {
        if (node.layout !== null || node.background !== null)
          issue(
            "group-layout-unsupported",
            p,
            "그룹 자동 배치·배경은 편집 변환이 아직 지원하지 않습니다.",
            node.id,
          );
        source.document.groups.push({
          id: node.id,
          name: metadata?.label ?? node.id,
          ...(parent ? { groupId: parent } : {}),
          locked: metadata?.locked ?? false,
          hidden: node.opacity === 0,
          frame: {
            x: node.x,
            y: node.y,
            width: node.width,
            height: node.height,
            baseX: 0,
            baseY: 0,
            baseWidth: node.width,
            baseHeight: node.height,
            rotation: node.rotationDeg,
            opacity: node.opacity * 100,
            origin: { ...node.origin },
          },
          ...(node.affineTransform
            ? { parentTransform: [...node.affineTransform] }
            : {}),
        });
        walk(node.children, node.id, [...p, "children"]);
        return;
      }
      const converted: StaticEditorNode = {
        id: node.id,
        name: metadata?.label ?? node.id,
        type: node.type,
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        rotation: node.rotationDeg,
        opacity: node.opacity * 100,
        hidden: node.opacity === 0,
        locked: metadata?.locked ?? false,
        ...(parent ? { groupId: parent } : {}),
        color:
          node.type === "rect"
            ? node.fill
            : node.type === "text"
              ? node.color
              : "#ffffff",
        text: node.type === "text" ? node.text : "",
        fontSize: node.type === "text" ? node.fontSize : 64,
        bold: false,
        align: node.type === "text" ? node.align : "left",
        radius: node.type === "rect" ? (node.appearance?.radius ?? 0) : 0,
        source: "",
        fit: "cover",
      };
      // A leaf retains its own geometry. Only a noncentral pivot requires this
      // parent affine correction; nested groups remain separate editable groups.
      if (node.origin.x === 0.5 && node.origin.y === 0.5) {
        if (node.affineTransform)
          converted.parentTransform = [...node.affineTransform];
      } else
        converted.parentTransform = multiply(
          localMatrix(node),
          inverse(
            localMatrix({
              ...node,
              origin: { x: 0.5, y: 0.5 },
              affineTransform: undefined,
            }),
          ),
        );
      if (node.appearance?.gradient)
        converted.fill = {
          ...node.appearance.gradient,
          stops: node.appearance.gradient.stops.map((stop, i) => ({
            ...stop,
            id: `import-stop-${i}`,
            offset: stop.offset * 100,
            opacity: stop.opacity * 100,
          })),
        };
      if (node.appearance?.stroke)
        converted.stroke = {
          ...node.appearance.stroke,
          enabled: true,
          opacity: node.appearance.stroke.opacity * 100,
        };
      if (node.appearance?.rings)
        issue(
          "compound-source-unavailable",
          [...p, "appearance", "rings"],
          "결합 도형의 편집 원본이 없습니다.",
          node.id,
        );
      if (node.type !== "rect") {
        if (node.fieldId) converted.fieldId = node.fieldId;
        converted.contentDefault = node.appearance?.contentDefault ?? "field";
      }
      if (node.type === "text") {
        if (node.layoutText !== null || node.overflow !== "clip")
          issue(
            "text-layout-unsupported",
            p,
            "이 문자 배치 설정은 편집 변환이 아직 지원하지 않습니다.",
            node.id,
          );
        const face = faceFor(node.font, [...p, "font"], node.id);
        if (face) {
          converted.fontFamily = face.family;
          converted.fontWeight = face.weight;
          converted.bold = face.weight >= 700;
        }
        const fitted = node.appearance?.text;
        converted.letterSpacing =
          fitted && fitted.metrics !== "node"
            ? fitted.trackingPercent
            : (node.letterSpacing / node.fontSize) * 100;
        converted.lineHeight =
          fitted && fitted.metrics !== "node"
            ? fitted.leadingPercent
            : (node.lineHeight / node.fontSize) * 100;
        converted.verticalAlign = node.verticalAlign;
        converted.wrap = node.wrap;
        if (!fitted || fitted.metrics === "node")
          converted.textMetrics = "scene";
        if (fitted) {
          converted.textFit = fitted.mode;
          converted.minFontSize = fitted.minimum;
          converted.maxLines = fitted.maxLines;
        }
        if (node.textFormatting)
          converted.textFormatting = {
            sourceText: node.textFormatting.sourceText,
            runs: node.textFormatting.runs.map((run, i) => {
              const { font, ...style } = run.style;
              const face = font
                ? faceFor(
                    font,
                    [...p, "textFormatting", "runs", i, "style", "font"],
                    node.id,
                  )
                : undefined;
              return {
                ...run,
                style: { ...style, ...(face ? { font: face } : {}) },
              };
            }),
          };
      }
      if (node.type === "image") {
        if (node.fit === "stretch")
          issue(
            "image-fit-unsupported",
            [...p, "fit"],
            "이미지 stretch는 편집 변환이 아직 지원하지 않습니다.",
            node.id,
          );
        else converted.fit = node.fit;
        Object.assign(
          converted,
          imageSource(node.source, [...p, "source"], node.id),
        );
        converted.imageCrop = { ...node.crop };
        if (node.appearance?.imageAdjust)
          converted.imageAdjust = { ...node.appearance.imageAdjust };
        if (node.appearance?.emptyImage) {
          if (
            source.emptyImage &&
            canonicalJson(source.emptyImage) !==
              canonicalJson(node.appearance.emptyImage)
          )
            issue(
              "empty-image-ambiguous",
              p,
              "빈 사진 원본이 서로 다릅니다.",
              node.id,
            );
          source.emptyImage = { ...node.appearance.emptyImage };
        }
      }
      source.document.elements.push(converted);
    });
  walk(scene.elements);
  for (const [index, field] of (source.document.fields ?? []).entries())
    if (field.type === "image" && typeof field.default === "object")
      field.defaultPreviewSource = imageSource(
        field.default,
        ["scene", "fields", index, "default"],
        field.id,
      ).source;
  if (issues.length) return { source: null, issues };
  source.document = staticEditorDocumentForDraft(draft, source);
  const parsed = staticEditorSourceSchema.safeParse(source);
  if (!parsed.success)
    return {
      source: null,
      issues: parsed.error.issues.map((issue) => ({
        code: "editor-source-unsupported",
        path: issue.path.map((part) =>
          typeof part === "number" ? part : String(part),
        ),
        message: issue.message,
      })),
    };
  try {
    if (
      !staticEditorSceneEquivalent(
        scene,
        compileStaticEditor(parsed.data, scene),
      )
    )
      issue(
        "scene-projection-mismatch",
        ["scene"],
        "변환 후 저장·출력 문서가 기존 원본과 다릅니다.",
      );
  } catch (error) {
    issue(
      "scene-projection-invalid",
      ["scene"],
      error instanceof Error ? error.message : "출력 문서 변환 실패",
    );
  }
  return { source: issues.length ? null : parsed.data, issues };
}

export function staticEditorSourceForDraft(
  draft: GraphicDraft,
  options: StaticEditorImportOptions,
): StaticEditorSource {
  const result = inspectStaticEditorImport(draft, options);
  if (!result.source) throw new StaticEditorImportError(result.issues);
  return result.source;
}

/** A checkbox can keep a native public ID without changing its persisted units. */
export function staticEditorLegacyProperty(
  node: Pick<StaticEditorNode, "type">,
  property: GraphicDraft["exposedProperties"][number]["property"],
): StaticEditorProperty | undefined {
  if (property === "crop")
    return node.type === "image" ? "imageCrop" : undefined;
  if (property === "wrap") return node.type === "text" ? "textFit" : undefined;
  if (property === "fill") return node.type === "rect" ? "color" : undefined;
  if (
    property === "color" ||
    property === "fontSize" ||
    property === "letterSpacing"
  )
    return node.type === "text" ? property : undefined;
  if (property === "fit") return node.type === "image" ? property : undefined;
  return property;
}
export function staticEditorDocumentForDraft(
  draft: GraphicDraft,
  source: StaticEditorSource,
): StaticEditorSource["document"] {
  const document = structuredClone(source.document);
  for (const node of document.elements) {
    const legacy = draft.exposedProperties
      .filter((property) => property.nodeId === node.id)
      .flatMap((property) => {
        const key = staticEditorLegacyProperty(node, property.property);
        return key ? [key] : [];
      });
    if (legacy.length)
      node.exposed = [...new Set([...(node.exposed ?? []), ...legacy])];
  }
  return document;
}
