import {
  applyEditorOverrides,
  canonicalJson,
  type EditorExposedProperty,
  type EditorOverrideValue,
  editorFontWeight,
  editorPropertyValues,
  findElement,
  type GraphicDataAssets,
  type GraphicPublication,
  type GraphicUsage,
  graphicDataAssetsSchema,
  type ImageSource,
  parseGraphicPublication,
  parseGraphicUsage,
  type RenderInput,
  RUNTIME_VERSION,
  resolveGraphicInstanceDocument,
  resolveStaticImageOutput,
  type StaticEditorNode,
  type StaticEditorProperty,
  staticEditorFaceWeights,
  staticEditorNodeLocked,
  staticEditorProperties,
  validateGraphicUsage,
} from "@webcg/contracts";
import { selectImageVariant } from "@webcg/scene";
import type {
  GraphicDocument,
  GraphicElement,
  GraphicProperty,
} from "../../features/graphic-editor/graphic-document";
import type { CuesheetAdjustmentChanges } from "./cuesheet-text";

export type EditorAdjustmentTarget = EditorExposedProperty & {
  label: string;
  locked: boolean;
};
export type EditorAdjustmentModel = {
  /** Authoring units only. Native overrides are rendered separately by the
   * existing Scene path; they are never reinterpreted as editor values. */
  document: GraphicDocument | null;
  targets: EditorAdjustmentTarget[];
  error: string;
};

export const editorAdjustmentLabels: Record<StaticEditorProperty, string> = {
  x: "가로 위치",
  y: "세로 위치",
  width: "너비",
  height: "높이",
  rotation: "회전",
  opacity: "불투명도",
  color: "색상",
  fill: "채우기 방식",
  stroke: "선",
  shadow: "그림자",
  fontSize: "글자 크기",
  textFormatting: "부분 서식",
  bold: "굵기",
  fontFamily: "서체",
  fontWeight: "굵기",
  letterSpacing: "자간",
  lineHeight: "행간",
  align: "문자 정렬",
  textFit: "문구 맞춤",
  minFontSize: "최소 글자 크기",
  maxLines: "최대 줄 수",
  radius: "모서리",
  fit: "사진 맞춤",
  imageCrop: "사진 크롭",
  imageAdjust: "사진 색 보정",
};

function pinned(publication: GraphicPublication, item: GraphicUsage) {
  const p = parseGraphicPublication(publication),
    usage = parseGraphicUsage(item);
  if (p.workspaceId !== usage.workspaceId) throw Error("workspace_mismatch");
  if (
    p.definition.id !== usage.instance.definitionRef.id ||
    p.definition.revision !== usage.instance.definitionRef.revision
  )
    throw Error("definition_reference_mismatch");
  return { publication: p, item: usage };
}

function merge<T>(
  before: Record<string, T>,
  changes: Record<string, T | undefined>,
): Record<string, T> {
  const entries = new Map(Object.entries(before));
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) entries.delete(key);
    else entries.set(key, structuredClone(value));
  }
  return Object.fromEntries(entries);
}

/** Applies intent to a detached usage. The caller still validates its pinned
 * publication before saving; this function never grants a public target. */
export function editorAdjustedUsage(
  item: GraphicUsage,
  changes: CuesheetAdjustmentChanges,
): GraphicUsage {
  const next = structuredClone(item);
  if (changes.overrides !== undefined)
    next.instance.overrides = merge(next.instance.overrides, changes.overrides);
  if (changes.editorOverrides !== undefined)
    next.instance.editorOverrides = merge(
      next.instance.editorOverrides ?? {},
      changes.editorOverrides,
    );
  return next;
}

export function editorAdjustmentName(
  publication: GraphicPublication,
  target: EditorExposedProperty,
) {
  const name =
    publication.elementMetadata.find((m) => m.nodeId === target.nodeId)
      ?.label ?? target.nodeId;
  return `${name} · ${editorAdjustmentLabels[target.property]}`;
}

function displayInputs(
  doc: GraphicDocument,
  publication: GraphicPublication,
  item: GraphicUsage,
  dataAssets?: GraphicDataAssets,
) {
  const extra = dataAssets && graphicDataAssetsSchema.parse(dataAssets);
  if (extra && extra.workspaceId !== item.workspaceId)
    throw Error("workspace_mismatch");
  const assets = new Map(
    publication.definition.base.assets.map((asset) => [asset.id, asset]),
  );
  for (const asset of extra?.assets ?? []) {
    const existing = assets.get(asset.id);
    if (existing && canonicalJson(existing) !== canonicalJson(asset))
      throw Error("asset_catalog_conflict");
    assets.set(asset.id, asset);
  }
  const families = new Map(
    publication.definition.base.assetFamilies.map((family) => [
      family.id,
      family,
    ]),
  );
  for (const family of extra?.assetFamilies ?? []) {
    const existing = families.get(family.id);
    if (existing && canonicalJson(existing) !== canonicalJson(family))
      throw Error("asset_catalog_conflict");
    families.set(family.id, family);
  }
  const scene = resolveGraphicInstanceDocument(
    publication.definition,
    item.instance,
    item.data.values,
  );
  const input: RenderInput = {
    document: {
      ...scene,
      assets: [...assets.values()],
      assetFamilies: [...families.values()],
    },
    data: item.data,
    output: {
      width: scene.width,
      height: scene.height,
      imageQuality: "allow-upscale",
    },
    runtimeVersion: RUNTIME_VERSION,
    timeMs: 0,
  };
  const imageUrl = (value: ImageSource, node: GraphicElement) => {
    if (value.type === "family") {
      // A retained family has a verified canonical editor member. Other input
      // families use the same output geometry/variant selection as Runtime.
      if (
        node.imageFamily?.id === value.family.id &&
        node.imageFamily.revision === value.family.revision
      )
        return node.imageFamily.previewSource;
      const family = families.get(value.family.id),
        image = findElement(scene.elements, node.id);
      if (
        !family ||
        family.revision !== value.family.revision ||
        image?.type !== "image"
      )
        throw Error("data_family_missing_or_conflicting_revision");
      const projected = resolveStaticImageOutput(image, value, input.document);
      const variant = selectImageVariant(
        family,
        { ...image, crop: projected.crop },
        input,
        `data.${node.fieldId}`,
      );
      const asset = assets.get(variant.asset.id);
      if (!asset || asset.revision !== variant.asset.revision)
        throw Error("data_asset_missing_or_conflicting_revision");
      return asset.url;
    }
    const asset = assets.get(value.asset.id);
    if (!asset || asset.revision !== value.asset.revision)
      throw Error("data_asset_missing_or_conflicting_revision");
    return asset.url;
  };
  return {
    ...doc,
    elements: doc.elements.map((node) => {
      if (!node.fieldId) return node;
      const field = publication.definition.base.fields.find(
        (field) => field.id === node.fieldId,
      );
      const own = Object.hasOwn(item.data.values, node.fieldId);
      const value = own
        ? item.data.values[node.fieldId]
        : node.contentDefault === "field"
          ? field?.default
          : undefined;
      if (value === undefined) return node;
      if (node.type === "text" && typeof value === "string")
        return { ...node, text: value };
      if (node.type === "image" && typeof value !== "string")
        return { ...node, source: imageUrl(value, node) };
      throw Error(`field_type_mismatch: ${node.fieldId}`);
    }),
  };
}

export function editorAdjustmentModel(
  publication: GraphicPublication,
  item: GraphicUsage,
  dataAssets?: GraphicDataAssets,
): EditorAdjustmentModel {
  try {
    const context = validateGraphicUsage(publication, item),
      source = context.publication.definition.editorSource;
    if (!source) return { document: null, targets: [], error: "" };
    const applied = applyEditorOverrides(
      source,
      context.publication.definition.editorExposedProperties ?? [],
      context.usage.instance.editorOverrides ?? {},
      context.usage.data.values,
    );
    const targets = (
      context.publication.definition.editorExposedProperties ?? []
    ).map((target) => {
      const node = source.document.elements.find((n) => n.id === target.nodeId);
      if (!node) throw Error(`editor_override_unknown: ${target.id}`);
      return {
        ...target,
        label: editorAdjustmentName(context.publication, target),
        locked: staticEditorNodeLocked(source.document, node),
      };
    });
    return {
      document: displayInputs(
        applied.document,
        context.publication,
        context.usage,
        dataAssets,
      ),
      targets,
      error: "",
    };
  } catch (error) {
    return {
      document: null,
      targets: [],
      error: error instanceof Error ? error.message : "보정 원본을 확인하세요.",
    };
  }
}

function targetFor<T extends EditorExposedProperty>(
  targets: readonly T[],
  nodeId: string,
  property: GraphicProperty,
) {
  return (
    targets.find((p) => p.nodeId === nodeId && p.property === property) ??
    (property === "fontWeight"
      ? targets.find((p) => p.nodeId === nodeId && p.property === "bold")
      : undefined)
  );
}

export function editorAdjustmentAllowed(
  model: EditorAdjustmentModel,
  nodeIds: readonly string[],
  property: GraphicProperty,
) {
  return (
    !!model.document &&
    nodeIds.length > 0 &&
    nodeIds.every((id) => {
      const target = targetFor(model.targets, id, property),
        node = model.document?.elements.find((n) => n.id === id);
      return (
        !!target &&
        !target.locked &&
        !!node &&
        (!node.compound ||
          (property !== "radius" &&
            (!["width", "height"].includes(property) ||
              ["width", "height"].every((key) =>
                model.targets.some(
                  (p) => p.nodeId === id && p.property === key,
                ),
              ))))
      );
    })
  );
}

/** Immutable publications may only use faces actually frozen into their
 * source/catalog. These are option data for the existing typography selects,
 * not newly exposed properties or best-effort font substitutions. */
export function editorAdjustmentFontOptions(
  publication: GraphicPublication,
  item: GraphicUsage,
  nodeId: string,
) {
  const context = validateGraphicUsage(publication, item),
    source = context.publication.definition.editorSource;
  if (!source) return { families: [], weights: [] };
  const applied = applyEditorOverrides(
    source,
    context.publication.definition.editorExposedProperties ?? [],
    context.usage.instance.editorOverrides ?? {},
  );
  const node = applied.document.elements.find((node) => node.id === nodeId);
  if (node?.type !== "text") return { families: [], weights: [] };
  const targets = context.publication.definition.editorExposedProperties ?? [];
  const family = node.fontFamily ?? "suit";
  const hasFace = (family: string, weight: number) =>
    source.fonts.some(
      (binding) => binding.family === family && binding.weight === weight,
    );
  const families = (
    targetFor(targets, nodeId, "fontFamily")
      ? [...new Set(source.fonts.map((f) => f.family))]
      : [family]
  ).filter((family) =>
    hasFace(family, editorFontWeight({ ...node, fontFamily: family })),
  );
  const weightTarget = targetFor(targets, nodeId, "fontWeight");
  const weights = (
    weightTarget
      ? staticEditorFaceWeights(family).filter(
          (weight) =>
            weightTarget.property !== "bold" ||
            weight === 400 ||
            weight === 700,
        )
      : [editorFontWeight(node)]
  ).filter((weight) => hasFace(family, weight));
  return { families, weights };
}

function defaultValue(node: StaticEditorNode, property: StaticEditorProperty) {
  const value = node[property];
  if (value !== undefined) return value;
  if (property === "fontFamily") return "suit";
  if (property === "fontWeight") return editorFontWeight(node);
  if (property === "letterSpacing") return 0;
  if (property === "lineHeight") return 125;
  if (property === "textFit") return "none";
  if (property === "minFontSize") return Math.min(24, node.fontSize);
  if (property === "maxLines") return 2;
  return null;
}

/** Only an actual published editor target may receive a value. Dependent
 * properties must be included explicitly, so no hidden permission expansion or
 * silent text-fit/compound correction enters the item. */
export function editorAdjustmentPatch(
  publication: GraphicPublication,
  item: GraphicUsage,
  nodeIds: readonly string[],
  patch: Partial<GraphicElement>,
): CuesheetAdjustmentChanges {
  const context = pinned(publication, item),
    source = context.publication.definition.editorSource;
  if (!source || context.item.instance.variantId !== null)
    throw Error("editor_override_source_missing");
  const properties =
      context.publication.definition.editorExposedProperties ?? [],
    entries = Object.entries(patch);
  const changes = new Map<string, EditorOverrideValue | undefined>();
  const requested = new Map<string, EditorOverrideValue | undefined>();
  for (const id of new Set(nodeIds)) {
    const node = source.document.elements.find((node) => node.id === id);
    if (!node) throw Error(`editor_override_target_missing: ${id}`);
    if (staticEditorNodeLocked(source.document, node))
      throw Error(`editor_override_locked: ${id}`);
    // Check the explicit intent before default-equivalent values are removed.
    // Otherwise a numeric value equal to the source could disappear and let a
    // conflicting boolean request silently change the effective face.
    if (
      Object.hasOwn(patch, "bold") &&
      Object.hasOwn(patch, "fontWeight") &&
      patch.bold !== undefined &&
      patch.fontWeight !== undefined &&
      patch.fontWeight !== (patch.bold ? 700 : 400)
    )
      throw Error(`editor_override_font_weight: ${id}`);
    // Determine what removing a boolean would actually restore. Family and
    // separate numeric-weight corrections can change that baseline; unrelated
    // compound-size/text-fit edits must still be validated atomically below.
    let weightBase = node;
    let numericCorrection: number | undefined;
    if (entries.some(([key]) => key === "bold" || key === "fontWeight")) {
      const dependencies = new Map<string, EditorOverrideValue>();
      for (const property of ["fontFamily", "fontWeight"] as const) {
        const target = properties.find(
          (p) => p.nodeId === id && p.property === property,
        );
        if (!target) continue;
        const current = context.item.instance.editorOverrides ?? {};
        if (Object.hasOwn(current, target.id))
          dependencies.set(
            target.id,
            editorPropertyValues[property].parse(current[target.id]),
          );
        if (Object.hasOwn(patch, property)) {
          const value = patch[property];
          if (value === undefined) dependencies.delete(target.id);
          else
            dependencies.set(
              target.id,
              editorPropertyValues[property].parse(value),
            );
        }
      }
      weightBase =
        applyEditorOverrides(
          source,
          properties,
          Object.fromEntries(dependencies),
        ).document.elements.find((n) => n.id === id) ?? node;
      const numericTarget = properties.find(
        (p) => p.nodeId === id && p.property === "fontWeight",
      );
      if (numericTarget && dependencies.has(numericTarget.id))
        numericCorrection = editorPropertyValues.fontWeight.parse(
          dependencies.get(numericTarget.id),
        );
    }
    for (const [key, raw] of entries) {
      if (!(staticEditorProperties as readonly string[]).includes(key))
        throw Error(`editor_override_structure: ${key}`);
      const target = targetFor(properties, id, key as GraphicProperty);
      if (!target) throw Error(`editor_override_unknown: ${id}.${key}`);
      let value = raw;
      if (
        key === "fontWeight" &&
        target.property === "bold" &&
        raw !== undefined
      ) {
        const family = weightBase.fontFamily ?? "suit";
        if (
          (raw !== 400 && raw !== 700) ||
          !staticEditorFaceWeights(family).includes(raw)
        )
          throw Error(`editor_override_font_weight: ${id}`);
        value = raw === 700;
      }
      const parsed =
        value === undefined
          ? undefined
          : (editorPropertyValues[target.property].parse(
              value,
            ) as EditorOverrideValue);
      // Even a single-face family must not hide contradictory explicit IDs.
      // A later family change would otherwise reveal the discarded intent.
      if (
        target.property === "bold" &&
        parsed !== undefined &&
        numericCorrection !== undefined &&
        numericCorrection !== (parsed ? 700 : 400)
      )
        throw Error(`editor_override_font_weight: ${id}`);
      if (
        requested.has(target.id) &&
        canonicalJson(requested.get(target.id)) !== canonicalJson(parsed)
      )
        throw Error(`editor_override_font_weight: ${id}`);
      requested.set(target.id, parsed);
      const sameBase =
        canonicalJson(parsed) ===
          canonicalJson(defaultValue(node, target.property)) &&
        (target.property !== "bold" ||
          editorFontWeight(weightBase) === (parsed ? 700 : 400));
      const next = sameBase ? undefined : parsed;
      const old = Object.hasOwn(
        context.item.instance.editorOverrides ?? {},
        target.id,
      )
        ? context.item.instance.editorOverrides?.[target.id]
        : undefined;
      if (canonicalJson(next) !== canonicalJson(old))
        changes.set(target.id, next);
    }
  }
  const delta = { editorOverrides: Object.fromEntries(changes) };
  validateGraphicUsage(
    context.publication,
    editorAdjustedUsage(context.item, delta),
  );
  return delta;
}

/** Resets only the actual published, unlocked targets in both independent
 * namespaces. A source node's checkbox never creates a public ID here. */
export function editorAdjustmentReset(
  publication: GraphicPublication,
  item: GraphicUsage,
  nodeIds?: readonly string[],
): CuesheetAdjustmentChanges {
  const context = pinned(publication, item),
    source = context.publication.definition.editorSource;
  const locked = (nodeId: string) => {
    const node = source?.document.elements.find((n) => n.id === nodeId);
    return (
      (node && source && staticEditorNodeLocked(source.document, node)) ||
      context.publication.elementMetadata.find((m) => m.nodeId === nodeId)
        ?.locked === true
    );
  };
  const included = (nodeId: string) =>
    (!nodeIds || nodeIds.includes(nodeId)) && !locked(nodeId);
  const overrides = Object.fromEntries(
    context.publication.definition.exposedProperties
      .filter(
        (p) =>
          included(p.nodeId) &&
          Object.hasOwn(context.item.instance.overrides, p.id),
      )
      .map((p) => [p.id, undefined]),
  );
  const editorOverrides = Object.fromEntries(
    (context.publication.definition.editorExposedProperties ?? [])
      .filter(
        (p) =>
          included(p.nodeId) &&
          Object.hasOwn(context.item.instance.editorOverrides ?? {}, p.id),
      )
      .map((p) => [p.id, undefined]),
  );
  const delta = { overrides, editorOverrides };
  validateGraphicUsage(
    context.publication,
    editorAdjustedUsage(context.item, delta),
  );
  return delta;
}

export function displayEditorAdjustment(
  value: EditorOverrideValue | undefined,
): string {
  if (value === undefined) return "게시본 기본값";
  if (value === null) return "없음";
  if (typeof value === "boolean") return value ? "굵게" : "보통";
  if (typeof value !== "object") return String(value);
  if ("runs" in value)
    return (
      value.runs
        .map(
          (run) =>
            `${value.sourceText.slice(run.start, run.end)} · ${[
              run.style.font &&
                `${run.style.font.family} ${run.style.font.weight}`,
              run.style.color,
              run.style.underline && "밑줄",
              run.style.highlight && `강조 ${run.style.highlight}`,
            ]
              .filter(Boolean)
              .join(" · ")}`,
        )
        .join(" / ") || "서식 없음"
    );
  if ("stops" in value)
    return `${value.type === "linear" ? "선형" : "방사형"} 그라데이션 · ${value.stops.map((stop) => `${stop.offset}% ${stop.color} (${stop.opacity}%)`).join(" · ")}`;
  if ("width" in value && "height" in value)
    return `가로 ${value.x} · 세로 ${value.y} · 너비 ${value.width} · 높이 ${value.height}`;
  if ("brightness" in value)
    return `밝기 ${value.brightness} · 대비 ${value.contrast} · 채도 ${value.saturation}`;
  if ("blur" in value)
    return `${value.enabled ? "켜짐" : "꺼짐"} · ${value.color} · ${value.opacity}% · 가로 ${value.x} · 세로 ${value.y} · 흐림 ${value.blur}px`;
  return `${value.enabled ? "켜짐" : "꺼짐"} · ${value.color} · ${value.opacity}% · ${value.width}px`;
}
